function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function snapToDownbeat(downbeats, t) {
  if (!downbeats?.length) return t;
  let nearest = downbeats[0];
  let bestDist = Math.abs(t - nearest);
  for (const d of downbeats) {
    const dist = Math.abs(d - t);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = d;
    }
  }
  return nearest;
}

function exitCandidates(analysis) {
  const duration = analysis.duration || 0;
  // Don't pick exits in the very front of a long song or in the last 2 seconds.
  const minStart = duration > 90 ? duration * 0.32 : duration * 0.2;
  const maxEnd = Math.max(2, duration - 2);
  return analysis.phrases.filter((p) => {
    if (p.end <= minStart) return false;
    if (p.end > maxEnd) return false;
    if (p.exitFriendly) return true;
    // Allow non-friendly phrases as fallback only in second half, with minor penalty applied later.
    return p.start > duration * 0.55 && p.type !== "intro" && p.type !== "build";
  });
}

function entryCandidates(analysis) {
  const duration = analysis.duration || 0;
  // Real DJs almost never bring a track in from t=0 — the first ~8% of a song is usually
  // dead air or pure intro. Skip it unless the song is tiny.
  const minStart = duration > 60 ? Math.max(8, duration * 0.06) : 4;
  const maxStart = Math.min(duration * 0.6, duration - 8);
  const list = analysis.phrases.filter((p) => {
    if (p.start < minStart || p.start > maxStart) return false;
    // Strong entry types: drop, chorus, build (pre-drop), instrumental groove.
    if (p.type === "drop" || p.type === "chorus" || p.type === "build") return true;
    if (p.type === "instrumental" && !p.vocal) return true;
    if (p.type === "breakdown" && p.outDelta > 0.15) return true;
    if (p.entryFriendly && p.type !== "intro" && p.type !== "outro") return true;
    return false;
  });
  if (list.length) return list;
  // Fallback only if nothing punchy exists — allow intros that aren't at t=0.
  return analysis.phrases.filter(
    (p) => p.start >= minStart && p.start <= maxStart && p.type !== "outro"
  );
}

function preferredEntryWindowScore(entryStart, duration) {
  const ratio = entryStart / Math.max(1, duration);
  // Sweet spot for entries: 8-50% of the next track (drop/build/chorus territory).
  if (ratio >= 0.08 && ratio <= 0.5) return 1;
  if (ratio >= 0.04 && ratio <= 0.6) return 0.7;
  if (ratio < 0.04) return 0.2; // strongly discourage starting from the beginning
  return 0.45;
}

function entryEnergyScore(entryPhrase) {
  // Reward energetic, punchy entries (drop/chorus), discourage low-energy intros.
  if (entryPhrase.type === "drop") return 1;
  if (entryPhrase.type === "chorus") return 0.92;
  if (entryPhrase.type === "build") return 0.85;
  if (entryPhrase.type === "instrumental") return 0.7;
  if (entryPhrase.type === "breakdown") return 0.55;
  if (entryPhrase.type === "verse") return 0.55;
  if (entryPhrase.type === "intro") return 0.3;
  if (entryPhrase.type === "outro") return 0.15;
  return 0.5;
}

function keyCompatibility(fromKey, toKey) {
  if (!fromKey || !toKey) return 0.5;
  if (fromKey === toKey) return 1;
  const sameMode = fromKey.split(" ")[1] === toKey.split(" ")[1];
  return sameMode ? 0.7 : 0.45;
}

