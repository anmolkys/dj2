"use client";

/* eslint-disable react-hooks/immutability */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./page.module.css";
import WaveformView from "@/components/WaveformView";
import PhraseStrip from "@/components/PhraseStrip";
import { detectBpm, generateBeatGrid, nearestBeatOffset } from "@/lib/audioAnalysis";
import { analyzeTrack } from "@/lib/trackAnalysis";
import { findBestTransition, findNearestFutureTransition } from "@/lib/autoMixEngine";
import { planLiveGesture, describePhrase } from "@/lib/livePerformance";

const ACCEPTED_TYPES = ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/ogg"];
const MAX_BYTES = 10 * 1024 * 1024;
const DECKS = ["A", "B"];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function createImpulseResponse(context, seconds = 1.5) {
  const sampleRate = context.sampleRate;
  const length = sampleRate * seconds;
  const impulse = context.createBuffer(2, length, sampleRate);
  for (let channel = 0; channel < impulse.numberOfChannels; channel += 1) {
    const channelData = impulse.getChannelData(channel);
    for (let i = 0; i < length; i += 1) {
      channelData[i] = (Math.random() * 2 - 1) * ((length - i) / length) ** 1.3;
    }
  }
  return impulse;
}

function defaultEffects() {
  return {
    lowPass: 20000,
    highPass: 20,
    bass: 0,
    mid: 0,
    treble: 0,
    echo: 0,
    reverb: 0,
  };
}

function defaultDeck(name) {
  return {
    name,
    song: null,
    queueIndex: null,
    bpm: 0,
    duration: 0,
    isPlaying: false,
    position: 0,
    cuePoint: 0,
    playbackRate: 1,
    volume: 0.8,
    effects: defaultEffects(),
    analysis: null,
  };
}

