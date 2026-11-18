"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useCareer } from "@/contexts/CareerContext";
import { useClub } from "@/contexts/ClubContext";
import { auth, db } from "@/lib/firebase";
import { toDashSeason, toSlashSeason } from "@/lib/season";
import {
  ALL_COMPETITIONS_ID,
  aggregateEventStatsForMatches,
  buildManualStatsMap,
  computeFinalAllCompetitionStats,
  emptySeasonStatValues,
  type ManualStatRecord,
  type ResolvedSeasonStats,
  resolvePlayerCompetitionStats,
  type SeasonStatValues,
} from "@/lib/player-season-stats";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import { BarChart, Loader2, Save, Search, User } from "lucide-react";

interface TeamDoc {
  id: string;
  name: string;
  isMain?: boolean;
}

function resolveDefaultOwnTeamId(teams: TeamDoc[], clubUid: string, mainTeamId: string | null): string | null {
  if (mainTeamId && teams.some((t) => t.id === mainTeamId)) return mainTeamId;
  const isMainTeam = teams.find((t) => t.isMain);
  if (isMainTeam) return isMainTeam.id;
  const legacyTeam = teams.find((t) => t.id === clubUid);
  if (legacyTeam) return legacyTeam.id;
  if (teams.length === 1) return teams[0].id;
  return null;
}

interface Player {
  id: string;
  name: string;
  number: number;
  position: string;
  photoUrl?: string;
  seasons?: string[];
}

interface CompetitionOption {
  id: string;
  name: string;
  season?: string;
}

interface MatchDoc {
  id: string;
  competitionId: string;
  competitionName?: string;
  competitionSeason?: string;
  roundId: string;
  roundName?: string;
  matchDate?: string;
  matchDuration?: number;
  playerStats?: any[];
  events?: any[];
}

type ManualInputMap = Record<
  string,
  Partial<Record<keyof SeasonStatValues, string>>
>;

interface StatColumn {
  key: keyof SeasonStatValues;
  label: string;
  width: string;
  rating?: boolean;
  max?: number;
}

const STAT_COLUMNS: StatColumn[] = [
  { key: "appearances", label: "試合数", width: "w-20" },
  { key: "goals", label: "得点", width: "w-20" },
  { key: "assists", label: "アシスト", width: "w-20" },
  { key: "yellowCards", label: "黄", width: "w-16" },
  { key: "redCards", label: "赤", width: "w-16" },
  { key: "avgRating", label: "評価点", width: "w-20", rating: true, max: 10 },
];

function normalizePosition(pos: unknown): string {
  const raw = typeof pos === "string" ? pos.trim() : "";
  if (!raw) return "OTHER";
  const up = raw.toUpperCase();
  if (up === "GK" || up.includes("ゴール") || up.includes("キーパー")) return "GK";
  if (up === "DF" || up.includes("ディフェンス") || up.includes("バック")) return "DF";
  if (up === "MF" || up.includes("ミッドフィ")) return "MF";
  if (up === "FW" || up.includes("フォワード") || up.includes("ストライカー")) return "FW";
  return "OTHER";
}

function seasonEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  return (
    a === b || toSlashSeason(a) === toSlashSeason(b) || toDashSeason(a) === toDashSeason(b)
  );
}

function parseInputValue(raw: string | undefined, allowDecimal = false, max?: number): number | null {
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const v = allowDecimal ? Math.max(0, n) : Math.max(0, Math.floor(n));
  if (typeof max === "number" && v > max) return max;
  return v;
}

