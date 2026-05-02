import {
  findBestTransition,
  findNearestFutureTransition,
  findTransitionCandidates,
} from "../src/lib/autoMixEngine.js";

function makePhrases(duration, bpm) {
  const barSeconds = (60 / bpm) * 4;
  const phraseSeconds = barSeconds * 8;
  const phrases = [];
  let i = 0;
  for (let t = 0; t < duration; t += phraseSeconds) {
    const end = Math.min(duration, t + phraseSeconds);
    const positionRatio = t / Math.max(1, duration);
    let type;
    let energy;
    let vocal;
    if (positionRatio < 0.1) {
      type = "intro";
      energy = 0.25;
      vocal = false;
    } else if (positionRatio < 0.25) {
      type = "build";
      energy = 0.45;
      vocal = false;
    } else if (positionRatio < 0.35) {
      type = "verse";
      energy = 0.55;
      vocal = true;
    } else if (positionRatio < 0.5) {
      type = "chorus";
      energy = 0.85;
      vocal = true;
    } else if (positionRatio < 0.6) {
      type = "breakdown";
      energy = 0.3;
      vocal = false;
    } else if (positionRatio < 0.75) {
      type = "drop";
      energy = 0.92;
      vocal = false;
    } else if (positionRatio < 0.88) {
      type = "chorus";
      energy = 0.85;
      vocal = true;
    } else {
      type = "outro";
      energy = 0.3;
      vocal = false;
    }
    phrases.push({
      start: t,
      end,
      type,
      energy,
      vocal,
      vocalAvg: vocal ? 0.7 : 0.2,
      bass: 0.5,
      inDelta: 0,
      outDelta: 0,
      positionRatio,
      exitFriendly:
        type === "outro" ||
        type === "instrumental" ||
        (type === "chorus" && positionRatio > 0.55) ||
        (type === "breakdown" && positionRatio > 0.4) ||
        (type === "drop" && positionRatio > 0.7),
      entryFriendly:
        type === "intro" ||
        type === "build" ||
        type === "instrumental" ||
        (type === "breakdown" && positionRatio < 0.35),
    });
    i += 1;
  }
  return phrases;
}

function makeAnalysis(name, duration, bpm) {
  const phrases = makePhrases(duration, bpm);
  const downbeats = [];
  const barSeconds = (60 / bpm) * 4;
  for (let t = 0; t < duration; t += barSeconds) downbeats.push(t);
  const beatGrid = [];
  const beatSeconds = 60 / bpm;
  for (let t = 0; t < duration; t += beatSeconds) beatGrid.push(t);
  return {
    fileName: name,
    duration,
    bpm,
    key: "C minor",
    beatGrid,
    downbeats,
    phrases,
    energyCurve: [],
    vocalProbabilityCurve: [],
    spectralFeatures: [],
    bassEnergyCurve: [],
  };
}

const A = makeAnalysis("track-A", 200, 124);
const B = makeAnalysis("track-B", 220, 126);

const cases = [
  { mode: "Smart", pos: 0.5 },
  { mode: "Smart", pos: 5 },
  { mode: "Smart", pos: 22 },
  { mode: "Smart", pos: 60 },
  { mode: "Smart", pos: 110 },
  { mode: "Smart", pos: 195 },
  { mode: "Techno", pos: 30 },
  { mode: "House", pos: 50 },
];

console.log("Lead-time gating sanity check (track A 200s @124 BPM, track B 220s @126 BPM):");
for (const c of cases) {
  const plan = findNearestFutureTransition(A, B, c.mode, c.pos, {
    currentRunSeconds: c.pos,
    lastStyle: "",
  });
  const desc = plan
    ? `style=${plan.transitionType} fromTime=${plan.fromTime.toFixed(1)} toTime=${plan.toTime.toFixed(1)} blend=${plan.recommendedSeconds.toFixed(1)}s score=${plan.score.toFixed(2)}`
    : "(waiting — no qualifying transition yet)";
  console.log(`  ${c.mode} @ pos=${c.pos.toString().padStart(4)}: ${desc}`);
}

console.log("\nBest-of-all candidates (sanity, mode=Smart, pos=80):");
const all = findTransitionCandidates(A, B, "Smart", { currentRunSeconds: 80, lastStyle: "" });
for (const c of all.slice(0, 5)) {
  console.log(
    `  fromTime=${c.fromTime.toFixed(1)} (${c.exitPhrase.type}) → toTime=${c.toTime.toFixed(1)} (${c.entryPhrase.type})  style=${c.transitionType}  score=${c.score.toFixed(2)}`
  );
}

const bestPlan = findBestTransition(A, B, "Smart", { currentRunSeconds: 80 });
console.log("\nBest plan score:", bestPlan?.score.toFixed(2), "type:", bestPlan?.transitionType);
