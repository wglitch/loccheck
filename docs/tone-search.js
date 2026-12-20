const SAMPLE_COUNT = 33;
const MAX_TONES = 4;
const MIN_HZ = 25;

export function sampleSpectrum(spectrum, time, hz) {
  const column = Math.max(0, Math.min(spectrum.columns - 1, Math.floor(time / spectrum.duration * spectrum.columns)));
  const bin = hz / spectrum.hzPerBin;
  const left = Math.floor(bin);
  if (left < 0 || left + 1 >= spectrum.bins) return NaN;
  const index = column * spectrum.bins + left;
  const weight = bin - left;
  return spectrum.values[index] * (1 - weight) + spectrum.values[index + 1] * weight;
}

function contrast(spectrum, time, hz) {
  const separation = Math.max(4, 2 * spectrum.hzPerBin);
  const center = sampleSpectrum(spectrum, time, hz);
  const low = sampleSpectrum(spectrum, time, hz - separation);
  const high = sampleSpectrum(spectrum, time, hz + separation);
  return center - (low + high) / 2;
}

export function parseTemplate(text) {
  const raw = JSON.parse(text);
  if (!Array.isArray(raw.points) || raw.points.length < 2 || raw.points.length > 2000) throw new Error('points');
  const points = raw.points.map(({ time, factor }) => ({ time, factor }));
  if (points.some(({ time, factor }, index) => !Number.isFinite(time) || !Number.isFinite(factor)
    || factor < 0.25 || factor > 4 || (index > 0 && time <= points[index - 1].time))) throw new Error('points');
  return points;
}

export function factorAt(points, time) {
  const right = points.findIndex((point) => point.time >= time);
  if (right < 0) return points.at(-1).factor;
  if (right === 0) return points[0].factor;
  const a = points[right - 1];
  const b = points[right];
  return a.factor + (b.factor - a.factor) * (time - a.time) / (b.time - a.time);
}

function sampleCurve(start, end, factor) {
  return Array.from({ length: SAMPLE_COUNT }, (_, index) => {
    const time = start + (end - start) * index / (SAMPLE_COUNT - 1);
    return { time, factor: factor(time) };
  });
}

function* templates({ start, span, coarse }, template) {
  const end = start + span;
  if (template) {
    // The camera clock may be rounded to the minute. Search one shared offset for every tone.
    for (let offset = -60; offset <= 10; offset += 2) {
      const first = Math.max(start, template[0].time + offset);
      const last = Math.min(end, template.at(-1).time + offset);
      if (last - first < 5) continue;
      const curve = sampleCurve(first, last, (time) => factorAt(template, time - offset));
      const factors = curve.map((point) => point.factor);
      if (Math.max(...factors) / Math.min(...factors) >= 1.08) yield { curve, offset };
    }
    return;
  }

  for (const width of coarse ? [3, 7, 14] : [2, 4, 7, 12, 20, 32]) {
    const hop = coarse ? Math.max(2, width / 1.5) : Math.max(1, width / 2, span / 45);
    for (let center = start; center <= end; center += hop) {
      const first = Math.max(start, center - 2 * width);
      const last = Math.min(end, center + 2 * width);
      if (last - first < 5) continue;
      for (const depth of coarse ? [0.09, 0.17, 0.26] : [0.07, 0.12, 0.18, 0.24, 0.31]) {
        const curve = sampleCurve(first, last, (time) => {
          const relative = (time - center) / width;
          return 1 / (1 + depth * relative / Math.hypot(1, relative));
        });
        if (curve[0].factor / curve.at(-1).factor >= 1.08) yield { curve };
      }
    }
  }
}

const BLOCK_SIZE = 4;
const PROFILE_OFFSETS = [-2, -1, 0, 1, 2];

function measureBlock(spectrum, curve, factors, tone, separation, start, end, polarity) {
  const block = [];
  let supported = 0;
  let strength = 0;
  for (let index = start; index < end; index++) {
    const time = curve[index].time;
    const center = tone.hz * factors[index];
    const radius = separation * 0.35;
    let hz = center;
    let level = -Infinity;
    for (const offset of [-radius, -radius / 2, 0, radius / 2, radius]) {
      const value = polarity * sampleSpectrum(spectrum, time, center + offset);
      if (value > level) {
        level = value;
        hz = center + offset;
      }
    }
    const width = separation * 0.5;
    const profile = PROFILE_OFFSETS.map((offset) => polarity * sampleSpectrum(spectrum, time, hz + offset * width));
    const baseline = (profile[0] + profile[4]) / 2;
    const ridge = profile[2] - baseline;
    const mean = profile.reduce((sum, value) => sum + value, 0) / profile.length;
    const centered = profile.map((value) => value - mean);
    const norm = Math.hypot(...centered);
    const valid = ridge >= 2.5;
    if (valid) {
      supported++;
      strength += Math.min(12, ridge);
    }
    block.push({
      time,
      hz,
      valid,
      profile: norm > 0 ? centered.map((value) => value / norm) : centered,
    });
  }
  if (supported < Math.ceil(block.length * 0.6)) return null;
  return { block, strength: strength / block.length };
}

