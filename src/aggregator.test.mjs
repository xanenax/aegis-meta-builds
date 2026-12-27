import test from "node:test";
import assert from "node:assert/strict";
import {
  compileMetaFeed,
  createEmptyState,
  extractTimelineData,
  mergeMatchIntoState,
  pruneStateForStorage,
  wilsonLowerBound,
} from "./aggregator.mjs";

const LEGENDARY = new Set([3153, 3124, 6672, 3302, 3091]);

function makeMatch(matchId, gameVersion, win) {
  return {
    metadata: { matchId },
    info: {
      gameVersion,
      participants: [
        {
          participantId: 1,
          championId: 11,
          teamPosition: "JUNGLE",
          win,
          perks: {
            styles: [
              {
                style: 8000,
                selections: [{ perk: 8008 }, { perk: 9111 }, { perk: 9104 }, { perk: 8014 }],
              },
              {
                style: 8300,
                selections: [{ perk: 8304 }, { perk: 8347 }],
              },
            ],
            statPerks: { offense: 5005, flex: 5008, defense: 5001 },
          },
        },
      ],
    },
  };
}

function makeTimeline(coreOrder) {
  return {
    info: {
      frames: [
        {
          events: [
            { type: "ITEM_PURCHASED", participantId: 1, itemId: 1102, timestamp: 15000 },
            { type: "ITEM_PURCHASED", participantId: 1, itemId: 2003, timestamp: 16000 },
            { type: "ITEM_PURCHASED", participantId: 1, itemId: coreOrder[0], timestamp: 480000 },
            { type: "ITEM_PURCHASED", participantId: 1, itemId: 3006, timestamp: 560000 },
            { type: "ITEM_PURCHASED", participantId: 1, itemId: coreOrder[1], timestamp: 820000 },
            { type: "ITEM_PURCHASED", participantId: 1, itemId: coreOrder[2], timestamp: 1100000 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 1 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 2 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 3 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 1 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 1 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 4 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 1 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 3 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 1 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 3 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 4 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 3 },
            { type: "SKILL_LEVEL_UP", participantId: 1, skillSlot: 3 },
          ],
        },
      ],
    },
  };
}

test("extracts chronological ITEM_PURCHASED order and skill priority", () => {
  const { itemsByPid, skillsByPid } = extractTimelineData(
    makeTimeline([3153, 3124, 6672]),
    LEGENDARY
  );
  const yiItems = itemsByPid.get(1);
  assert.deepEqual(yiItems.starter, [1102, 2003]);
  assert.deepEqual(yiItems.boots, [3006]);
  assert.deepEqual(yiItems.legendaries, [3153, 3124, 6672]);
  assert.equal(skillsByPid.get(1).length, 13);
});

test("wilson lower bound protects against 1-game flukes", () => {
  assert.ok(wilsonLowerBound(18, 25) > wilsonLowerBound(1, 1));
});

test("merges incrementally on same patch and resets cleanly on new patch", () => {
  let state = createEmptyState("16.24");
  state = mergeMatchIntoState(state, makeMatch("EUW1_1", "16.24.1", true), makeTimeline([3153, 3124, 6672]), "16.24", LEGENDARY);
  state = mergeMatchIntoState(state, makeMatch("EUW1_2", "16.24.1", false), makeTimeline([3153, 3124, 6672]), "16.24", LEGENDARY);
  assert.equal(state.totalMatches, 2);

  const feed = compileMetaFeed(state, "16.24.1");
  assert.equal(feed.schemaVersion, 1);
  assert.equal(feed.patch, "16.24");
  assert.equal(feed.builds["11:JUNGLE"].totalGames, 2);
  assert.deepEqual(feed.builds["11:JUNGLE"].mostPopularItems.coreItems, [3153, 3124, 6672]);
  assert.equal(feed.builds["11:JUNGLE"].mostPopularRunes.selectedPerkIds.length, 9);

  // New patch resets automatically
  state = mergeMatchIntoState(state, makeMatch("EUW1_3", "16.25.1", true), makeTimeline([3153, 3124, 3302]), "16.25", LEGENDARY);
  assert.equal(state.totalMatches, 1);
  assert.equal(state.patch, "16.25");
});

