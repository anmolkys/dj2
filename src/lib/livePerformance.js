function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function findPhrase(phrases, t) {
  if (!phrases?.length) return null;
  for (const p of phrases) {
    if (t >= p.start && t < p.end) return p;
  }
  return phrases[phrases.length - 1];
}

function fract(x) {
  return x - Math.floor(x);
}

const STYLE_BY_PHRASE = {
  intro: "warmup",
  build: "build",
  verse: "verse",
  chorus: "pump",
  drop: "drop",
  breakdown: "breakdown",
  instrumental: "groove",
  outro: "outro",
};

/**
 * Schedules a beat-aligned, phrase-aware FX gesture on a deck graph.
 *
 * @param {object} args
 * @param {AudioContext} args.ctx
 * @param {object} args.graph                — deck audio graph nodes
 * @param {object} args.effects              — current user effect targets
 * @param {number} args.deckVolTarget        — current deck volume
 * @param {number} args.bpm
 * @param {number} args.position             — current playback position (s)
 * @param {object} args.phrase               — phrase object covering current position (may be null)
 * @param {number} args.barCount             — bar index since session start (for variety)
 * @param {string} args.mode                 — auto-DJ mode (Smart, Bollywood, Techno, House, Hip-Hop)
 * @returns {{label:string, gesture:string, beats:number}|null}
 */
