export const KNOWN_BOOTS = new Set([3006, 3009, 3010, 3020, 3047, 3111, 3117, 3158]);
export const VALID_ROLES = new Set(["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"]);
export const MAX_SEEN_MATCH_IDS = 250_000;
const ROLE_DEFAULT_STARTER = {
  TOP: [1054, 2003, 3340],
  JUNGLE: [1102, 2003, 3340],
  MIDDLE: [1056, 2003, 3340],
  BOTTOM: [1055, 2003, 3340],
  UTILITY: [3865, 2003, 3340],
};

/**
 * Wilson score lower bound (z = 1.28155 ~ 80% confidence) so 1-game 100% WR flukes
 * never beat reliable high-sample builds in "Highest Winrate" mode.
 */
export function wilsonLowerBound(wins, games) {
  if (!games || games <= 0) return 0;
  const p = wins / games;
  const z = 1.28155;
  const z2 = z * z;
  const denom = 1 + z2 / games;
  const center = p + z2 / (2 * games);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * games)) / games);
  return Math.max(0, (center - margin) / denom);
}

export function majorMinorPatch(version) {
  const parts = String(version || "").split(".");
  return parts.length >= 2 ? `${parts[0]}.${parts[1]}` : String(version || "");
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

export function extractParticipantRunes(participant) {
  const styles = participant?.perks?.styles;
  if (!Array.isArray(styles) || styles.length < 2) return null;
  const primary = styles[0];
  const sub = styles[1];
  const primaryStyleId = Number(primary?.style || 0);
  const subStyleId = Number(sub?.style || 0);
  if (!primaryStyleId || !subStyleId) return null;

  const selectedPerkIds = [];
  for (const s of [primary, sub]) {
    for (const sel of s?.selections || []) {
      const id = Number(sel?.perk || 0);
      if (id > 0) selectedPerkIds.push(id);
    }
  }
  const sp = participant?.perks?.statPerks;
  if (sp) {
    for (const slot of ["offense", "flex", "defense"]) {
      const id = Number(sp[slot] || 0);
      if (id > 0) selectedPerkIds.push(id);
    }
  }
  if (selectedPerkIds.length !== 9) return null;
  return { primaryStyleId, subStyleId, selectedPerkIds };
}

export function computeSkillPriority(order) {
  const counts = { Q: 0, W: 0, E: 0 };
  const maxedAt = {
    Q: Number.MAX_SAFE_INTEGER,
    W: Number.MAX_SAFE_INTEGER,
    E: Number.MAX_SAFE_INTEGER,
  };
  for (let i = 0; i < order.length; i++) {
    const s = order[i];
    if (s === "Q" || s === "W" || s === "E") {
      counts[s] += 1;
      if (counts[s] === 5 && maxedAt[s] === Number.MAX_SAFE_INTEGER) {
        maxedAt[s] = i;
      }
    }
  }
  const ranked = ["Q", "W", "E"].sort((a, b) => {
    if (maxedAt[a] !== maxedAt[b]) return maxedAt[a] - maxedAt[b];
    return counts[b] - counts[a];
  });
  return `R > ${ranked[0]} > ${ranked[1]} > ${ranked[2]}`;
}

export function padSkillOrderTo18(order, priority) {
  const result = Array.isArray(order) ? order.slice(0, 18) : [];
  const counts = { Q: 0, W: 0, E: 0, R: 0 };
  for (const s of result) {
    if (counts[s] !== undefined) counts[s] += 1;
  }
  const parsed = String(priority || "R > Q > E > W")
    .split(">")
    .map((x) => x.trim().toUpperCase())
    .filter((x) => x === "Q" || x === "W" || x === "E");
  const prioList = parsed.length === 3 ? parsed : ["Q", "E", "W"];

  while (result.length < 18) {
    const lvl = result.length + 1;
    if ((lvl === 6 || lvl === 11 || lvl === 16) && counts.R < 3) {
      result.push("R");
      counts.R += 1;
      continue;
    }
    const maxR = lvl >= 16 ? 3 : lvl >= 11 ? 2 : lvl >= 6 ? 1 : 0;
    if (counts.R < maxR) {
      result.push("R");
      counts.R += 1;
      continue;
    }
    let picked = null;
    for (const s of prioList) {
      if (counts[s] < 5) {
        picked = s;
        break;
      }
    }
    if (!picked) picked = prioList[2];
    result.push(picked);
    counts[picked] = (counts[picked] || 0) + 1;
  }
  return result;
}

function ensureSlotStats(bucket) {
  const hasLegacyItems = bucket.items && Object.keys(bucket.items).length > 0;
  if (!bucket.slotStats) {
    const ss = {
      starters: {},
      boots: {},
      slot1: {},
      slot2: {},
      slot3Plus: {},
      allLegendaries: {},
    };
    let legacyTimelineGames = 0;
    // Backfill from legacy bucket.items so older cached matches are never lost
    for (const legacy of Object.values(bucket.items || {})) {
      const g = Number(legacy?.games || 0);
      const w = Number(legacy?.wins || 0);
      if (g <= 0) continue;
      legacyTimelineGames += g;
      const addWeighted = (map, key, payload) => {
        const cur = map[key] || { ...payload, games: 0, wins: 0 };
        cur.games += g;
        cur.wins += w;
        map[key] = cur;
      };
      if (Array.isArray(legacy.starterItems) && legacy.starterItems.length > 0) {
        addWeighted(ss.starters, legacy.starterItems.join(","), { items: legacy.starterItems });
      }
      if (Array.isArray(legacy.boots) && legacy.boots[0]) {
        addWeighted(ss.boots, String(legacy.boots[0]), { id: legacy.boots[0] });
      }
      const core = Array.isArray(legacy.coreItems) ? legacy.coreItems : [];
      if (core[0]) addWeighted(ss.slot1, String(core[0]), { id: core[0] });
      if (core[1]) addWeighted(ss.slot2, String(core[1]), { id: core[1] });
      for (const id of core.slice(2)) {
        addWeighted(ss.slot3Plus, String(id), { id });
      }
      for (const id of [...core, ...(legacy.situationalItems || [])]) {
        if (id > 0) addWeighted(ss.allLegendaries, String(id), { id });
      }
    }
    bucket.slotStats = ss;
    if (bucket.timelineGames === undefined) {
      bucket.timelineGames = legacyTimelineGames;
    }
    if (hasLegacyItems) {
      bucket.items = {};
    }
  } else {
    if (!bucket.slotStats.slot2) {
      bucket.slotStats.slot2 = {};
      for (const legacy of Object.values(bucket.items || {})) {
        const g = Number(legacy?.games || 0);
        const w = Number(legacy?.wins || 0);
        const c1 = legacy?.coreItems?.[1];
        if (g > 0 && c1) {
          const cur = bucket.slotStats.slot2[String(c1)] || { id: c1, games: 0, wins: 0 };
          cur.games += g;
          cur.wins += w;
          bucket.slotStats.slot2[String(c1)] = cur;
        }
      }
    }
    if ("corePairs" in bucket.slotStats) {
      delete bucket.slotStats.corePairs;
    }
    if (bucket.timelineGames === undefined) {
      bucket.timelineGames = Object.values(bucket.slotStats.slot1 || {}).reduce(
        (sum, entry) => sum + Number(entry?.games || 0),
        0
      );
    }
    if (hasLegacyItems) {
      bucket.items = {};
    }
  }
  return bucket.slotStats;
}

function bumpCounter(map, key, payload, win) {
  const cur = map[key] || { ...payload, games: 0, wins: 0 };
  cur.games += 1;
  if (win) cur.wins += 1;
  map[key] = cur;
}

/**
 * Extracts chronological ITEM_PURCHASED buy order (starter, tier-2 boots, legendary 1->2->3+)
 * and exact Level 1-18 SKILL_LEVEL_UP sequence per participantId from Riot match-v5 timeline.
 */
export function extractTimelineData(timeline, legendarySet) {
  const itemsByPid = new Map();
  const skillsByPid = new Map();
  const frames = timeline?.info?.frames || [];

  for (const frame of frames) {
    for (const ev of frame?.events || []) {
      const pid = Number(ev?.participantId || 0);
      if (pid <= 0) continue;

      if (ev.type === "ITEM_PURCHASED") {
        const itemId = Number(ev.itemId || 0);
        const ts = Number(ev.timestamp || 0);
        if (itemId <= 0) continue;

        let rec = itemsByPid.get(pid);
        if (!rec) {
          rec = { starter: [], boots: [], legendaries: [] };
          itemsByPid.set(pid, rec);
        }

        if (
          ts <= 120_000 &&
          rec.starter.length < 3 &&
          !rec.starter.includes(itemId) &&
          !KNOWN_BOOTS.has(itemId)
        ) {
          rec.starter.push(itemId);
        }

        if (KNOWN_BOOTS.has(itemId) && rec.boots.length === 0) {
          rec.boots.push(itemId);
        } else if (legendarySet.has(itemId) && !rec.legendaries.includes(itemId)) {
          rec.legendaries.push(itemId);
        }
      } else if (ev.type === "SKILL_LEVEL_UP") {
        const skill =
          ev.skillSlot === 1 ? "Q" : ev.skillSlot === 2 ? "W" : ev.skillSlot === 3 ? "E" : ev.skillSlot === 4 ? "R" : null;
        if (!skill) continue;
        let arr = skillsByPid.get(pid);
        if (!arr) {
          arr = [];
          skillsByPid.set(pid, arr);
        }
        if (arr.length < 18) arr.push(skill);
      }
    }
  }

  return { itemsByPid, skillsByPid };
}

export function createEmptyState(patch) {
  return {
    patch,
    totalMatches: 0,
    seenMatchIds: [],
    buckets: {}, // "{champId}:{ROLE}" -> { championId, role, totalGames, runes, items, skills }
  };
}

/**
 * Incrementally merges a single match + timeline into state.
 * Automatically resets state if a new major.minor patch is encountered.
 * Accepts an optional `seenSet` (Set) for O(1) duplicate checks at high scale.
 */
export function mergeMatchIntoState(
  state,
  matchJson,
  timelineJson,
  currentPatch,
  legendarySet,
  seenSet = null
) {
  const targetPatch = majorMinorPatch(currentPatch);
  if (state.patch && majorMinorPatch(state.patch) !== targetPatch) {
    state = createEmptyState(targetPatch);
    if (seenSet) seenSet.clear();
  }
  state.patch = targetPatch;

  const matchId = matchJson?.metadata?.matchId;
  if (matchId && (seenSet ? seenSet.has(matchId) : state.seenMatchIds.includes(matchId))) {
    return state;
  }

  const gameVersion = matchJson?.info?.gameVersion || "";
  if (gameVersion && majorMinorPatch(gameVersion) !== targetPatch) {
    return state;
  }

  const duration = Number(matchJson?.info?.gameDuration || 0);
  if (duration > 0 && duration < 300) {
    if (matchId) {
      state.seenMatchIds.push(matchId);
      seenSet?.add(matchId);
    }
    return state;
  }

  const participants = matchJson?.info?.participants;
  if (!Array.isArray(participants) || participants.length === 0) {
    return state;
  }

  const hasTimeline = Boolean(timelineJson && Array.isArray(timelineJson?.info?.frames));
  const { itemsByPid, skillsByPid } = hasTimeline
    ? extractTimelineData(timelineJson, legendarySet)
    : { itemsByPid: new Map(), skillsByPid: new Map() };

  for (const p of participants) {
    const championId = Number(p?.championId || 0);
    if (championId <= 0) continue;
    const rawRole = String(p?.teamPosition || "").toUpperCase();
    if (!VALID_ROLES.has(rawRole)) continue;
    const win = Boolean(p?.win);
    const pid = Number(p?.participantId || 0);

    const bKey = `${championId}:${rawRole}`;
    let bucket = state.buckets[bKey];
    if (!bucket) {
      bucket = {
        championId,
        role: rawRole,
        totalGames: 0,
        timelineGames: 0,
        runes: {},
        items: {},
        skills: {},
        slotStats: {
          starters: {},
          boots: {},
          slot1: {},
          slot2: {},
          slot3Plus: {},
          allLegendaries: {},
        },
      };
      state.buckets[bKey] = bucket;
    }
    bucket.totalGames += 1;
    const ss = ensureSlotStats(bucket);

    // 1. Runes
    const runes = extractParticipantRunes(p);
    if (runes) {
      const rKey = `${runes.primaryStyleId}:${runes.subStyleId}:${runes.selectedPerkIds.join(",")}`;
      const cur = bucket.runes[rKey] || { ...runes, games: 0, wins: 0 };
      cur.games += 1;
      if (win) cur.wins += 1;
      bucket.runes[rKey] = cur;
    }

    // 2. Items (exact chronological purchase order when timeline present, else final-inventory fast pass)
    const tlItems = itemsByPid.get(pid);
    if (tlItems && tlItems.legendaries.length > 0) {
      const starterItems = tlItems.starter.length > 0 ? tlItems.starter : ROLE_DEFAULT_STARTER[rawRole];
      const boots = tlItems.boots;

      bucket.timelineGames = (bucket.timelineGames || 0) + 1;
      bumpCounter(ss.starters, starterItems.join(","), { items: starterItems }, win);
      for (const bId of boots.slice(0, 1)) {
        bumpCounter(ss.boots, String(bId), { id: bId }, win);
      }
      if (tlItems.legendaries[0]) {
        bumpCounter(ss.slot1, String(tlItems.legendaries[0]), { id: tlItems.legendaries[0] }, win);
      }
      if (tlItems.legendaries[1]) {
        bumpCounter(ss.slot2, String(tlItems.legendaries[1]), { id: tlItems.legendaries[1] }, win);
      }
      for (const id of tlItems.legendaries.slice(2, 4)) {
        bumpCounter(ss.slot3Plus, String(id), { id }, win);
      }
      for (const id of tlItems.legendaries) {
        bumpCounter(ss.allLegendaries, String(id), { id }, win);
      }
    } else if (!hasTimeline) {
      // Match-only fast pass: massively expands rune, boots & legendary sample volume at 1 API call/match
      const seenItems = new Set();
      let bootFound = false;
      for (let slot = 0; slot <= 5; slot++) {
        const id = Number(p?.[`item${slot}`] || 0);
        if (id <= 0 || seenItems.has(id)) continue;
        seenItems.add(id);
        if (KNOWN_BOOTS.has(id) && !bootFound) {
          bootFound = true;
          bumpCounter(ss.boots, String(id), { id }, win);
        } else if (legendarySet.has(id)) {
          bumpCounter(ss.allLegendaries, String(id), { id }, win);
        }
      }
    }

    // 3. Skill order (require >= 13 levels so early FF games never skew max priority)
    const order = skillsByPid.get(pid);
    if (order && order.length >= 13) {
      const priority = computeSkillPriority(order);
      const cur = bucket.skills[priority] || { priority, order, games: 0, wins: 0 };
      cur.games += 1;
      if (win) cur.wins += 1;
      if (order.length > cur.order.length) cur.order = order;
      bucket.skills[priority] = cur;
    }
  }

  state.totalMatches += 1;
  if (matchId) {
    state.seenMatchIds.push(matchId);
    seenSet?.add(matchId);
    if (state.seenMatchIds.length > MAX_SEEN_MATCH_IDS + 10_000) {
      state.seenMatchIds = state.seenMatchIds.slice(-MAX_SEEN_MATCH_IDS);
    }
  }
  return state;
}

/**
 * Deduplicates and bounds state storage so `raw-state.json` stays compact
 * even after hundreds of thousands of matches on a single patch.
 */
export function pruneStateForStorage(state) {
  if (Array.isArray(state.seenMatchIds)) {
    const dedup = new Set();
    const kept = [];
    for (let i = state.seenMatchIds.length - 1; i >= 0; i--) {
      const id = state.seenMatchIds[i];
      if (!id || dedup.has(id)) continue;
      dedup.add(id);
      kept.push(id);
      if (kept.length >= MAX_SEEN_MATCH_IDS) break;
    }
    kept.reverse();
    state.seenMatchIds = kept;
  } else {
    state.seenMatchIds = [];
  }

  for (const bucket of Object.values(state.buckets || {})) {
    ensureSlotStats(bucket);
    bucket.items = {};
    if (bucket.slotStats && "corePairs" in bucket.slotStats) {
      delete bucket.slotStats.corePairs;
    }
    const runeEntries = Object.entries(bucket.runes || {});
    if (runeEntries.length > 250) {
      const keepKeys = new Set();
      const byGames = [...runeEntries].sort((a, b) => b[1].games - a[1].games);
      for (const [k] of byGames.slice(0, 100)) keepKeys.add(k);
      const byWilson = [...runeEntries].sort(
        (a, b) =>
          wilsonLowerBound(b[1].wins, b[1].games) - wilsonLowerBound(a[1].wins, a[1].games) ||
          b[1].games - a[1].games
      );
      for (const [k] of byWilson.slice(0, 100)) keepKeys.add(k);
      const nextRunes = {};
      for (const k of keepKeys) nextRunes[k] = bucket.runes[k];
      bucket.runes = nextRunes;
    }
  }
  return state;
}

function pickMostPopular(map) {
  const vals = Object.values(map || {});
  if (vals.length === 0) return null;
  vals.sort((a, b) => b.games - a.games);
  return vals[0];
}

function pickHighestWinrate(map) {
  const vals = Object.values(map || {});
  if (vals.length === 0) return null;
  vals.sort((a, b) => wilsonLowerBound(b.wins, b.games) - wilsonLowerBound(a.wins, a.games));
  return vals[0];
}

function withRates(entry, totalGames) {
  if (!entry) return null;
  const total = Math.max(1, totalGames);
  const { games, wins, ...rest } = entry;
  return {
    ...rest,
    games,
    wins,
    winrate: round1((wins / Math.max(1, games)) * 100),
    pickrate: round1((games / total) * 100),
  };
}

function compileSlotItems(bucket, mode) {
  const ss = ensureSlotStats(bucket);
  const sortFn =
    mode === "highestWinrate"
      ? (a, b) => wilsonLowerBound(b.wins, b.games) - wilsonLowerBound(a.wins, a.games) || b.games - a.games
      : (a, b) => b.games - a.games || wilsonLowerBound(b.wins, b.games) - wilsonLowerBound(a.wins, a.games);

  const startersSorted = Object.values(ss.starters || {}).sort((a, b) => b.games - a.games);
  const bootsSorted = Object.values(ss.boots || {}).sort(sortFn);
  const slot1Sorted = Object.values(ss.slot1 || {}).sort(sortFn);
  const slot2Sorted = Object.values(ss.slot2 || {}).sort(sortFn);
  const slot3Sorted = Object.values(ss.slot3Plus || {}).sort(sortFn);
  const allSorted = Object.values(ss.allLegendaries || {}).sort(sortFn);

  if (slot1Sorted.length === 0 && allSorted.length === 0) return null;

  const total = Math.max(1, bucket.totalGames);
  const timelineTotal = Math.max(
    0,
    bucket.timelineGames ||
      Object.values(ss.slot1 || {}).reduce((sum, entry) => sum + Number(entry?.games || 0), 0)
  );
  const useTimelineSlots = slot1Sorted.length > 0 && timelineTotal >= 1;
  const useTimelineDenom = slot1Sorted.length > 0 && timelineTotal >= 3;

  const starterItems =
    startersSorted[0]?.items || ROLE_DEFAULT_STARTER[bucket.role] || [1055, 2003, 3340];

  const boots = [];
  if (bootsSorted[0]) boots.push(bootsSorted[0].id);
  if (bootsSorted[1] && bootsSorted[1].games >= total * 0.15) {
    boots.push(bootsSorted[1].id);
  }

  // True per-slot core selection (matches Blitz / OP.GG / Lolalytics statistical aggregation)
  const core1Entry = useTimelineSlots ? slot1Sorted[0] : allSorted[0];
  const core2Entry =
    slot2Sorted.find((x) => x.id !== core1Entry?.id) ||
    allSorted.find((x) => x.id !== core1Entry?.id);

  const core2 = [];
  if (core1Entry) core2.push(core1Entry.id);
  if (core2Entry && core2Entry.id !== core1Entry?.id) core2.push(core2Entry.id);

  const coreGames = core1Entry?.games || 0;
  const coreWins = core1Entry?.wins || 0;
  const pickDenom = useTimelineDenom ? Math.max(1, timelineTotal) : total;

  const popularItems = [];
  for (const entry of slot3Sorted) {
    if (!core2.includes(entry.id) && !popularItems.includes(entry.id)) {
      popularItems.push(entry.id);
      if (popularItems.length >= 4) break;
    }
  }
  if (popularItems.length < 4) {
    for (const entry of allSorted) {
      if (!core2.includes(entry.id) && !popularItems.includes(entry.id)) {
        popularItems.push(entry.id);
        if (popularItems.length >= 4) break;
      }
    }
  }

  const coreItems = [...core2];
  if (popularItems[0] && !coreItems.includes(popularItems[0])) {
    coreItems.push(popularItems[0]);
  }

  const allByPop = Object.values(ss.allLegendaries || {}).sort((a, b) => b.games - a.games);
  const situationalItems = [];
  for (const entry of allByPop) {
    if (!core2.includes(entry.id) && !popularItems.includes(entry.id)) {
      situationalItems.push(entry.id);
      if (situationalItems.length >= 14) break;
    }
  }

  return {
    starterItems,
    boots,
    coreItems,
    popularItems,
    situationalItems,
    games: coreGames,
    wins: coreWins,
    winrate: round1((coreWins / Math.max(1, coreGames)) * 100),
    pickrate: round1((coreGames / pickDenom) * 100),
  };
}

function withPaddedSkillRates(entry, totalGames) {
  const res = withRates(entry, totalGames);
  if (!res) return null;
  res.order = padSkillOrderTo18(res.order, res.priority);
  return res;
}

/**
 * Compiles internal state into the exact `MetaFeedEnvelope` JSON format consumed by Aegis Overlay.
 */
export function compileMetaFeed(state, ddragonVersion) {
  const builds = {};
  for (const [key, b] of Object.entries(state.buckets || {})) {
    if (b.totalGames <= 0) continue;
    const mpSlot = compileSlotItems(b, "mostPopular");
    const hwSlot = compileSlotItems(b, "highestWinrate");
    builds[key] = {
      championId: b.championId,
      role: b.role,
      patch: ddragonVersion,
      totalGames: b.totalGames,
      timelineGames: b.timelineGames || 0,
      mostPopularRunes: withRates(pickMostPopular(b.runes), b.totalGames),
      highestWinrateRunes: withRates(pickHighestWinrate(b.runes), b.totalGames),
      mostPopularItems: mpSlot || withRates(pickMostPopular(b.items), b.totalGames),
      highestWinrateItems: hwSlot || withRates(pickHighestWinrate(b.items), b.totalGames),
      mostPlayedSkills: withPaddedSkillRates(pickMostPopular(b.skills), b.totalGames),
      mostWinningSkills: withPaddedSkillRates(pickHighestWinrate(b.skills), b.totalGames),
    };
  }

  return {
    schemaVersion: 1,
    patch: state.patch,
    ddragonVersion,
    generatedAt: new Date().toISOString(),
    totalMatchesAnalyzed: state.totalMatches,
    builds,
  };
}
