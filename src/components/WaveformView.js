"use client";

import { useEffect, useMemo, useRef } from "react";
import WaveSurfer from "wavesurfer.js";

export default function WaveformView({
  audioUrl,
  accent = "#00f7ff",
  onSeek,
  duration = 0,
  currentTime = 0,
  exitHintTime = null,
  entryHintTime = null,
}) {
  const containerRef = useRef(null);
  const wavesurferRef = useRef(null);
  const lastSeekAtRef = useRef(0);
  const onSeekRef = useRef(onSeek);

  useEffect(() => {
    onSeekRef.current = onSeek;
  }, [onSeek]);

  useEffect(() => {
    if (!containerRef.current || !audioUrl) return undefined;

    const ws = WaveSurfer.create({
      container: containerRef.current,
      waveColor: "rgba(255, 255, 255, 0.25)",
      progressColor: accent,
      cursorColor: "#ff4de1",
      height: 88,
      barWidth: 2,
      barGap: 1,
      barRadius: 3,
      normalize: true,
      interact: true,
    });

    ws.load(audioUrl);
    const handleInteraction = () => {
      const now = performance.now();
      if (now - lastSeekAtRef.current < 120) return;
      lastSeekAtRef.current = now;
      if (onSeekRef.current) {
        onSeekRef.current(ws.getCurrentTime());
      }
    };
    const handleError = () => {
      // Ignore abort/read errors caused by intentional teardown during rapid track switches.
    };
    ws.on("interaction", handleInteraction);
    ws.on("error", handleError);

    wavesurferRef.current = ws;
    return () => {
      try {
        ws.un("interaction", handleInteraction);
        ws.un("error", handleError);
      } catch {}
      try {
        ws.destroy();
      } catch {}
      wavesurferRef.current = null;
    };
  }, [audioUrl, accent]);

  const exitLeft = useMemo(() => {
    if (exitHintTime == null || duration <= 0) return null;
    return `${Math.max(0, Math.min(100, (exitHintTime / duration) * 100))}%`;
  }, [duration, exitHintTime]);

  const entryLeft = useMemo(() => {
    if (entryHintTime == null || duration <= 0) return null;
    return `${Math.max(0, Math.min(100, (entryHintTime / duration) * 100))}%`;
  }, [duration, entryHintTime]);

  const progressLeft = useMemo(() => {
    if (duration <= 0) return null;
    return `${Math.max(0, Math.min(100, (currentTime / duration) * 100))}%`;
  }, [currentTime, duration]);

  const nearExit = useMemo(() => {
    if (exitHintTime == null) return false;
    return Math.abs(currentTime - exitHintTime) <= 2;
  }, [currentTime, exitHintTime]);

  return (
    <div style={{ position: "relative" }}>
      <div ref={containerRef} />
      {exitLeft ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: exitLeft,
            width: 2,
            background: "rgba(255, 80, 80, 0.95)",
            boxShadow: nearExit ? "0 0 14px rgba(255, 80, 80, 0.95)" : "0 0 10px rgba(255, 80, 80, 0.6)",
            pointerEvents: "none",
          }}
        />
      ) : null}
      {exitLeft ? (
        <div
          style={{
            position: "absolute",
            left: `calc(${exitLeft} + 4px)`,
            top: 2,
            fontSize: 10,
            letterSpacing: "0.05em",
            color: "rgba(255, 120, 120, 0.95)",
            pointerEvents: "none",
          }}
        >
          EXIT
        </div>
      ) : null}
      {entryLeft ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: entryLeft,
            width: 2,
            background: "rgba(0, 244, 255, 0.95)",
            boxShadow: "0 0 10px rgba(0, 244, 255, 0.6)",
            pointerEvents: "none",
          }}
        />
      ) : null}
      {entryLeft ? (
        <div
          style={{
            position: "absolute",
            left: `calc(${entryLeft} + 4px)`,
            bottom: 2,
            fontSize: 10,
            letterSpacing: "0.05em",
            color: "rgba(90, 250, 255, 0.95)",
            pointerEvents: "none",
          }}
        >
          ENTRY
        </div>
      ) : null}
      {progressLeft ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: progressLeft,
            width: 2,
            background: "rgba(255, 255, 255, 0.95)",
            boxShadow: "0 0 10px rgba(255, 255, 255, 0.55)",
            pointerEvents: "none",
          }}
        />
      ) : null}
      {progressLeft ? (
        <div
          style={{
            position: "absolute",
            left: `calc(${progressLeft} + 4px)`,
            top: 16,
            fontSize: 10,
            letterSpacing: "0.05em",
            color: "rgba(255, 255, 255, 0.9)",
            pointerEvents: "none",
          }}
        >
          NOW
        </div>
      ) : null}
    </div>
  );
}
