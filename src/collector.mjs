import fs from "node:fs";
import path from "node:path";
import {
  KNOWN_BOOTS,
  REGION_SCOPE,
  ROLE_SCOPE,
  STATE_VERSION,
  compileMetaFeed,
  createEmptyState,
  majorMinorPatch,
  mergeMatchIntoState,
  pruneStateForStorage,
} from "./aggregator.mjs";
import { JUNGLE_ROSTER_KEYS } from "./jungleRoster.mjs";

const API_KEY = process.env.RIOT_API_KEY?.trim() || "";
const REGIONS = (process.env.RIOT_REGIONS || "euw1")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const TIERS = (process.env.RIOT_TIERS || "CHALLENGER,GRANDMASTER,MASTER,DIAMOND,EMERALD")
  .split(",")
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const MAX_MATCHES = Math.max(20, Number(process.env.MAX_MATCHES_PER_RUN || "2000"));
const MAX_RUNTIME_MINUTES = Math.max(2, Number(process.env.MAX_RUNTIME_MINUTES || "25"));
const TIMELINE_EVERY_N = Math.max(1, Number(process.env.TIMELINE_EVERY_N || "3"));
const RATE_LIMIT_PER_SEC = Math.max(1, Number(process.env.RATE_LIMIT_PER_SEC || "16"));
const RATE_LIMIT_PER_2MIN = Math.max(10, Number(process.env.RATE_LIMIT_PER_2MIN || "94"));
const CONCURRENCY_PER_REGION = Math.max(1, Math.min(8, Number(process.env.CONCURRENCY_PER_REGION || "4")));

const WINDOW_2MIN_MS = 121_000; // 1s safety buffer over Riot's 120s window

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
// Per-host sliding-window limiters: europe, americas, asia, and sea each have independent 100/2min buckets.
const hostTimestamps = new Map();

function getHostTimestamps(url) {
  const host = new URL(url).host;
  let timestamps = hostTimestamps.get(host);
  if (!timestamps) {
    timestamps = [];
    hostTimestamps.set(host, timestamps);
  }
  return timestamps;
}

function syncHostWindow(url, serverCount2Min) {
  const timestamps = getHostTimestamps(url);
  const now = Date.now();
  while (timestamps.length > 0 && now - timestamps[0] > WINDOW_2MIN_MS) {
    timestamps.shift();
  }
  const target = Math.min(RATE_LIMIT_PER_2MIN + 10, serverCount2Min);
  while (timestamps.length < target) {
    timestamps.push(now);
  }
}

async function acquireRateSlot(url, deadline) {
  const timestamps = getHostTimestamps(url);
  while (true) {
    if (Date.now() >= deadline) return false;
    const now = Date.now();
    while (timestamps.length > 0 && now - timestamps[0] > WINDOW_2MIN_MS) {
      timestamps.shift();
    }
    let lastSec = 0;
    for (let i = timestamps.length - 1; i >= 0; i--) {
      if (now - timestamps[i] < 1000) lastSec += 1;
      else break;
    }
    if (lastSec < RATE_LIMIT_PER_SEC && timestamps.length < RATE_LIMIT_PER_2MIN) {
      timestamps.push(now);
      return true;
    }
    const waitMs =
      lastSec >= RATE_LIMIT_PER_SEC
        ? Math.max(120, 1020 - (now - timestamps[timestamps.length - lastSec]))
        : Math.max(250, Math.min(3000, WINDOW_2MIN_MS - (now - timestamps[0]) + 50));
    if (now + waitMs >= deadline) return false;
    await sleep(waitMs);
  }
}

