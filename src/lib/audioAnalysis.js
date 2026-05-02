const MIN_BPM = 70;
const MAX_BPM = 170;

function getChannelData(buffer) {
  if (buffer.numberOfChannels === 1) {
    return buffer.getChannelData(0);
  }

  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const mixed = new Float32Array(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) {
    mixed[i] = (left[i] + right[i]) * 0.5;
  }
  return mixed;
}

export function detectBpm(buffer) {
  const data = getChannelData(buffer);
  const sampleRate = buffer.sampleRate;
  const minLag = Math.floor(sampleRate * (60 / MAX_BPM));
  const maxLag = Math.floor(sampleRate * (60 / MIN_BPM));
  const step = 2;

  let bestLag = minLag;
  let bestCorr = -Infinity;

  for (let lag = minLag; lag <= maxLag; lag += step) {
    let corr = 0;
    for (let i = 0; i < data.length - lag; i += 300) {
      corr += data[i] * data[i + lag];
    }
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }

  const bpm = Math.round(60 / (bestLag / sampleRate));
  return Number.isFinite(bpm) ? Math.max(MIN_BPM, Math.min(MAX_BPM, bpm)) : 120;
}

export function generateBeatGrid(duration, bpm, startOffset = 0) {
  const beatDuration = 60 / Math.max(1, bpm);
  const beats = [];
  for (let t = startOffset; t < duration; t += beatDuration) {
    beats.push(t);
  }
  return beats;
}

export function nearestBeatOffset(beats, target = 0) {
  if (!beats.length) return target;
  let nearest = beats[0];
  let diff = Math.abs(nearest - target);
  for (let i = 1; i < beats.length; i += 1) {
    const currentDiff = Math.abs(beats[i] - target);
    if (currentDiff < diff) {
      nearest = beats[i];
      diff = currentDiff;
    }
  }
  return nearest;
}
