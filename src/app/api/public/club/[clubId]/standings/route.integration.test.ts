import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { db, admin } from "@/lib/firebase/admin";
import { GET } from "./route";

const now = admin.firestore.FieldValue.serverTimestamp;

function makeRequest(clubId: string, competitionId: string) {
  return new NextRequest(
    `http://localhost:3000/api/public/club/${clubId}/standings?competitionId=${competitionId}`
  );
}

async function setupClub() {
  const clubUid = `test-club-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const clubId = clubUid;
  await db.collection("club_profiles").doc(clubUid).set({
    ownerUid: clubUid,
    clubUid,
    clubId,
    clubName: "テストFC",
    plan: "free",
    createdAt: now(),
    updatedAt: now(),
  });
  await db.collection("clubs").doc(clubUid).set({
    ownerUid: clubUid,
    createdAt: now(),
    updatedAt: now(),
  });
  return { clubUid, clubId };
}

async function createTeams(clubUid: string, names: string[]) {
  const ids: string[] = [];
  for (const name of names) {
    const id = db.collection(`clubs/${clubUid}/teams`).doc().id;
    await db.collection(`clubs/${clubUid}/teams`).doc(id).set({
      name,
      shortName: name,
      createdAt: now(),
      updatedAt: now(),
    });
    ids.push(id);
  }
  return ids;
}

async function createCompetition(clubUid: string, name: string, teamIds: string[]) {
  const id = db.collection(`clubs/${clubUid}/competitions`).doc().id;
  await db.collection(`clubs/${clubUid}/competitions`).doc(id).set({
    name,
    season: "2025-26",
    format: "league",
    teams: [...teamIds],
    teamCount: teamIds.length,
    showOnHome: false,
    showOnTable: true,
    createdAt: now(),
    updatedAt: now(),
  });
  return id;
}

describe("public standings API regression", () => {
  test("stale standings documents for removed teams are not returned", async () => {
    const { clubUid, clubId } = await setupClub();
    const [t1, t2, t3] = await createTeams(clubUid, ["AFC", "BFC", "CFC"]);
    const competitionId = await createCompetition(clubUid, "テストリーグ", [t1, t2, t3]);

    // Simulate a stale standing document for a team that is no longer in the competition.
    await db
      .collection(`clubs/${clubUid}/competitions/${competitionId}/standings`)
      .doc("stale-unknown-team")
      .set({
        rank: 1,
        teamName: "Unknown Team",
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        goalDifference: 0,
        points: 0,
      });

    // Keep valid standings for all current teams (as handleRecalculate would do).
    for (const id of [t1, t2, t3]) {
      await db
        .collection(`clubs/${clubUid}/competitions/${competitionId}/standings`)
        .doc(id)
        .set({
          rank: 1,
          teamName: "Test",
          played: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          goalsFor: 0,
          goalsAgainst: 0,
          goalDifference: 0,
          points: 0,
        });
    }

    const res = await GET(makeRequest(clubId, competitionId), { params: Promise.resolve({ clubId }) });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(Array.isArray(json.standings));
    assert.equal(json.standings.length, 3, `Expected 3 standings rows, got ${json.standings.length}`);
    const ids = json.standings.map((s: { id?: string }) => s.id);
    assert.ok(ids.includes(t1));
    assert.ok(ids.includes(t2));
    assert.ok(ids.includes(t3));
    assert.ok(!ids.includes("stale-unknown-team"), "Stale unknown team should not be returned");
  });

  test("empty/duplicate team entries are ignored when no manual standings exist", async () => {
    const { clubUid, clubId } = await setupClub();
    const [t1, t2] = await createTeams(clubUid, ["AFC", "BFC"]);
    const competitionId = await createCompetition(clubUid, "テストリーグ2", [t1, t2]);

    // Update the competition to include an empty string and duplicate id.
    await db.collection(`clubs/${clubUid}/competitions`).doc(competitionId).set(
      {
        teams: [t1, t2, "", t1],
      },
      { merge: true }
    );

    const res = await GET(makeRequest(clubId, competitionId), { params: Promise.resolve({ clubId }) });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.standings.length, 2, `Expected 2 standings rows, got ${json.standings.length}`);
    const ids = json.standings.map((s: { id?: string }) => s.id);
    assert.deepEqual(new Set(ids), new Set([t1, t2]));
  });

  test("21チームから20チームに減らしても20行が返る", async () => {
    const { clubUid, clubId } = await setupClub();
    const teamIds = await createTeams(clubUid, Array.from({ length: 21 }, (_, i) => `Team ${i + 1}`));
    const competitionId = await createCompetition(clubUid, "21チーム大会", teamIds);

    // 1チーム削除（大会編集をシミュレート）
    const remaining = teamIds.slice(0, 20);
    await db.collection(`clubs/${clubUid}/competitions`).doc(competitionId).set({ teams: remaining }, { merge: true });

    const res = await GET(makeRequest(clubId, competitionId), { params: Promise.resolve({ clubId }) });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.standings.length, 20, `Expected 20 standings rows, got ${json.standings.length}`);
  });

  test("存在しないチームIDはUnknown Teamとして表示されず、件数が減る", async () => {
    const { clubUid, clubId } = await setupClub();
    const [t1, t2] = await createTeams(clubUid, ["AFC", "BFC"]);
    const missingId = "deleted-team-id";
    const competitionId = await createCompetition(clubUid, "Missing Team", [t1, t2, missingId]);

    const res = await GET(makeRequest(clubId, competitionId), { params: Promise.resolve({ clubId }) });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.standings.length, 2, `Expected 2 standings rows, got ${json.standings.length}`);
    assert.ok(!json.standings.some((s: { teamName?: string }) => (s.teamName || "").includes("Unknown Team")), "Unknown Team should not appear");
  });
});
