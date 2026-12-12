import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { db, admin } from "@/lib/firebase/admin";
import { GET } from "./route";

const now = admin.firestore.FieldValue.serverTimestamp;

function makeRequest(clubId: string, search = "") {
  return new NextRequest(
    `http://localhost:3000/api/club/${clubId}/stats-data${search ? `?${search}` : ""}`
  );
}

async function setupClub() {
  const clubUid = `test-stats-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const clubId = clubUid;
  await db.collection("club_profiles").doc(clubUid).set({
    ownerUid: clubUid,
    clubUid,
    clubId,
    clubName: "Stats Test FC",
    plan: "free",
    createdAt: now(),
    updatedAt: now(),
  });
  await db.collection("clubs").doc(clubUid).set({
    ownerUid: clubUid,
    statsCacheVersion: 0,
    createdAt: now(),
    updatedAt: now(),
  });
  return { clubUid, clubId };
}

async function createCompetition(clubUid: string, name: string) {
  const id = db.collection(`clubs/${clubUid}/competitions`).doc().id;
  await db.collection(`clubs/${clubUid}/competitions`).doc(id).set({
    name,
    season: "2025-26",
    format: "league",
    teams: [],
    createdAt: now(),
    updatedAt: now(),
  });
  return id;
}

async function createMatch(clubUid: string, competitionId: string, playerStats: any[]) {
  const roundId = db.collection(`clubs/${clubUid}/competitions/${competitionId}/rounds`).doc().id;
  await db.collection(`clubs/${clubUid}/competitions/${competitionId}/rounds`).doc(roundId).set({
    name: "第1節",
    createdAt: now(),
  });
  const matchId = db.collection(`clubs/${clubUid}/competitions/${competitionId}/rounds/${roundId}/matches`).doc().id;
  await db
    .collection(`clubs/${clubUid}/competitions/${competitionId}/rounds/${roundId}/matches`)
    .doc(matchId)
    .set({
      homeTeam: "home",
      awayTeam: "away",
      matchDate: "2025-08-01",
      scoreHome: 1,
      scoreAway: 0,
      playerStats,
      createdAt: now(),
      updatedAt: now(),
    });
  return { roundId, matchId };
}

async function createPlayer(clubUid: string, teamId: string, name: string) {
  const playerId = db.collection(`clubs/${clubUid}/teams/${teamId}/players`).doc().id;
  await db.collection(`clubs/${clubUid}/teams/${teamId}/players`).doc(playerId).set({
    name,
    number: 10,
    position: "FW",
    createdAt: now(),
    updatedAt: now(),
  });
  return playerId;
}

describe("stats-data cache invalidation", () => {
  test("returns recomputed stats after statsCacheVersion bump", async () => {
    const { clubUid, clubId } = await setupClub();

    const teamId = db.collection(`clubs/${clubUid}/teams`).doc().id;
    await db.collection(`clubs/${clubUid}/teams`).doc(teamId).set({
      name: "テストチーム",
      isMain: true,
      createdAt: now(),
      updatedAt: now(),
    });
    const playerId = await createPlayer(clubUid, teamId, "太郎");
    const competitionId = await createCompetition(clubUid, "テストリーグ");

    // First match
    await createMatch(clubUid, competitionId, [
      { playerId, minutesPlayed: 90, goals: 1, assists: 0, yellowCards: 0, redCards: 0 },
    ]);

    const res1 = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    assert.equal(res1.status, 200);
    const json1 = await res1.json();
    assert.equal(json1.aggregatedStats[playerId]?.goals, 1);

    // Simulate cache corruption / stale cache in the same cache doc
    const cacheDocId = "0__all__all__all";
    await db.collection(`clubs/${clubUid}/public_stats_index`).doc(cacheDocId).set(
      {
        aggregatedStats: { [playerId]: { appearances: 0, minutes: 0, goals: 99, assists: 0, yellowCards: 0, redCards: 0 } },
        statsCacheVersion: 999,
        teamKey: "all",
        seasonKey: "all",
        competitionKey: "all",
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    const resStale = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    assert.equal(resStale.status, 200);
    const jsonStale = await resStale.json();
    assert.equal(jsonStale.aggregatedStats[playerId]?.goals, 1, "Stale cache with mismatched version should be ignored");

    // Bump version and add another match
    await db.collection("clubs").doc(clubUid).update({ statsCacheVersion: 1 });
    await createMatch(clubUid, competitionId, [
      { playerId, minutesPlayed: 90, goals: 1, assists: 0, yellowCards: 0, redCards: 0 },
    ]);

    const startMiss = Date.now();
    const res2 = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    const missMs = Date.now() - startMiss;
    assert.equal(res2.status, 200);
    const json2 = await res2.json();
    assert.equal(json2.aggregatedStats[playerId]?.goals, 2, "Stats should update after cache version bump");

    // 同じバージョンで再読み込み → キャッシュヒット
    const startHit = Date.now();
    const resHit = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    const hitMs = Date.now() - startHit;
    assert.equal(resHit.status, 200);
    const jsonHit = await resHit.json();
    assert.equal(jsonHit.aggregatedStats[playerId]?.goals, 2, "Cache hit should return same stats");
    console.log(`[stats-data perf] cache miss ${missMs}ms, cache hit ${hitMs}ms`);
    assert.ok(hitMs <= missMs * 1.5, `cache hit (${hitMs}ms) should not be drastically slower than cache miss (${missMs}ms)`);
  });

  test("試合編集・削除後も statsCacheVersion の更新で選手成績が反映される", async () => {
    const { clubUid, clubId } = await setupClub();

    const teamId = db.collection(`clubs/${clubUid}/teams`).doc().id;
    await db.collection(`clubs/${clubUid}/teams`).doc(teamId).set({
      name: "テストチーム",
      isMain: true,
      createdAt: now(),
      updatedAt: now(),
    });
    const playerId = await createPlayer(clubUid, teamId, "次郎");
    const competitionId = await createCompetition(clubUid, "編集削除リーグ");

    const { matchId, roundId } = await createMatch(clubUid, competitionId, [
      { playerId, minutesPlayed: 90, goals: 2, assists: 1, yellowCards: 0, redCards: 0 },
    ]);

    const res1 = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    const json1 = await res1.json();
    assert.equal(json1.aggregatedStats[playerId]?.goals, 2);
    assert.equal(json1.aggregatedStats[playerId]?.assists, 1);

    // 試合編集：得点を1に、アシストを0に減らす
    await db
      .collection(`clubs/${clubUid}/competitions/${competitionId}/rounds/${roundId}/matches`)
      .doc(matchId)
      .update({
        playerStats: [{ playerId, minutesPlayed: 90, goals: 1, assists: 0, yellowCards: 0, redCards: 0 }],
        updatedAt: now(),
      });
    await db.collection("clubs").doc(clubUid).update({ statsCacheVersion: admin.firestore.FieldValue.increment(1) });

    const res2 = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    const json2 = await res2.json();
    assert.equal(json2.aggregatedStats[playerId]?.goals, 1, "Stats should reflect edited match");
    assert.equal(json2.aggregatedStats[playerId]?.assists, 0, "Stats should reflect edited assists");

    // 試合削除
    await db.collection(`clubs/${clubUid}/competitions/${competitionId}/rounds/${roundId}/matches`).doc(matchId).delete();
    await db.collection("clubs").doc(clubUid).update({ statsCacheVersion: admin.firestore.FieldValue.increment(1) });

    const res3 = await GET(makeRequest(clubId), { params: Promise.resolve({ clubId }) });
    const json3 = await res3.json();
    assert.equal(json3.aggregatedStats[playerId]?.goals, undefined, "Stats should not include player after match deletion");
    assert.equal(json3.aggregatedStats[playerId]?.assists, undefined, "Stats should not include player after match deletion");
  });
});
