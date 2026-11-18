// 選手成績ページ用の共通集計・解決ロジック
// 試合管理のイベントデータと手入力値を統合し、二重計上を防ぐ。

import {
  buildNameToIdFromStats,
  deriveEventPlayerCounts,
  resolvePlayerMatchStats,
} from "./match-event-stats";

export const ALL_COMPETITIONS_ID = "_all";

export interface SeasonStatValues {
  appearances: number;
  goals: number;
  assists: number;
  yellowCards: number;
  redCards: number;
  avgRating: number | null;
}

export interface ManualStatRecord {
  clubUid: string;
  careerId: string;
  season: string;
  competitionId: string;
  playerId: string;
  appearances?: number | null;
  goals?: number | null;
  assists?: number | null;
  yellowCards?: number | null;
  redCards?: number | null;
  avgRating?: number | null;
  updatedAt?: string;
}

export interface ResolvedStat {
  value: number;
  eventValue: number;
  manualValue: number | null;
  source: "event" | "manual" | "none";
  warning?: "manualLessThanEvent";
}

export type ResolvedSeasonStats = Record<keyof SeasonStatValues, ResolvedStat>;

const STAT_KEYS: (keyof SeasonStatValues)[] = [
  "appearances",
  "goals",
  "assists",
  "yellowCards",
  "redCards",
  "avgRating",
];

export function emptySeasonStatValues(): SeasonStatValues {
  return { appearances: 0, goals: 0, assists: 0, yellowCards: 0, redCards: 0, avgRating: 0 };
}

export function resolveStat(
  eventValue: number | null,
  manualValue: number | null | undefined
): ResolvedStat {
  const manual =
    typeof manualValue === "number" && Number.isFinite(manualValue)
      ? manualValue
      : null;
  const safeEvent = typeof eventValue === "number" && Number.isFinite(eventValue) ? eventValue : 0;
  const resolved = manual ?? safeEvent;
  return {
    value: resolved,
    eventValue: safeEvent,
    manualValue: manual,
    source: manual !== null ? "manual" : safeEvent > 0 ? "event" : "none",
    warning:
      manual !== null && manual < safeEvent ? "manualLessThanEvent" : undefined,
  };
}

export function aggregateEventStatsForMatches(
  matches: unknown[],
  allowedPlayerIds: Set<string>
): Record<string, SeasonStatValues> {
  const result: Record<string, SeasonStatValues> = {};

  const ensure = (playerId: string): SeasonStatValues => {
    if (!result[playerId]) result[playerId] = emptySeasonStatValues();
    return result[playerId];
  };

  for (const m of matches) {
    const match = m as any;
    const playerStats = Array.isArray(match?.playerStats)
      ? (match.playerStats as any[])
      : [];
    const events = Array.isArray(match?.events) ? (match.events as any[]) : [];
    const matchDuration =
      typeof match?.matchDuration === "number" && Number.isFinite(match.matchDuration)
        ? match.matchDuration
        : 90;

    const derived =
      events.length > 0 || playerStats.length > 0
        ? deriveEventPlayerCounts(
            events,
            buildNameToIdFromStats(playerStats),
            matchDuration
          )
        : null;

    if (!derived) continue;

    const byPlayer = new Map<string, any>();
    for (const s of playerStats) {
      const pid = typeof s?.playerId === "string" ? s.playerId : "";
      if (pid) byPlayer.set(pid, s);
    }
    for (const pid of derived.involved) {
      if (pid.startsWith("custom_") || byPlayer.has(pid)) continue;
      byPlayer.set(pid, { playerId: pid });
    }

    for (const [pid, stat] of byPlayer.entries()) {
      if (!allowedPlayerIds.has(pid)) continue;
      const resolved = resolvePlayerMatchStats(stat, derived, pid, matchDuration);
      const acc = ensure(pid);
      if (resolved.played) acc.appearances += 1;
      acc.goals += resolved.goals;
      acc.assists += resolved.assists;
      acc.yellowCards += resolved.yellowCards;
      acc.redCards += resolved.redCards;
    }
  }

  return result;
}