const MODE_WEIGHTS = {
  Smart: {
    bpmCompatibility: 1.1,
    phraseAlignment: 1.2,
    energyMatch: 0.9,
    vocalClashAvoidance: 1.2,
    keyCompatibility: 0.8,
    beatConfidence: 1,
    genreSuitability: 1,
    transitionSmoothness: 1.1,
    exitFriendly: 1.4,
    entryFriendly: 1.2,
    timingWindow: 1.4,
    energyArc: 1,
  },
  Bollywood: {
    bpmCompatibility: 0.8,
    phraseAlignment: 1.2,
    energyMatch: 1.1,
    vocalClashAvoidance: 1.6,
    keyCompatibility: 0.9,
    beatConfidence: 0.7,
    genreSuitability: 1.4,
    transitionSmoothness: 1.4,
    exitFriendly: 1.5,
    entryFriendly: 1.4,
    timingWindow: 1.3,
    energyArc: 0.9,
  },
  Techno: {
    bpmCompatibility: 1.6,
    phraseAlignment: 1.5,
    energyMatch: 1.1,
    vocalClashAvoidance: 0.4,
    keyCompatibility: 0.6,
    beatConfidence: 1.5,
    genreSuitability: 1.4,
    transitionSmoothness: 1.2,
    exitFriendly: 1.2,
    entryFriendly: 1.4,
    timingWindow: 1.3,
    energyArc: 1.2,
  },
  House: {
    bpmCompatibility: 1.3,
    phraseAlignment: 1.4,
    energyMatch: 1.2,
    vocalClashAvoidance: 0.9,
    keyCompatibility: 0.9,
    beatConfidence: 1.1,
    genreSuitability: 1.3,
    transitionSmoothness: 1.3,
    exitFriendly: 1.4,
    entryFriendly: 1.3,
    timingWindow: 1.4,
    energyArc: 1.1,
  },
  "Hip-Hop": {
    bpmCompatibility: 0.9,
    phraseAlignment: 1.2,
    energyMatch: 1,
    vocalClashAvoidance: 1.2,
    keyCompatibility: 0.5,
    beatConfidence: 1.3,
    genreSuitability: 1.4,
    transitionSmoothness: 0.9,
    exitFriendly: 1.3,
    entryFriendly: 1.1,
    timingWindow: 1.3,
    energyArc: 0.9,
  },
};

function pickTransitionType(mode, bpmDelta, vocalClashAvoidance, energyDelta, exitPhrase, entryPhrase) {
  const fromVocal = exitPhrase?.vocal;
  const toVocal = entryPhrase?.vocal;
  const exitIsBreakdown = exitPhrase?.type === "breakdown";
  const entryIsDrop = entryPhrase?.type === "drop";
  const entryIsIntro = entryPhrase?.type === "intro";
  const exitIsOutro = exitPhrase?.type === "outro";

  if (mode === "Bollywood") {
    if (fromVocal && toVocal) return "Echo Out";
    if (exitIsOutro) return "Smooth Crossfade";
    return "Smooth Crossfade";
  }
  if (mode === "Techno") {
    if (exitIsBreakdown && entryIsDrop) return "Filter Sweep";
    if (energyDelta > 0.25) return "Filter Sweep";
    return "Beatmatched Blend";
  }
  if (mode === "House") {
    if (entryIsDrop && Math.abs(energyDelta) < 0.15) return "Bass Swap";
    if (Math.abs(energyDelta) < 0.12) return "Bass Swap";
    return "Smooth Crossfade";
  }
  if (mode === "Hip-Hop") {
    if (bpmDelta > 8) return "Quick Cut";
    if (entryIsDrop) return "Drop Mix";
    return "Drop Mix";
  }
  // Smart
  if (exitIsOutro && entryIsIntro) return "Smooth Crossfade";
  if (exitIsBreakdown && entryIsDrop) return "Filter Sweep";
  if (fromVocal && toVocal && vocalClashAvoidance < 0.4) return "Echo Out";
  if (bpmDelta < 4 && !fromVocal) return "Beatmatched Blend";
  if (entryIsDrop) return "Bass Swap";
  return "Smooth Crossfade";
}

function modeTransitionBars(mode) {
  if (mode === "Techno") return 32;
  if (mode === "House") return 16;
  if (mode === "Bollywood") return 12;
  if (mode === "Hip-Hop") return 8;
  return 16;
}

function transitionFxPlan(mode, transitionType, exitPhrase, entryPhrase) {
  const fromVocal = exitPhrase?.vocal;
  const toVocal = entryPhrase?.vocal;
  if (mode === "Bollywood") {
    return { echoOut: fromVocal, filterSweep: false, bassSwap: false };
  }
  if (mode === "Techno") {
    return {
      echoOut: false,
      filterSweep: transitionType === "Filter Sweep",
      bassSwap: transitionType === "Beatmatched Blend",
    };
  }
  if (mode === "House") {
    return {
      echoOut: false,
      filterSweep: transitionType === "Smooth Crossfade",
      bassSwap: true,
    };
  }
  if (mode === "Hip-Hop") {
    return { echoOut: transitionType !== "Quick Cut", filterSweep: false, bassSwap: false };
  }
  return {
    echoOut: fromVocal && toVocal,
    filterSweep: transitionType === "Filter Sweep",
    bassSwap: transitionType === "Bass Swap" || transitionType === "Smooth Crossfade",
  };
}