export default function PlayerStatsPage() {
  const { user } = useAuth();
  const { activeCareer } = useCareer();
  const { clubInfo, mainTeamId } = useClub();

  const clubUid = activeCareer?.clubUid || user?.clubUid || user?.uid || null;
  const careerId = activeCareer?.id || user?.uid || "default";

  const [loading, setLoading] = useState(true);
  const [players, setPlayers] = useState<Player[]>([]);
  const [seasons, setSeasons] = useState<string[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<string>("");
  const [competitions, setCompetitions] = useState<CompetitionOption[]>([]);
  const [selectedCompetitionId, setSelectedCompetitionId] = useState<string>(ALL_COMPETITIONS_ID);
  const [teams, setTeams] = useState<{ id: string; name: string }[]>([]);
  const [teamId, setTeamId] = useState<string | null>(null);

  const [eventStats, setEventStats] = useState<Record<string, SeasonStatValues>>({});
  const [manualRecords, setManualRecords] = useState<ManualStatRecord[]>([]);
  const [manualInput, setManualInput] = useState<ManualInputMap>({});
  const [dirtyPlayerIds, setDirtyPlayerIds] = useState<Set<string>>(new Set());

  const [searchQuery, setSearchQuery] = useState("");
  const [positionFilter, setPositionFilter] = useState<string>("ALL");

  const [saving, setSaving] = useState(false);

  // Load teams and select initial team
  useEffect(() => {
    if (!clubUid) return;
    let cancelled = false;
    const resolveTeams = async () => {
      try {
        const [teamsSnap, profileSnap] = await Promise.all([
          getDocs(collection(db, `clubs/${clubUid}/teams`)),
          getDoc(doc(db, "club_profiles", clubUid)),
        ]);
        if (cancelled) return;
        const list = teamsSnap.docs
          .map((d) => ({
            id: d.id,
            name: (d.data() as any)?.name || d.id,
            isMain: Boolean((d.data() as any)?.isMain),
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
        setTeams(list);

        const profileMainTeamId =
          profileSnap.exists() && typeof (profileSnap.data() as any)?.mainTeamId === "string"
            ? (profileSnap.data() as any).mainTeamId.trim()
            : mainTeamId;
        const defaultTeamId = resolveDefaultOwnTeamId(list, clubUid, profileMainTeamId);
        setTeamId((prev) => {
          if (prev && list.some((t) => t.id === prev)) return prev;
          return defaultTeamId || list[0]?.id || null;
        });
      } catch (e) {
        console.error("[PlayerStatsPage] team resolve failed", e);
      }
    };
    void resolveTeams();
    return () => {
      cancelled = true;
    };
  }, [clubUid, mainTeamId]);

  // Load seasons
  useEffect(() => {
    if (!clubUid) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const seasonsCol = collection(db, `clubs/${clubUid}/seasons`);
    const unsubscribe = onSnapshot(
      seasonsCol,
      (snap) => {
        const list = snap.docs
          .map((d) => d.id)
          .sort((a, b) => toSlashSeason(b).localeCompare(toSlashSeason(a)));
        setSeasons(list);
        if (list.length > 0 && !selectedSeason) {
          setSelectedSeason(list[0]);
        }
        setLoading(false);
      },
      (err) => {
        console.error("[PlayerStatsPage] seasons load failed", err);
        toast.error("シーズン一覧の取得に失敗しました。");
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, [clubUid]);

  // Load players
  useEffect(() => {
    if (!clubUid || !teamId) {
      setPlayers([]);
      return;
    }
    const playersCol = collection(db, `clubs/${clubUid}/teams/${teamId}/players`);
    const unsubscribe = onSnapshot(
      playersCol,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data() as any;
            return {
              id: d.id,
              name: typeof data?.name === "string" ? data.name : "",
              number: typeof data?.number === "number" ? data.number : 0,
              position: typeof data?.position === "string" ? data.position : "",
              photoUrl: typeof data?.photoUrl === "string" ? data.photoUrl : undefined,
              seasons: Array.isArray(data?.seasons) ? (data.seasons as string[]) : undefined,
            } as Player;
          })
          .sort((a, b) => (a.number ?? 0) - (b.number ?? 0) || a.name.localeCompare(b.name));
        setPlayers(list);
      },
      (err) => {
        console.error("[PlayerStatsPage] players load failed", err);
        toast.error("選手一覧の取得に失敗しました。");
      }
    );
    return () => unsubscribe();
  }, [clubUid, teamId]);

  // Load competitions
  useEffect(() => {
    if (!clubUid) return;
    const compsCol = collection(db, `clubs/${clubUid}/competitions`);
    const unsubscribe = onSnapshot(
      compsCol,
      (snap) => {
        const list = snap.docs
          .map((d) => {
            const data = d.data() as any;
            return {
              id: d.id,
              name: typeof data?.name === "string" && data.name.trim() ? data.name : d.id,
              season: typeof data?.season === "string" ? data.season : undefined,
            } as CompetitionOption;
          })
          .sort((a, b) => a.name.localeCompare(b.name));
        setCompetitions(list);
      },
      (err) => {
        console.error("[PlayerStatsPage] competitions load failed", err);
      }
    );
    return () => unsubscribe();
  }, [clubUid]);

  // Load matches and manual stats when season/competition changes
  useEffect(() => {
    if (!clubUid || !selectedSeason) return;

    const dashSeason = toDashSeason(selectedSeason);

    const loadMatches = async () => {
      const compsForSeason =
        selectedCompetitionId === ALL_COMPETITIONS_ID
          ? competitions.filter((c) => seasonEquals(c.season || "", selectedSeason))
          : competitions.filter((c) => c.id === selectedCompetitionId);

      const matchDocs: MatchDoc[] = [];
      for (const comp of compsForSeason) {
        const roundsSnap = await getDocs(
          collection(db, `clubs/${clubUid}/competitions/${comp.id}/rounds`)
        );
        for (const roundDoc of roundsSnap.docs) {
          const matchesSnap = await getDocs(
            collection(
              db,
              `clubs/${clubUid}/competitions/${comp.id}/rounds/${roundDoc.id}/matches`
            )
          );
          for (const m of matchesSnap.docs) {
            const data = m.data() as any;
            matchDocs.push({
              id: m.id,
              competitionId: comp.id,
              competitionName: comp.name,
              competitionSeason: comp.season,
              roundId: roundDoc.id,
              roundName: data?.roundName || roundDoc.id,
              matchDate: data?.matchDate,
              matchDuration: data?.matchDuration,
              playerStats: Array.isArray(data?.playerStats) ? data.playerStats : [],
              events: Array.isArray(data?.events) ? data.events : [],
            });
          }
        }
      }

      const allowedIds = new Set(players.map((p) => p.id));
      const aggregated = aggregateEventStatsForMatches(matchDocs as any, allowedIds);
      setEventStats(aggregated);
    };

    const loadManual = async () => {
      const statsCol = collection(
        db,
        `clubs/${clubUid}/careers/${careerId}/playerSeasonStats`
      );
      const q = query(statsCol, where("season", "==", dashSeason));
      const snap = await getDocs(q);
      const records: ManualStatRecord[] = snap.docs.map((d) => {
        const data = d.data() as any;
        return {
          clubUid: data.clubUid ?? clubUid,
          careerId: data.careerId ?? careerId,
          season: data.season ?? dashSeason,
          competitionId: data.competitionId ?? "",
          playerId: data.playerId ?? "",
          appearances: data.appearances,
          goals: data.goals,
          assists: data.assists,
          yellowCards: data.yellowCards,
          redCards: data.redCards,
          avgRating: data.avgRating,
          updatedAt: data.updatedAt,
        };
      });
      setManualRecords(records);

      // 選択中大会の手入力を input state に反映
      const inputMap: ManualInputMap = {};
      for (const r of records) {
        if (r.competitionId === selectedCompetitionId) {
          inputMap[r.playerId] = {
            appearances: typeof r.appearances === "number" ? String(r.appearances) : undefined,
            goals: typeof r.goals === "number" ? String(r.goals) : undefined,
            assists: typeof r.assists === "number" ? String(r.assists) : undefined,
            yellowCards: typeof r.yellowCards === "number" ? String(r.yellowCards) : undefined,
            redCards: typeof r.redCards === "number" ? String(r.redCards) : undefined,
            avgRating: typeof r.avgRating === "number" ? String(r.avgRating) : undefined,
          };
        }
      }
      setManualInput(inputMap);
      setDirtyPlayerIds(new Set());
    };

    void loadMatches();
    void loadManual();
  }, [clubUid, careerId, selectedSeason, selectedCompetitionId, competitions, players]);

  const manualStatsMap = useMemo(() => buildManualStatsMap(manualRecords), [manualRecords]);

  const filteredPlayers = useMemo(() => {
    return players.filter((p) => {
      const matchesSearch = !searchQuery || p.name.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesPos =
        positionFilter === "ALL" || normalizePosition(p.position) === positionFilter;
      const matchesSeason =
        !selectedSeason ||
        !p.seasons ||
        p.seasons.length === 0 ||
        p.seasons.some((s) => seasonEquals(s, selectedSeason));
      return matchesSearch && matchesPos && matchesSeason;
    });
  }, [players, searchQuery, positionFilter, selectedSeason]);

  const competitionOptionsForSeason = useMemo(() => {
    const list = competitions.filter((c) => seasonEquals(c.season || "", selectedSeason));
    return [{ id: ALL_COMPETITIONS_ID, name: "全大会" }, ...list];
  }, [competitions, selectedSeason]);

  const manualMapForSelectedComp = useMemo(() => {
    const dashSeason = toDashSeason(selectedSeason);
    const seasonMap = manualStatsMap.get(dashSeason);
    if (!seasonMap) return new Map<string, SeasonStatValues>();
    return seasonMap.get(selectedCompetitionId) ?? new Map<string, SeasonStatValues>();
  }, [manualStatsMap, selectedSeason, selectedCompetitionId]);

  const allCompetitionManualMap = useMemo(() => {
    const dashSeason = toDashSeason(selectedSeason);
    const seasonMap = manualStatsMap.get(dashSeason);
    if (!seasonMap) return new Map<string, SeasonStatValues>();
    return seasonMap.get(ALL_COMPETITIONS_ID) ?? new Map<string, SeasonStatValues>();
  }, [manualStatsMap, selectedSeason]);

  const perCompetitionResolved = useMemo(() => {
    const result: Record<string, Record<string, ResolvedSeasonStats>> = {};
    const dashSeason = toDashSeason(selectedSeason);
    const seasonMap = manualStatsMap.get(dashSeason);
    const compIds =
      selectedCompetitionId === ALL_COMPETITIONS_ID
        ? competitionOptionsForSeason.filter((c) => c.id !== ALL_COMPETITIONS_ID).map((c) => c.id)
        : [selectedCompetitionId];

    for (const compId of compIds) {
      const manualByPlayer = seasonMap?.get(compId) ?? new Map<string, SeasonStatValues>();
      result[compId] = {};
      for (const p of players) {
        const event = eventStats[p.id] ?? emptySeasonStatValues();
        const manual = manualByPlayer.get(p.id);
        result[compId][p.id] = resolvePlayerCompetitionStats(event, manual);
      }
    }
    return result;
  }, [manualStatsMap, selectedSeason, selectedCompetitionId, competitionOptionsForSeason, players, eventStats]);

  const resolvedStatsByPlayer = useMemo(() => {
    const map = new Map<string, ResolvedSeasonStats>();
    const perComp = perCompetitionResolved;

    for (const p of players) {
      if (selectedCompetitionId !== ALL_COMPETITIONS_ID) {
        const resolved = perComp[selectedCompetitionId]?.[p.id];
        if (resolved) map.set(p.id, resolved);
        continue;
      }

      const perCompForPlayer: Record<string, ResolvedSeasonStats> = {};
      for (const compId of Object.keys(perComp)) {
        const resolved = perComp[compId]?.[p.id];
        if (resolved) perCompForPlayer[compId] = resolved;
      }

      const allManual = allCompetitionManualMap.get(p.id);
      const allResolved = computeFinalAllCompetitionStats(
        perCompForPlayer,
        allManual
      );
      map.set(p.id, allResolved);
    }
    return map;
  }, [players, selectedCompetitionId, perCompetitionResolved, allCompetitionManualMap]);

  const handleInputChange = (
    playerId: string,
    key: keyof SeasonStatValues,
    value: string
  ) => {
    setManualInput((prev) => {
      const next = { ...prev, [playerId]: { ...prev[playerId], [key]: value } };
      return next;
    });
    setDirtyPlayerIds((prev) => {
      const next = new Set(prev);
      next.add(playerId);
      return next;
    });
  };

  const handleSave = async () => {
    if (!clubUid || !careerId || !selectedSeason) return;
    setSaving(true);
    try {
      const batch = writeBatch(db);
      const dashSeason = toDashSeason(selectedSeason);
      const safeCompId = selectedCompetitionId;
      let count = 0;

      for (const playerId of dirtyPlayerIds) {
        const inputs = manualInput[playerId] || {};
        const docId = `${dashSeason}_${safeCompId}_${playerId}`;
        const ref = doc(
          db,
          `clubs/${clubUid}/careers/${careerId}/playerSeasonStats/${docId}`
        );

        const data: Record<string, any> = {
          clubUid,
          careerId,
          season: dashSeason,
          competitionId: safeCompId,
          playerId,
          updatedAt: serverTimestamp(),
        };

        for (const { key, rating, max } of STAT_COLUMNS) {
          const raw = inputs[key];
          const parsed = parseInputValue(raw, rating, max);
          if (parsed === null) {
            data[key] = deleteField();
          } else {
            data[key] = parsed;
          }
        }

        batch.set(ref, data, { merge: true });
        count++;
      }

      if (count > 0) {
        await batch.commit();
        toast.success(`${count} 件の選手成績を保存しました。`);
        setDirtyPlayerIds(new Set());
      } else {
        toast.info("保存する変更がありません。");
      }
    } catch (err) {
      console.error("[PlayerStatsPage] save failed", err);
      toast.error("保存に失敗しました。");
    } finally {
      setSaving(false);
    }
  };

  const selectedSeasonLabel = toSlashSeason(selectedSeason || "") || selectedSeason;

  if (!clubUid) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-950 text-white">
        <p>クラブ情報を読み込めません。ログイン状態を確認してください。</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="container mx-auto px-4 py-6">
        <div className="mb-6">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BarChart className="h-6 w-6" />
            選手成績
          </h1>
          <p className="text-sm text-white/60 mt-1">
            シーズンごとの選手成績をまとめて記録・管理できます。
          </p>
        </div>

        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="text-xs text-white/60 mb-1 block">チーム</label>
            <Select value={teamId ?? ""} onValueChange={(v) => setTeamId(v || null)} disabled={teams.length === 0}>
              <SelectTrigger className="bg-white/10 text-white border-white/15 w-full">
                <SelectValue placeholder="チームを選択" />
              </SelectTrigger>
              <SelectContent>
                {teams.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1">
            <label className="text-xs text-white/60 mb-1 block">シーズン</label>
            <Select value={selectedSeason} onValueChange={setSelectedSeason} disabled={loading}>
              <SelectTrigger className="bg-white/10 text-white border-white/15 w-full">
                <SelectValue placeholder="シーズンを選択" />
              </SelectTrigger>
              <SelectContent>
                {seasons.map((s) => (
                  <SelectItem key={s} value={s}>
                    {toSlashSeason(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1">
            <label className="text-xs text-white/60 mb-1 block">大会</label>
            <Select
              value={selectedCompetitionId}
              onValueChange={setSelectedCompetitionId}
              disabled={loading}
            >
              <SelectTrigger className="bg-white/10 text-white border-white/15 w-full">
                <SelectValue placeholder="大会を選択" />
              </SelectTrigger>
              <SelectContent>
                {competitionOptionsForSeason.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="mb-4 flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-white/40" />
            <Input
              placeholder="選手名で検索"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-white/10 border-white/15 pl-8 text-white placeholder:text-white/40"
            />
          </div>
          <Select value={positionFilter} onValueChange={setPositionFilter}>
            <SelectTrigger className="w-32 bg-white/10 text-white border-white/15">
              <SelectValue placeholder="ポジション" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">すべて</SelectItem>
              <SelectItem value="GK">GK</SelectItem>
              <SelectItem value="DF">DF</SelectItem>
              <SelectItem value="MF">MF</SelectItem>
              <SelectItem value="FW">FW</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="mb-2 text-xs text-white/50 flex items-center gap-3">
          <span>表示：{selectedSeasonLabel || "-"}</span>
          <span>
            大会：
            {competitionOptionsForSeason.find((c) => c.id === selectedCompetitionId)?.name || "-"}
          </span>
          <span className="text-white/30">※空欄は試合管理からの自動集計値を使用します</span>
        </div>

        <div className="overflow-x-auto rounded-lg border border-white/10 bg-slate-900/50">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-slate-900 sticky top-0">
              <tr className="text-left text-white/70">
                <th className="sticky left-0 z-20 bg-slate-900 px-3 py-2 w-48">選手</th>
                <th className="px-2 py-2 text-center w-14">背番号</th>
                <th className="px-2 py-2 text-center w-16">ポジション</th>
                {STAT_COLUMNS.map((col) => (
                  <th key={col.key} className={`px-2 py-2 text-center ${col.width}`}>
                    {col.label}
                  </th>
                ))}
                <th className="px-3 py-2 text-left">状態</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filteredPlayers.map((player) => {
                const resolved = resolvedStatsByPlayer.get(player.id);
                const inputs = manualInput[player.id] || {};
                return (
                  <tr key={player.id} className="hover:bg-white/[0.03]">
                    <td className="sticky left-0 z-10 bg-slate-900/90 px-3 py-2 w-48">
                      <div className="flex items-center gap-2">
                        {player.photoUrl ? (
                          <img
                            src={player.photoUrl}
                            alt={player.name}
                            className="h-8 w-8 rounded-full object-cover flex-shrink-0"
                          />
                        ) : (
                          <div className="h-8 w-8 rounded-full bg-white/10 flex items-center justify-center flex-shrink-0">
                            <User className="h-4 w-4 text-white/50" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate font-medium">{player.name}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-center tabular-nums">{player.number || "-"}</td>
                    <td className="px-2 py-2 text-center">{normalizePosition(player.position)}</td>
                    {STAT_COLUMNS.map((col) => {
                      const stat = resolved?.[col.key];
                      const rawValue = inputs[col.key];
                      const hasManual = rawValue !== undefined;
                      const parsedValue = parseInputValue(rawValue, col.rating, col.max);
                      const isWarning =
                        !col.rating &&
                        hasManual &&
                        parsedValue !== null &&
                        parsedValue < (stat?.eventValue ?? 0);
                      const isRating = col.key === "avgRating";
                      const placeholder = isRating
                        ? "—"
                        : String(stat?.eventValue ?? 0);
                      return (
                        <td key={col.key} className="px-2 py-2 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <Input
                              type="number"
                              min={0}
                              max={col.max}
                              step={col.rating ? "0.01" : "1"}
                              value={rawValue ?? ""}
                              onChange={(e) =>
                                handleInputChange(player.id, col.key, e.target.value)
                              }
                              placeholder={placeholder}
                              className={`w-full min-w-[3.5rem] bg-white/10 border-white/15 text-center text-white placeholder:text-white/30 ${
                                isWarning ? "border-orange-400" : ""
                              }`}
                            />
                            {stat?.source === "manual" && (
                              <span className="text-[10px] text-emerald-400">手入力</span>
                            )}
                            {isWarning && (
                              <span className="text-[10px] text-orange-400">
                                自動:{stat?.eventValue}
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}
                    <td className="px-3 py-2 text-left">
                      {resolved && (
                        <div className="flex flex-wrap gap-1">
                          {resolved.goals.warning === "manualLessThanEvent" && (
                            <Badge variant="outline" className="text-[10px] border-orange-400 text-orange-400">
                              得点不一致
                            </Badge>
                          )}
                          {resolved.assists.warning === "manualLessThanEvent" && (
                            <Badge variant="outline" className="text-[10px] border-orange-400 text-orange-400">
                              A不一致
                            </Badge>
                          )}
                          {STAT_COLUMNS.every(
                            (col) =>
                              (resolved[col.key].manualValue === null || resolved[col.key].manualValue === undefined)
                          ) && (
                            <span className="text-[10px] text-white/40">自動集計</span>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {filteredPlayers.length === 0 && (
            <div className="py-10 text-center text-white/50 text-sm">
              該当する選手が見つかりません。
            </div>
          )}
        </div>

        <div className="fixed bottom-0 left-0 right-0 p-4 bg-slate-950/90 border-t border-white/10 z-30">
          <div className="container mx-auto flex items-center justify-between">
            <div className="text-sm text-white/60">
              {dirtyPlayerIds.size > 0 ? `${dirtyPlayerIds.size} 人の変更を保存できます` : "変更なし"}
            </div>
            <Button
              onClick={handleSave}
              disabled={saving || dirtyPlayerIds.size === 0}
              className="bg-emerald-500 hover:bg-emerald-600 text-white"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              <span className="ml-2">変更を保存</span>
            </Button>
          </div>
          <div className="h-safe-area-inset-bottom" />
        </div>

        <div className="h-24" />
      </div>
    </div>
  );
}
