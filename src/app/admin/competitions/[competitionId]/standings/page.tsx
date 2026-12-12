'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useCareer } from '@/contexts/CareerContext';
import { db } from '@/lib/firebase';
import { collection, doc, getDoc, getDocs, writeBatch } from 'firebase/firestore';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

interface Standing {
  id: string;
  rank: number;
  teamName: string;
  logoUrl?: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  points: number;
}

function isLeagueRoundName(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const s = name.trim();
  if (!s) return false;
  return /^第\s*\d+\s*節$/.test(s);
}

function computeAndRankStandings(input: Standing[]): Standing[] {
  const computed = input.map((s) => {
    const wins = typeof s.wins === 'number' ? s.wins : 0;
    const draws = typeof s.draws === 'number' ? s.draws : 0;
    const losses = typeof s.losses === 'number' ? s.losses : 0;
    const goalsFor = typeof s.goalsFor === 'number' ? s.goalsFor : 0;
    const goalsAgainst = typeof s.goalsAgainst === 'number' ? s.goalsAgainst : 0;
    return {
      ...s,
      played: wins + draws + losses,
      points: wins * 3 + draws,
      goalDifference: goalsFor - goalsAgainst,
    };
  });

  computed.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.goalDifference !== a.goalDifference) return b.goalDifference - a.goalDifference;
    if (b.goalsFor !== a.goalsFor) return b.goalsFor - a.goalsFor;
    return a.teamName.localeCompare(b.teamName);
  });

  return computed.map((s, idx) => ({ ...s, rank: idx + 1 }));
}