async function riotGet(url, deadline) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const okSlot = await acquireRateSlot(url, deadline);
    if (!okSlot) return null;

    let res;
    try {
      res = await fetch(url, {
        headers: { "X-Riot-Token": API_KEY },
      });
    } catch (err) {
      console.warn(`Fetch error on attempt ${attempt + 1}: ${err?.message || err}`);
      if (Date.now() + 1500 >= deadline) return null;
      await sleep(1500);
      continue;
    }

    const countHeader = res.headers.get("x-app-rate-limit-count");
    if (countHeader) {
      const m = countHeader.match(/(\d+):120/);
      if (m) syncHostWindow(url, Number(m[1]));
    }

    if (res.status === 429) {
      const retry = Math.max(2, Number(res.headers.get("retry-after") || "4")) + 1;
      console.warn(`[${new URL(url).host}] Rate limited (429), sleeping ${retry}s...`);
      if (Date.now() + retry * 1000 >= deadline) return null;
      await sleep(retry * 1000);
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Riot API auth error (${res.status}). Check RIOT_API_KEY.`);
    }
    if (!res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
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

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

async function collectRegion(
  platform,
  maxForRegion,
  patch,
  existingSeenIds,
  timelineGamesByChamp,
  deadline
) {
  const regional = platformToRegional(platform);
  const startTimeSec = Math.floor(Date.now() / 1000) - 14 * 86400;
  const regionStart = Date.now();
  const queuedSet = new Set();
  const activePuuids = [];
  const seedPuuids = [];
  const regionSeen = new Set(); // Local visited tracker so we never clone 250k existingSeenIds per region
  const localTlCounts = new Map(timelineGamesByChamp);
  const collected = [];
  const skippedIds = [];
  let assignedCount = 0;
  let timelineCount = 0;
  let lastLoggedAt = 0;

  const enqueueSeed = (p) => {
    if (typeof p === "string" && p.length > 0 && !queuedSet.has(p) && queuedSet.size < 3000) {
      queuedSet.add(p);
      seedPuuids.push(p);
    }
  };

  const enqueueActive = (p) => {
    if (typeof p === "string" && p.length > 0 && !queuedSet.has(p) && queuedSet.size < 3000) {
      queuedSet.add(p);
      activePuuids.push(p);
    }
  };

  // Seed across rotating divisions/pages for Emerald+, Diamond+, and Master+
  const divisions = ["I", "II", "III", "IV"];
  const slot = Math.floor(Date.now() / 1_800_000);
  for (let tIdx = 0; tIdx < TIERS.length; tIdx++) {
    if (Date.now() >= deadline) break;
    const tier = TIERS[tIdx];
    const div = divisions[(slot + tIdx) % divisions.length];
    const page = 1 + ((slot + tIdx) % 8);
    const leagueUrl =
      tier === "CHALLENGER"
        ? `https://${platform}.api.riotgames.com/lol/league/v4/challengerleagues/by-queue/RANKED_SOLO_5x5`
        : tier === "GRANDMASTER"
        ? `https://${platform}.api.riotgames.com/lol/league/v4/grandmasterleagues/by-queue/RANKED_SOLO_5x5`
        : tier === "MASTER"
        ? `https://${platform}.api.riotgames.com/lol/league/v4/masterleagues/by-queue/RANKED_SOLO_5x5`
        : `https://${platform}.api.riotgames.com/lol/league/v4/entries/RANKED_SOLO_5x5/${tier}/${div}?page=${page}`;

    const leagueData = await riotGet(leagueUrl, deadline);
    const entries = (Array.isArray(leagueData) ? leagueData : leagueData?.entries || []).slice();
    shuffleInPlace(entries);
    for (const e of entries.slice(0, 35)) {
      enqueueSeed(e?.puuid);
    }
  }

  let activeIdx = 0;
  let seedIdx = 0;
  while (collected.length < maxForRegion && Date.now() < deadline) {
    let puuid = null;
    if (activeIdx < activePuuids.length) {
      puuid = activePuuids[activeIdx++];
    } else if (seedIdx < seedPuuids.length) {
      puuid = seedPuuids[seedIdx++];
    } else {
      break;
    }

    const idsUrl = `https://${regional}.api.riotgames.com/lol/match/v5/matches/by-puuid/${puuid}/ids?queue=420&startTime=${startTimeSec}&count=100`;
    const matchIds = await riotGet(idsUrl, deadline);
    if (!Array.isArray(matchIds) || matchIds.length === 0) continue;

    // Filter unseen IDs while preserving Riot's newest-first ordering
    const candidateIds = [];
    for (const matchId of matchIds) {
      if (existingSeenIds.has(matchId) || regionSeen.has(matchId)) continue;
      regionSeen.add(matchId);
      candidateIds.push(matchId);
    }

    let hitOldPatch = false;
    for (let i = 0; i < candidateIds.length; i += CONCURRENCY_PER_REGION) {
      if (collected.length >= maxForRegion || Date.now() >= deadline || hitOldPatch) break;
      const chunk = candidateIds.slice(i, i + CONCURRENCY_PER_REGION);

      const batchResults = await Promise.all(
        chunk.map(async (matchId) => {
          const matchJson = await riotGet(
            `https://${regional}.api.riotgames.com/lol/match/v5/matches/${matchId}`,
            deadline
          );
          if (!matchJson) return { matchId, status: "empty" };

          const gv = matchJson?.info?.gameVersion || "";
          if (gv && majorMinorPatch(gv) !== patch) {
            return { matchId, status: "old_patch" };
          }

          const dur = Number(matchJson?.info?.gameDuration || 0);
          if (dur > 0 && dur < 300) {
            return { matchId, status: "short" };
          }

          const participants = matchJson?.info?.participants || [];
          const jglChamps = participants
            .filter((p) => String(p?.teamPosition || "").toUpperCase() === "JUNGLE")
            .map((p) => Number(p?.championId || 0))
            .filter((cid) => cid > 0 && JUNGLE_ROSTER_KEYS.has(cid));
          const needsRareChampTimeline = jglChamps.some(
            (cid) => (localTlCounts.get(cid) || 0) < 80
          );
          const needTimeline =
            needsRareChampTimeline || assignedCount % TIMELINE_EVERY_N === 0;
          assignedCount += 1;
          let timelineJson = null;
          if (needTimeline && Date.now() < deadline) {
            timelineJson = await riotGet(
              `https://${regional}.api.riotgames.com/lol/match/v5/matches/${matchId}/timeline`,
              deadline
            );
            if (timelineJson) {
              for (const cid of jglChamps) {
                localTlCounts.set(cid, (localTlCounts.get(cid) || 0) + 1);
              }
            }
          }

          return { matchId, status: "ok", matchJson, timelineJson };
        })
      );

      for (const item of batchResults) {
        if (item.status === "old_patch") {
          hitOldPatch = true;
          skippedIds.push(item.matchId);
        } else if (item.status === "short") {
          skippedIds.push(item.matchId);
        } else if (item.status === "ok") {
          const parts = item.matchJson?.info?.participants || [];
          // Enqueue the two junglers FIRST so the EUW1 crawl stays focused on active junglers
          for (const p of parts) {
            if (String(p?.teamPosition || "").toUpperCase() === "JUNGLE") {
              enqueueActive(p?.puuid);
            }
          }
          for (const p of parts) {
            if (String(p?.teamPosition || "").toUpperCase() !== "JUNGLE") {
              enqueueActive(p?.puuid);
            }
          }
          if (item.timelineJson) timelineCount += 1;
          collected.push({
            matchId: item.matchId,
            matchJson: item.matchJson,
            timelineJson: item.timelineJson,
          });
        }
      }

      if (collected.length - lastLoggedAt >= 50) {
        lastLoggedAt = collected.length;
        const elapsedMin = ((Date.now() - regionStart) / 60_000).toFixed(1);
        console.log(
          `[${platform}] ${collected.length} matches (timeline: ${timelineCount}, skipped: ${skippedIds.length}, elapsed: ${elapsedMin}m)`
        );
      }
    }
  }

  const elapsedMin = ((Date.now() - regionStart) / 60_000).toFixed(1);
  console.log(
    `[${platform}] Finished: ${collected.length} matches (timeline: ${timelineCount}, skipped: ${skippedIds.length}, elapsed: ${elapsedMin}m)`
  );
  return { platform, collected, skippedIds, timelineCount };
}