test("per-slot aggregation populates popularItems, situationalItems, and pads skills to 18", () => {
  const extLegendary = new Set([...LEGENDARY, 6333, 3026, 3071]);
  let state = createEmptyState("16.24");
  const tl1 = makeTimeline([3153, 3124, 6672]);
  tl1.info.frames[0].events.push(
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3091, timestamp: 1400000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3302, timestamp: 1650000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 6333, timestamp: 1850000 }
  );
  const tl2 = makeTimeline([3153, 3124, 6672]);
  tl2.info.frames[0].events.push(
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3091, timestamp: 1400000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3026, timestamp: 1650000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3071, timestamp: 1850000 }
  );
  state = mergeMatchIntoState(state, makeMatch("EUW1_10", "16.24.1", true), tl1, "16.24", extLegendary);
  state = mergeMatchIntoState(state, makeMatch("EUW1_11", "16.24.1", true), tl2, "16.24", extLegendary);

  const feed = compileMetaFeed(state, "16.24.1");
  const yi = feed.builds["11:JUNGLE"];
  assert.deepEqual(yi.mostPopularItems.boots, [3006]);
  assert.deepEqual(yi.mostPopularItems.coreItems.slice(0, 2), [3153, 3124]);
  assert.ok(yi.mostPopularItems.popularItems.includes(6672));
  assert.ok(yi.mostPopularItems.popularItems.includes(3091));
  assert.ok(yi.mostPopularItems.situationalItems.includes(3302) || yi.mostPopularItems.situationalItems.includes(6333));
  assert.equal(yi.mostPlayedSkills.order.length, 18);
  assert.equal(yi.mostPlayedSkills.order[15], "R");
});

test("supports hybrid match-only fast pass and legacy slotStats backfill", () => {
  const fastMatch = makeMatch("EUW1_20", "16.24.1", true);
  fastMatch.info.participants[0].item0 = 3153;
  fastMatch.info.participants[0].item1 = 3124;
  fastMatch.info.participants[0].item2 = 3006;

  let state = createEmptyState("16.24");
  state.buckets["11:JUNGLE"] = {
    championId: 11,
    role: "JUNGLE",
    totalGames: 5,
    runes: {},
    items: {
      "3006|3153,3124,6672": {
        starterItems: [1102, 2003, 3340],
        boots: [3006],
        coreItems: [3153, 3124, 6672],
        situationalItems: [3091],
        games: 5,
        wins: 3,
      },
    },
    skills: {},
  };

  state = mergeMatchIntoState(state, fastMatch, null, "16.24", LEGENDARY);
  const feed = compileMetaFeed(state, "16.24.1");
  const yi = feed.builds["11:JUNGLE"];
  assert.equal(yi.totalGames, 6);
  assert.deepEqual(yi.mostPopularItems.coreItems.slice(0, 2), [3153, 3124]);
  assert.equal(yi.mostPopularItems.games, 5);
  assert.ok(yi.mostPopularItems.boots.includes(3006));
});

test("seenSet O(1) dedup prevents double counting and timelineGames yields accurate pickrate", () => {
  let state = createEmptyState("16.24");
  const seenSet = new Set();

  // 3 timeline matches all building 3153 first
  for (let i = 1; i <= 3; i++) {
    state = mergeMatchIntoState(
      state,
      makeMatch(`EUW1_TL_${i}`, "16.24.1", true),
      makeTimeline([3153, 3124, 6672]),
      "16.24",
      LEGENDARY,
      seenSet
    );
  }
  // Duplicate match should be ignored via seenSet
  state = mergeMatchIntoState(
    state,
    makeMatch("EUW1_TL_1", "16.24.1", true),
    makeTimeline([3153, 3124, 6672]),
    "16.24",
    LEGENDARY,
    seenSet
  );
  // 15 match-only fast-pass matches (1-in-6 hybrid ratio)
  for (let i = 1; i <= 15; i++) {
    const m = makeMatch(`EUW1_FAST_${i}`, "16.24.1", i % 2 === 0);
    m.info.participants[0].item0 = 3153;
    m.info.participants[0].item1 = 3124;
    m.info.participants[0].item2 = 3006;
    state = mergeMatchIntoState(state, m, null, "16.24", LEGENDARY, seenSet);
  }

  const feed = compileMetaFeed(state, "16.24.1");
  const yi = feed.builds["11:JUNGLE"];
  assert.equal(state.totalMatches, 18);
  assert.equal(yi.totalGames, 18);
  assert.equal(yi.timelineGames, 3);
  assert.equal(yi.mostPopularItems.games, 3);
  assert.equal(yi.mostPopularItems.pickrate, 100);
  assert.deepEqual(state.buckets["11:JUNGLE"].items, {});
});

