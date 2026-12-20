import { followSpectralRidges } from './spectral-ridges.js';
import { computeSpectrum } from './spectrum.js';
import { searchTones } from './tone-search.js';

const RESOLUTIONS = [
  { size: 4096, topHz: 1000, label: '0,5 s' },
  { size: 16384, topHz: 600, label: '2 s' },
];
const WINDOW_SECONDS = 40;
const HOP_SECONDS = 24;
const MAX_RESULTS = 16;

function scanWindows(duration) {
  if (duration < 5) return [];
  const windows = [{ start: 0, span: Math.min(duration, WINDOW_SECONDS) }];
  while (windows.at(-1).start + WINDOW_SECONDS < duration) {
    const start = windows.at(-1).start + HOP_SECONDS;
    windows.push({ start, span: Math.min(duration - start, WINDOW_SECONDS) });
  }
  return windows;
}

function summarize(result, polarity, resolution) {
  const points = result.tracks.flat(2);
  const times = points.map(({ time }) => time);
  const frequencies = points.map(({ hz }) => hz);
  return {
    ...result,
    polarity,
    resolution,
    start: Math.min(...times),
    end: Math.max(...times),
    lowHz: Math.min(...frequencies),
    highHz: Math.max(...frequencies),
  };
}

function overlaps(a, b) {
  const time = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  const band = Math.min(a.highHz, b.highHz) - Math.max(a.lowHz, b.lowHz);
  return time >= 0.5 * Math.min(a.end - a.start, b.end - b.start)
    && band >= 0.45 * Math.min(a.highHz - a.lowHz, b.highHz - b.lowHz);
}

self.onmessage = ({ data: { samples, rate } }) => {
  const windows = scanWindows(samples.length / rate);
  const total = windows.length * RESOLUTIONS.length;
  const results = [];
  const ridges = [];
  let completed = 0;
  self.postMessage({ type: 'progress', completed, total });
  for (const { size, topHz, label } of windows.length ? RESOLUTIONS : []) {
    const spectrum = computeSpectrum(samples, rate, size, { maxHz: topHz, framesPerSecond: 6, maxColumns: 7200 });
    ridges.push(...followSpectralRidges(spectrum).map((ridge) => ({
      ...summarize(ridge, 1, label),
      kind: 'ridge',
    })));
    for (const window of windows) {
      for (const polarity of [1, -1]) {
        const result = searchTones(spectrum, { ...window, topHz, coarse: true }, undefined, polarity);
        if (result.tracks.length) results.push(summarize(result, polarity, label));
      }
      self.postMessage({ type: 'progress', completed: ++completed, total });
    }
  }

  results.sort((a, b) => (b.score - b.control) - (a.score - a.control));
  const distinct = [];
  for (const result of results) {
    if (distinct.some((other) => other.polarity === result.polarity && overlaps(result, other))) continue;
    distinct.push(result);
    if (distinct.length === MAX_RESULTS) break;
  }
  const independent = [];
  ridges.sort((a, b) => b.score - a.score);
  for (const ridge of ridges) {
    if (independent.some((other) => overlaps(ridge, other) && Math.abs(
      (ridge.highHz + ridge.lowHz) / 2 - (other.highHz + other.lowHz) / 2,
    ) <= Math.max(5, (ridge.highHz - ridge.lowHz) * 0.2))) continue;
    independent.push(ridge);
    if (independent.length === 8) break;
  }
  self.postMessage({ type: 'results', results: [...independent, ...distinct.slice(0, MAX_RESULTS - independent.length)] });
};