async function main() {
  const { ddragonVersion, patch, legendarySet } = await loadDDragonInfo();
  const deadline = Date.now() + MAX_RUNTIME_MINUTES * 60_000;
  console.log(
    `Patch ${patch} (DDragon ${ddragonVersion}) • ${legendarySet.size} legendary items • regions=${REGIONS.join(",")} • target=${MAX_MATCHES} • budget=${MAX_RUNTIME_MINUTES}m • timeline=1/${TIMELINE_EVERY_N} • limit=${RATE_LIMIT_PER_2MIN}/2m per cluster`
  );

  const statePath = path.resolve("state/raw-state.json");
  let state = createEmptyState(patch);
  if (fs.existsSync(statePath)) {
    try {
      const loaded = JSON.parse(fs.readFileSync(statePath, "utf8"));
      if (loaded.patch === patch && loaded.stateVersion === STATE_VERSION) {
        state = loaded;
        console.log(
          `Loaded existing EUW1 Jungle state v${STATE_VERSION} for patch ${patch} (${state.totalMatches} matches).`
        );
      } else {
        console.log(
          `Resetting state cleanly (patch ${loaded.patch} -> ${patch}, v${loaded.stateVersion ?? 1} -> v${STATE_VERSION}).`
        );
      }
    } catch {
      console.warn("Could not parse raw-state.json, starting fresh.");
    }
  }

  const timelineGamesByChamp = new Map();
  for (const b of Object.values(state.buckets || {})) {
    if (b?.role === ROLE_SCOPE && b?.championId > 0) {
      timelineGamesByChamp.set(b.championId, Number(b.timelineGames || 0));
    }
  }

  const seenSet = new Set(state.seenMatchIds || []);
  const maxPerRegion = Math.max(20, Math.ceil(MAX_MATCHES / Math.max(1, REGIONS.length)));
  const results = await Promise.all(
    REGIONS.map((platform) =>
      collectRegion(platform, maxPerRegion, patch, seenSet, timelineGamesByChamp, deadline)
    )
  );

  let processedThisRun = 0;
  let timelineThisRun = 0;
  for (const res of results) {
    timelineThisRun += res.timelineCount;
    for (const id of res.skippedIds) {
      if (!seenSet.has(id)) {
        seenSet.add(id);
        state.seenMatchIds.push(id);
      }
    }
    for (const item of res.collected) {
      const before = state.totalMatches;
      state = mergeMatchIntoState(state, item.matchJson, item.timelineJson, patch, legendarySet, seenSet);
      if (state.totalMatches > before) processedThisRun += 1;
    }
  }

  state = pruneStateForStorage(state);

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
        region: REGION_SCOPE,
        roleScope: ROLE_SCOPE,
        ddragonVersion: feed.ddragonVersion,
        generatedAt: feed.generatedAt,
        totalMatchesAnalyzed: feed.totalMatchesAnalyzed,
        matchesAddedLastRun: processedThisRun,
        timelineMatchesLastRun: timelineThisRun,
        championRolesCount: Object.keys(feed.builds).length,
      },
      null,
      2
    )
  );

  console.log(
    `Done: +${processedThisRun} new matches (${timelineThisRun} timelines), ${state.totalMatches} total on patch ${patch} (${state.totalMatches * 10} champion-games), ${Object.keys(feed.builds).length} champion/role builds written.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