test("pruneStateForStorage backfills/clears legacy items, dedups seenMatchIds, and caps rune noise", () => {
  const state = createEmptyState("16.24");
  state.seenMatchIds = ["M1", "M2", "M1", "M3", "M2"];
  const runes = {};
  for (let i = 0; i < 320; i++) {
    runes[`8000:8300:${i}`] = {
      primaryStyleId: 8000,
      subStyleId: 8300,
      selectedPerkIds: [8008, 9111, 9104, 8014, 8304, 8347, 5005, 5008, 5001],
      games: i < 50 ? 100 - i : 1,
      wins: i < 50 ? 55 : i % 2,
    };
  }
  state.buckets["11:JUNGLE"] = {
    championId: 11,
    role: "JUNGLE",
    totalGames: 20,
    runes,
    items: {
      "3006|3153,3124,6672": {
        starterItems: [1102, 2003, 3340],
        boots: [3006],
        coreItems: [3153, 3124, 6672],
        situationalItems: [3091],
        games: 5,
        wins: 3,
      },
    },
    skills: {},
  };

  pruneStateForStorage(state);
  assert.deepEqual(state.seenMatchIds, ["M1", "M3", "M2"]);
  const b = state.buckets["11:JUNGLE"];
  assert.deepEqual(b.items, {});
  assert.equal(b.timelineGames, 5);
  assert.ok(b.slotStats.slot1["3153"].games === 5);
  assert.ok(Object.keys(b.runes).length <= 200);
  assert.ok("8000:8300:0" in b.runes);
});

test("keeps off-meta junglers like Sion and excludes non-jungle roles and pure non-junglers", () => {
  const match = {
    metadata: { matchId: "EUW1_ROSTER_1" },
    info: {
      gameVersion: "16.24.1",
      gameDuration: 1800,
      participants: [
        {
          participantId: 1,
          teamId: 100,
          championId: 14, // Sion (off-meta jungler -> KEEP)
          teamPosition: "JUNGLE",
          win: true,
          summoner1Id: 6,
          summoner2Id: 11,
          kills: 6,
          deaths: 2,
          assists: 10,
          totalMinionsKilled: 20,
          neutralMinionsKilled: 190,
          goldEarned: 13500,
          totalDamageDealtToChampions: 24000,
          visionScore: 30,
          challenges: { jungleCsBefore10Minutes: 58, dragonTakedowns: 3, riftHeraldTakedowns: 1, baronTakedowns: 1 },
        },
        {
          participantId: 2,
          teamId: 200,
          championId: 64, // Lee Sin (meta jungler -> KEEP)
          teamPosition: "JUNGLE",
          win: false,
          summoner1Id: 11,
          summoner2Id: 4,
          kills: 3,
          deaths: 5,
          assists: 4,
          totalMinionsKilled: 15,
          neutralMinionsKilled: 165,
          goldEarned: 11000,
          totalDamageDealtToChampions: 16000,
          visionScore: 22,
        },
        {
          participantId: 3,
          teamId: 100,
          championId: 16,
          teamPosition: "TOP",
          win: true,
        },
        {
          participantId: 4,
          teamId: 200,
          championId: 103,
          teamPosition: "MIDDLE",
          win: false,
        },
      ],
    },
  };

  let state = createEmptyState("16.24");
  state = mergeMatchIntoState(state, match, null, "16.24", LEGENDARY);
  const sorakaTroll = {
    metadata: { matchId: "EUW1_ROSTER_2" },
    info: {
      gameVersion: "16.24.1",
      gameDuration: 1500,
      participants: [
        { participantId: 1, teamId: 100, championId: 16, teamPosition: "JUNGLE", win: false },
      ],
    },
  };
  state = mergeMatchIntoState(state, sorakaTroll, null, "16.24", LEGENDARY);

  const feed = compileMetaFeed(state, "16.24.1");
  assert.equal(feed.region, "EUW1");
  assert.equal(feed.roleScope, "JUNGLE");
  assert.ok(feed.builds["14:JUNGLE"], "Sion jungle should be included");
  assert.ok(feed.builds["64:JUNGLE"], "Lee Sin jungle should be included");
  assert.equal(feed.builds["16:JUNGLE"], undefined, "Soraka jungle should be excluded");
  assert.equal(feed.builds["103:MIDDLE"], undefined, "Non-jungle roles should be excluded");
});