export default function Home() {
  const [queue, setQueue] = useState([]);
  const [decks, setDecks] = useState({ A: defaultDeck("A"), B: defaultDeck("B") });
  const [masterVolume, setMasterVolume] = useState(0.85);
  const [crossfader, setCrossfader] = useState(0);
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [autoMixEnabled, setAutoMixEnabled] = useState(false);
  const [leadDeck, setLeadDeck] = useState("A");
  const [transitionSeconds, setTransitionSeconds] = useState(10);
  const [error, setError] = useState("");
  const [loadingDecks, setLoadingDecks] = useState({ A: false, B: false });
  const [autoMixMode, setAutoMixMode] = useState("Smart");
  const [lastTransitionMeta, setLastTransitionMeta] = useState(null);
  const [seekPreview, setSeekPreview] = useState({ A: null, B: null });
  const [queueCursor, setQueueCursor] = useState(0);
  const [mixCountdown, setMixCountdown] = useState(null);
  const [plannedTransition, setPlannedTransition] = useState(null);
  const [liveStatus, setLiveStatus] = useState({ phrase: null, gesture: null, label: null });
  const [recordingState, setRecordingState] = useState({ active: false, blobUrl: null, error: null });
  const [liveLevels, setLiveLevels] = useState({
    A: { volume: null, bass: null, mid: null, treble: null, lowPass: null, highPass: null, echo: null, reverb: null },
    B: { volume: null, bass: null, mid: null, treble: null, lowPass: null, highPass: null, echo: null, reverb: null },
  });
  const [transitionAuto, setTransitionAuto] = useState(true);

  const audioCtxRef = useRef(null);
  const decksRef = useRef(decks);
  const graphRef = useRef(null);
  const runtimeRef = useRef({
    A: { source: null, startedAt: 0, pauseOffset: 0 },
    B: { source: null, startedAt: 0, pauseOffset: 0 },
  });
  const analysisRef = useRef({
    A: { buffer: null, beats: [], duration: 0, bpm: 0 },
    B: { buffer: null, beats: [], duration: 0, bpm: 0 },
  });
  const loadingRef = useRef({
    A: false,
    B: false,
  });
  const loadingSongRef = useRef({
    A: null,
    B: null,
  });
  const isMountedRef = useRef(true);
  const urlPoolRef = useRef(new Set());
  const autoMixTimerRef = useRef(null);
  const fadeTimerRef = useRef(null);
  const mixCountdownTimerRef = useRef(null);
  const fxSpiceTimerRef = useRef(null);
  const fxResetTimerRef = useRef(null);
  const transitionPlanTimerRef = useRef(null);
  const cooldownTimerRef = useRef(null);
  const plannedTransitionRef = useRef(null);
  const transitionStateRef = useRef({
    active: false,
    lastKey: "",
    armed: false,
  });
  const transitionCooldownUntilRef = useRef(0);
  const lastTransitionStyleRef = useRef("");
  const leadDeckRef = useRef("A");
  const autoMixModeRef = useRef("Smart");
  const transitionSecondsRef = useRef(10);
  const transitionAutoRef = useRef(true);
  const ensurePlannedTransitionRef = useRef(null);
  const scheduleTransitionRef = useRef(null);
  const playDeckRef = useRef(null);
  const performSpiceRoutineRef = useRef(null);
  const lastSpiceAtRef = useRef(0);
  const liveGestureTimerRef = useRef(null);
  const livePerformanceCounterRef = useRef(0);
  const recorderRef = useRef(null);
  const recorderChunksRef = useRef([]);
  const recorderStreamRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    decksRef.current = decks;
  }, [decks]);

  useEffect(() => {
    plannedTransitionRef.current = plannedTransition;
  }, [plannedTransition]);

  const ensureContext = useCallback(() => {
    if (!audioCtxRef.current) {
      const ctx = new window.AudioContext();
      const master = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      master.gain.value = masterVolume;
      limiter.threshold.value = -8;
      limiter.knee.value = 24;
      limiter.ratio.value = 4;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.25;
      master.connect(limiter);
      limiter.connect(ctx.destination);
      let recordingDest = null;
      try {
        recordingDest = ctx.createMediaStreamDestination();
        limiter.connect(recordingDest);
      } catch {}

      const buildDeckNodes = () => {
        const input = ctx.createGain();
        const deckVol = ctx.createGain();
        const cross = ctx.createGain();
        const lowEq = ctx.createBiquadFilter();
        const midEq = ctx.createBiquadFilter();
        const highEq = ctx.createBiquadFilter();
        const lowPass = ctx.createBiquadFilter();
        const highPass = ctx.createBiquadFilter();
        const dry = ctx.createGain();
        const wet = ctx.createGain();
        const mix = ctx.createGain();
        const delay = ctx.createDelay(0.8);
        const feedback = ctx.createGain();
        const reverb = ctx.createConvolver();

        lowEq.type = "lowshelf";
        lowEq.frequency.value = 160;
        midEq.type = "peaking";
        midEq.frequency.value = 1000;
        midEq.Q.value = 0.8;
        highEq.type = "highshelf";
        highEq.frequency.value = 3000;
        lowPass.type = "lowpass";
        lowPass.frequency.value = 20000;
        highPass.type = "highpass";
        highPass.frequency.value = 20;
        delay.delayTime.value = 0.24;
        feedback.gain.value = 0;
        deckVol.gain.value = 0.8;
        dry.gain.value = 1;
        wet.gain.value = 0;
        reverb.buffer = createImpulseResponse(ctx);

        input.connect(lowEq);
        lowEq.connect(midEq);
        midEq.connect(highEq);
        highEq.connect(lowPass);
        lowPass.connect(highPass);
        highPass.connect(dry);
        highPass.connect(delay);
        highPass.connect(reverb);
        delay.connect(feedback);
        feedback.connect(delay);
        delay.connect(wet);
        reverb.connect(wet);
        dry.connect(mix);
        wet.connect(mix);
        mix.connect(deckVol);
        deckVol.connect(cross);
        cross.connect(master);

        return { input, deckVol, cross, lowEq, midEq, highEq, lowPass, highPass, wet, feedback };
      };

      graphRef.current = {
        master,
        limiter,
        recordingDest,
        A: buildDeckNodes(),
        B: buildDeckNodes(),
      };
      audioCtxRef.current = ctx;
    }

    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume();
    }
  }, [masterVolume]);

  const updateCrossfade = useCallback((value) => {
    const g = graphRef.current;
    if (!g) return;
    const aGain = Math.cos((value * Math.PI) / 2);
    const bGain = Math.cos(((1 - value) * Math.PI) / 2);
    g.A.cross.gain.value = aGain;
    g.B.cross.gain.value = bGain;
  }, []);

  useEffect(() => {
    if (graphRef.current) {
      graphRef.current.master.gain.value = masterVolume;
    }
  }, [masterVolume]);

  useEffect(() => {
    updateCrossfade(crossfader);
  }, [crossfader, updateCrossfade]);

  const configureDeckEffects = (deckName, effects) => {
    const graph = graphRef.current?.[deckName];
    if (!graph) return;
    graph.lowPass.frequency.value = effects.lowPass;
    graph.highPass.frequency.value = effects.highPass;
    graph.lowEq.gain.value = effects.bass;
    graph.midEq.gain.value = effects.mid;
    graph.highEq.gain.value = effects.treble;
    graph.feedback.gain.value = clamp(effects.echo, 0, 0.55);
    graph.wet.gain.value = clamp((effects.echo + effects.reverb) / 2, 0, 1);
  };

  const stopDeckSource = useCallback((deckName, clearPlayState = true) => {
    const runtime = runtimeRef.current[deckName];
    const source = runtime.source;
    if (source) {
      const ctx = audioCtxRef.current;
      const graph = graphRef.current?.[deckName];
      // 30ms gain dip then stop, to avoid clicks on cut.
      if (ctx && graph) {
        const now = ctx.currentTime;
        try {
          graph.deckVol.gain.cancelScheduledValues(now);
          const cur = graph.deckVol.gain.value;
          graph.deckVol.gain.setValueAtTime(cur, now);
          graph.deckVol.gain.linearRampToValueAtTime(0.0001, now + 0.025);
        } catch {}
        try {
          source.stop(now + 0.04);
        } catch {
          try {
            source.stop();
          } catch {}
        }
      } else {
        try {
          source.stop();
        } catch {}
      }
      try {
        source.disconnect();
      } catch {}
      runtime.source = null;
    }

    if (clearPlayState) {
      setDecks((prev) => ({
        ...prev,
        [deckName]: {
          ...prev[deckName],
          isPlaying: false,
        },
      }));
    }
  }, []);

  const playDeck = useCallback(
    (deckName, fromTime = null) => {
      ensureContext();
      const ctx = audioCtxRef.current;
      const deck = decksRef.current[deckName];
      const analysis = analysisRef.current[deckName];
      if (!analysis.buffer || !ctx) return;

      stopDeckSource(deckName, false);

      const source = ctx.createBufferSource();
      source.buffer = analysis.buffer;
      source.playbackRate.value = deck.playbackRate;
      source.connect(graphRef.current[deckName].input);

      const runtime = runtimeRef.current[deckName];
      const startOffset = fromTime ?? runtime.pauseOffset;
      runtime.pauseOffset = clamp(startOffset, 0, Math.max(0, analysis.duration - 0.05));
      runtime.startedAt = ctx.currentTime - runtime.pauseOffset / deck.playbackRate;
      runtime.source = source;

      source.onended = () => {
        setDecks((prev) => ({
          ...prev,
          [deckName]: {
            ...prev[deckName],
            isPlaying: false,
          },
        }));
      };

      const startAt = ctx.currentTime + 0.015;
      // Micro-fade-in on the deck volume so we never click on cut/scrub.
      try {
        const graph = graphRef.current[deckName];
        graph.deckVol.gain.cancelScheduledValues(startAt);
        graph.deckVol.gain.setValueAtTime(0.0001, startAt);
        graph.deckVol.gain.exponentialRampToValueAtTime(Math.max(0.0002, deck.volume), startAt + 0.03);
      } catch {}
      // Schedule the actual buffer start at the same audio-clock anchor.
      try {
        source.start(startAt, runtime.pauseOffset);
        runtime.startedAt = startAt - runtime.pauseOffset / deck.playbackRate;
      } catch {
        source.start(0, runtime.pauseOffset);
      }
      setDecks((prev) => ({
        ...prev,
        [deckName]: { ...prev[deckName], isPlaying: true },
      }));
      const otherDeck = deckName === "A" ? "B" : "A";
      if (!decksRef.current[otherDeck].isPlaying) {
        setLeadDeck(deckName);
      }
    },
    [ensureContext, stopDeckSource]
  );

  const pauseDeck = useCallback(
    (deckName) => {
      const runtime = runtimeRef.current[deckName];
      const analysis = analysisRef.current[deckName];
      const deck = decksRef.current[deckName];
      if (!analysis.buffer || !runtime.source || !audioCtxRef.current) return;

      runtime.pauseOffset =
        (audioCtxRef.current.currentTime - runtime.startedAt) * deck.playbackRate;
      stopDeckSource(deckName);
    },
    [stopDeckSource]
  );

  useEffect(() => {
    const interval = setInterval(() => {
      const g = graphRef.current;
      if (!g) return;
      const sample = (deckName) => {
        const dg = g[deckName];
        if (!dg) return null;
        return {
          volume: dg.deckVol.gain.value,
          bass: dg.lowEq.gain.value,
          mid: dg.midEq.gain.value,
          treble: dg.highEq.gain.value,
          lowPass: dg.lowPass.frequency.value,
          highPass: dg.highPass.frequency.value,
          echo: dg.feedback.gain.value,
          reverb: dg.wet.gain.value,
        };
      };
      const next = { A: sample("A"), B: sample("B") };
      // Skip the setState if values are essentially identical to last frame
      // to avoid a render flood when the audio params are static.
      setLiveLevels((prev) => {
        const equal = (a, b) => {
          if (!a || !b) return a === b;
          for (const key of Object.keys(a)) {
            const av = a[key];
            const bv = b[key];
            if (av == null && bv == null) continue;
            if (av == null || bv == null) return false;
            if (Math.abs(av - bv) > 0.01 * (Math.max(1, Math.abs(av)) || 1)) return false;
          }
          return true;
        };
        if (equal(prev.A, next.A) && equal(prev.B, next.B)) return prev;
        return next;
      });
    }, 110);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      setDecks((prev) => {
        const updated = { ...prev };
        DECKS.forEach((name) => {
          const runtime = runtimeRef.current[name];
          const deck = prev[name];
          if (!analysisRef.current[name].buffer) return;

          let position = runtime.pauseOffset;
          if (deck.isPlaying && runtime.source) {
            position = (ctx.currentTime - runtime.startedAt) * deck.playbackRate;
            runtime.pauseOffset = position;
          }
          updated[name] = {
            ...deck,
            position: clamp(position, 0, analysisRef.current[name].duration || 0),
          };
        });
        return updated;
      });
    }, 200);
    return () => clearInterval(interval);
  }, []);

  const songById = useMemo(
    () => new Map(queue.map((song) => [song.id, song])),
    [queue]
  );
  const deckASongId = decks.A.song?.id || null;
  const deckBSongId = decks.B.song?.id || null;
  const songDeckMap = useMemo(() => {
    const map = new Map();
    DECKS.forEach((name) => {
      const songId = decks[name].song?.id;
      if (songId) map.set(songId, name);
    });
    return map;
  }, [decks]);

  const loadSongToDeck = useCallback(
    async (deckName, songId) => {
      setError("");
      ensureContext();
      const song = songById.get(songId);
      const ctx = audioCtxRef.current;
      if (!song || !ctx || loadingRef.current[deckName]) return;
      loadingRef.current[deckName] = true;
      loadingSongRef.current[deckName] = songId;
      setLoadingDecks((prev) => ({ ...prev, [deckName]: true }));

      try {
        const previousUrl = decksRef.current[deckName].song?.objectUrl;
        stopDeckSource(deckName);
        if (previousUrl) {
          URL.revokeObjectURL(previousUrl);
          urlPoolRef.current.delete(previousUrl);
        }
        const arrayBuffer = await song.file.arrayBuffer();
        const buffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
        const analysis = analyzeTrack(buffer, song.name);
        const bpm = analysis.bpm;
        const beats = analysis.beatGrid?.length
          ? analysis.beatGrid
          : generateBeatGrid(buffer.duration, detectBpm(buffer), 0);
        const url = URL.createObjectURL(song.file);
        urlPoolRef.current.add(url);

        analysisRef.current[deckName] = {
          buffer,
          beats,
          duration: buffer.duration,
          bpm,
        };
        runtimeRef.current[deckName].pauseOffset = 0;
        setDecks((prev) => ({
          ...prev,
          [deckName]: {
            ...prev[deckName],
            song: { ...song, objectUrl: url },
            queueIndex: queue.findIndex((q) => q.id === song.id),
            bpm,
            duration: buffer.duration,
            position: 0,
            cuePoint: 0,
            analysis,
          },
        }));
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to load track";
        setError(`${song.name}: ${message}`);
      } finally {
        loadingRef.current[deckName] = false;
        loadingSongRef.current[deckName] = null;
        if (isMountedRef.current) {
          setLoadingDecks((prev) => ({ ...prev, [deckName]: false }));
        }
      }
    },
    [ensureContext, queue, songById, stopDeckSource]
  );

  useEffect(() => {
    if (!queue.length) return;
    const openDecks = [
      ...(deckASongId ? [] : ["A"]),
      ...(deckBSongId ? [] : ["B"]),
    ];
    if (!openDecks.length) return;

    const reservedSongIds = new Set([deckASongId, deckBSongId].filter(Boolean));
    DECKS.forEach((name) => {
      const loadingSong = loadingSongRef.current[name];
      if (loadingSong) reservedSongIds.add(loadingSong);
    });

    let cursor = queueCursor;
    openDecks.forEach((name) => {
      if (loadingRef.current[name]) return;
      let selected = null;
      for (let hop = 0; hop < queue.length; hop += 1) {
        const idx = (cursor + hop) % queue.length;
        const song = queue[idx];
        if (song && !reservedSongIds.has(song.id)) {
          selected = { idx, song };
          break;
        }
      }
      if (!selected) return;
      reservedSongIds.add(selected.song.id);
      loadSongToDeck(name, selected.song.id);
      cursor = (selected.idx + 1) % Math.max(1, queue.length);
    });

    if (cursor !== queueCursor) {
      setQueueCursor(cursor);
    }
  }, [queue, queueCursor, deckASongId, deckBSongId, loadSongToDeck]);

  const handleUpload = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    const validated = [];
    for (const file of files) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        setError(`${file.name}: unsupported format`);
        continue;
      }
      if (file.size > MAX_BYTES) {
        setError(`${file.name}: exceeds 10 MB limit`);
        continue;
      }
      validated.push({
        id: crypto.randomUUID(),
        name: file.name,
        file,
      });
    }

    if (validated.length) {
      setQueue((prev) => [...prev, ...validated]);
    }

    event.target.value = "";
  };

  const updateDeckVolume = (deckName, value) => {
    const volume = Number(value);
    setDecks((prev) => ({ ...prev, [deckName]: { ...prev[deckName], volume } }));
    if (graphRef.current) {
      graphRef.current[deckName].deckVol.gain.value = volume;
    }
  };

  const setCue = (deckName) => {
    const current = runtimeRef.current[deckName].pauseOffset;
    setDecks((prev) => ({ ...prev, [deckName]: { ...prev[deckName], cuePoint: current } }));
  };

  const jumpCue = (deckName) => {
    const cuePoint = decks[deckName].cuePoint || 0;
    runtimeRef.current[deckName].pauseOffset = cuePoint;
    if (decks[deckName].isPlaying) {
      playDeck(deckName, cuePoint);
    }
  };

  const seekDeck = (deckName, value) => {
    const next = Number(value);
    setSeekPreview((prev) => ({ ...prev, [deckName]: null }));
    runtimeRef.current[deckName].pauseOffset = next;
    setDecks((prev) => ({ ...prev, [deckName]: { ...prev[deckName], position: next } }));
    if (decks[deckName].isPlaying) {
      playDeck(deckName, next);
    }
  };

  const onSeekDrag = (deckName, value) => {
    const next = Number(value);
    setSeekPreview((prev) => ({ ...prev, [deckName]: next }));
    setDecks((prev) => ({ ...prev, [deckName]: { ...prev[deckName], position: next } }));
  };

  const commitSeek = (deckName) => {
    const pending = seekPreview[deckName];
    if (pending == null) return;
    seekDeck(deckName, pending);
  };

  const updateEffect = (deckName, key, value) => {
    const nextVal = Number(value);
    setDecks((prev) => {
      const effects = { ...prev[deckName].effects, [key]: nextVal };
      configureDeckEffects(deckName, effects);
      return { ...prev, [deckName]: { ...prev[deckName], effects } };
    });
  };

  const styleEnvelope = (style, progress, direction, origin) => {
    const target = direction > 0 ? 1 : 0;
    const sCurve = (x) => {
      const t = clamp(x, 0, 1);
      return t * t * (3 - 2 * t);
    };
    const segment = (p, a, b) => sCurve((p - a) / Math.max(0.0001, b - a));
    const lerp = (from, to, p) => from + (to - from) * p;

    if (style === "Quick Cut") {
      return progress < 0.78 ? origin : target;
    }
    if (style === "Drop Mix") {
      if (progress < 0.5) return origin;
      if (progress < 0.62) return lerp(origin, target, segment(progress, 0.5, 0.62));
      return target;
    }
    if (style === "Beatmatched Blend") {
      if (progress < 0.18) return origin;
      if (progress < 0.45) return lerp(origin, 0.5, segment(progress, 0.18, 0.45));
      if (progress < 0.78) return 0.5;
      if (progress < 0.96) return lerp(0.5, target, segment(progress, 0.78, 0.96));
      return target;
    }
    if (style === "Bass Swap") {
      if (progress < 0.2) return origin;
      if (progress < 0.45) return lerp(origin, 0.5, segment(progress, 0.2, 0.45));
      if (progress < 0.62) return 0.5;
      if (progress < 0.92) return lerp(0.5, target, segment(progress, 0.62, 0.92));
      return target;
    }
    if (style === "Filter Sweep") {
      if (progress < 0.1) return origin;
      if (progress < 0.55) return lerp(origin, 0.5, segment(progress, 0.1, 0.55));
      if (progress < 0.7) return 0.5;
      if (progress < 0.95) return lerp(0.5, target, segment(progress, 0.7, 0.95));
      return target;
    }
    if (style === "Echo Out") {
      if (progress < 0.55) return lerp(origin, 0.5, segment(progress, 0, 0.55));
      if (progress < 0.78) return 0.5;
      if (progress < 0.96) return lerp(0.5, target, segment(progress, 0.78, 0.96));
      return target;
    }
    // Smooth Crossfade — long center hold so both decks play together
    if (progress < 0.15) return origin;
    if (progress < 0.5) return lerp(origin, 0.5, segment(progress, 0.15, 0.5));
    if (progress < 0.7) return 0.5;
    if (progress < 0.95) return lerp(0.5, target, segment(progress, 0.7, 0.95));
    return target;
  };

  const performSpiceRoutine = useCallback(
    (deckName) => {
      const g = graphRef.current?.[deckName];
      const deck = decksRef.current[deckName];
      const source = runtimeRef.current[deckName]?.source;
      if (!g || !deck || !source || !audioCtxRef.current) return;
      const beatDur = 60 / Math.max(1, deck.bpm || 120);
      const routine = Math.random();

      if (routine < 0.34) {
        // Beat stutter feel by fast gate pulses.
        let pulse = 0;
        const gate = setInterval(() => {
          pulse += 1;
          g.deckVol.gain.value = pulse % 2 === 0 ? deck.volume : deck.volume * 0.28;
          if (pulse >= 8) {
            clearInterval(gate);
            g.deckVol.gain.value = deck.volume;
          }
        }, Math.max(55, beatDur * 1000 * 0.25));
      } else if (routine < 0.67) {
        // Vinyl brake then release drop.
        const now = audioCtxRef.current.currentTime;
        source.playbackRate.cancelScheduledValues(now);
        source.playbackRate.setValueAtTime(deck.playbackRate, now);
        source.playbackRate.linearRampToValueAtTime(Math.max(0.78, deck.playbackRate * 0.82), now + 0.34);
        source.playbackRate.linearRampToValueAtTime(deck.playbackRate * 1.05, now + 0.62);
        source.playbackRate.linearRampToValueAtTime(deck.playbackRate, now + 0.92);
        g.feedback.gain.value = clamp(deck.effects.echo + 0.16, 0, 0.4);
      } else {
        // Low tremble + drop filter bounce.
        const now = audioCtxRef.current.currentTime;
        g.lowPass.frequency.cancelScheduledValues(now);
        g.lowPass.frequency.setValueAtTime(deck.effects.lowPass, now);
        g.lowPass.frequency.linearRampToValueAtTime(1500, now + 0.22);
        g.lowPass.frequency.linearRampToValueAtTime(3800, now + 0.5);
        g.lowPass.frequency.linearRampToValueAtTime(deck.effects.lowPass, now + 1.05);
        g.lowEq.gain.value = clamp(deck.effects.bass + 4.5, -12, 12);
      }

      if (fxResetTimerRef.current) clearTimeout(fxResetTimerRef.current);
      fxResetTimerRef.current = setTimeout(() => {
        const latest = decksRef.current[deckName];
        if (!latest) return;
        g.lowPass.frequency.value = latest.effects.lowPass;
        g.highPass.frequency.value = latest.effects.highPass;
        g.lowEq.gain.value = latest.effects.bass;
        g.midEq.gain.value = latest.effects.mid;
        g.highEq.gain.value = latest.effects.treble;
        g.feedback.gain.value = clamp(latest.effects.echo, 0, 0.55);
        g.deckVol.gain.value = latest.volume;
      }, 1800);
    },
    []
  );

  const syncDecks = useCallback(() => {
    const base = decksRef.current.A.bpm || 120;
    const target = decksRef.current.B.bpm || 120;
    const ratio = clamp(base / target, 0.9, 1.1);
    setDecks((prev) => ({
      ...prev,
      B: { ...prev.B, playbackRate: ratio },
    }));
    if (runtimeRef.current.B.source && audioCtxRef.current) {
      const param = runtimeRef.current.B.source.playbackRate;
      const now = audioCtxRef.current.currentTime;
      try {
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(ratio, now + 0.6);
      } catch {
        param.value = ratio;
      }
    }
  }, []);

  const clearFadeTimer = () => {
    if (fadeTimerRef.current) {
      clearInterval(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };

  const clearMixCountdown = useCallback(() => {
    if (mixCountdownTimerRef.current) {
      clearInterval(mixCountdownTimerRef.current);
      mixCountdownTimerRef.current = null;
    }
    setMixCountdown(null);
    transitionStateRef.current.armed = false;
  }, []);

  const getTransitionPlan = useCallback(
    (fromDeck, toDeck) => {
      const from = decksRef.current[fromDeck];
      const to = decksRef.current[toDeck];
      if (!from?.analysis || !to?.analysis) return null;
      const currentPos = from.position || 0;
      const crowdContext = {
        currentRunSeconds: currentPos,
        lastStyle: lastTransitionStyleRef.current,
      };
      return (
        findNearestFutureTransition(from.analysis, to.analysis, autoMixMode, currentPos, crowdContext) ||
        findBestTransition(from.analysis, to.analysis, autoMixMode, crowdContext)
      );
    },
    [autoMixMode]
  );

  const ensurePlannedTransition = useCallback(
    (fromDeck, toDeck, force = false) => {
      const existing = plannedTransitionRef.current;
      const fromAnalysis = analysisRef.current[fromDeck];
      const fromPos = decksRef.current[fromDeck]?.position || 0;
      const fromSongId = decksRef.current[fromDeck]?.song?.id || null;
      const toSongId = decksRef.current[toDeck]?.song?.id || null;

      // Existing plan is still valid if same decks/songs and the exit is comfortably in the future.
      const existingValid =
        existing &&
        existing.fromDeck === fromDeck &&
        existing.toDeck === toDeck &&
        existing.fromSongId === fromSongId &&
        existing.toSongId === toSongId &&
        existing.plan &&
        existing.plan.fromTime > fromPos + 2;

      if (existingValid && !force) return existing.plan;
      // Even with force, if the existing plan is still valid, keep it — prevents marker drift.
      if (existingValid && force) return existing.plan;

      const plan = getTransitionPlan(fromDeck, toDeck);
      if (!plan) {
        if (existing) setPlannedTransition(null);
        return null;
      }
      const id = `${fromDeck}:${toDeck}:${plan.transitionType}:${plan.fromTime.toFixed(2)}:${plan.toTime.toFixed(2)}`;
      if (existing?.id === id) return existing.plan;
      setPlannedTransition({ id, fromDeck, toDeck, fromSongId, toSongId, plan });
      return plan;
    },
    [getTransitionPlan]
  );

  const invalidatePlannedTransition = useCallback(() => {
    setPlannedTransition(null);
  }, []);

  const executeTransition = useCallback(
    (fromDeck, toDeck, planned = null) => {
      if (Date.now() < transitionCooldownUntilRef.current) return;
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      const decksSnapshot = decksRef.current;
      if (!decksSnapshot[fromDeck].song || !decksSnapshot[toDeck].song) return;
      if (!decksSnapshot[fromDeck].isPlaying) return;
      const ctx = audioCtxRef.current;
      if (!ctx) return;

      transitionStateRef.current.active = true;
      const toBeats = analysisRef.current[toDeck].beats || [];
      const fallbackToTime = nearestBeatOffset(toBeats, 4);
      const plan = planned || {
        fromTime: decksSnapshot[fromDeck].position,
        toTime: fallbackToTime,
        transitionType: "Smooth Crossfade",
      };
      const transitionType = plan.transitionType || "Smooth Crossfade";
      const fromState = decksSnapshot[fromDeck];
      const toState = decksSnapshot[toDeck];
      const fromEffects = fromState.effects;
      const toEffects = toState.effects;
      const fromVol = fromState.volume;
      const toVol = toState.volume;

      // Snap incoming start to the nearest beat for clean audio onset.
      let toLaunch = plan.toTime;
      if (toBeats.length) {
        let bestBeat = toBeats[0];
        let bestDist = Math.abs(toLaunch - bestBeat);
        for (const b of toBeats) {
          const d = Math.abs(b - toLaunch);
          if (d < bestDist) {
            bestDist = d;
            bestBeat = b;
          }
        }
        if (bestDist < 0.4) toLaunch = bestBeat;
      }
      toLaunch = clamp(toLaunch, 0, Math.max(0, (analysisRef.current[toDeck].duration || 0) - 0.1));

      if (!toState.isPlaying) {
        playDeck(toDeck, toLaunch);
      }
      if (syncEnabled) syncDecks();
      setLastTransitionMeta({
        mode: autoMixMode,
        style: transitionType,
        from: Number((plan.fromTime || 0).toFixed(1)),
        to: Number((plan.toTime || 0).toFixed(1)),
      });
      lastTransitionStyleRef.current = transitionType;

      clearFadeTimer();
      const origin = crossfader;
      const direction = toDeck === "B" ? 1 : -1;
      const styleMultiplier =
        transitionType === "Quick Cut"
          ? 0.32
          : transitionType === "Drop Mix"
          ? 0.55
          : transitionType === "Beatmatched Blend"
          ? 1.45
          : transitionType === "Echo Out"
          ? 1.25
          : transitionType === "Filter Sweep"
          ? 1.2
          : transitionType === "Bass Swap"
          ? 1.15
          : 1;
      const baseSeconds = transitionAutoRef.current
        ? plan.recommendedSeconds || transitionSeconds * 1.6
        : transitionSeconds;
      const D = transitionAutoRef.current
        ? clamp(baseSeconds * styleMultiplier, 8, 60)
        : clamp(baseSeconds, 4, 60);

      const fromGraph = graphRef.current?.[fromDeck];
      const toGraph = graphRef.current?.[toDeck];
      const t0 = ctx.currentTime;

      const cancelAt = (g, time) => {
        try {
          g.deckVol.gain.cancelScheduledValues(time);
          g.lowEq.gain.cancelScheduledValues(time);
          g.midEq.gain.cancelScheduledValues(time);
          g.highEq.gain.cancelScheduledValues(time);
          g.lowPass.frequency.cancelScheduledValues(time);
          g.highPass.frequency.cancelScheduledValues(time);
          g.feedback.gain.cancelScheduledValues(time);
        } catch {}
      };

      if (fromGraph && toGraph) {
        cancelAt(fromGraph, t0);
        cancelAt(toGraph, t0);

        // === Incoming deck (B) — bass killed + high-passed entry, then opens up ===
        toGraph.deckVol.gain.setValueAtTime(toVol, t0);
        toGraph.lowEq.gain.setValueAtTime(-24, t0);
        toGraph.midEq.gain.setValueAtTime(Math.min(toEffects.mid, -2), t0);
        toGraph.highEq.gain.setValueAtTime(toEffects.treble, t0);
        toGraph.highPass.frequency.setValueAtTime(220, t0);
        toGraph.lowPass.frequency.setValueAtTime(toEffects.lowPass, t0);

        // Open high-pass + mid in phase B (15-50%)
        toGraph.highPass.frequency.linearRampToValueAtTime(150, t0 + D * 0.18);
        toGraph.highPass.frequency.exponentialRampToValueAtTime(
          Math.max(20, toEffects.highPass || 22),
          t0 + D * 0.55
        );
        toGraph.midEq.gain.linearRampToValueAtTime(toEffects.mid, t0 + D * 0.4);
        // Bass swap-in: B's bass restores into the center hold
        toGraph.lowEq.gain.setValueAtTime(-24, t0 + D * 0.42);
        toGraph.lowEq.gain.linearRampToValueAtTime(toEffects.bass, t0 + D * 0.6);

        // === Outgoing deck (A) — full first, bass killed at swap, filter swept out ===
        fromGraph.deckVol.gain.setValueAtTime(fromVol, t0);
        fromGraph.lowEq.gain.setValueAtTime(fromEffects.bass, t0);
        fromGraph.midEq.gain.setValueAtTime(fromEffects.mid, t0);
        fromGraph.highEq.gain.setValueAtTime(fromEffects.treble, t0);
        fromGraph.highPass.frequency.setValueAtTime(fromEffects.highPass, t0);
        fromGraph.lowPass.frequency.setValueAtTime(fromEffects.lowPass, t0);
        fromGraph.feedback.gain.setValueAtTime(clamp(fromEffects.echo, 0, 0.55), t0);

        // Bass kill on A right at the center hold (the magic downbeat)
        fromGraph.lowEq.gain.setValueAtTime(fromEffects.bass, t0 + D * 0.48);
        fromGraph.lowEq.gain.linearRampToValueAtTime(-24, t0 + D * 0.62);

        // Filter sweep on A during blend-out
        const sweep = plan.fxPlan?.filterSweep || transitionType === "Filter Sweep";
        if (sweep) {
          fromGraph.highPass.frequency.setValueAtTime(
            Math.max(20, fromEffects.highPass || 22),
            t0 + D * 0.55
          );
          fromGraph.highPass.frequency.exponentialRampToValueAtTime(900, t0 + D * 0.85);
          fromGraph.highPass.frequency.linearRampToValueAtTime(2400, t0 + D * 0.97);
        } else {
          fromGraph.highPass.frequency.setValueAtTime(
            Math.max(20, fromEffects.highPass || 22),
            t0 + D * 0.6
          );
          fromGraph.highPass.frequency.exponentialRampToValueAtTime(220, t0 + D * 0.92);
        }

        // Drop mid out of A so vocals don't smear B
        fromGraph.midEq.gain.setValueAtTime(fromEffects.mid, t0 + D * 0.6);
        fromGraph.midEq.gain.linearRampToValueAtTime(-6, t0 + D * 0.85);

        // Echo throw on A near the end
        const echoOut = plan.fxPlan?.echoOut || transitionType === "Echo Out";
        if (echoOut) {
          fromGraph.feedback.gain.setValueAtTime(clamp(fromEffects.echo, 0, 0.2), t0 + D * 0.7);
          fromGraph.feedback.gain.linearRampToValueAtTime(0.34, t0 + D * 0.88);
          fromGraph.feedback.gain.linearRampToValueAtTime(0.06, t0 + D * 1.0);
        }

        // A's volume tail: full through the blend, gentle pull-down at the very end
        fromGraph.deckVol.gain.setValueAtTime(fromVol, t0 + D * 0.78);
        fromGraph.deckVol.gain.linearRampToValueAtTime(fromVol * 0.55, t0 + D * 0.92);
        fromGraph.deckVol.gain.linearRampToValueAtTime(0.0001, t0 + D * 0.99);
      }

      const stepMs = 30;
      const totalSteps = Math.max(40, Math.floor((D * 1000) / stepMs));
      let currentStep = 0;

      const finalize = () => {
        clearFadeTimer();
        const decksLatest = decksRef.current;
        if (fromGraph) {
          try {
            fromGraph.deckVol.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            fromGraph.lowEq.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            fromGraph.midEq.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            fromGraph.highPass.frequency.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            fromGraph.feedback.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
          } catch {}
          fromGraph.deckVol.gain.value = decksLatest[fromDeck].volume;
        }
        if (toGraph) {
          try {
            toGraph.deckVol.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            toGraph.lowEq.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            toGraph.midEq.gain.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
            toGraph.highPass.frequency.cancelScheduledValues(audioCtxRef.current?.currentTime || 0);
          } catch {}
          configureDeckEffects(toDeck, decksLatest[toDeck].effects);
          toGraph.deckVol.gain.value = decksLatest[toDeck].volume;
        }
        pauseDeck(fromDeck);
        setLeadDeck(toDeck);
        const oldUrl = decksLatest[fromDeck].song?.objectUrl;
        if (oldUrl) {
          URL.revokeObjectURL(oldUrl);
          urlPoolRef.current.delete(oldUrl);
        }
        analysisRef.current[fromDeck] = { buffer: null, beats: [], duration: 0, bpm: 0 };
        runtimeRef.current[fromDeck].pauseOffset = 0;
        setDecks((prev) => ({
          ...prev,
          [fromDeck]: { ...defaultDeck(fromDeck), volume: prev[fromDeck].volume },
        }));
        transitionStateRef.current.active = false;
        transitionStateRef.current.armed = false;
        transitionCooldownUntilRef.current = Date.now() + 2500;
        if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = setTimeout(() => {
          transitionStateRef.current.lastKey = "";
        }, 2700);
      };

      fadeTimerRef.current = setInterval(() => {
        currentStep += 1;
        const progress = clamp(currentStep / totalSteps, 0, 1);
        const crossValue = clamp(
          styleEnvelope(transitionType, progress, direction, origin),
          0,
          1
        );
        setCrossfader(crossValue);
        if (currentStep >= totalSteps) finalize();
      }, stepMs);
    },
    [autoMixMode, crossfader, pauseDeck, playDeck, syncDecks, syncEnabled, transitionSeconds]
  );

  const scheduleTransition = useCallback(
    (fromDeck, toDeck, plan = null, countdown = 5) => {
      if (Date.now() < transitionCooldownUntilRef.current) return;
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      const resolvedPlan = plan || ensurePlannedTransition(fromDeck, toDeck);
      transitionStateRef.current.armed = true;
      let count = countdown;
      setMixCountdown({ fromDeck, toDeck, value: count });
      if (mixCountdownTimerRef.current) clearInterval(mixCountdownTimerRef.current);
      mixCountdownTimerRef.current = setInterval(() => {
        count -= 1;
        if (count > 0) {
          setMixCountdown({ fromDeck, toDeck, value: count });
          return;
        }
        clearMixCountdown();
        executeTransition(fromDeck, toDeck, resolvedPlan);
      }, 1000);
    },
    [clearMixCountdown, ensurePlannedTransition, executeTransition]
  );

  useEffect(() => {
    scheduleTransitionRef.current = scheduleTransition;
  }, [scheduleTransition]);

  useEffect(() => {
    leadDeckRef.current = leadDeck;
  }, [leadDeck]);
  useEffect(() => {
    autoMixModeRef.current = autoMixMode;
  }, [autoMixMode]);
  useEffect(() => {
    transitionSecondsRef.current = transitionSeconds;
  }, [transitionSeconds]);
  useEffect(() => {
    transitionAutoRef.current = transitionAuto;
  }, [transitionAuto]);
  useEffect(() => {
    ensurePlannedTransitionRef.current = ensurePlannedTransition;
  }, [ensurePlannedTransition]);
  useEffect(() => {
    playDeckRef.current = playDeck;
  }, [playDeck]);
  useEffect(() => {
    performSpiceRoutineRef.current = performSpiceRoutine;
  }, [performSpiceRoutine]);

  useEffect(() => {
    if (!autoMixEnabled) {
      if (autoMixTimerRef.current) clearInterval(autoMixTimerRef.current);
      autoMixTimerRef.current = null;
      transitionStateRef.current.active = false;
      if (mixCountdownTimerRef.current) {
        clearInterval(mixCountdownTimerRef.current);
        mixCountdownTimerRef.current = null;
      }
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
      transitionStateRef.current.armed = false;
      Promise.resolve().then(() => {
        if (isMountedRef.current) setMixCountdown(null);
      });
      return;
    }
    autoMixTimerRef.current = setInterval(() => {
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      const decksNow = decksRef.current;
      const lead = decksNow[leadDeckRef.current];
      const otherName = leadDeckRef.current === "A" ? "B" : "A";
      const next = decksNow[otherName];

      if (!decksNow.A.isPlaying && !decksNow.B.isPlaying) {
        const fallback = lead?.song
          ? leadDeckRef.current
          : decksNow.A.song
          ? "A"
          : decksNow.B.song
          ? "B"
          : null;
        if (fallback) {
          if (fallback !== leadDeckRef.current) setLeadDeck(fallback);
          playDeckRef.current?.(fallback);
        }
        return;
      }

      const fromDeck = leadDeckRef.current;
      const toDeck = otherName;
      if (!lead?.song || !lead.isPlaying || !analysisRef.current[fromDeck].buffer || !next?.song) return;
      if (!lead.analysis || !next.analysis) return;

      const ts = transitionSecondsRef.current;
      const fromDuration = analysisRef.current[fromDeck].duration || 0;
      const remaining = fromDuration - lead.position;

      // Real DJs let a track breathe before mixing. Short floor so the engine still feels alive.
      const minRideSeconds = fromDuration > 60 ? 14 : 6;
      if (lead.position < minRideSeconds && remaining > 18) return;

      const best = ensurePlannedTransitionRef.current?.(fromDeck, toDeck);
      if (!best) {
        // Engine said "keep waiting". Only force when the song is genuinely about to end.
        if (remaining <= 10) {
          scheduleTransitionRef.current?.(fromDeck, toDeck, null, Math.max(2, Math.floor(remaining - 4)));
        }
        return;
      }

      const blendSeconds = transitionAutoRef.current
        ? clamp(best.recommendedSeconds || ts * 1.6, 8, 60)
        : clamp(ts, 4, 60);
      // We want the blend center to sit roughly at exitPhrase.end — so kick the countdown
      // so that executeTransition starts ~ blendSeconds/2 before exit.
      const baseCountdown = 5;
      const countdown =
        remaining < blendSeconds + baseCountdown + 2
          ? Math.max(2, Math.min(baseCountdown, Math.floor(remaining - 4)))
          : baseCountdown;
      const triggerAt = Math.max(
        minRideSeconds,
        best.fromTime - blendSeconds / 2 - countdown
      );
      const transitionKey = `${fromDeck}:${toDeck}:${best.fromTime.toFixed(2)}:${best.toTime.toFixed(2)}`;

      if (
        lead.position >= triggerAt &&
        transitionStateRef.current.lastKey !== transitionKey
      ) {
        transitionStateRef.current.lastKey = transitionKey;
        scheduleTransitionRef.current?.(fromDeck, toDeck, best, countdown);
      }
    }, 700);

    return () => {
      if (autoMixTimerRef.current) clearInterval(autoMixTimerRef.current);
      autoMixTimerRef.current = null;
    };
  }, [autoMixEnabled]);

  useEffect(
    () => () => {
      DECKS.forEach((name) => stopDeckSource(name, false));
      clearFadeTimer();
      clearMixCountdown();
      if (autoMixTimerRef.current) clearInterval(autoMixTimerRef.current);
      if (transitionPlanTimerRef.current) clearInterval(transitionPlanTimerRef.current);
      if (fxSpiceTimerRef.current) clearInterval(fxSpiceTimerRef.current);
      if (fxResetTimerRef.current) clearTimeout(fxResetTimerRef.current);
      if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
      if (audioCtxRef.current) audioCtxRef.current.close();
      analysisRef.current.A = { buffer: null, beats: [], duration: 0, bpm: 0 };
      analysisRef.current.B = { buffer: null, beats: [], duration: 0, bpm: 0 };
      urlPoolRef.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [clearMixCountdown, stopDeckSource]
  );

  useEffect(() => {
    transitionStateRef.current.lastKey = "";
  }, [decks.A.song?.id, decks.B.song?.id, leadDeck, autoMixMode]);

  useEffect(() => {
    Promise.resolve().then(() => {
      if (isMountedRef.current) invalidatePlannedTransition();
    });
  }, [deckASongId, deckBSongId, leadDeck, autoMixMode, invalidatePlannedTransition]);

  useEffect(() => {
    if (transitionPlanTimerRef.current) clearInterval(transitionPlanTimerRef.current);
    const compute = () => {
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      const fromDeck = leadDeckRef.current;
      const toDeck = fromDeck === "A" ? "B" : "A";
      const decksNow = decksRef.current;
      if (!decksNow[fromDeck].song || !decksNow[toDeck].song) return;
      ensurePlannedTransitionRef.current?.(fromDeck, toDeck, false);
    };
    compute();
    transitionPlanTimerRef.current = setInterval(compute, 2000);
    return () => {
      if (transitionPlanTimerRef.current) clearInterval(transitionPlanTimerRef.current);
    };
  }, []);

  const transitionHints = useMemo(() => {
    const fromDeck = leadDeck;
    const toDeck = leadDeck === "A" ? "B" : "A";
    const plan =
      plannedTransition &&
      plannedTransition.fromDeck === fromDeck &&
      plannedTransition.toDeck === toDeck
        ? plannedTransition.plan
        : null;
    if (!plan) return { A: { exit: null, entry: null }, B: { exit: null, entry: null } };
    return {
      A:
        fromDeck === "A"
          ? { exit: Number(plan.fromTime.toFixed(2)), entry: null }
          : { exit: null, entry: Number(plan.toTime.toFixed(2)) },
      B:
        fromDeck === "B"
          ? { exit: Number(plan.fromTime.toFixed(2)), entry: null }
          : { exit: null, entry: Number(plan.toTime.toFixed(2)) },
    };
  }, [leadDeck, plannedTransition]);

  useEffect(() => {
    if (fxSpiceTimerRef.current) clearInterval(fxSpiceTimerRef.current);
    fxSpiceTimerRef.current = setInterval(() => {
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      if (Date.now() - lastSpiceAtRef.current < 28000) return;
      const decksNow = decksRef.current;
      const playing = DECKS.filter((name) => decksNow[name].isPlaying && decksNow[name].song);
      if (playing.length !== 1) return;
      const deckName = playing[0];
      const d = decksNow[deckName];
      if (!d || d.position < 18) return;
      performSpiceRoutineRef.current?.(deckName);
      lastSpiceAtRef.current = Date.now();
      setLastTransitionMeta({
        mode: autoMixModeRef.current,
        style: "Live DJ spice",
        from: Number(d.position.toFixed(1)),
        to: Number(d.position.toFixed(1)),
      });
    }, 9000);
    return () => {
      if (fxSpiceTimerRef.current) clearInterval(fxSpiceTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (liveGestureTimerRef.current) clearInterval(liveGestureTimerRef.current);
    const tickGesture = () => {
      if (transitionStateRef.current.active || transitionStateRef.current.armed) return;
      const ctx = audioCtxRef.current;
      if (!ctx) return;
      const decksNow = decksRef.current;
      const lead = decksNow[leadDeckRef.current];
      if (!lead?.isPlaying || !lead.analysis) return;
      const graph = graphRef.current?.[leadDeckRef.current];
      if (!graph) return;
      const phrase =
        lead.analysis.phrases.find((p) => lead.position >= p.start && lead.position < p.end) ||
        null;
      const gesture = planLiveGesture({
        ctx,
        graph,
        effects: lead.effects,
        deckVolTarget: lead.volume,
        bpm: lead.bpm || 120,
        position: lead.position,
        phrase,
        barCount: livePerformanceCounterRef.current,
        mode: autoMixModeRef.current,
      });
      livePerformanceCounterRef.current += 1;
      if (gesture && isMountedRef.current) {
        setLiveStatus({
          phrase: phrase ? describePhrase(phrase) : "—",
          gesture: gesture.gesture,
          label: gesture.label,
        });
      }
    };

    // First gesture after a short delay so it doesn't fire on app boot.
    const startTimeout = setTimeout(() => {
      tickGesture();
      liveGestureTimerRef.current = setInterval(tickGesture, 5500);
    }, 4000);

    return () => {
      clearTimeout(startTimeout);
      if (liveGestureTimerRef.current) clearInterval(liveGestureTimerRef.current);
    };
  }, []);

  const startMixingSession = () => {
    ensureContext();
    const availableLead = decks.A.song ? "A" : decks.B.song ? "B" : null;
    if (!availableLead) return;
    setLeadDeck(availableLead);
    playDeck(availableLead);
    setAutoMixEnabled(true);
  };

  const startRecording = useCallback(() => {
    ensureContext();
    const dest = graphRef.current?.recordingDest;
    if (!dest) {
      setRecordingState({ active: false, blobUrl: null, error: "Recording unsupported" });
      return;
    }
    try {
      const stream = dest.stream;
      recorderStreamRef.current = stream;
      recorderChunksRef.current = [];
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : "audio/webm";
      const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 192000 });
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size) recorderChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(recorderChunksRef.current, { type: mime });
        const url = URL.createObjectURL(blob);
        setRecordingState({ active: false, blobUrl: url, error: null });
      };
      recorder.start(1000);
      recorderRef.current = recorder;
      setRecordingState((prev) => ({ ...prev, active: true, error: null, blobUrl: null }));
    } catch (err) {
      setRecordingState({
        active: false,
        blobUrl: null,
        error: err instanceof Error ? err.message : "Recording failed to start",
      });
    }
  }, [ensureContext]);

  const stopRecording = useCallback(() => {
    const rec = recorderRef.current;
    if (!rec) return;
    try {
      rec.stop();
    } catch {}
    recorderRef.current = null;
  }, []);

  const queueAction = (index, delta) => {
    setQueue((prev) => {
      const next = [...prev];
      const to = index + delta;
      if (to < 0 || to >= next.length) return prev;
      [next[index], next[to]] = [next[to], next[index]];
      return next;
    });
  };

  const removeFromQueue = (id) => {
    setQueue((prev) => prev.filter((song) => song.id !== id));
  };

  const deckCard = (deckName) => {
    const deck = decks[deckName];
    const accent = deckName === "A" ? "#5fc7ff" : "#ff7adf";
    const duration = deck.duration || 0;
    const isLead = leadDeck === deckName;
    const beatPeriod = deck.bpm > 0 ? `${(60 / deck.bpm).toFixed(3)}s` : "0.5s";
    const phraseHere = deck.analysis?.phrases?.find(
      (p) => deck.position >= p.start && deck.position < p.end
    );
    const live = liveLevels[deckName] || {};

    return (
      <section className={`${styles.deck} ${isLead ? styles.deckLead : ""}`}>
        <div className={styles.deckHeader}>
          <div className={styles.deckHeaderLeft}>
            <h2>
              <span className={styles.deckBadge} style={{ background: accent }}>
                {deckName}
              </span>
              Deck {deckName}
              {isLead ? <span className={styles.leadPill}>LEAD</span> : null}
            </h2>
            <span
              className={`${styles.beatDot} ${deck.isPlaying ? styles.beatDotActive : ""}`}
              style={{ animationDuration: beatPeriod, background: accent }}
            />
          </div>
          <div className={styles.deckMeta}>
            <span className={styles.bpm}>{deck.bpm ? `${deck.bpm} BPM` : "-- BPM"}</span>
            {deck.analysis ? (
              <span className={styles.metaTag}>{deck.analysis.key}</span>
            ) : null}
            {phraseHere ? (
              <span className={styles.metaTag}>{phraseHere.type}</span>
            ) : null}
          </div>
        </div>

        <p className={styles.songTitle}>{deck.song?.name || "No track loaded"}</p>

        <div className={styles.vinylRow}>
          <div className={`${styles.vinyl} ${deck.isPlaying ? styles.spin : ""}`}>
            <span className={styles.vinylLabel} style={{ background: accent }}>
              {deckName}
            </span>
          </div>
          <div className={styles.deckQuickActions}>
            <button
              type="button"
              className={`${styles.iconButton} ${deck.isPlaying ? styles.iconButtonActive : ""}`}
              onClick={() => (deck.isPlaying ? pauseDeck(deckName) : playDeck(deckName))}
            >
              {deck.isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => setCue(deckName)}
              title="Set cue point at current position"
            >
              Set Cue
            </button>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => jumpCue(deckName)}
              title="Jump to cue point"
            >
              Cue
            </button>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => setLeadDeck(deckName)}
              disabled={isLead}
              title="Make this deck the lead"
            >
              Make Lead
            </button>
          </div>
        </div>

        <div className={styles.waveformWrap}>
          {deck.song?.objectUrl ? (
            <WaveformView
              audioUrl={deck.song.objectUrl}
              accent={accent}
              duration={duration}
              currentTime={deck.position}
              exitHintTime={transitionHints[deckName]?.exit ?? null}
              entryHintTime={transitionHints[deckName]?.entry ?? null}
              onSeek={(seconds) => seekDeck(deckName, seconds)}
            />
          ) : (
            <div className={styles.waveformPlaceholder}>Waveform ready when a track loads.</div>
          )}
        </div>

        <div className={styles.phraseRow}>
          <PhraseStrip
            phrases={deck.analysis?.phrases}
            duration={duration}
            currentTime={deck.position}
            accent={accent}
            exitTime={transitionHints[deckName]?.exit ?? null}
            entryTime={transitionHints[deckName]?.entry ?? null}
          />
          <div className={styles.timeRow}>
            <span>{formatTime(deck.position)}</span>
            <span className={styles.timeRowDuration}>{formatTime(duration)}</span>
          </div>
        </div>

        <div className={styles.seekWrap}>
          <input
            type="range"
            min={0}
            max={duration || 1}
            step={0.01}
            value={Math.min(deck.position, duration || 1)}
            onChange={(e) => onSeekDrag(deckName, e.target.value)}
            onMouseUp={() => commitSeek(deckName)}
            onTouchEnd={() => commitSeek(deckName)}
          />
        </div>

        <div className={styles.knobRow}>
          <KnobLabel
            name="Volume"
            value={deck.volume.toFixed(2)}
            liveRaw={live.volume}
            min={0}
            max={1}
            formatLive={(v) => v.toFixed(2)}
            accent={accent}
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={deck.volume}
              onChange={(e) => updateDeckVolume(deckName, e.target.value)}
            />
          </KnobLabel>
        </div>

        <div className={styles.effectsGrid}>
          <KnobLabel
            name="Bass"
            value={deck.effects.bass.toFixed(1)}
            liveRaw={live.bass != null ? Math.max(-15, Math.min(15, live.bass)) : null}
            min={-15}
            max={15}
            formatLive={(v) => v.toFixed(1)}
            accent={accent}
          >
            <input
              type="range"
              min={-15}
              max={15}
              step={0.5}
              value={deck.effects.bass}
              onChange={(e) => updateEffect(deckName, "bass", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="Mid"
            value={deck.effects.mid.toFixed(1)}
            liveRaw={live.mid != null ? Math.max(-15, Math.min(15, live.mid)) : null}
            min={-15}
            max={15}
            formatLive={(v) => v.toFixed(1)}
            accent={accent}
          >
            <input
              type="range"
              min={-15}
              max={15}
              step={0.5}
              value={deck.effects.mid}
              onChange={(e) => updateEffect(deckName, "mid", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="Treble"
            value={deck.effects.treble.toFixed(1)}
            liveRaw={live.treble != null ? Math.max(-15, Math.min(15, live.treble)) : null}
            min={-15}
            max={15}
            formatLive={(v) => v.toFixed(1)}
            accent={accent}
          >
            <input
              type="range"
              min={-15}
              max={15}
              step={0.5}
              value={deck.effects.treble}
              onChange={(e) => updateEffect(deckName, "treble", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="Low-pass"
            value={
              deck.effects.lowPass >= 19000 ? "open" : `${Math.round(deck.effects.lowPass)} Hz`
            }
            liveRaw={live.lowPass}
            min={300}
            max={20000}
            formatLive={(v) => (v >= 19000 ? "open" : `${Math.round(v)} Hz`)}
            accent={accent}
          >
            <input
              type="range"
              min={300}
              max={20000}
              step={10}
              value={deck.effects.lowPass}
              onChange={(e) => updateEffect(deckName, "lowPass", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="High-pass"
            value={deck.effects.highPass <= 25 ? "open" : `${Math.round(deck.effects.highPass)} Hz`}
            liveRaw={live.highPass}
            min={20}
            max={6000}
            formatLive={(v) => (v <= 25 ? "open" : `${Math.round(v)} Hz`)}
            accent={accent}
          >
            <input
              type="range"
              min={20}
              max={6000}
              step={10}
              value={deck.effects.highPass}
              onChange={(e) => updateEffect(deckName, "highPass", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="Echo"
            value={deck.effects.echo.toFixed(2)}
            liveRaw={live.echo != null ? Math.max(0, Math.min(0.85, live.echo)) : null}
            min={0}
            max={0.85}
            formatLive={(v) => v.toFixed(2)}
            accent={accent}
          >
            <input
              type="range"
              min={0}
              max={0.85}
              step={0.01}
              value={deck.effects.echo}
              onChange={(e) => updateEffect(deckName, "echo", e.target.value)}
            />
          </KnobLabel>
          <KnobLabel
            name="Reverb"
            value={deck.effects.reverb.toFixed(2)}
            liveRaw={live.reverb != null ? Math.max(0, Math.min(1, live.reverb)) : null}
            min={0}
            max={1}
            formatLive={(v) => v.toFixed(2)}
            accent={accent}
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={deck.effects.reverb}
              onChange={(e) => updateEffect(deckName, "reverb", e.target.value)}
            />
          </KnobLabel>
        </div>
      </section>
    );
  };

  const plannedRecommendedSec = plannedTransition?.plan?.recommendedSeconds || null;
  const effectiveTransitionSeconds = transitionAuto && plannedRecommendedSec
    ? Math.round(plannedRecommendedSec)
    : transitionSeconds;

  const plannedSummary = plannedTransition
    ? `${plannedTransition.plan.transitionType} · Deck ${plannedTransition.fromDeck}→${plannedTransition.toDeck} @ ${plannedTransition.plan.fromTime.toFixed(1)}s · ${Math.round(plannedTransition.plan.recommendedSeconds)}s blend`
    : autoMixEnabled
    ? "Listening for the next musical moment…"
    : "Auto Mix off";

  const leadDeckState = decks[leadDeck];

  const sessionActive = autoMixEnabled || decks.A.isPlaying || decks.B.isPlaying;
  const handleSessionToggle = () => {
    if (sessionActive) {
      setAutoMixEnabled(false);
      if (decks.A.isPlaying) pauseDeck("A");
      if (decks.B.isPlaying) pauseDeck("B");
      transitionStateRef.current.active = false;
      transitionStateRef.current.armed = false;
      transitionStateRef.current.lastKey = "";
      transitionCooldownUntilRef.current = 0;
      clearFadeTimer();
      clearMixCountdown();
    } else {
      startMixingSession();
    }
  };

  return (
    <main className={styles.app}>
      <header className={styles.topBar}>
        <div className={styles.brand}>
          <h1>Neon Pulse DJ</h1>
          <p>AI-augmented dual-deck mixer · 100% in-browser</p>
        </div>
        <div className={styles.headerControls}>
          <button
            className={`${styles.startMixBtn} ${sessionActive ? styles.startMixBtnActive : ""}`}
            onClick={handleSessionToggle}
          >
            {sessionActive ? "⏹ Stop Mixing" : "🎧 Start Mixing"}
          </button>
          <label className={styles.toggleRow}>
            <input
              type="checkbox"
              checked={autoMixEnabled}
              onChange={(e) => setAutoMixEnabled(e.target.checked)}
            />
            Auto Mix AI
          </label>
          <select
            className={styles.modeSelect}
            value={autoMixMode}
            onChange={(e) => setAutoMixMode(e.target.value)}
          >
            <option value="Smart">Smart</option>
            <option value="Bollywood">Bollywood</option>
            <option value="Techno">Techno</option>
            <option value="House">House</option>
            <option value="Hip-Hop">Hip-Hop</option>
          </select>
        </div>
      </header>

      <section className={styles.statusBar}>
        <div className={styles.statusItem}>
          <span className={styles.statusLabel}>Lead</span>
          <span className={styles.statusValue}>
            Deck {leadDeck} · {leadDeckState?.bpm ? `${leadDeckState.bpm} BPM` : "—"}
          </span>
        </div>
        <div className={styles.statusItem}>
          <span className={styles.statusLabel}>Phrase</span>
          <span className={styles.statusValue}>{liveStatus.phrase || "—"}</span>
        </div>
        <div className={styles.statusItem}>
          <span className={styles.statusLabel}>AI Move</span>
          <span className={styles.statusValue}>
            {liveStatus.label || (autoMixEnabled ? "Holding" : "Idle")}
          </span>
        </div>
        <div className={styles.statusItem}>
          <span className={styles.statusLabel}>Up Next</span>
          <span className={styles.statusValue}>{plannedSummary}</span>
        </div>
        <div className={styles.statusItem}>
          <span className={styles.statusLabel}>Last Mix</span>
          <span className={styles.statusValue}>
            {lastTransitionMeta
              ? `${lastTransitionMeta.style} (${lastTransitionMeta.mode}) ${lastTransitionMeta.from}s→${lastTransitionMeta.to}s`
              : "—"}
          </span>
        </div>
        {mixCountdown ? (
          <div className={styles.countdownBig}>
            <span>Mix in</span>
            <strong>{mixCountdown.value}</strong>
          </div>
        ) : null}
      </section>

      <section className={styles.deckGrid}>
        {deckCard("A")}

        <section className={styles.mixer}>
          <h2>Mixer Console</h2>

          <div className={styles.mixerSection}>
            <KnobLabel name="Master" value={masterVolume.toFixed(2)}>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={masterVolume}
                onChange={(e) => setMasterVolume(Number(e.target.value))}
              />
            </KnobLabel>
            <KnobLabel
              name="Crossfader"
              value={
                crossfader < 0.05
                  ? "A"
                  : crossfader > 0.95
                  ? "B"
                  : crossfader.toFixed(2)
              }
            >
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={crossfader}
                onChange={(e) => setCrossfader(Number(e.target.value))}
              />
              <div className={styles.crossfaderLabels}>
                <span>A</span>
                <span>B</span>
              </div>
            </KnobLabel>
            <div className={styles.lengthBlock}>
              <span className={styles.knobHeader}>
                <span className={styles.knobName}>Length</span>
                <span className={styles.knobValue}>
                  {effectiveTransitionSeconds}s
                  {transitionAuto ? (
                    <span className={styles.lengthAutoTag}>
                      {" "}
                      · {plannedRecommendedSec ? "auto" : "auto (waiting)"}
                    </span>
                  ) : (
                    <span className={styles.lengthAutoTag}> · manual</span>
                  )}
                </span>
              </span>
              <div className={styles.lengthRow}>
                <button
                  className={`${styles.iconButton} ${transitionAuto ? styles.iconButtonActive : ""}`}
                  onClick={() => setTransitionAuto((v) => !v)}
                  title="Toggle automatic blend length"
                >
                  {transitionAuto ? "Auto" : "Manual"}
                </button>
                <input
                  type="range"
                  min={4}
                  max={45}
                  step={1}
                  value={transitionSeconds}
                  onChange={(e) => setTransitionSeconds(Number(e.target.value))}
                  disabled={transitionAuto}
                />
              </div>
              <p className={styles.lengthHint}>
                {transitionAuto
                  ? "AI picks the blend length from BPM, genre and phrase structure."
                  : "Drag to set a fixed blend length (overrides AI)."}
              </p>
            </div>
          </div>

          <div className={styles.mixerActions}>
            <button
              className={`${styles.iconButton} ${syncEnabled ? styles.iconButtonActive : ""}`}
              onClick={() => setSyncEnabled((s) => !s)}
            >
              Sync {syncEnabled ? "On" : "Off"}
            </button>
            <button className={styles.iconButton} onClick={syncDecks}>
              Beat Match
            </button>
            <button
              className={styles.iconButton}
              onClick={() => {
                const fromDeck = leadDeck;
                const toDeck = leadDeck === "A" ? "B" : "A";
                const plan = ensurePlannedTransition(fromDeck, toDeck, true);
                scheduleTransition(fromDeck, toDeck, plan, 5);
              }}
              disabled={!decks.A.song || !decks.B.song}
            >
              ⚡ Force Transition
            </button>
          </div>

          <div className={styles.recordSection}>
            <h3 className={styles.sectionTitle}>Record</h3>
            <div className={styles.recordRow}>
              {!recordingState.active ? (
                <button
                  className={`${styles.iconButton} ${styles.recordButton}`}
                  onClick={startRecording}
                >
                  ⏺ Record Mix
                </button>
              ) : (
                <button
                  className={`${styles.iconButton} ${styles.recordButtonActive}`}
                  onClick={stopRecording}
                >
                  ⏹ Stop Recording
                </button>
              )}
              {recordingState.blobUrl ? (
                <a
                  className={styles.iconButton}
                  href={recordingState.blobUrl}
                  download="neon-pulse-mix.webm"
                >
                  ⬇ Download
                </a>
              ) : null}
            </div>
            {recordingState.error ? (
              <p className={styles.error}>{recordingState.error}</p>
            ) : (
              <p className={styles.helper}>
                {recordingState.active
                  ? "Recording master output…"
                  : "Capture the master output as a webm file."}
              </p>
            )}
          </div>
        </section>

        {deckCard("B")}
      </section>

      <section className={styles.queuePanel}>
        <div className={styles.queueHeader}>
          <h3>Queue / Library</h3>
          <div className={styles.queueHeaderActions}>
            <span className={styles.helper}>{queue.length} tracks loaded</span>
            <label className={styles.upload}>
              ⬆ Upload Tracks
              <input
                type="file"
                accept=".mp3,.wav,.m4a,.ogg,audio/*"
                multiple
                onChange={handleUpload}
              />
            </label>
          </div>
        </div>
        <p className={styles.helper}>
          Songs stay in queue after loading. Supported: MP3/WAV/M4A/OGG, max 10 MB per file.
        </p>
        {error ? <p className={styles.error}>{error}</p> : null}
        <ul className={styles.queueList}>
          {queue.length === 0 ? (
            <li className={styles.queueEmpty}>
              Drop a couple of tracks above to start mixing.
            </li>
          ) : null}
          {queue.map((song, index) => {
            const loadedDeck = songDeckMap.get(song.id);
            return (
              <li key={song.id} className={styles.queueItem}>
                <div className={styles.queueSongMeta}>
                  <span className={styles.queueIndex}>{index + 1}</span>
                  <span className={styles.queueName}>{song.name}</span>
                  {loadedDeck ? (
                    <span className={styles.queueBadge}>Deck {loadedDeck}</span>
                  ) : (
                    <span className={styles.queueBadgeMuted}>Ready</span>
                  )}
                </div>
                <div className={styles.queueActions}>
                  <button
                    className={styles.iconButton}
                    onClick={() => loadSongToDeck("A", song.id)}
                    disabled={loadingDecks.A}
                  >
                    {loadingDecks.A ? "Loading…" : "Load A"}
                  </button>
                  <button
                    className={styles.iconButton}
                    onClick={() => loadSongToDeck("B", song.id)}
                    disabled={loadingDecks.B}
                  >
                    {loadingDecks.B ? "Loading…" : "Load B"}
                  </button>
                  <button className={styles.iconButton} onClick={() => queueAction(index, -1)}>
                    ↑
                  </button>
                  <button className={styles.iconButton} onClick={() => queueAction(index, 1)}>
                    ↓
                  </button>
                  <button className={styles.iconButton} onClick={() => removeFromQueue(song.id)}>
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <footer className={styles.footer}>
        Tip: load 2+ tracks, hit <strong>Start Mixing</strong>, and watch the AI plan exits, ride EQ, and blend phrase-to-phrase.
      </footer>
    </main>
  );
}

function KnobLabel({
  name,
  value,
  children,
  liveRaw = null,
  min = null,
  max = null,
  formatLive = null,
  accent = "#b48cff",
}) {
  const hasRange = min != null && max != null;
  const livePct =
    hasRange && liveRaw != null
      ? Math.max(0, Math.min(100, ((liveRaw - min) / (max - min)) * 100))
      : null;
  const liveDelta =
    liveRaw != null && hasRange
      ? Math.abs(liveRaw - parseFloat(value)) / Math.max(1e-6, max - min)
      : 0;
  const isAuto = livePct != null && liveDelta > 0.04;
  const liveLabel = isAuto && formatLive ? formatLive(liveRaw) : null;
  return (
    <label className={`${styles.knob} ${isAuto ? styles.knobAuto : ""}`}>
      <span className={styles.knobHeader}>
        <span className={styles.knobName}>{name}</span>
        <span className={styles.knobValue}>
          {value}
          {liveLabel ? (
            <span className={styles.knobAutoTag} style={{ color: accent }}>
              {" "}
              · AI {liveLabel}
            </span>
          ) : null}
        </span>
      </span>
      {children}
      {livePct != null ? (
        <div className={styles.knobLiveTrack}>
          <div
            className={styles.knobLiveDot}
            style={{ left: `${livePct}%`, background: accent, boxShadow: `0 0 8px ${accent}` }}
          />
        </div>
      ) : null}
    </label>
  );
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
/* eslint-enable react-hooks/immutability */
