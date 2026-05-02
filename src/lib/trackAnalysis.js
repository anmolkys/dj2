import { detectBpm, generateBeatGrid } from "./audioAnalysis";

const KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function estimateKeyFromZeroCrossings(zcrAvg) {
  const idx = Math.floor(clamp(zcrAvg * 24, 0, 11));
  return `${KEY_NAMES[idx]} minor`;
}

function chooseSectionType(energy, vocal, positionRatio, prevEnergy, nextEnergy) {
  if (positionRatio < 0.1) return "intro";
  if (positionRatio > 0.9) return "outro";
  const dropFromPrev = prevEnergy != null && energy - prevEnergy < -0.18;
  const buildToNext = nextEnergy != null && nextEnergy - energy > 0.18;
  if (energy < 0.28) return "breakdown";
  if (buildToNext && energy < 0.55) return "build";
  if (energy > 0.7) return vocal ? "chorus" : "drop";
  if (dropFromPrev) return vocal ? "verse" : "instrumental";
  return vocal ? "verse" : "instrumental";
}

export function analyzeTrack(buffer, fileName) {
  const bpm = detectBpm(buffer);
  const beatGrid = generateBeatGrid(buffer.duration, bpm, 0);
  const barSeconds = (60 / bpm) * 4;
  const phraseSeconds = barSeconds * 8; // 32 beats

  const samples = buffer.getChannelData(0);
  const chunkCount = 240;
  const chunkSize = Math.max(2048, Math.floor(samples.length / chunkCount));
  const energyCurve = [];
  const vocalProbabilityCurve = [];
  const bassEnergyCurve = [];
  const spectralFeatures = [];
  const downbeats = [];

  let avgZcr = 0;

  for (let start = 0; start < samples.length; start += chunkSize) {
    const end = Math.min(samples.length, start + chunkSize);
    let sumSq = 0;
    let zcr = 0;
    let flux = 0;
    let bassAccumulator = 0;
    let lowPass = 0;
    const alpha = 0.08;

    for (let i = start + 1; i < end; i += 1) {
      const x = samples[i];
      const prev = samples[i - 1];
      sumSq += x * x;
      if ((x >= 0 && prev < 0) || (x < 0 && prev >= 0)) zcr += 1;
      flux += Math.abs(x - prev);
      lowPass += alpha * (x - lowPass);
      bassAccumulator += Math.abs(lowPass);
    }

    const length = Math.max(1, end - start);
    const rms = Math.sqrt(sumSq / length);
    const zcrNorm = zcr / length;
    const fluxNorm = flux / length;
    const bassNorm = bassAccumulator / length;
    const timeSec = (start / samples.length) * buffer.duration;

    avgZcr += zcrNorm;
    energyCurve.push({ t: timeSec, v: clamp(rms * 4, 0, 1) });
    bassEnergyCurve.push({ t: timeSec, v: clamp(bassNorm * 6, 0, 1) });
    spectralFeatures.push({ t: timeSec, zcr: zcrNorm, flux: fluxNorm });

    const vocalProb = clamp(rms * 2.2 + (0.14 - fluxNorm) * 2.3 + zcrNorm * 1.1, 0, 1);
    vocalProbabilityCurve.push({ t: timeSec, v: vocalProb });
  }

  avgZcr /= Math.max(1, energyCurve.length);
  for (let t = 0; t < buffer.duration; t += barSeconds) {
    downbeats.push(t);
  }

  // First pass: aggregate per phrase window
  const rawPhrases = [];
  for (let t = 0; t < buffer.duration; t += phraseSeconds) {
    const end = Math.min(buffer.duration, t + phraseSeconds);
    const inRange = energyCurve.filter((p) => p.t >= t && p.t < end);
    const inRangeVocals = vocalProbabilityCurve.filter((p) => p.t >= t && p.t < end);
    const inRangeBass = bassEnergyCurve.filter((p) => p.t >= t && p.t < end);
    const energy = inRange.reduce((acc, p) => acc + p.v, 0) / Math.max(1, inRange.length);
    const vocalAvg =
      inRangeVocals.reduce((acc, p) => acc + p.v, 0) / Math.max(1, inRangeVocals.length);
    const bass = inRangeBass.reduce((acc, p) => acc + p.v, 0) / Math.max(1, inRangeBass.length);
    rawPhrases.push({
      start: t,
      end,
      energy: Number(energy.toFixed(3)),
      vocalAvg: Number(vocalAvg.toFixed(3)),
      vocal: vocalAvg > 0.52,
      bass: Number(bass.toFixed(3)),
    });
  }

  // Second pass: classify with knowledge of neighbors and tag mix-friendliness
  const phrases = rawPhrases.map((p, i) => {
    const prev = rawPhrases[i - 1];
    const next = rawPhrases[i + 1];
    const positionRatio = p.start / Math.max(1, buffer.duration);
    const type = chooseSectionType(
      p.energy,
      p.vocal,
      positionRatio,
      prev?.energy,
      next?.energy
    );

    // Energy delta into / out of phrase
    const inDelta = prev ? p.energy - prev.energy : 0;
    const outDelta = next ? next.energy - p.energy : 0;

    // Exit-friendly: end of high-energy/vocal region into a calmer one,
    // outro region, end of breakdown before drop, or end of instrumental.
    const isPostDrop = inDelta > 0.18; // we just entered a higher-energy region
    const isPreCalm = outDelta < -0.18; // about to drop in energy
    const exitFriendly =
      type === "outro" ||
      (type === "chorus" && isPreCalm) ||
      (type === "instrumental" && positionRatio > 0.35) ||
      (type === "drop" && isPreCalm) ||
      (type === "breakdown" && positionRatio > 0.4 && next && next.energy > p.energy + 0.12);

    // Entry-friendly: where a real DJ would bring a track in. Drops, chorus and pre-drop
    // builds are punchy entries. Clean instrumental grooves are okay too. Intros are NOT
    // entry-friendly — listeners hear that as restarting a song mid-mix.
    const entryFriendly =
      type === "drop" ||
      type === "chorus" ||
      type === "build" ||
      (type === "instrumental" && !p.vocal && positionRatio > 0.08) ||
      (type === "breakdown" && positionRatio > 0.1 && outDelta > 0.12);

    return {
      start: p.start,
      end: p.end,
      type,
      energy: p.energy,
      vocal: p.vocal,
      vocalAvg: p.vocalAvg,
      bass: p.bass,
      inDelta: Number(inDelta.toFixed(3)),
      outDelta: Number(outDelta.toFixed(3)),
      positionRatio: Number(positionRatio.toFixed(3)),
      exitFriendly,
      entryFriendly,
    };
  });

  return {
    fileName,
    duration: Number(buffer.duration.toFixed(3)),
    bpm,
    key: estimateKeyFromZeroCrossings(avgZcr),
    beatGrid,
    downbeats,
    phrases,
    energyCurve,
    vocalProbabilityCurve,
    spectralFeatures,
    bassEnergyCurve,
  };
}