function preferredExitWindowScore(exitTime, duration) {
  const ratio = exitTime / Math.max(1, duration);
  // Sweet spot for skilled DJ exits: 55-85% of song.
  if (ratio >= 0.55 && ratio <= 0.85) return 1;
  if (ratio >= 0.4 && ratio <= 0.92) return 0.78;
  if (ratio >= 0.25 && ratio < 0.4) return 0.5;
  return 0.25;
}

function energyArcScore(exitPhrase, entryPhrase, runRatio) {
  // After a long ride, listeners want a lift. After a short ride, smaller change is fine.
  // Reward energy contour that matches user fatigue.
  const exitE = exitPhrase.energy;
  const entryE = entryPhrase.energy;
  const desiredLift = clamp(0.1 + runRatio * 0.35, 0.05, 0.35);
  const actualLift = entryE - exitE;
  const closeness = 1 - clamp(Math.abs(actualLift - desiredLift) / 0.5, 0, 1);
  // Bonus for breakdown→drop or outro→intro pairs (known DJ-pleasing arcs).
  const arcBonus =
    (exitPhrase.type === "breakdown" && entryPhrase.type === "drop") ||
    (exitPhrase.type === "outro" && entryPhrase.type === "intro") ||
    (exitPhrase.type === "chorus" && entryPhrase.type === "intro")
      ? 0.25
      : 0;
  return clamp(closeness + arcBonus, 0, 1.25);
}

export function findBestTransition(currentAnalysis, nextAnalysis, mode = "Smart", crowdContext = {}) {
  const candidates = findTransitionCandidates(currentAnalysis, nextAnalysis, mode, crowdContext);
  return candidates[0] || null;
}

