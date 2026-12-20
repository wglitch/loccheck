import { sampleSpectrum, factorAt } from './tone-search.js';

function localContrast(spectrum, time, hz) {
  const side = Math.max(4, spectrum.hzPerBin * 2);
  const level = sampleSpectrum(spectrum, time, hz);
  return level - (sampleSpectrum(spectrum, time, hz - side) + sampleSpectrum(spectrum, time, hz + side)) / 2;
}

function fit(spectrum, flight, shift) {
  const { points, start, end, low, high, harmonics } = flight;
  const samples = [];
  const count = 81;
  for (let i = 0; i < count; i++) {
    const time = start + (end - start) * i / (count - 1);
    const modelTime = time - shift;
    if (modelTime < points[0].time || modelTime > points.at(-1).time) continue;
    samples.push({ time, factor: factorAt(points, modelTime) });
  }
  if (samples.length < count * 0.8) return null;
  const factors = samples.map(({ factor }) => factor);
  const step = Math.max(0.5, spectrum.hzPerBin / 2);
  const firstSource = low / Math.max(...factors);
  const lastSource = high / Math.min(...factors);
  let best;
  for (let source = firstSource; source <= lastSource; source += step) {
    let score = 0;
    let coverage = 0;
    for (const { time, factor } of samples) {
      const hz = factor * source;
      if (hz < low || hz > high) continue;
      coverage++;
      let evidence = 0;
      for (const multiple of harmonics) {
        const contrast = localContrast(spectrum, time, hz * multiple);
        if (Number.isFinite(contrast)) evidence += Math.max(-5, Math.min(15, contrast));
      }
      score += evidence / harmonics.length;
    }
    const average = score / count;
    if (coverage >= count * 0.7 && (!best || average > best.score)) best = { shift, source, score: average };
  }
  if (!best) return null;
  return { ...best, samples };
}

function overlay(spectrum, flight, result) {
  const { samples, source, score, shift } = result;
  const radius = Math.max(1.5, spectrum.hzPerBin);
  let supported = 0;
  let tested = 0;
  const tracks = flight.harmonics.map((multiple) => {
    const model = samples.map(({ time, factor }) => ({ time, hz: source * factor * multiple }));
    const measured = [];
    let run = [];
    for (const { time, hz } of model) {
      const fundamental = hz / multiple;
      const inBand = fundamental >= flight.low && fundamental <= flight.high;
      const candidates = [-radius, -radius / 2, 0, radius / 2, radius].map((offset) => {
        const frequency = hz + offset;
        return { frequency, contrast: localContrast(spectrum, time, frequency) };
      });
      const peak = candidates.reduce((best, point) => point.contrast > best.contrast ? point : best, { contrast: -Infinity });
      tested++;
      if (inBand && peak.contrast >= 3 && localContrast(spectrum, time, hz) >= 1.5) {
        supported++;
        run.push({ time, hz: peak.frequency });
      } else {
        if (run.length >= 2) measured.push(run);
        run = [];
      }
    }
    if (run.length >= 2) measured.push(run);
    return { model, measured };
  });
  return { source, score, shift, support: supported / tested, tracks };
}

export function compareFlightPair(spectrum, flights, mode = 'saab') {
  const candidates = [];
  for (let shift = -60; shift <= 10; shift++) {
    const saab = fit(spectrum, flights[0], shift);
    const vista = fit(spectrum, flights[1], shift);
    if (saab && vista) candidates.push({ saab, vista, shift });
  }
  if (!candidates.length) return null;
  const best = (key) => candidates.reduce((winner, candidate) =>
    candidate[key].score > winner[key].score ? candidate : winner);
  const free = best('vista');
  const chosen = mode === 'joint'
    ? candidates.reduce((winner, candidate) => candidate.saab.score + candidate.vista.score
      > winner.saab.score + winner.vista.score ? candidate : winner)
    : best('saab');
  return {
    shift: chosen.shift,
    saab: overlay(spectrum, flights[0], chosen.saab),
    vista: overlay(spectrum, flights[1], chosen.vista),
    free: overlay(spectrum, flights[1], free.vista),
  };
}
