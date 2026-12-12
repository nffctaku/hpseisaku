import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { db, auth } from "@/lib/firebase/admin";
import { FieldValue } from "firebase-admin/firestore";
import { POST } from "./route";

const now = FieldValue.serverTimestamp;
const AUTH_HOST = "127.0.0.1:9099";
const API_KEY = "demo-api-key";

async function getIdToken(email: string): Promise<string> {
  const res = await fetch(
    `http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: "testpass123", returnSecureToken: true }),
    }
  );
  if (!res.ok) throw new Error(`signIn failed: ${await res.text()}`);
  const body = (await res.json()) as { idToken?: string };
  if (!body.idToken) throw new Error("idToken missing");
  return body.idToken;
}

function createRequest(payload: object, token: string): NextRequest {
  return new NextRequest("http://localhost:3000/api/club/competitions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

async function setup(suffix: string) {
  const ownerUid = `comp-owner-${suffix}`;
  const email = `${ownerUid}@example.com`;
  const clubUid = `comp-club-${suffix}`;
  const careerId = `comp-career-${suffix}`;

  try {
    await auth.createUser({ uid: ownerUid, email, password: "testpass123" });
  } catch {
    // 既存ユーザーの場合は無視
  }

  await db.collection("users").doc(ownerUid).set(
    { activeCareerId: careerId, email, createdAt: now(), updatedAt: now() },
    { merge: true }
  );
  await db.collection("careers").doc(careerId).set({
    ownerId: ownerUid,
    clubUid,
    status: "active",
    createdAt: now(),
    updatedAt: now(),
  });
  await db.collection("club_profiles").doc(clubUid).set({
    ownerUid,
    clubUid,
    clubId: clubUid,
    slug: clubUid,
    clubName: "Test Club",
    plan: "pro",
    createdAt: now(),
    updatedAt: now(),
  });

  const teamIds: string[] = [];
  for (let i = 1; i <= 20; i++) {
    const id = `team-${suffix}-${String(i).padStart(2, "0")}`;
    teamIds.push(id);
    await db.collection(`clubs/${clubUid}/teams`).doc(id).set({
      name: `Team ${i}`,
      createdAt: now(),
      updatedAt: now(),
    });
  }

  return { ownerUid, email, clubUid, teamIds };
}

describe("POST /api/club/competitions", () => {
  test("20チームで大会を作成し、参加チーム数が正しく20になる", async () => {
    const { email, clubUid, teamIds } = await setup(`twenty-${Date.now()}`);
    const token = await getIdToken(email);

    const res = await POST(
      createRequest(
        {
          name: "20チーム大会",
          season: "2025-26",
          format: "league",
          teams: [...teamIds, "", teamIds[0], teamIds[1]], // 重複・空文字混入
          teamCount: 20,
          showOnHome: false,
          showOnTable: false,
          rankLabels: [],
        },
        token
      )
    );

    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.success, true);

    const comp = (await db.doc(`clubs/${clubUid}/competitions/${json.competitionId}`).get()).data() as { teams?: string[] } | undefined;
    assert.ok(comp && Array.isArray(comp.teams));
    assert.equal(comp!.teams.length, 20);
    assert.deepEqual(comp!.teams, Array.from(new Set(comp!.teams)));
    assert.ok(comp!.teams.every((id: string) => id && teamIds.includes(id)));
  });

  test("存在しないチームIDは400エラーになる", async () => {
    const { email, teamIds } = await setup(`invalid-${Date.now()}`);
    const token = await getIdToken(email);

    const res = await POST(
      createRequest(
        {
          name: "Invalid Teams",
          season: "2025-26",
          format: "league",
          teams: [teamIds[0], "non-existent-team-id"],
          teamCount: 2,
          showOnHome: false,
          showOnTable: false,
          rankLabels: [],
        },
        token
      )
    );

    assert.equal(res.status, 400);
    const json = await res.json();
    assert.equal(json.success, false);
    assert.ok(String(json.error).includes("non-existent-team-id"));
  });
});
