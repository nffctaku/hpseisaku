import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { generateRoundRobinFixtures } from "./schedule-fixtures";

describe("generateRoundRobinFixtures", () => {
  test("returns home/away double round-robin with team IDs", () => {
    const teams = [
      { id: "t1", name: "チームA" },
      { id: "t2", name: "チームB" },
      { id: "t3", name: "チームC" },
    ];
    const fixtures = generateRoundRobinFixtures(teams);
    assert.equal(fixtures.length, 6); // 3 teams * 2 rounds
    assert.ok(fixtures.every((f) => typeof f.homeTeamId === "string" && typeof f.awayTeamId === "string"));
    assert.ok(fixtures.every((f) => f.homeTeamId !== "" && f.awayTeamId !== ""));
    assert.ok(fixtures.every((f) => f.homeTeamId !== f.awayTeamId));
  });

  test("returns empty array for fewer than 2 teams", () => {
    assert.equal(generateRoundRobinFixtures([]).length, 0);
    assert.equal(generateRoundRobinFixtures([{ id: "t1", name: "チームA" }]).length, 0);
  });
});