export function planLiveGesture({ ctx, graph, effects, deckVolTarget, bpm, position, phrase, barCount, mode }) {
  if (!ctx || !graph) return null;
  const beat = 60 / Math.max(60, bpm || 120);
  const bar = beat * 4;
  const t0 = ctx.currentTime + 0.02; // tiny offset so ramps land cleanly on the next audio block

  const style = STYLE_BY_PHRASE[phrase?.type || "verse"] || "groove";
  const variant = barCount % 4;
  let gesture = "rest";
  let label = "holding";
  let beats = 4;

  const wetFloor = clamp((effects.echo + effects.reverb) / 2, 0, 1);

  // Helper: schedule a smooth bass duck on every beat for `count` beats.
  // Real sidechain pump — drop is bigger and held for ~half the beat so it's clearly audible.
  const bassPump = (count = 4) => {
    const baseBass = effects.bass;
    for (let i = 0; i < count; i += 1) {
      const t = t0 + i * beat;
      graph.lowEq.gain.cancelScheduledValues(t);
      graph.lowEq.gain.setValueAtTime(baseBass, t);
      graph.lowEq.gain.linearRampToValueAtTime(baseBass - 12, t + beat * 0.06);
      graph.lowEq.gain.linearRampToValueAtTime(baseBass - 12, t + beat * 0.45);
      graph.lowEq.gain.linearRampToValueAtTime(baseBass, t + beat * 0.95);
    }
    graph.lowEq.gain.linearRampToValueAtTime(baseBass, t0 + count * beat + 0.05);
  };

  const filterRise = (bars = 2) => {
    const start = Math.max(40, effects.highPass);
    const peak = 1200;
    const end = Math.max(40, effects.highPass);
    graph.highPass.frequency.cancelScheduledValues(t0);
    graph.highPass.frequency.setValueAtTime(start, t0);
    graph.highPass.frequency.exponentialRampToValueAtTime(peak, t0 + bars * bar * 0.75);
    graph.highPass.frequency.exponentialRampToValueAtTime(end, t0 + bars * bar);
  };

  const filterClose = (bars = 1) => {
    const start = Math.max(2000, effects.lowPass);
    const dip = 700;
    graph.lowPass.frequency.cancelScheduledValues(t0);
    graph.lowPass.frequency.setValueAtTime(start, t0);
    graph.lowPass.frequency.exponentialRampToValueAtTime(dip, t0 + bars * bar * 0.55);
    graph.lowPass.frequency.exponentialRampToValueAtTime(start, t0 + bars * bar);
  };

  // Important: the wet bus carries BOTH echo (delay) and reverb. If the user has echo=0
  // and reverb=0 the wet bus is closed and feedback bumps are inaudible. We open the
  // wet bus during the splash so it's actually heard, then close it back to the user floor.
  const echoSplash = (count = 1) => {
    const baseEcho = clamp(effects.echo, 0, 0.55);
    graph.feedback.gain.cancelScheduledValues(t0);
    graph.feedback.gain.setValueAtTime(baseEcho, t0);
    graph.feedback.gain.linearRampToValueAtTime(0.45, t0 + bar * 0.25);
    graph.feedback.gain.linearRampToValueAtTime(0.18, t0 + bar * count);
    graph.feedback.gain.linearRampToValueAtTime(baseEcho, t0 + bar * count + 0.1);
    graph.wet.gain.cancelScheduledValues(t0);
    graph.wet.gain.setValueAtTime(wetFloor, t0);
    graph.wet.gain.linearRampToValueAtTime(Math.max(wetFloor, 0.55), t0 + bar * 0.3);
    graph.wet.gain.linearRampToValueAtTime(wetFloor, t0 + bar * count + 0.2);
  };

  const reverbSwell = (bars = 2) => {
    graph.wet.gain.cancelScheduledValues(t0);
    const cur = wetFloor;
    graph.wet.gain.setValueAtTime(cur, t0);
    graph.wet.gain.linearRampToValueAtTime(Math.max(cur, 0.65), t0 + bars * bar * 0.55);
    graph.wet.gain.linearRampToValueAtTime(cur, t0 + bars * bar);
  };

  const midScoop = (bars = 1) => {
    const base = effects.mid;
    graph.midEq.gain.cancelScheduledValues(t0);
    graph.midEq.gain.setValueAtTime(base, t0);
    graph.midEq.gain.linearRampToValueAtTime(base - 8, t0 + bars * bar * 0.35);
    graph.midEq.gain.linearRampToValueAtTime(base - 8, t0 + bars * bar * 0.7);
    graph.midEq.gain.linearRampToValueAtTime(base, t0 + bars * bar);
  };

  const trebleLift = (bars = 1) => {
    const base = effects.treble;
    graph.highEq.gain.cancelScheduledValues(t0);
    graph.highEq.gain.setValueAtTime(base, t0);
    graph.highEq.gain.linearRampToValueAtTime(base + 6, t0 + bars * bar * 0.35);
    graph.highEq.gain.linearRampToValueAtTime(base + 6, t0 + bars * bar * 0.7);
    graph.highEq.gain.linearRampToValueAtTime(base, t0 + bars * bar);
  };

  // Audible volume duck — clear ~25% drop held briefly so the listener hears the pump.
  const volumePulse = (count = 4) => {
    const base = deckVolTarget;
    for (let i = 0; i < count; i += 1) {
      const t = t0 + i * beat;
      graph.deckVol.gain.cancelScheduledValues(t);
      graph.deckVol.gain.setValueAtTime(base, t);
      graph.deckVol.gain.linearRampToValueAtTime(base * 0.62, t + beat * 0.05);
      graph.deckVol.gain.linearRampToValueAtTime(base * 0.62, t + beat * 0.28);
      graph.deckVol.gain.linearRampToValueAtTime(base, t + beat * 0.6);
    }
    graph.deckVol.gain.linearRampToValueAtTime(base, t0 + count * beat + 0.05);
  };

  // Mode-aware gesture choice
  if (style === "warmup") {
    gesture = variant % 2 === 0 ? "filterRise" : "trebleLift";
    label = "warming up";
    if (gesture === "filterRise") filterRise(2);
    else trebleLift(2);
    beats = 8;
  } else if (style === "build") {
    gesture = "filterRise+trebleLift";
    label = "building tension";
    filterRise(2);
    trebleLift(2);
    beats = 8;
  } else if (style === "verse") {
    gesture = variant % 3 === 0 ? "midScoop" : variant % 3 === 1 ? "trebleLift" : "rest";
    label = gesture === "rest" ? "letting it breathe" : "tasteful EQ tweak";
    if (gesture === "midScoop") midScoop(2);
    if (gesture === "trebleLift") trebleLift(2);
    beats = 8;
  } else if (style === "pump") {
    gesture = variant % 2 === 0 ? "bassPump" : "volumePulse";
    label = "sidechain pump";
    if (gesture === "bassPump") bassPump(8);
    else volumePulse(4);
    beats = 8;
  } else if (style === "drop") {
    if (mode === "Techno" || mode === "House") {
      gesture = "bassPump+filter";
      bassPump(8);
      filterClose(2);
    } else {
      gesture = variant % 2 === 0 ? "bassPump" : "echoSplash";
      if (gesture === "bassPump") bassPump(8);
      else echoSplash(1);
    }
    label = "riding the drop";
    beats = 8;
  } else if (style === "breakdown") {
    gesture = "filterRise+reverbSwell";
    label = "filter rise + reverb tail";
    filterRise(4);
    reverbSwell(4);
    beats = 16;
  } else if (style === "groove") {
    gesture = variant % 2 === 0 ? "filterClose" : "midScoop";
    label = "live groove polish";
    if (gesture === "filterClose") filterClose(2);
    else midScoop(2);
    beats = 8;
  } else if (style === "outro") {
    gesture = "reverbSwell+filterClose";
    label = "outro tail";
    reverbSwell(4);
    filterClose(4);
    beats = 16;
  }

  // Smoothly settle back to user targets after the gesture window — short ramps avoid clicks
  // and let the gesture's tail decay naturally instead of snapping mid-modulation.
  const restoreAt = ctx.currentTime + beats * beat + 0.05;
  const restoreEnd = restoreAt + 0.18;
  graph.lowEq.gain.linearRampToValueAtTime(effects.bass, restoreEnd);
  graph.midEq.gain.linearRampToValueAtTime(effects.mid, restoreEnd);
  graph.highEq.gain.linearRampToValueAtTime(effects.treble, restoreEnd);
  graph.lowPass.frequency.exponentialRampToValueAtTime(Math.max(40, effects.lowPass), restoreEnd);
  graph.highPass.frequency.exponentialRampToValueAtTime(Math.max(20, effects.highPass), restoreEnd);
  graph.feedback.gain.linearRampToValueAtTime(clamp(effects.echo, 0, 0.55), restoreEnd);
  graph.wet.gain.linearRampToValueAtTime(wetFloor, restoreEnd);
  graph.deckVol.gain.linearRampToValueAtTime(deckVolTarget, restoreEnd);

  return { label, gesture, beats };
}

export function describePhrase(phrase) {
  if (!phrase) return "—";
  const tags = [];
  tags.push(phrase.type);
  if (phrase.vocal) tags.push("vocals");
  if (phrase.energy != null) tags.push(`E ${phrase.energy.toFixed(2)}`);
  return tags.join(" · ");
}
