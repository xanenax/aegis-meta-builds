import fs from "node:fs";
import path from "node:path";
import {
  KNOWN_BOOTS,
  compileMetaFeed,
  createEmptyState,
  majorMinorPatch,
  mergeMatchIntoState,
} from "./aggregator.mjs";

const API_KEY = process.env.RIOT_API_KEY?.trim() || "";
const REGIONS = (process.env.RIOT_REGIONS || "euw1")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const TIERS = (process.env.RIOT_TIERS || "EMERALD,DIAMOND,MASTER")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const MAX_MATCHES = Math.max(5, Number(process.env.MAX_MATCHES_PER_RUN || "40"));
const MAX_PER_SEC = Math.max(1, Number(process.env.RATE_LIMIT_PER_SEC || "15"));
const MAX_PER_2MIN = Math.max(10, Number(process.env.RATE_LIMIT_PER_2MIN || "85"));

if (!API_KEY) {
  console.error("ERROR: RIOT_API_KEY environment variable is required.");
  process.exit(1);
}

function platformToRegional(platform) {
  if (["euw1", "eun1", "tr1", "ru", "me1"].includes(platform)) return "europe";
  if (["na1", "br1", "la1", "la2"].includes(platform)) return "americas";
  if (["kr", "jp1"].includes(platform)) return "asia";
  return "sea";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Per-host sliding-window limiters: europe, americas, and asia each have independent 100/2min buckets.
const hostTimestamps = new Map();

async function acquireRateSlot(url) {
  const host = new URL(url).host;
  let timestamps = hostTimestamps.get(host);
  if (!timestamps) {
    timestamps = [];
    hostTimestamps.set(host, timestamps);
  }
  while (true) {
    const now = Date.now();
    while (timestamps.length > 0 && now - timestamps[0] > 120_000) {
      timestamps.shift();
    }
    const lastSec = timestamps.filter((t) => now - t < 1000).length;
    if (lastSec < MAX_PER_SEC && timestamps.length < MAX_PER_2MIN) {
      timestamps.push(now);
      return;
    }
    await sleep(lastSec >= MAX_PER_SEC ? 250 : 1200);
  }
}

async function riotGet(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await acquireRateSlot(url);
    const res = await fetch(url, {
      headers: { "X-Riot-Token": API_KEY },
    });
    if (res.status === 429) {
      const retry = Math.max(2, Number(res.headers.get("retry-after") || "5"));
      console.warn(`Rate limited (429), sleeping ${retry}s...`);
      await sleep(retry * 1000);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Riot API auth error (${res.status}). Check RIOT_API_KEY.`);
    }
    if (!res.ok) return null;
    return res.json();
  }
  return null;
}

async function loadDDragonInfo() {
  const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json")).json();
  const ddragonVersion = versions[0];
  const itemsJson = await (
    await fetch(`https://ddragon.leagueoflegends.com/cdn/${ddragonVersion}/data/en_US/item.json`)
  ).json();

  const legendarySet = new Set();
  for (const [idStr, item] of Object.entries(itemsJson.data || {})) {
    const id = Number(idStr);
    const gold = Number(item?.gold?.total || 0);
    const tags = item?.tags || [];
    const skip =
      KNOWN_BOOTS.has(id) ||
      tags.includes("Consumable") ||
      tags.includes("Trinket");
    if (!skip && gold >= 2100) {
      legendarySet.add(id);
    }
  }
  return { ddragonVersion, patch: majorMinorPatch(ddragonVersion), legendarySet };
}

async function collectRegion(platform, maxForRegion, patch, existingSeenIds) {
  const regional = platformToRegional(platform);
  const queuedSet = new Set();
  const puuidQueue = [];
  const seenIds = new Set(existingSeenIds);
  const collected = [];
  const skippedIds = [];

  const enqueue = (p) => {
    if (typeof p === "string" && p.length > 0 && !queuedSet.has(p) && puuidQueue.length < 250) {
      queuedSet.add(p);
      puuidQueue.push(p);
    }
  };

  for (const tier of TIERS) {
    if (puuidQueue.length >= 120) break;
    const page = 1 + (Math.floor(Date.now() / 1_800_000) % 10);
    const leagueUrl =
      tier === "MASTER" || tier === "GRANDMASTER" || tier === "CHALLENGER"
        ? `https://${platform}.api.riotgames.com/lol/league/v4/masterleagues/by-queue/RANKED_SOLO_5x5`
        : `https://${platform}.api.riotgames.com/lol/league/v4/entries/RANKED_SOLO_5x5/${tier}/I?page=${page}`;

    const leagueData = await riotGet(leagueUrl);
    const entries = (Array.isArray(leagueData) ? leagueData : leagueData?.entries || []).slice();
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
    for (const e of entries.slice(0, 40)) {
      enqueue(e?.puuid);
    }
  }

  let qIdx = 0;
  while (qIdx < puuidQueue.length && collected.length < maxForRegion) {
    const puuid = puuidQueue[qIdx++];
    const idsUrl = `https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=420&count=8`;
    const matchIds = await riotGet(idsUrl);
    if (!Array.isArray(matchIds)) continue;

    for (const matchId of matchIds) {
      if (collected.length >= maxForRegion) break;
      if (seenIds.has(matchId)) continue;
      seenIds.add(matchId);

      const matchJson = await riotGet(
        `https://${regional}.api.riotgames.com/lol/match/v5/matches/${matchId}`
      );
      if (!matchJson) continue;

      const gv = matchJson?.info?.gameVersion || "";
      const dur = Number(matchJson?.info?.gameDuration || 0);
      if ((gv && majorMinorPatch(gv) !== patch) || (dur > 0 && dur < 300)) {
        skippedIds.push(matchId);
        continue;
      }

      for (const p of matchJson?.info?.participants || []) {
        enqueue(p?.puuid);
      }

      // Hybrid fast pass: fetch /timeline on every 2nd match (exact buy/skill order + 2x rune/item volume!)
      let timelineJson = null;
      if (collected.length % 2 === 0) {
        timelineJson = await riotGet(
          `https://${regional}.api.riotgames.com/lol/match/v5/matches/${matchId}/timeline`
        );
      }

      collected.push({ matchId, matchJson, timelineJson });
      if (collected.length % 15 === 0 || collected.length === maxForRegion) {
        console.log(`[${platform}] Collected ${collected.length}/${maxForRegion} matches`);
      }
    }
  }

  return { platform, collected, skippedIds };
}

async function main() {
  const { ddragonVersion, patch, legendarySet } = await loadDDragonInfo();
  console.log(`Patch ${patch} (DDragon ${ddragonVersion}) • ${legendarySet.size} legendary items`);

  const statePath = path.resolve("state/raw-state.json");
  let state = createEmptyState(patch);
  if (fs.existsSync(statePath)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (loaded.patch === patch) {
        state = loaded;
        console.log(`Loaded existing state for patch ${patch} (${state.totalMatches} matches).`);
      } else {
        console.log(`New patch detected (${loaded.patch} -> ${patch}). Resetting state cleanly.`);
      }
    } catch {
      console.warn("Could not parse raw-state.json, starting fresh.");
    }
  }

  const maxPerRegion = Math.max(15, Math.ceil(MAX_MATCHES / Math.max(1, REGIONS.length)));
  const existingSeenIds = new Set(state.seenMatchIds);
  const results = await Promise.all(
    REGIONS.map((platform) => collectRegion(platform, maxPerRegion, patch, existingSeenIds))
  );

  let processedThisRun = 0;
  for (const res of results) {
    for (const id of res.skippedIds) {
      state.seenMatchIds.push(id);
    }
    for (const item of res.collected) {
      const before = state.totalMatches;
      state = mergeMatchIntoState(state, item.matchJson, item.timelineJson, patch, legendarySet);
      if (state.totalMatches > before) processedThisRun += 1;
    }
  }
  if (state.seenMatchIds.length > 50000) {
    state.seenMatchIds = state.seenMatchIds.slice(-50000);
  }

  fs.mkdirSync(path.resolve("state"), { recursive: true });
  fs.mkdirSync(path.resolve("public"), { recursive: true });

  const feed = compileMetaFeed(state, ddragonVersion);
  fs.writeFileSync(statePath, JSON.stringify(state));
  fs.writeFileSync(path.resolve("public/meta-builds.json"), JSON.stringify(feed));
  fs.writeFileSync(
    path.resolve("public/status.json"),
    JSON.stringify(
      {
        patch: feed.patch,
        ddragonVersion: feed.ddragonVersion,
        generatedAt: feed.generatedAt,
        totalMatchesAnalyzed: feed.totalMatchesAnalyzed,
        championRolesCount: Object.keys(feed.builds).length,
      },
      null,
      2
    )
  );

  console.log(
    `Done: ${processedThisRun} new matches, ${state.totalMatches} total on patch ${patch}, ${Object.keys(feed.builds).length} champion/role builds written to public/meta-builds.json.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
