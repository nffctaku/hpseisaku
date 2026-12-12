"use client";

import { useState, useEffect } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { db, auth } from "@/lib/firebase";
import { collection, query, onSnapshot, addDoc, doc, updateDoc, deleteDoc, writeBatch, deleteField, getDocs, where, limit, setDoc, getDoc, serverTimestamp } from "firebase/firestore";
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from "next/navigation";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Loader2, Pencil, Trash2, ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toSlashSeason } from "@/lib/season";
import { ProPaywall } from "@/components/pro-paywall";
import { PlanLimitBadge } from "@/components/plan-limit-badge";

const teamSchema = z.object({
  name: z.string().min(1, { message: "チーム名は必須です。" }),
  categoryId: z.string().optional(),
});

interface Team extends z.infer<typeof teamSchema> {
  id: string;
  logoUrl?: string;
}

interface TeamCategory {
  id: string;
  name: string;
}

type TeamFormValues = z.infer<typeof teamSchema>;

export default function TeamsPage() {
  const { user, clubUid, clubProfileId } = useAuth();
  const router = useRouter();
  const [teams, setTeams] = useState<Team[]>([]);
  const [categories, setCategories] = useState<TeamCategory[]>([]);
  const [isCategoryDialogOpen, setIsCategoryDialogOpen] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState<string>("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [deletingTeam, setDeletingTeam] = useState<Team | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [teamSeasons, setTeamSeasons] = useState<string[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [paywallDetail, setPaywallDetail] = useState<{ currentCount: number; limit: number } | null>(null);
  const [teamImageUsage, setTeamImageUsage] = useState<{ current: number; limit: number; plan: string } | null>(null);
  const itemsPerPage = 30;

  const getTeamInitial = (name: string) => {
    const s = (name || '').trim();
    if (!s) return '?';
    return s.slice(0, 1).toUpperCase();
  };

  const getLatestSeason = () => {
  if (teamSeasons.length > 0) {
    return teamSeasons[0]; // Already sorted in reverse, so first is latest
  }
  // Fallback to current date-based calculation if no seasons found
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const startYear = month < 6 ? year - 1 : year;
  const endYear = startYear + 1;
  return `${startYear}/${String(endYear).slice(-2)}`;
};

  const getCategoryFilterLabel = () => {
    if (categoryFilter === 'all') return 'すべて';
    if (categoryFilter === 'uncategorized') return '未分類';
    const found = categories.find((c) => c.id === categoryFilter);
    return found?.name || '（不明）';
  };

  // Filter and paginate teams
  const filteredTeams = teams.filter((t) => {
    if (categoryFilter === "all") return true;
    if (categoryFilter === "uncategorized") return !t.categoryId;
    return t.categoryId === categoryFilter;
  });

  const totalPages = Math.ceil(filteredTeams.length / itemsPerPage);
  const paginatedTeams = filteredTeams.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  // Reset page when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [categoryFilter]);

  const form = useForm<TeamFormValues>({
    resolver: zodResolver(teamSchema),
    defaultValues: { name: '', categoryId: undefined },
  });

  useEffect(() => {
    if (!clubUid) return;
    const teamsColRef = collection(db, `clubs/${clubUid}/teams`);
    const q = query(teamsColRef);

    const unsubscribe = onSnapshot(
      q,
      (querySnapshot) => {
        const teamsData = querySnapshot.docs.map(
          (doc) =>
            ({
              id: doc.id,
              ...doc.data(),
            } as Team)
        );
        // Sort alphabetically
        teamsData.sort((a, b) => a.name.localeCompare(b.name, 'en-US'));
        setTeams(teamsData);
      },
      (error) => {
        console.error("[AdminTeamsPage] teams onSnapshot error", {
          code: (error as any)?.code,
          message: (error as any)?.message,
          path: `clubs/${clubUid}/teams`,
          uid: clubUid,
        });
        toast.error("チーム一覧の取得に失敗しました（permission-denied）。権限設定をご確認ください。", {
          id: "teams-permission-denied",
        });
      }
    );

    return () => unsubscribe();
  }, [clubUid]);

  useEffect(() => {
    if (!clubUid || !editingTeam) return;
    const playersColRef = collection(db, `clubs/${clubUid}/teams/${editingTeam.id}/players`);
    const q = query(playersColRef);

    const unsubscribe = onSnapshot(
      q,
      (querySnapshot) => {
        const seasonsSet = new Set<string>();
        querySnapshot.docs.forEach(doc => {
          const player = doc.data() as any;
          if (Array.isArray(player.seasons)) {
            // 選手docに残っている過去の dash 形式("2027-28")をそのまま
            // ?season= URL に使うと dash セッションが発生するため必ず正規化する
            player.seasons.forEach((season: string) => {
              const normalized = toSlashSeason(String(season || "").trim());
              if (normalized) seasonsSet.add(normalized);
            });
          }
        });
        const seasonsArray = Array.from(seasonsSet).sort().reverse();
        setTeamSeasons(seasonsArray);
      },
      (error) => {
        console.error("[AdminTeamsPage] team players onSnapshot error", error);
      }
    );

    return () => unsubscribe();
  }, [clubUid, editingTeam]);

  useEffect(() => {
    if (!clubUid) return;
    const categoriesColRef = collection(db, `clubs/${clubUid}/team_categories`);
    const q = query(categoriesColRef);

    const unsubscribe = onSnapshot(
      q,
      (querySnapshot) => {
        const data = querySnapshot.docs
          .map((d) => ({ id: d.id, ...(d.data() as any) } as TeamCategory))
          .filter((c) => typeof c.name === 'string')
          .sort((a, b) => a.name.localeCompare(b.name));
        setCategories(data);
      },
      (error) => {
        console.error("[AdminTeamsPage] team_categories onSnapshot error", error, {
          code: (error as any)?.code,
          message: (error as any)?.message,
          path: `clubs/${clubUid}/team_categories`,
          uid: clubUid,
        });
        toast.error("カテゴリ一覧の取得に失敗しました（permission-denied）。権限設定をご確認ください。", {
          id: "team-categories-permission-denied",
        });
      }
    );

    return () => unsubscribe();
  }, [clubUid]);

  useEffect(() => {
    if (!user) return;
    const fetchUsage = async () => {
      try {
        if (!auth.currentUser) return;
        const idToken = await auth.currentUser.getIdToken();
        const res = await fetch('/api/club/teams/usage', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setTeamImageUsage({
            current: data.currentCount ?? 0,
            limit: data.limit ?? 0,
            plan: data.plan ?? 'free',
          });
        }
      } catch (e) {
        console.error('[AdminTeamsPage] team usage fetch failed', e);
      }
    };
    void fetchUsage();
  }, [user]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setSelectedFile(file);
      setPreviewUrl(URL.createObjectURL(file));
    }
  };

  const handleOpenDialog = (team: Team | null) => {
    setEditingTeam(team);
    form.reset(team ? { name: team.name, categoryId: team.categoryId } : { name: '', categoryId: undefined });
    setPreviewUrl(team?.logoUrl || null);
    setSelectedFile(null);
    setIsDialogOpen(true);
  };

  const handleCreateCategory = async () => {
    if (!user || !clubUid) return;
    const name = newCategoryName.trim();
    if (!name) {
      toast.error("カテゴリ名を入力してください。");
      return;
    }
    if (name.length > 10) {
      toast.error("カテゴリ名は10文字以内にしてください。");
      return;
    }
    if (categories.length >= 5) {
      toast.error("カテゴリは最大5つまでです。");
      return;
    }
    if (categories.some((c) => c.name === name)) {
      toast.error("同じ名前のカテゴリが既にあります。");
      return;
    }

    try {
      const colRef = collection(db, `clubs/${clubUid}/team_categories`);
      await addDoc(colRef, { name });
      setNewCategoryName("");
      toast.success("カテゴリを追加しました。");
    } catch (error) {
      console.error("Error creating team category:", error);
      toast.error(error instanceof Error ? error.message : "カテゴリの追加に失敗しました。");
    }
  };

  const handleDeleteCategory = async (category: TeamCategory) => {
    if (!user || !clubUid) return;
    try {
      const batch = writeBatch(db);
      const teamsToUpdate = teams.filter((t) => t.categoryId === category.id);
      teamsToUpdate.forEach((t) => {
        const teamDocRef = doc(db, `clubs/${clubUid}/teams`, t.id);
        batch.update(teamDocRef, { categoryId: null } as any);
      });

      const catDocRef = doc(db, `clubs/${clubUid}/team_categories`, category.id);
      batch.delete(catDocRef);
      await batch.commit();

      if (categoryFilter === category.id) setCategoryFilter("all");
      toast.success("カテゴリを削除しました（紐づくチームは未分類に戻しました）。");
    } catch (error) {
      console.error("Error deleting team category:", error);
      toast.error("カテゴリの削除に失敗しました。");
    }
  };

  const uploadLogoToCloudinary = async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('upload_preset', process.env.NEXT_PUBLIC_CLOUDINARY_UPLOAD_PRESET!);
    const response = await fetch(`https://api.cloudinary.com/v1_1/${process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME}/image/upload`, {
      method: 'POST',
      body: formData,
    });
    if (!response.ok) throw new Error('画像のアップロードに失敗しました。');
    const data = await response.json();
    return data.secure_url as string;
  };

  const saveTeamLogoServerSide = async (teamId: string, logoUrl: string): Promise<{ currentCount?: number; limit?: number; plan?: string }> => {
    if (!auth.currentUser) throw new Error('認証が必要です');
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch('/api/club/teams/logo', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ teamId, logoUrl }),
    });
    const data = (await res.json().catch(() => ({ error: '保存に失敗しました' }))) as { error?: string; currentCount?: number; limit?: number; plan?: string };
    if (!res.ok) {
      if (res.status === 403 && data.limit !== undefined && data.currentCount !== undefined) {
        setPaywallDetail({ currentCount: data.currentCount, limit: data.limit });
        setPaywallOpen(true);
      }
      throw new Error(data.error || 'チーム画像の保存に失敗しました');
    }
    return data;
  };

  const handleFormSubmit = async (values: TeamFormValues) => {
    if (!user) return;
    if (!clubUid) return;
    setLoading(true);
    setPaywallOpen(false);
    setPaywallDetail(null);

    let logoUrl = editingTeam?.logoUrl || '';

    try {
      if (selectedFile) {
        logoUrl = await uploadLogoToCloudinary(selectedFile);
      } else if (previewUrl === null && editingTeam?.logoUrl) {
        // プレビューがクリアされた場合は削除
        logoUrl = '';
      }

      const categoryId = typeof values.categoryId === "string" && values.categoryId.trim() ? values.categoryId : undefined;
      const processedValues: any = {
        name: values.name,
        ownerUid: clubUid,
        ...(clubProfileId ? { clubProfileId } : {}),
        ...(categoryId ? { categoryId } : {}),
      };

      let targetTeamId: string;

      if (editingTeam) {
        targetTeamId = editingTeam.id;
        const teamDocRef = doc(db, `clubs/${clubUid}/teams`, editingTeam.id);
        if (!categoryId) {
          processedValues.categoryId = deleteField();
        }
        await updateDoc(teamDocRef, processedValues);

        // メインチーム名は club_profiles にも伝播する
        // （公開クラブページ・選手名鑑・ヘッダーは club_profiles.clubName を参照するため）
        try {
          const profileRef = doc(db, "club_profiles", clubUid);
          const profileSnap = await getDoc(profileRef);
          const profileData = profileSnap.exists() ? (profileSnap.data() as Record<string, any>) : {};
          if (profileData.mainTeamId === editingTeam.id) {
            const aliasId =
              typeof profileData.clubId === "string" && profileData.clubId.trim()
                ? profileData.clubId.trim()
                : typeof profileData.slug === "string" && profileData.slug.trim()
                  ? profileData.slug.trim()
                  : "";
            const patch = { clubName: values.name, updatedAt: serverTimestamp() };
            await setDoc(profileRef, patch as any, { merge: true });
            if (aliasId && aliasId !== clubUid) {
              await setDoc(doc(db, "club_profiles", aliasId), patch as any, { merge: true });
            }
          }
        } catch (syncError) {
          console.warn("[AdminTeamsPage] club_profiles name sync failed:", syncError);
        }

        toast.success("チームを更新しました。");
      } else {
        const teamsColRef = collection(db, `clubs/${clubUid}/teams`);
        const creatingFirstTeam = teams.length === 0;
        const created = await addDoc(teamsColRef, processedValues);
        targetTeamId = created.id;

        if (creatingFirstTeam) {
          try {
            const clubProfileByUidRef = doc(db, 'club_profiles', clubUid);
            const byUidSnap = await getDoc(clubProfileByUidRef);
            const hasMainTeamByUid = byUidSnap.exists() ? Boolean((byUidSnap.data() as any)?.mainTeamId) : false;

            const byOwnerQuery = query(collection(db, 'club_profiles'), where('ownerUid', '==', clubUid), limit(1));
            const ownerSnap = await getDocs(byOwnerQuery);
            const ownerDocRef = ownerSnap.empty ? null : ownerSnap.docs[0].ref;
            const hasMainTeamByOwner = ownerSnap.empty ? false : Boolean((ownerSnap.docs[0].data() as any)?.mainTeamId);

            if (!hasMainTeamByUid && !hasMainTeamByOwner) {
              const payload = { ownerUid: clubUid, mainTeamId: created.id };
              await setDoc(clubProfileByUidRef, payload, { merge: true });
              if (ownerDocRef && ownerDocRef.id !== clubUid) {
                await setDoc(ownerDocRef, payload, { merge: true });
              }
            }
          } catch (e) {
            console.warn('[AdminTeamsPage] failed to auto-set mainTeamId', e);
          }
        }

        toast.success("新しいチームを追加しました。");
      }

      const hasLogoChange = (editingTeam?.logoUrl || '') !== logoUrl;
      if (hasLogoChange) {
        const logoResult = await saveTeamLogoServerSide(targetTeamId, logoUrl);
        if (typeof logoResult.currentCount === 'number' && typeof logoResult.limit === 'number' && typeof logoResult.plan === 'string') {
          setTeamImageUsage({
            current: logoResult.currentCount,
            limit: logoResult.limit,
            plan: logoResult.plan,
          });
        }
      }

      setIsDialogOpen(false);
    } catch (error) {
      console.error("Error saving team: ", error);
      toast.error(error instanceof Error ? error.message : "保存に失敗しました。");
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async () => {
    if (!user || !deletingTeam || !clubUid) return;
    setLoading(true);
    try {
      const teamId = deletingTeam.id;
      const teamName = deletingTeam.name;
      const refs: string[] = [];

      // 1) 大会の参加チームとして登録されているか
      const compSnap = await getDocs(
        query(collection(db, `clubs/${clubUid}/competitions`), where("teams", "array-contains", teamId))
      );
      compSnap.forEach((d) => refs.push(`大会「${d.data().name || d.id}」`));

      // 2) 大会に登録されていなければ、試合データへの参照も確認する
      if (refs.length === 0) {
        // clubs/{clubUid}/matches（日程管理が保存するコレクション）
        const [homeMatchSnap, awayMatchSnap] = await Promise.all([
          getDocs(query(collection(db, `clubs/${clubUid}/matches`), where("homeTeamId", "==", teamId))),
          getDocs(query(collection(db, `clubs/${clubUid}/matches`), where("awayTeamId", "==", teamId))),
        ]);
        homeMatchSnap.forEach((d) => refs.push(`試合(${d.data().homeTeamName || d.data().homeTeam || teamName} vs ${d.data().awayTeamName || d.data().awayTeam || "?"})`));
        awayMatchSnap.forEach((d) => refs.push(`試合(${d.data().homeTeamName || d.data().homeTeam || "?"} vs ${d.data().awayTeamName || d.data().awayTeam || teamName})`));

        // 旧データで homeTeamId が未設定の場合は homeTeam 名でも検索
        if (teamName) {
          const [homeMatchByName, awayMatchByName] = await Promise.all([
            getDocs(query(collection(db, `clubs/${clubUid}/matches`), where("homeTeam", "==", teamName))),
            getDocs(query(collection(db, `clubs/${clubUid}/matches`), where("awayTeam", "==", teamName))),
          ]);
          homeMatchByName.forEach((d) => refs.push(`試合(${d.data().homeTeam || teamName} vs ${d.data().awayTeam || "?"})`));
          awayMatchByName.forEach((d) => refs.push(`試合(${d.data().homeTeam || "?"} vs ${d.data().awayTeam || teamName})`));
        }

        // clubs/{clubUid}/friendly_matches
        const [homeFriendly, awayFriendly] = await Promise.all([
          getDocs(query(collection(db, `clubs/${clubUid}/friendly_matches`), where("homeTeam", "==", teamId))),
          getDocs(query(collection(db, `clubs/${clubUid}/friendly_matches`), where("awayTeam", "==", teamId))),
        ]);
        homeFriendly.forEach((d) => refs.push(`親善試合(${d.data().homeTeamName || d.data().homeTeam || teamName})`));
        awayFriendly.forEach((d) => refs.push(`親善試合(${d.data().awayTeamName || d.data().awayTeam || teamName})`));

        // 大会ラウンド内の試合
        const compsSnap = await getDocs(collection(db, `clubs/${clubUid}/competitions`));
        for (const compDoc of compsSnap.docs) {
          const roundsSnap = await getDocs(collection(db, `clubs/${clubUid}/competitions/${compDoc.id}/rounds`));
          for (const roundDoc of roundsSnap.docs) {
            const [home, away] = await Promise.all([
              getDocs(query(collection(db, `clubs/${clubUid}/competitions/${compDoc.id}/rounds/${roundDoc.id}/matches`), where("homeTeam", "==", teamId))),
              getDocs(query(collection(db, `clubs/${clubUid}/competitions/${compDoc.id}/rounds/${roundDoc.id}/matches`), where("awayTeam", "==", teamId))),
            ]);
            home.forEach((d) => refs.push(`大会「${compDoc.data().name || compDoc.id}」${roundDoc.data().name || ""} - ${d.data().homeTeamName || d.data().homeTeam || teamName}`));
            away.forEach((d) => refs.push(`大会「${compDoc.data().name || compDoc.id}」${roundDoc.data().name || ""} - ${d.data().awayTeamName || d.data().awayTeam || teamName}`));
          }
        }
      }

      if (refs.length > 0) {
        const msg = `チーム「${teamName}」は以下のデータに紐づいているため削除できません。\n\n${refs.slice(0, 10).join("\n")}${refs.length > 10 ? "\n..." : ""}`;
        toast.error(msg, { duration: 8000 });
        setDeletingTeam(null);
        return;
      }

      await deleteDoc(doc(db, `clubs/${clubUid}/teams`, teamId));
      toast.success("チームを削除しました。");
      setDeletingTeam(null);
    } catch (error) {
      console.error("Error deleting team: ", error);
      toast.error("削除に失敗しました。");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="container mx-auto py-8 sm:py-10">
      <div className="mb-6 sm:mb-8 space-y-3 sm:space-y-0 sm:flex sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">チーム管理</h1>
          <p className="mt-1 text-xs sm:text-sm text-muted-foreground">
            先にカテゴリを作成して、チームを分類できます。
          </p>
        </div>
        <div className="flex flex-row gap-2 w-full sm:w-auto">
          <Button
            type="button"
            variant="outline"
            onClick={() => setIsCategoryDialogOpen(true)}
            className="flex-1 sm:w-auto bg-white text-gray-900 border border-border hover:bg-gray-100"
          >
            カテゴリ作成/管理
          </Button>
          <Button
            onClick={() => handleOpenDialog(null)}
            className="flex-1 sm:w-auto bg-orange-500 text-white hover:bg-orange-600 disabled:opacity-50 disabled:hover:bg-orange-500"
          >
            新規チームを追加
          </Button>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 mb-4">
        <div className="text-xs sm:text-sm text-muted-foreground">表示カテゴリ</div>
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="w-full sm:w-[240px] bg-white text-gray-900 border border-border">
            <span className="text-sm text-gray-900">表示カテゴリ: {getCategoryFilterLabel()}</span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">すべて</SelectItem>
            <SelectItem value="uncategorized">未分類</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
        {paginatedTeams.map(team => (
          <button
            type="button"
            key={team.id}
            onClick={() => handleOpenDialog(team)}
            className="bg-card border rounded-lg p-2 sm:p-3 lg:p-4 text-center transition-colors hover:bg-muted/50 focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            <div className="w-16 h-16 sm:w-20 sm:h-20 mb-3 sm:mb-4 flex items-center justify-center mx-auto">
              {team.logoUrl ? (
                <Image
                  src={team.logoUrl}
                  alt={team.name}
                  width={80}
                  height={80}
                  className="rounded-full object-contain"
                />
              ) : (
                <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-gradient-to-br from-slate-100 to-slate-300 text-slate-800 flex items-center justify-center font-bold text-xl sm:text-2xl">
                  {getTeamInitial(team.name)}
                </div>
              )}
            </div>
            <span className="font-medium text-sm break-all">{team.name}</span>
          </button>
        ))}
      </div>

      {totalPages > 1 && (
        <div className="flex justify-center items-center gap-2 mt-6">
          <Button
            variant="outline"
            size="sm"
            className="border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 hover:text-blue-800"
            onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            disabled={currentPage === 1}
          >
            前へ
          </Button>
          <span className="text-sm text-muted-foreground">
            {currentPage} / {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            className="border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 hover:text-blue-800"
            onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            disabled={currentPage === totalPages}
          >
            次へ
          </Button>
        </div>
      )}

      <Dialog open={isCategoryDialogOpen} onOpenChange={setIsCategoryDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>カテゴリ管理</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="text-sm text-muted-foreground">カテゴリ（最大5つ / 10文字以内）</div>
              <div className="flex gap-2">
                <Input
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  placeholder="例: プレミア"
                  maxLength={10}
                />
                <Button type="button" onClick={handleCreateCategory} disabled={categories.length >= 5}>
                  追加
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              {categories.length === 0 ? (
                <div className="text-sm text-muted-foreground">カテゴリがありません。</div>
              ) : (
                <div className="space-y-2">
                  {categories.map((c) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 border rounded-md px-3 py-2">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{c.name}</div>
                        <div className="text-xs text-muted-foreground">
                          紐づくチーム: {teams.filter((t) => t.categoryId === c.id).length}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        className="border-red-500 text-red-600 hover:bg-red-50"
                        onClick={() => handleDeleteCategory(c)}
                      >
                        削除
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingTeam ? 'チームを編集' : '新規チームを追加'}</DialogTitle>
          </DialogHeader>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(handleFormSubmit)} className="space-y-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>チーム名</FormLabel>
                    <FormControl><Input placeholder="例: マンチェスター・ユナイテッド" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="categoryId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>カテゴリ</FormLabel>
                    <Select
                      value={field.value || "__none__"}
                      onValueChange={(v) => field.onChange(v === "__none__" ? undefined : v)}
                    >
                      <FormControl>
                        <SelectTrigger className="w-full bg-white text-gray-900">
                          <SelectValue placeholder="未分類" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="__none__">未分類</SelectItem>
                        {categories.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormItem>
                <FormLabel>チームロゴ</FormLabel>
                <FormControl>
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-center gap-4">
                      <label className="border-2 border-dashed rounded-md w-20 h-20 flex flex-col items-center justify-center text-muted-foreground transition-colors cursor-pointer hover:bg-muted/50">
                        {previewUrl ? (
                          <Image src={previewUrl} alt="Preview" width={80} height={80} className="object-contain" />
                        ) : (
                          <>
                            <ImagePlus className="h-8 w-8" />
                            <span className="text-xs mt-1">画像を選択</span>
                          </>
                        )}
                        <Input type="file" className="hidden" accept="image/*" onChange={handleFileChange} />
                      </label>
                    </div>
                    <PlanLimitBadge
                      plan={teamImageUsage?.plan ?? 'free'}
                      current={teamImageUsage?.current ?? 0}
                      limit={teamImageUsage?.limit ?? 20}
                      label="チーム画像"
                      unit="チーム"
                    />
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
              <div className="flex flex-col gap-2">
                {editingTeam ? (
                  <div className="flex gap-2">
                    <Button
                      type="submit"
                      disabled={loading}
                      variant="outline"
                      className="flex-1 border-gray-400 text-gray-900 hover:bg-gray-50"
                    >
                      {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      保存する
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="flex-1 border-red-500 text-red-600 hover:bg-red-50"
                      onClick={() => {
                        setIsDialogOpen(false);
                        setDeletingTeam(editingTeam);
                      }}
                    >
                      削除
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="submit"
                    disabled={loading}
                    variant="outline"
                    className="w-full border-gray-400 text-gray-900 hover:bg-gray-50"
                  >
                    {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    保存する
                  </Button>
                )}

                {editingTeam && (
                  <Link
                    href={`/admin/teams/${editingTeam.id}?season=${encodeURIComponent(getLatestSeason())}`}
                    className="block w-full"
                  >
                    <Button type="button" variant="outline" className="w-full">
                      選手管理へ
                    </Button>
                  </Link>
                )}
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {paywallOpen && paywallDetail && (
        <Dialog open={paywallOpen} onOpenChange={setPaywallOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>上限に達しました</DialogTitle>
            </DialogHeader>
            <ProPaywall
              uid={clubUid || ''}
              limitType="team_image"
              label="チーム画像"
              current={paywallDetail.currentCount}
              limit={paywallDetail.limit}
              sourcePage="admin/teams"
              onClose={() => setPaywallOpen(false)}
            />
          </DialogContent>
        </Dialog>
      )}

      <AlertDialog open={!!deletingTeam} onOpenChange={() => setDeletingTeam(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>本当に削除しますか？</AlertDialogTitle>
            <AlertDialogDescription>
              チーム「{deletingTeam?.name}」を削除します。\n大会・試合・親善試合に紐づいている場合は削除できません（過去の記録を保護するため）。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete}>削除</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