export default function StandingsPage() {
  const params = useParams();
  const competitionId = params.competitionId as string;
  const { user } = useAuth();
  const { activeCareer } = useCareer();
  const [standings, setStandings] = useState<Standing[]>([]);
  const [loading, setLoading] = useState(true);
  const [competitionName, setCompetitionName] = useState('');
  const [competitionFormat, setCompetitionFormat] = useState<'league' | 'cup' | 'league_cup' | ''>('');
  const fetchGenRef = useRef(0);

  const clubUid = activeCareer?.clubUid || null;
  const canEdit = Boolean(user?.uid && clubUid);

  const fetchStandingsAndTeams = async () => {
    if (!user || !competitionId) return;
    if (!clubUid) return;
    const gen = ++fetchGenRef.current;
    setLoading(true);
    try {
      const competitionDocRef = doc(db, `clubs/${clubUid}/competitions`, competitionId);
      const competitionSnap = await getDoc(competitionDocRef);
      if (gen !== fetchGenRef.current) return;
      const competitionData = competitionSnap.data();
      if (competitionSnap.exists()) {
        setCompetitionName(competitionData?.name || '');
        setCompetitionFormat(competitionData?.format || '');
      }

      const teamsMap = new Map<string, { name: string; logoUrl?: string }>();
      const teamsSnap = await getDocs(collection(db, `clubs/${clubUid}/teams`));
      if (gen !== fetchGenRef.current) return;
      teamsSnap.forEach(doc => {
          teamsMap.set(doc.id, { name: doc.data().name, logoUrl: doc.data().logoUrl });
      });

      let validTeamIds = Array.isArray(competitionData?.teams)
        ? Array.from(new Set((competitionData.teams as unknown[]).map(t => typeof t === 'string' ? t.trim() : '').filter(Boolean)))
        : [];
      const missingTeamIds = validTeamIds.filter((id) => !teamsMap.has(id));
      if (missingTeamIds.length > 0) {
        console.warn('[AdminStandings] 存在しないチームIDを除外:', missingTeamIds);
        validTeamIds = validTeamIds.filter((id) => teamsMap.has(id));
      }
      const validTeamIdSet = new Set(validTeamIds);

      const standingsSnap = await getDocs(collection(db, `clubs/${clubUid}/competitions/${competitionId}/standings`));
      if (gen !== fetchGenRef.current) return;
      const fetchedStandings = standingsSnap.docs
        .filter(doc => validTeamIdSet.has(doc.id))
        .map(doc => {
          const data = doc.data();
          const teamInfo = teamsMap.get(doc.id);
          return {
            id: doc.id,
            rank: data.rank || 0,
            teamName: teamInfo?.name || data.teamName || 'Unknown Team',
            logoUrl: teamInfo?.logoUrl,
            played: data.played || 0,
            wins: data.wins || 0,
            draws: data.draws || 0,
            losses: data.losses || 0,
            goalsFor: data.goalsFor || 0,
            goalsAgainst: data.goalsAgainst || 0,
            goalDifference: data.goalDifference || 0,
            points: data.points || 0,
          } as Standing;
        });

      if (fetchedStandings.length > 0) {
        fetchedStandings.sort((a, b) => a.rank - b.rank);
        setStandings(fetchedStandings);
      } else {
        if (validTeamIds.length > 0) {
          const initialStandings = validTeamIds.map((teamId, index) => {
            const teamInfo = teamsMap.get(teamId);
            return {
              id: teamId,
              rank: index + 1,
              teamName: teamInfo?.name || 'Unknown Team',
              logoUrl: teamInfo?.logoUrl,
              played: 0, wins: 0, draws: 0, losses: 0,
              goalsFor: 0, goalsAgainst: 0, goalDifference: 0, points: 0,
            };
          });
          setStandings(initialStandings);
        } else {
           setStandings([]);
        }
      }
    } catch (error) {
      console.error("Error fetching data: ", error);
      toast.error("データの取得に失敗しました。");
    } finally {
      if (gen === fetchGenRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    setStandings([]);
    setCompetitionName('');
    setCompetitionFormat('');
    ++fetchGenRef.current;
    if (!clubUid) {
      setLoading(false);
      return;
    }
    fetchStandingsAndTeams();
  }, [user?.uid, clubUid, competitionId]);

  const handleInputChange = (teamId: string, field: keyof Standing, value: string) => {
    const numericValue = parseInt(value, 10);
    const safe = Number.isNaN(numericValue) ? 0 : Math.max(0, numericValue);
    setStandings((prev) => {
      const next = prev.map((s) => (s.id === teamId ? { ...s, [field]: safe } : s));
      return computeAndRankStandings(next);
    });
  };

  const handleRecalculate = async () => {
    if (!user) return;
    if (!clubUid) return;
    if (!canEdit) {
      toast.error('順位表の再計算・保存はオーナーのみ可能です。');
      return;
    }
    setLoading(true);
    const ok = window.confirm('全試合結果から再計算して、現在の手入力順位表を上書き保存します。よろしいですか？');
    if (!ok) {
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const competitionDocRef = doc(db, `clubs/${clubUid}/competitions`, competitionId);
      const competitionSnap = await getDoc(competitionDocRef);
      const competitionData = competitionSnap.data();

      if (!competitionData) {
        toast.error('大会データが見つかりません。');
        console.log('No competition data found.');
        setLoading(false);
        return;
      }

      let validTeamIds = Array.isArray(competitionData.teams)
        ? Array.from(new Set((competitionData.teams as unknown[]).map(t => typeof t === 'string' ? t.trim() : '').filter(Boolean)))
        : [];

      const teamDetailsSnap = await getDocs(collection(db, `clubs/${clubUid}/teams`));
      const teamDetailsMap = new Map(teamDetailsSnap.docs.map(d => [d.id, d.data()]));

      const missingTeamIds = validTeamIds.filter((id) => !teamDetailsMap.has(id));
      if (missingTeamIds.length > 0) {
        console.warn('[AdminStandingsRecalc] 存在しないチームIDを除外:', missingTeamIds);
        validTeamIds = validTeamIds.filter((id) => teamDetailsMap.has(id));
      }

      if (validTeamIds.length === 0) {
        toast.error('大会にチームが登録されていません。');
        console.log('No teams in competition.');
        setLoading(false);
        return;
      }
      console.log(`Found ${validTeamIds.length} valid teams in the competition.`);

      const standingsMap = new Map<string, Standing>();
      for (const teamId of validTeamIds) {
        const teamDetails = teamDetailsMap.get(teamId);
        standingsMap.set(teamId, {
          id: teamId,
          teamName: teamDetails?.name || 'Unknown Team',
          logoUrl: teamDetails?.logoUrl,
          rank: 0, played: 0, wins: 0, draws: 0, losses: 0,
          goalsFor: 0, goalsAgainst: 0, goalDifference: 0, points: 0,
        });
      }

      const roundsSnap = await getDocs(collection(db, `clubs/${clubUid}/competitions/${competitionId}/rounds`));
      console.log(`Found ${roundsSnap.size} rounds.`);

      if (roundsSnap.empty) {
        toast.info('試合ラウンドがありません。順位はリセットされます。');
      }

      const roundDocs =
        competitionData?.format === 'league_cup'
          ? roundsSnap.docs.filter((d) => isLeagueRoundName((d.data() as any)?.name))
          : roundsSnap.docs;

      for (const roundDoc of roundDocs) {
        const matchesSnap = await getDocs(collection(roundDoc.ref, 'matches'));
        console.log(`Round ${roundDoc.id} has ${matchesSnap.size} matches.`);
        for (const matchDoc of matchesSnap.docs) {
          const match = matchDoc.data();
          if (match.scoreHome == null || match.scoreAway == null) continue;

          const homeTeamId = match.homeTeam;
          const awayTeamId = match.awayTeam;
          const homeScore = Number(match.scoreHome || 0);
          const awayScore = Number(match.scoreAway || 0);

          const homeStanding = standingsMap.get(homeTeamId);
          if (homeStanding) {
            homeStanding.played += 1;
            homeStanding.goalsFor += homeScore;
            homeStanding.goalsAgainst += awayScore;
            if (homeScore > awayScore) homeStanding.wins += 1;
            else if (homeScore < awayScore) homeStanding.losses += 1;
            else homeStanding.draws += 1;
          }

          const awayStanding = standingsMap.get(awayTeamId);
          if (awayStanding) {
            awayStanding.played += 1;
            awayStanding.goalsFor += awayScore;
            awayStanding.goalsAgainst += homeScore;
            if (awayScore > homeScore) awayStanding.wins += 1;
            else if (awayScore < homeScore) awayStanding.losses += 1;
            else awayStanding.draws += 1;
          }
        }
      }

      const finalStandings = Array.from(standingsMap.values());
      finalStandings.forEach(s => {
        s.points = (s.wins * 3) + s.draws;
        s.goalDifference = s.goalsFor - s.goalsAgainst;
      });

      finalStandings.sort((a, b) => {
        if (a.points !== b.points) return b.points - a.points;
        if (a.goalDifference !== b.goalDifference) return b.goalDifference - a.goalDifference;
        if (a.goalsFor !== b.goalsFor) return b.goalsFor - a.goalsFor;
        return a.teamName.localeCompare(b.teamName);
      });

      finalStandings.forEach((s, index) => s.rank = index + 1);

      const batch = writeBatch(db);
      finalStandings.forEach((standing) => {
        const docRef = doc(db, `clubs/${clubUid}/competitions/${competitionId}/standings`, standing.id);
        const { logoUrl, ...dataToSave } = standing;
        batch.set(docRef, dataToSave);
      });
      // 参加チームから外れた順位表ドキュメントは削除せず、過去の手入力順位補正などを保護する。
      // 表示・API側で competition.teams に含まれる ID のみを返すため Unknown Team は表示されない。
      await batch.commit();

      setStandings(finalStandings);
      toast.success('順位表を再計算して保存しました。');
      await fetchStandingsAndTeams();

    } catch (error) {
      console.error('Error recalculating standings:', error);
      toast.error('再計算に失敗しました。');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!user) return;
    if (!clubUid) return;
    if (!canEdit) {
      toast.error('順位表の保存はオーナーのみ可能です。');
      return;
    }
    setLoading(true);

    console.log('[StandingsPage] Saving standings', {
      clubUid,
      competitionId,
      rows: standings.length,
      sample: standings[0] || null,
    });

    const batch = writeBatch(db);
    standings.forEach(standing => {
      const docRef = doc(db, `clubs/${clubUid}/competitions/${competitionId}/standings`, standing.id);
      const { logoUrl, ...dataToSave } = standing;
      batch.set(docRef, dataToSave);
    });
    // 外れたチームの順位表ドキュメントは削除せず、過去の手入力補正を保護する

    try {
      await batch.commit();
      toast.success("順位表を保存しました。");
      await fetchStandingsAndTeams();
    } catch (error) {
      console.error("Error saving standings: ", error);
      toast.error("保存に失敗しました。");
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <div className="flex justify-center items-center h-screen"><Loader2 className="h-8 w-8 animate-spin" /></div>;
  }

  if (competitionFormat === 'cup') {
    return (
      <div className="container mx-auto py-6 sm:py-10">
        <h1 className="text-lg sm:text-2xl font-bold leading-tight">順位表編集</h1>
        <div className="mt-4 text-muted-foreground">
          カップ戦では順位表の更新・編集はできません。
        </div>
      </div>
    );
  }
  return (
    <div className="container mx-auto py-6 sm:py-10">
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4 sm:mb-6">
        <h1 className="text-lg sm:text-2xl font-bold leading-tight">
          <span className="block">順位表編集:</span>
          <span className="block">{competitionName}</span>
        </h1>
        <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
          <Button onClick={handleRecalculate} disabled={loading || !user} variant="outline" className="text-gray-900 text-xs sm:text-sm h-9">
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            全試合結果から再集計（上書き保存）
          </Button>
          <Button onClick={handleSave} disabled={loading || !user} className="bg-green-600 text-white hover:bg-green-700 text-xs sm:text-sm h-9">
            {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            保存
          </Button>
        </div>
      </div>
      <div className="bg-white text-gray-900 rounded-lg p-4 overflow-x-auto">
        <Table className="min-w-[720px]">
          <TableHeader>
            <TableRow>
                <TableHead className="w-10">#</TableHead>
                <TableHead className="min-w-[180px]">Club</TableHead>
                <TableHead className="w-12">P</TableHead>
                <TableHead className="w-14">W</TableHead>
                <TableHead className="w-14">D</TableHead>
                <TableHead className="w-14">L</TableHead>
                <TableHead className="w-14">GF</TableHead>
                <TableHead className="w-14">GA</TableHead>
                <TableHead className="w-14">GD</TableHead>
                <TableHead className="w-14">Pts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {standings.map(s => (
              <TableRow key={s.id}>
                <TableCell>{s.rank}</TableCell>
                <TableCell className="font-medium min-w-[180px]">
                  <div className="flex items-center gap-2 min-w-0">
                    {s.logoUrl && <img src={s.logoUrl} alt={s.teamName} className="w-6 h-6" />}
                    <span className="min-w-0 truncate">{s.teamName}</span>
                  </div>
                </TableCell>
                <TableCell>{s.played}</TableCell>
                <TableCell><Input value={s.wins} onChange={e => handleInputChange(s.id, 'wins', e.target.value)} className="w-16 bg-white text-gray-900" /></TableCell>
                <TableCell><Input value={s.draws} onChange={e => handleInputChange(s.id, 'draws', e.target.value)} className="w-16 bg-white text-gray-900" /></TableCell>
                <TableCell><Input value={s.losses} onChange={e => handleInputChange(s.id, 'losses', e.target.value)} className="w-16 bg-white text-gray-900" /></TableCell>
                <TableCell><Input value={s.goalsFor} onChange={e => handleInputChange(s.id, 'goalsFor', e.target.value)} className="w-16 bg-white text-gray-900" /></TableCell>
                <TableCell><Input value={s.goalsAgainst} onChange={e => handleInputChange(s.id, 'goalsAgainst', e.target.value)} className="w-16 bg-white text-gray-900" /></TableCell>
                <TableCell>{s.goalDifference}</TableCell>
                <TableCell>{s.points}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}