function compareBlocks(first, second) {
  let correlation = 0;
  let overlap = 0;
  for (let index = 0; index < first.block.length; index++) {
    const a = first.block[index];
    const b = second.block[index];
    if (!a.valid || !b.valid) continue;
    correlation += a.profile.reduce((sum, value, bin) => sum + value * b.profile[bin], 0);
    overlap++;
  }
  if (overlap < Math.ceil(first.block.length * 0.6)) return 0;
  const similarity = correlation / overlap;
  return similarity >= 0.55 ? Math.min(first.strength, second.strength) * similarity : 0;
}

function scoreCurve(spectrum, curve, { topHz, coarse }, reverse, polarity) {
  const factors = curve.map((point, index) => reverse ? curve[curve.length - 1 - index].factor : point.factor);
  const separation = Math.max(4, 2 * spectrum.hzPerBin);
  const firstHz = (MIN_HZ + separation * 1.5) / Math.min(...factors);
  const lastHz = (topHz - separation * 1.5) / Math.max(...factors);
  const step = coarse ? Math.max(2, spectrum.hzPerBin, topHz / 200) : Math.max(1, spectrum.hzPerBin / 2, topHz / 400);
  const scores = [];
  for (let hz = firstHz; hz <= lastHz; hz += step) {
    let total = 0;
    let support = 0;
    for (let index = 0; index < curve.length; index++) {
      const value = polarity * contrast(spectrum, curve[index].time, hz * factors[index]);
      if (!Number.isFinite(value)) continue;
      total += Math.max(-3, Math.min(12, value));
      if (value >= 2.5) support++;
    }
    const score = total / curve.length;
    scores.push({ hz, score, support });
  }
  const peaks = scores.filter((tone, index) => tone.score >= 0.6 && tone.support >= SAMPLE_COUNT * 0.24
    && tone.score >= (scores[index - 1]?.score ?? -Infinity)
    && tone.score > (scores[index + 1]?.score ?? -Infinity));
  peaks.sort((a, b) => b.score - a.score);
  const tones = [];
  for (const peak of peaks) {
    if (tones.every((tone) => Math.abs(tone.hz - peak.hz) >= separation * 1.75)) tones.push(peak);
    if (tones.length === MAX_TONES) break;
  }
  if (tones.length < 2) return { score: 0, tracks: [] };

  const windows = tones.map(() => []);
  let total = 0;
  let firstFactor;
  let lastFactor;
  let accepted = 0;
  for (let start = 0; start + BLOCK_SIZE <= curve.length; start += BLOCK_SIZE) {
    const remaining = curve.length - start;
    const end = start + (remaining < 2 * BLOCK_SIZE ? remaining : BLOCK_SIZE);
    const blocks = tones.map((tone) => measureBlock(spectrum, curve, factors, tone, separation, start, end, polarity));
    const matched = new Set();
    let bestPair = 0;
    for (let a = 0; a < blocks.length; a++) {
      if (!blocks[a]) continue;
      for (let b = a + 1; b < blocks.length; b++) {
        if (!blocks[b]) continue;
        const score = compareBlocks(blocks[a], blocks[b]);
        if (score > 0) {
          matched.add(a);
          matched.add(b);
          bestPair = Math.max(bestPair, score);
        }
      }
    }
    windows.forEach((list, index) => list.push(matched.has(index) ? blocks[index].block : null));
    if (bestPair > 0) {
      firstFactor ??= factors[start];
      lastFactor = factors[end - 1];
      total += bestPair;
      accepted++;
    }
  }

  if (accepted < 2 || Math.abs(Math.log(firstFactor / lastFactor)) < 0.045) return { score: 0, tracks: [] };
  const tracks = windows.map((blocks) => {
    const segments = [];
    let segment = [];
    for (const block of blocks) {
      for (const point of block ?? [null]) {
        if (point?.valid) {
          segment.push({ time: point.time, hz: point.hz });
        } else {
          if (segment.length >= 2) segments.push(segment);
          segment = [];
        }
      }
    }
    if (segment.length >= 2) segments.push(segment);
    return segments;
  }).filter((segments) => segments.length);
  return { score: tracks.length >= 2 ? total / windows[0].length : 0, tracks };
}

export function searchTones(spectrum, viewport, template, polarity = 1) {
  let best;
  let control = 0;
  for (const candidate of templates(viewport, template)) {
    const { curve } = candidate;
    const forward = scoreCurve(spectrum, curve, viewport, false, polarity);
    const reverse = scoreCurve(spectrum, curve, viewport, true, polarity);
    const coverageWeight = Math.sqrt((curve.at(-1).time - curve[0].time) / viewport.span);
    const score = forward.score * coverageWeight;
    control = Math.max(control, reverse.score * coverageWeight);
    if (score && (!best || score > best.score)) best = { offset: candidate.offset, tracks: forward.tracks, score };
  }
  return best ? { ...best, control } : { control, tracks: [] };
}