export function findTransitionCandidates(
  currentAnalysis,
  nextAnalysis,
  mode = "Smart",
  crowdContext = {}
) {
  const weights = MODE_WEIGHTS[mode] || MODE_WEIGHTS.Smart;
  const exits = exitCandidates(currentAnalysis);
  const entries = entryCandidates(nextAnalysis);
  if (!exits.length || !entries.length) return [];

  const candidates = [];
  // Quantize run ratio to 30-second buckets so the score (and chosen plan) doesn't
  // drift second-by-second while we're still planning the same transition.
  const runBucket = Math.floor((crowdContext.currentRunSeconds || 0) / 30);
  const runRatio = clamp(runBucket * 30 / 120, 0, 1);
  const lastStyle = crowdContext.lastStyle;
  const fromDuration = currentAnalysis.duration || 1;

  for (const exitPhrase of exits) {
    for (const entryPhrase of entries) {
      const bpmDelta = Math.abs(currentAnalysis.bpm - nextAnalysis.bpm);
      const bpmCompatibility = clamp(1 - bpmDelta / 24, 0, 1);
      const phraseAlignment =
        1 - Math.abs((exitPhrase.end % 8) - (entryPhrase.start % 8)) / 8;
      const energyDelta = Math.abs(exitPhrase.energy - entryPhrase.energy);
      const energyMatch = clamp(1 - energyDelta, 0, 1);
      const vocalClashAvoidance = clamp(
        1 - (exitPhrase.vocalAvg + entryPhrase.vocalAvg) / 2,
        0,
        1
      );
      const harmonic = keyCompatibility(currentAnalysis.key, nextAnalysis.key);
      const beatConfidence = clamp(
        Math.min(currentAnalysis.beatGrid.length, nextAnalysis.beatGrid.length) / 160,
        0.3,
        1
      );

      const transitionType = pickTransitionType(
        mode,
        bpmDelta,
        vocalClashAvoidance,
        energyDelta,
        exitPhrase,
        entryPhrase
      );

      const modeBoost =
        mode === "Bollywood" && !entryPhrase.vocal
          ? 1
          : mode === "Techno" && bpmDelta < 6
          ? 1
          : mode === "House" && Math.abs(energyDelta) < 0.18
          ? 1
          : mode === "Hip-Hop" && entryPhrase.type === "drop"
          ? 1
          : 0.78;

      const transitionSmoothness = clamp(
        (energyMatch + bpmCompatibility + vocalClashAvoidance) / 3,
        0,
        1
      );
      const timingWindow = preferredExitWindowScore(exitPhrase.end, fromDuration);
      const exitFriendlyScore = exitPhrase.exitFriendly ? 1 : 0.55;
      const entryFriendlyScore = entryPhrase.entryFriendly ? 0.85 : 0.55;
      const entryWindow = preferredEntryWindowScore(
        entryPhrase.start,
        nextAnalysis.duration || 1
      );
      const entryEnergy = entryEnergyScore(entryPhrase);
      const arc = energyArcScore(exitPhrase, entryPhrase, runRatio);

      const repetitionPenalty =
        lastStyle && lastStyle === transitionType ? 0.22 : 0;

      // Hard penalty for entering on an intro / from t≈0 unless we've already passed
      // the filter fallback — keeps the AI honest about not "starting the next track from scratch".
      const introEntryPenalty =
        entryPhrase.type === "intro" || entryPhrase.start < 4 ? 0.55 : 0;

      const score =
        bpmCompatibility * weights.bpmCompatibility +
        phraseAlignment * weights.phraseAlignment +
        energyMatch * weights.energyMatch +
        vocalClashAvoidance * weights.vocalClashAvoidance +
        harmonic * weights.keyCompatibility +
        beatConfidence * weights.beatConfidence +
        modeBoost * weights.genreSuitability +
        transitionSmoothness * weights.transitionSmoothness +
        timingWindow * weights.timingWindow +
        exitFriendlyScore * weights.exitFriendly +
        entryFriendlyScore * weights.entryFriendly +
        entryWindow * (weights.timingWindow * 1.1) +
        entryEnergy * 1.2 +
        arc * weights.energyArc -
        repetitionPenalty -
        introEntryPenalty;

      const transitionBars = modeTransitionBars(mode);
      const avgBpm = Math.max(1, (currentAnalysis.bpm + nextAnalysis.bpm) / 2);
      const recommendedSeconds = (transitionBars * 4 * 60) / avgBpm;
      // Pre-roll = countdown buffer + half a phrase so blend center sits near exitPhrase.end.
      const preRollSeconds = clamp(recommendedSeconds * 0.45, 6, 18);

      const fromTime = snapToDownbeat(currentAnalysis.downbeats, exitPhrase.end);
      const toTime = snapToDownbeat(nextAnalysis.downbeats, entryPhrase.start);

      candidates.push({
        score,
        transitionType,
        fromTime,
        toTime,
        bpmDelta,
        transitionBars,
        recommendedSeconds,
        preRollSeconds,
        fxPlan: transitionFxPlan(mode, transitionType, exitPhrase, entryPhrase),
        exitPhrase,
        entryPhrase,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

/**
 * Returns the highest-scoring future transition that has enough lead time
 * for a real DJ blend, or null if the engine should keep waiting.
 */
export function findNearestFutureTransition(
  currentAnalysis,
  nextAnalysis,
  mode = "Smart",
  currentPosition = 0,
  crowdContext = {}
) {
  const candidates = findTransitionCandidates(currentAnalysis, nextAnalysis, mode, crowdContext);
  if (!candidates.length) return null;

  // Required lead time: enough room for the blend plus a 5-second countdown,
  // clamped to a sensible range so the engine isn't either slammy or sleepy.
  const sample = candidates[0];
  const minLead = clamp((sample?.recommendedSeconds || 18) * 0.4 + 4, 8, 22);
  const future = candidates.filter((c) => c.fromTime >= currentPosition + minLead);

  if (future.length) {
    // Pick the highest-scoring candidate that's within a plausible upcoming window
    // so the auto-DJ commits to *one* exit and doesn't keep scooting markers forward.
    const near = future.filter((c) => c.fromTime <= currentPosition + 120);
    const pool = near.length ? near : future;
    pool.sort((a, b) => b.score - a.score);
    return pool[0];
  }

  // No future candidate with enough lead time. Fall back only if we're truly near the end
  // of the current track, otherwise return null and keep waiting.
  const remaining = (currentAnalysis.duration || 0) - currentPosition;
  if (remaining <= 14) {
    candidates.sort((a, b) => b.score - a.score);
    return { ...candidates[0], fromTime: Math.max(currentPosition + 1, candidates[0].fromTime) };
  }
  return null;
}
