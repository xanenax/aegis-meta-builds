export const KNOWN_BOOTS = new Set([3006, 3009, 3010, 3020, 3047, 3111, 3117, 3158]);
export const VALID_ROLES = new Set(["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"]);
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
  const ranked = ["Q", "W", "E"].map((skill) => {
    let count = 0;
    let maxedAt = Number.MAX_SAFE_INTEGER;
    for (let i = 0; i < order.length; i++) {
      if (order[i] === skill) {
        count++;
        if (count === 5) {
          maxedAt = i;
          break;
        }
      }
    }
    return { skill, maxedAt };
  });
  ranked.sort((a, b) => a.maxedAt - b.maxedAt);
  return `R > ${ranked[0].skill} > ${ranked[1].skill} > ${ranked[2].skill}`;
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
 */
export function mergeMatchIntoState(state, matchJson, timelineJson, currentPatch, legendarySet) {
  const targetPatch = majorMinorPatch(currentPatch);
  if (state.patch && majorMinorPatch(state.patch) !== targetPatch) {
    state = createEmptyState(targetPatch);
  }
  state.patch = targetPatch;

  const matchId = matchJson?.metadata?.matchId;
  if (matchId && state.seenMatchIds.includes(matchId)) {
    return state;
  }

  const gameVersion = matchJson?.info?.gameVersion || "";
  if (gameVersion && majorMinorPatch(gameVersion) !== targetPatch) {
    return state;
  }

  const duration = Number(matchJson?.info?.gameDuration || 0);
  if (duration > 0 && duration < 300) {
    if (matchId) state.seenMatchIds.push(matchId);
    return state;
  }

  const participants = matchJson?.info?.participants;
  if (!Array.isArray(participants) || participants.length === 0) {
    return state;
  }

  const { itemsByPid, skillsByPid } = extractTimelineData(timelineJson, legendarySet);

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
      bucket = { championId, role: rawRole, totalGames: 0, runes: {}, items: {}, skills: {} };
      state.buckets[bKey] = bucket;
    }
    bucket.totalGames += 1;

    // 1. Runes
    const runes = extractParticipantRunes(p);
    if (runes) {
      const rKey = `${runes.primaryStyleId}:${runes.subStyleId}:${runes.selectedPerkIds.join(",")}`;
      const cur = bucket.runes[rKey] || { ...runes, games: 0, wins: 0 };
      cur.games += 1;
      if (win) cur.wins += 1;
      bucket.runes[rKey] = cur;
    }

    // 2. Items (exact chronological purchase order from timeline)
    const tlItems = itemsByPid.get(pid);
    if (tlItems && tlItems.legendaries.length > 0) {
      const coreItems = tlItems.legendaries.slice(0, 3);
      const situationalItems = tlItems.legendaries.slice(3, 7);
      const starterItems = tlItems.starter.length > 0 ? tlItems.starter : ROLE_DEFAULT_STARTER[rawRole];
      const boots = tlItems.boots;
      const iKey = `${boots.join(",")}|${coreItems.join(",")}`;
      const cur = bucket.items[iKey] || {
        starterItems,
        boots,
        coreItems,
        situationalItems,
        games: 0,
        wins: 0,
      };
      cur.games += 1;
      if (win) cur.wins += 1;
      bucket.items[iKey] = cur;
    }

    // 3. Skill order (exact Level 1-18 timeline sequence)
    const order = skillsByPid.get(pid);
    if (order && order.length >= 10) {
      const priority = computeSkillPriority(order);
      const cur = bucket.skills[priority] || { priority, order, games: 0, wins: 0 };
      cur.games += 1;
      if (win) cur.wins += 1;
      bucket.skills[priority] = cur;
    }
  }

  state.totalMatches += 1;
  if (matchId) {
    state.seenMatchIds.push(matchId);
    if (state.seenMatchIds.length > 25000) {
      state.seenMatchIds = state.seenMatchIds.slice(-25000);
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

/**
 * Compiles internal state into the exact `MetaFeedEnvelope` JSON format consumed by Aegis Overlay.
 */
export function compileMetaFeed(state, ddragonVersion) {
  const builds = {};
  for (const [key, b] of Object.entries(state.buckets || {})) {
    if (b.totalGames <= 0) continue;
    builds[key] = {
      championId: b.championId,
      role: b.role,
      patch: ddragonVersion,
      totalGames: b.totalGames,
      mostPopularRunes: withRates(pickMostPopular(b.runes), b.totalGames),
      highestWinrateRunes: withRates(pickHighestWinrate(b.runes), b.totalGames),
      mostPopularItems: withRates(pickMostPopular(b.items), b.totalGames),
      highestWinrateItems: withRates(pickHighestWinrate(b.items), b.totalGames),
      mostPlayedSkills: withRates(pickMostPopular(b.skills), b.totalGames),
      mostWinningSkills: withRates(pickHighestWinrate(b.skills), b.totalGames),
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