export function buildManualStatsMap(
  records: ManualStatRecord[]
): Map<string, Map<string, Map<string, SeasonStatValues>>> {
  // season -> competitionId -> playerId -> values
  const map = new Map<string, Map<string, Map<string, SeasonStatValues>>>();

  for (const r of records) {
    const season = String(r?.season ?? "");
    const competitionId = String(r?.competitionId ?? "");
    const playerId = String(r?.playerId ?? "");
    if (!season || !competitionId || !playerId) continue;

    const values: SeasonStatValues = {
      appearances:
        typeof r.appearances === "number" && Number.isFinite(r.appearances)
          ? r.appearances
          : 0,
      goals:
        typeof r.goals === "number" && Number.isFinite(r.goals) ? r.goals : 0,
      assists:
        typeof r.assists === "number" && Number.isFinite(r.assists)
          ? r.assists
          : 0,
      yellowCards:
        typeof r.yellowCards === "number" && Number.isFinite(r.yellowCards)
          ? r.yellowCards
          : 0,
      redCards:
        typeof r.redCards === "number" && Number.isFinite(r.redCards)
          ? r.redCards
          : 0,
      avgRating:
        typeof r.avgRating === "number" && Number.isFinite(r.avgRating)
          ? r.avgRating
          : null,
    };

    if (!map.has(season)) map.set(season, new Map());
    const seasonMap = map.get(season)!;
    if (!seasonMap.has(competitionId)) seasonMap.set(competitionId, new Map());
    seasonMap.get(competitionId)!.set(playerId, values);
  }

  return map;
}

export function resolvePlayerCompetitionStats(
  eventStats: SeasonStatValues,
  manualStats: Partial<SeasonStatValues> | undefined
): ResolvedSeasonStats {
  const resolved = {} as ResolvedSeasonStats;
  for (const key of STAT_KEYS) {
    const eventValue = eventStats[key];
    const manualValue =
      manualStats && typeof manualStats[key] === "number"
        ? (manualStats[key] as number)
        : null;
    resolved[key] = resolveStat(eventValue, manualValue);
  }
  return resolved;
}

export function computePlayerAllCompetitionStats(
  perCompetition: Record<string, ResolvedSeasonStats>
): ResolvedSeasonStats {
  const summed = {} as ResolvedSeasonStats;
  for (const key of STAT_KEYS) {
    if (key === "avgRating") {
      // 評価点は大会別の合計ではなく、全大会手入力または未登録とする
      summed[key] = resolveStat(0, null);
      continue;
    }
    let value = 0;
    for (const compId of Object.keys(perCompetition)) {
      if (compId === ALL_COMPETITIONS_ID) continue;
      value += perCompetition[compId][key].value;
    }
    summed[key] = resolveStat(value, null);
  }
  return summed;
}

export function resolvePlayerStatsForCompetition(
  playerId: string,
  competitionId: string,
  eventStatsByPlayer: Record<string, SeasonStatValues>,
  manualStatsByPlayer: Map<string, SeasonStatValues>,
  allCompetitionManualByPlayer: Map<string, SeasonStatValues>
): ResolvedSeasonStats {
  const event = eventStatsByPlayer[playerId] ?? emptySeasonStatValues();
  const manual = manualStatsByPlayer.get(playerId);

  if (competitionId === ALL_COMPETITIONS_ID) {
    // 全大会手入力が存在すればそれを優先
    const allManual = allCompetitionManualByPlayer.get(playerId);
    if (allManual) {
      return resolvePlayerCompetitionStats(emptySeasonStatValues(), allManual);
    }
    return resolvePlayerCompetitionStats(event, manual);
  }

  return resolvePlayerCompetitionStats(event, manual);
}

export function computeFinalAllCompetitionStats(
  perCompetitionResolved: Record<string, ResolvedSeasonStats>,
  allCompetitionManual?: SeasonStatValues
): ResolvedSeasonStats {
  if (allCompetitionManual) {
    return resolvePlayerCompetitionStats(emptySeasonStatValues(), allCompetitionManual);
  }
  return computePlayerAllCompetitionStats(perCompetitionResolved);
}
