import { NextRequest, NextResponse } from "next/server";
import { db, auth, admin } from "@/lib/firebase/admin";
import { getPlanLimit } from "@/lib/plan-limits";
import { getEffectivePlanForUid } from "@/lib/server-plan";
import { toDashSeason } from "@/lib/season";
import { touchUserActivity } from "@/lib/server-activity";
import { getActiveClubUid } from "@/lib/career-server";
import { normalizeRankLabels } from "@/lib/rank-labels";

interface CompetitionRound {
  name: string;
}

interface CreateCompetitionBody {
  name: string;
  season: string;
  format: "league" | "cup" | "league_cup";
  leagueRounds?: number;
  cupRounds?: CompetitionRound[];
  teams: string[];
  teamCount?: number;
  logoUrl?: string;
  showOnHome: boolean;
  showOnTable: boolean;
  rankLabels?: Array<{
    name?: string;
    // canonical (from/to) and legacy (startRank/endRank) shapes are both accepted
    from?: number;
    to?: number;
    startRank?: number;
    endRank?: number;
    color?: string;
  }>;
}

function removeUndefined(obj: unknown): unknown {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) return obj.map(removeUndefined);
  if (typeof obj === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const key in obj as Record<string, unknown>) {
      if ((obj as Record<string, unknown>)[key] !== undefined) {
        cleaned[key] = removeUndefined((obj as Record<string, unknown>)[key]);
      }
    }
    return cleaned;
  }
  return obj;
}

export async function POST(req: NextRequest) {
  try {
    console.log("[API /api/club/competitions] POST start");
    const authHeader = req.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
    }
    const decoded = await auth.verifyIdToken(token);
    const uid = decoded.uid;
    const clubUid = await getActiveClubUid(uid);

    const body: CreateCompetitionBody = await req.json();
    const {
      name,
      season,
      format,
      leagueRounds,
      cupRounds,
      teams,
      teamCount,
      logoUrl,
      showOnHome,
      showOnTable,
      rankLabels,
    } = body;

    const sanitizedTeams = Array.isArray(teams)
      ? Array.from(new Set(teams.map(id => typeof id === 'string' ? id.trim() : '').filter(Boolean)))
      : [];

    if (!name || !season || !format || sanitizedTeams.length === 0) {
      return NextResponse.json({ success: false, error: "Invalid input" }, { status: 400 });
    }

    const [effectivePlan, countSnap, teamsSnap] = await Promise.all([
      getEffectivePlanForUid(uid),
      db.collection(`clubs/${clubUid}/competitions`).where("season", "==", season).count().get(),
      db.collection(`clubs/${clubUid}/teams`).get(),
    ]);

    const existingTeamIds = new Set(teamsSnap.docs.map((d) => d.id));
    const invalidTeamIds = sanitizedTeams.filter((id) => !existingTeamIds.has(id));
    if (invalidTeamIds.length > 0) {
      return NextResponse.json(
        { success: false, error: `存在しないチームIDが含まれています: ${invalidTeamIds.join(", ")}` },
        { status: 400 }
      );
    }

    const { plan, tier } = effectivePlan;
    const limit = getPlanLimit("competitions_per_season", tier);
    const currentCount = countSnap.data().count;

    if (Number.isFinite(limit) && currentCount >= limit) {
      await db.collection("analyticsEvents").add({
        eventName: "plan_limit_reached",
        userId: uid,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        properties: {
          uid: uid,
          limitType: "competition",
          currentCount,
          limit,
          plan,
          sourcePage: "admin/competitions/new",
        },
      });
      return NextResponse.json(
        { success: false, error: `このシーズンでは大会は${limit}つまで作成できます。`, limit, currentCount },
        { status: 403 }
      );
    }

    const seasonId = toDashSeason(season.trim());
    const seasonRef = db.collection(`clubs/${clubUid}/seasons`).doc(seasonId);
    const competitionData: Record<string, unknown> = {
      name: String(name).trim(),
      season: String(season),
      format,
      teams: sanitizedTeams,
      logoUrl: logoUrl && logoUrl !== "" ? logoUrl : null,
      showOnHome: !!showOnHome,
      showOnTable: format === "cup" ? false : !!showOnTable,
      rankLabels: format === "cup" ? [] : normalizeRankLabels(rankLabels),
      ownerUid: uid,
      clubProfileId: clubUid,
    };
    if (typeof teamCount === "number" && Number.isFinite(teamCount) && teamCount > 0) {
      competitionData.teamCount = teamCount;
    }

    const batch = db.batch();
    batch.set(seasonRef, { id: seasonId }, { merge: true });

    if (showOnHome) {
      const homeSnap = await db
        .collection(`clubs/${clubUid}/competitions`)
        .where("showOnHome", "==", true)
        .get();
      homeSnap.docs.forEach((d) => {
        batch.update(d.ref, { showOnHome: false });
      });
    }

    const compRef = db.collection(`clubs/${clubUid}/competitions`).doc();
    const cleanedData = removeUndefined(competitionData) as Record<string, unknown>;
    batch.set(compRef, cleanedData);

    const roundsColRef = compRef.collection("rounds");
    if (format === "league" || format === "league_cup") {
      for (let i = 1; i <= (leagueRounds || 0); i++) {
        const roundDoc = roundsColRef.doc();
        batch.set(roundDoc, { name: `第${i}節` });
      }
    }
    if (format === "cup" || format === "league_cup") {
      (cupRounds || []).forEach((round) => {
        const roundDoc = roundsColRef.doc();
        batch.set(roundDoc, { name: round.name });
      });
    }

    if (currentCount === 0) {
      const firstEventRef = db.collection("analyticsEvents").doc();
      batch.set(firstEventRef, {
        eventName: "competition_create_first",
        userId: clubUid,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        properties: {
          profileId: clubUid,
          ownerUid: clubUid,
          clubProfileId: clubUid,
          competitionId: compRef.id,
        },
      });
      const userRef = db.collection("users").doc(clubUid);
      batch.set(
        userRef,
        { activation: { firstCompetitionCreatedAt: admin.firestore.FieldValue.serverTimestamp() } },
        { merge: true }
      );
    } else {
      const eventRef = db.collection("analyticsEvents").doc();
      batch.set(eventRef, {
        eventName: "competition_create",
        userId: clubUid,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        properties: {
          profileId: clubUid,
          ownerUid: clubUid,
          competitionId: compRef.id,
        },
      });
    }

    await batch.commit();
    await touchUserActivity(clubUid);

    return NextResponse.json({
      success: true,
      competitionId: compRef.id,
      limit,
      currentCount: currentCount + 1,
    });
  } catch (error) {
    console.error("[API] create competition error:", error);
    if (error instanceof Error && error.stack) {
      console.error("[API] create competition stack:", error.stack);
    }
    const message = error instanceof Error ? error.message : "大会の作成に失敗しました";
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
