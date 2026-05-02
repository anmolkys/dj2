"use client";

import { useMemo } from "react";

const TYPE_COLOR = {
  intro: "rgba(110, 168, 255, 0.55)",
  build: "rgba(170, 130, 255, 0.55)",
  verse: "rgba(140, 180, 220, 0.45)",
  chorus: "rgba(255, 120, 170, 0.6)",
  drop: "rgba(255, 175, 80, 0.7)",
  breakdown: "rgba(95, 215, 200, 0.55)",
  instrumental: "rgba(160, 200, 235, 0.45)",
  outro: "rgba(140, 150, 175, 0.55)",
};

export default function PhraseStrip({
  phrases,
  duration,
  currentTime = 0,
  accent = "#7fbcff",
  exitTime = null,
  entryTime = null,
}) {
  const segments = useMemo(() => {
    if (!phrases?.length || !duration) return [];
    return phrases.map((p, i) => ({
      ...p,
      key: `${p.start}-${i}`,
      left: (p.start / duration) * 100,
      width: ((p.end - p.start) / duration) * 100,
    }));
  }, [phrases, duration]);

  const playLeft =
    duration > 0 ? `${Math.max(0, Math.min(100, (currentTime / duration) * 100))}%` : null;
  const exitLeft =
    exitTime != null && duration > 0
      ? `${Math.max(0, Math.min(100, (exitTime / duration) * 100))}%`
      : null;
  const entryLeft =
    entryTime != null && duration > 0
      ? `${Math.max(0, Math.min(100, (entryTime / duration) * 100))}%`
      : null;

  if (!segments.length) {
    return (
      <div
        style={{
          height: 18,
          borderRadius: 6,
          background: "rgba(255,255,255,0.04)",
          border: "1px solid rgba(255,255,255,0.05)",
        }}
      />
    );
  }

  return (
    <div
      style={{
        position: "relative",
        height: 18,
        borderRadius: 6,
        overflow: "hidden",
        background: "rgba(255,255,255,0.04)",
        border: "1px solid rgba(255,255,255,0.06)",
      }}
      title="Phrase map"
    >
      {segments.map((s) => (
        <div
          key={s.key}
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: `${s.left}%`,
            width: `${s.width}%`,
            background: TYPE_COLOR[s.type] || "rgba(170, 188, 220, 0.4)",
            borderRight: "1px solid rgba(0,0,0,0.25)",
            opacity: s.vocal ? 1 : 0.78,
          }}
          title={`${s.type}${s.vocal ? " · vocals" : ""} (${s.start.toFixed(1)}s–${s.end.toFixed(1)}s)`}
        />
      ))}
      {exitLeft ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: exitLeft,
            width: 2,
            background: "rgba(255, 80, 80, 0.95)",
            boxShadow: "0 0 8px rgba(255, 80, 80, 0.6)",
          }}
        />
      ) : null}
      {entryLeft ? (
        <div
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: entryLeft,
            width: 2,
            background: "rgba(0, 220, 240, 0.95)",
            boxShadow: "0 0 8px rgba(0, 220, 240, 0.6)",
          }}
        />
      ) : null}
      {playLeft ? (
        <div
          style={{
            position: "absolute",
            top: -2,
            bottom: -2,
            left: playLeft,
            width: 2,
            background: accent,
            boxShadow: `0 0 8px ${accent}`,
          }}
        />
      ) : null}
    </div>
  );
}