test("computes summoner spells, jungle pets, boots stats, benchmarks, and jungle matchups", () => {
  const match = {
    metadata: { matchId: "EUW1_DEEP_1" },
    info: {
      gameVersion: "16.24.1",
      gameDuration: 1800, // 30 mins
      participants: [
        {
          participantId: 1,
          teamId: 100,
          championId: 11, // Master Yi
          teamPosition: "JUNGLE",
          win: true,
          summoner1Id: 4, // Flash
          summoner2Id: 11, // Smite (normalized first!)
          kills: 10,
          deaths: 2,
          assists: 6,
          totalMinionsKilled: 30,
          neutralMinionsKilled: 180,
          goldEarned: 15000,
          totalDamageDealtToChampions: 30000,
          visionScore: 30,
          challenges: { jungleCsBefore10Minutes: 64, dragonTakedowns: 3, riftHeraldTakedowns: 1, baronTakedowns: 1 },
        },
        {
          participantId: 2,
          teamId: 200,
          championId: 64, // Lee Sin
          teamPosition: "JUNGLE",
          win: false,
          summoner1Id: 11,
          summoner2Id: 4,
          kills: 4,
          deaths: 6,
          assists: 5,
          totalMinionsKilled: 20,
          neutralMinionsKilled: 150,
          goldEarned: 11000,
          totalDamageDealtToChampions: 18000,
          visionScore: 24,
        },
      ],
    },
  };

  let state = createEmptyState("16.24");
  state = mergeMatchIntoState(state, match, makeTimeline([3153, 3124, 6672]), "16.24", LEGENDARY);
  const feed = compileMetaFeed(state, "16.24.1");
  const yi = feed.builds["11:JUNGLE"];
  assert.equal(yi.region, "EUW1");
  assert.equal(yi.winrate, 100);
  assert.equal(yi.summonerSpells[0].spell1Id, 11);
  assert.equal(yi.summonerSpells[0].spell2Id, 4);
  assert.equal(yi.junglePets[0].itemId, 1102);
  assert.equal(yi.bootsStats[0].itemId, 3006);
  assert.equal(yi.bootsStats[0].pickrate, 100);
  assert.equal(yi.benchmarks.avgCsPerMin, 7);
  assert.equal(yi.benchmarks.avgJungleCsAt10, 64);
  assert.equal(yi.benchmarks.kda, 8);
  assert.equal(yi.benchmarks.avgObjectiveTakedowns, 5);
  assert.equal(yi.bestMatchups[0].enemyChampionId, 64);
  assert.equal(yi.bestMatchups[0].winrate, 100);

  const lee = feed.builds["64:JUNGLE"];
  assert.equal(lee.worstMatchups[0].enemyChampionId, 11);
  assert.equal(lee.worstMatchups[0].winrate, 0);
});

test("tracks Oracle Lens (3364) & Control Ward (2055) purchase timings, ITEM_UNDO, and median histogram", () => {
  const m1 = makeMatch("EUW1_VIS_1", "16.24.1", true);
  m1.info.participants[0].visionWardsBoughtInGame = 3;
  const tl1 = makeTimeline([3153, 3124, 6672]);
  tl1.info.frames[0].events.push(
    // Accidental Oracle Lens click -> undone!
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3364, timestamp: 15000 },
    { type: "ITEM_UNDO", participantId: 1, beforeId: 3364, afterId: 3340, timestamp: 17000 },
    // Real Oracle Lens swap at 3:30 (210s)
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3364, timestamp: 210_000 },
    // Control Ward at 4:00 (240s)
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 2055, timestamp: 240_000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 2055, timestamp: 520_000 }
  );

  const m2 = makeMatch("EUW1_VIS_2", "16.24.1", false);
  m2.info.participants[0].visionWardsBoughtInGame = 1;
  const tl2 = makeTimeline([3153, 3124, 6672]);
  tl2.info.frames[0].events.push(
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 3364, timestamp: 270_000 },
    { type: "ITEM_PURCHASED", participantId: 1, itemId: 2055, timestamp: 300_000 }
  );

  // Match-only fast pass (no timeline) contributes match-level Control Ward stats
  const m3 = makeMatch("EUW1_VIS_3", "16.24.1", true);
  m3.info.participants[0].visionWardsBoughtInGame = 2;

  let state = createEmptyState("16.24");
  state = mergeMatchIntoState(state, m1, tl1, "16.24", LEGENDARY);
  state = mergeMatchIntoState(state, m2, tl2, "16.24", LEGENDARY);
  state = mergeMatchIntoState(state, m3, null, "16.24", LEGENDARY);

  // Verify extraction ignored undone Oracle purchase
  const ext = extractTimelineData(tl1, LEGENDARY);
  assert.equal(ext.visionByPid.get(1).firstOracleSec, 210);
  assert.equal(ext.visionByPid.get(1).firstControlWardSec, 240);
  assert.equal(ext.visionByPid.get(1).controlWardBuys, 2);

  // Prune keeps bucket.vision intact
  pruneStateForStorage(state);
  const feed = compileMetaFeed(state, "16.24.1");
  const vs = feed.builds["11:JUNGLE"].visionStats;
  assert.ok(vs, "visionStats should be emitted");
  assert.equal(vs.sampleMatchGames, 3);
  assert.equal(vs.sampleTimelineGames, 2);
  assert.equal(vs.oracleBuyRate, 100);
  assert.equal(vs.oracleMedianSeconds, 210); // weighted median of [210, 270]
  assert.equal(vs.oracleAvgSeconds, 240);
  assert.equal(vs.controlWardBuyRate, 100);
  assert.equal(vs.controlWardAvgPerGame, 2);
  assert.equal(vs.controlWardMedianSeconds, 240);
  assert.equal(vs.controlWardAvgFirstSeconds, 270);
});
