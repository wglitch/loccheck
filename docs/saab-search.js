const FIRST_SOURCE_HZ = 65;
const LAST_SOURCE_HZ = 120;
export const flightSignals = { saab: [1, 2, 3], vista: [1] };
const NOISE_POWER = 10 ** (-115 / 10);

export function dopplerTrack(flight, east, north, { micHeight, soundSpeed }) {
  const count = flight.states.length;
  const times = new Float64Array(count);
  const factors = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const [x, y, z, vx, vy, vz] = flight.states[i];
    const dx = x - east;
    const dy = y - north;
    const dz = z - micHeight;
    const distance = Math.hypot(dx, dy, dz);
    const radialSpeed = (dx * vx + dy * vy + dz * vz) / distance;
    times[i] = flight.first + i * flight.step + distance / soundSpeed;
    factors[i] = soundSpeed / (soundSpeed + radialSpeed);
  }
  return { times, factors };
}

export function dopplerFactor(track, time) {
  const { times, factors } = track;
  if (time < times[0] || time > times.at(-1)) return NaN;
  let left = 0;
  let right = times.length - 1;
  while (left + 1 < right) {
    const middle = (left + right) >> 1;
    if (times[middle] <= time) left = middle;
    else right = middle;
  }
  const fraction = (time - times[left]) / (times[right] - times[left]);
  return factors[left] + fraction * (factors[right] - factors[left]);
}

export function receiverTracks(flight, east, north, flightCase) {
  return (flight.segments ?? [flight]).map((segment) => dopplerTrack(segment, east, north, flightCase))
    .filter(({ times, factors }) => factors.every((factor) => Number.isFinite(factor) && factor > 0)
      && times.every((time, index) => index === 0 || time > times[index - 1]));
}

// Combine the bands around the harmonics into one contrast table per signal.
function harmonicEvidence(spectrum, {
  signal, from = 0, low = 0, high = Infinity, clipOffset = 0, harmonics = flightSignals[signal],
}) {
  const firstColumn = Math.ceil(from * spectrum.columns / spectrum.duration - 0.5);
  const count = Math.min(spectrum.columns - firstColumn, Math.ceil((spectrum.duration - from) * 2), 180);
  const bandRadius = signal === 'vista' ? 3 : 1;
  const halfWidths = harmonics.map((harmonic) => Math.round(bandRadius * Math.sqrt(harmonic) / spectrum.hzPerBin));
  const sideGap = Math.round(6 / spectrum.hzPerBin);
  const edge = 2 * halfWidths.at(-1) + sideGap;
  const width = Math.floor((spectrum.bins - edge - 1) / harmonics.at(-1)) + 1;
  const values = new Float32Array(count * width);
  const timeOffsets = new Float64Array(count);
  const prefix = new Float64Array(spectrum.bins + 1);
  function bandPower(center, halfWidth) {
    return Math.max(0, prefix[center + halfWidth + 1] - prefix[center - halfWidth]) / (2 * halfWidth + 1);
  }

  for (let frame = 0; frame < count; frame++) {
    const column = firstColumn + Math.floor((frame + 0.5) * (spectrum.columns - firstColumn) / count);
    timeOffsets[frame] = clipOffset + (column + 0.5) * spectrum.duration / spectrum.columns;
    const offset = column * spectrum.bins;
    for (let bin = 0; bin < spectrum.bins; bin++) {
      prefix[bin + 1] = prefix[bin] + 10 ** (spectrum.values[offset + bin] / 10);
    }

    for (let base = edge; base < width; base++) {
      let sum = 0;
      for (let i = 0; i < harmonics.length; i++) {
        const center = base * harmonics[i];
        const halfWidth = halfWidths[i];
        const separation = halfWidth + sideGap;
        const middle = bandPower(center, halfWidth);
        const neighbour = (bandPower(center - separation, halfWidth) + bandPower(center + separation, halfWidth)) / 2;
        const contrast = 10 * Math.log10((middle + NOISE_POWER) / (neighbour + NOISE_POWER));
        sum += 8 * Math.asinh(contrast / 8);
      }
      values[frame * width + base] = sum / harmonics.length;
    }
  }
  return { timeOffsets, width, values, edge, hzPerBin: spectrum.hzPerBin, low, high, signal };
}

function fitsByStart(track, evidence, startTimes, fixedHz) {
  const { times, factors } = track;
  const { timeOffsets, width, values, edge, hzPerBin, signal } = evidence;
  const binsPerHz = new Float64Array(timeOffsets.length);
  const fits = [];
  let segment = 0;

  for (const start of startTimes) {
    if (start + timeOffsets[0] < times[0] || start + timeOffsets.at(-1) > times.at(-1)) {
      fits.push(null);
      continue;
    }
    while (times[segment + 1] < start + timeOffsets[0]) segment++;
    let interval = segment;
    let minFactor = Infinity;
    let maxFactor = 0;
    for (let frame = 0; frame < timeOffsets.length; frame++) {
      const arrival = start + timeOffsets[frame];
      while (times[interval + 1] < arrival) interval++;
      const fraction = (arrival - times[interval]) / (times[interval + 1] - times[interval]);
      const factor = factors[interval] + fraction * (factors[interval + 1] - factors[interval]);
      binsPerHz[frame] = factor / hzPerBin;
      minFactor = Math.min(minFactor, factor);
      maxFactor = Math.max(maxFactor, factor);
    }

    const step = signal === 'vista' ? 2 : 1;
    // In a selected received band, keep the same emitted pitch throughout the passage.
    const bounded = Number.isFinite(evidence.high);
    const first = bounded ? Math.ceil(evidence.low / minFactor / step) * step : FIRST_SOURCE_HZ;
    const last = bounded ? Math.floor(evidence.high / maxFactor) : LAST_SOURCE_HZ;
    if (fixedHz != null && (fixedHz < evidence.low / minFactor || fixedHz > evidence.high / maxFactor)) {
      fits.push(null);
      continue;
    }
    let best = null;
    for (let emittedHz = fixedHz ?? first; emittedHz <= (fixedHz ?? last); emittedHz += step) {
      let sum = 0;
      for (let frame = 0; frame < binsPerHz.length; frame++) {
        const bin = binsPerHz[frame] * emittedHz;
        const left = Math.floor(bin);
        if (left < edge || left + 1 >= width) {
          sum -= 8;
          continue;
        }
        const index = frame * width + left;
        sum += values[index] + (bin - left) * (values[index + 1] - values[index]);
      }
      const score = sum / binsPerHz.length;
      if (!best || score > best.score) best = { start, emittedHz, score };
    }
    fits.push(best);
  }
  return fits;
}

function fitsAcrossSegments(tracks, evidence, startTimes, fixedHz) {
  if (!tracks.length) return startTimes.map(() => null);
  let fits = fitsByStart(tracks[0], evidence, startTimes, fixedHz);
  for (const track of tracks.slice(1)) {
    const next = fitsByStart(track, evidence, startTimes, fixedHz);
    fits = fits.map((fit, index) => {
      const alternative = next[index];
      return alternative && (!fit || alternative.score > fit.score) ? alternative : fit;
    });
  }
  return fits;
}

function savePoint(run, fit, east, north) {
  if (fit && (run.bestIndex < 0 || fit.score > run.points[run.bestIndex].score)) run.bestIndex = run.points.length;
  run.points.push(fit && { ...fit, east, north });
}

function strongestFit(firstFits, secondFits) {
  let best = null;
  for (let index = 0; index < firstFits.length; index++) {
    const first = firstFits[index];
    const second = secondFits?.[index];
    if (!first || (secondFits && !second)) continue;
    // The two arrays use the same positions and start samples by construction.
    const score = second ? (first.score + second.score) / 2 : first.score;
    if (!best || score > best.score) {
      best = { start: first.start, score, fits: second ? [first, second] : [first] };
    }
  }
  return best;
}

export function searchSaabCase(spectrum, flightCase, { firstSecond, lastSecond, clipStart, vista }, onProgress) {
  const { radius, step, flights } = flightCase;
  const saabEvidence = harmonicEvidence(spectrum, { signal: 'saab' });
  const vistaEvidence = vista && harmonicEvidence(spectrum, { ...vista, signal: 'vista' });
  const side = Math.round(2 * radius / step) + 1;
  const runs = new Map();
  function addRun(id, signals, positions) {
    runs.set(id, { id, signals, positions, points: [], bestIndex: -1 });
  }
  if (vista) addRun('joint', ['saab', 'vista'], [0, 1]);
  addRun('saab', ['saab'], [0]);
  const pinnedIndex = 3 - firstSecond;
  const pinned = vista && pinnedIndex >= 0 && 3 <= lastSecond && firstSecond !== lastSecond;
  if (vista) {
    if (pinned) addRun('joint03', ['saab', 'vista'], [0, 1]);
    addRun('vista', ['vista'], [1]);
    addRun('jointLater', ['saab', 'vista'], [0, 1]);
  } else {
    addRun('saabLater', ['saab'], [0]);
    addRun('otherAircraft', ['saab'], [1]);
  }

  const startTimes = Array.from({ length: lastSecond - firstSecond + 1 }, (_, index) =>
    firstSecond + index + clipStart);
  const laterTimes = startTimes.map((time) => time + 120);
  function addPoint(id, east, north, firstFits, secondFits) {
    savePoint(runs.get(id), strongestFit(firstFits, secondFits), east, north);
  }

  for (let row = 0; row < side; row++) {
    const north = radius - row * step;
    for (let column = 0; column < side; column++) {
      const east = column * step - radius;
      const saabTrack = dopplerTrack(flights[0], east, north, flightCase);
      const vistaTrack = dopplerTrack(flights[1], east, north, flightCase);
      const saab = fitsByStart(saabTrack, saabEvidence, startTimes);
      const saabLater = fitsByStart(saabTrack, saabEvidence, laterTimes);
      addPoint('saab', east, north, saab);

      if (vistaEvidence) {
        const jet = fitsByStart(vistaTrack, vistaEvidence, startTimes);
        const jetLater = fitsByStart(vistaTrack, vistaEvidence, laterTimes);
        addPoint('joint', east, north, saab, jet);
        if (pinned) addPoint('joint03', east, north, [saab[pinnedIndex]], [jet[pinnedIndex]]);
        addPoint('vista', east, north, jet);
        addPoint('jointLater', east, north, saabLater, jetLater);
      } else {
        addPoint('saabLater', east, north, saabLater);
        addPoint('otherAircraft', east, north, fitsByStart(vistaTrack, saabEvidence, startTimes));
      }
    }
    onProgress?.(row + 1, side);
  }
  return [...runs.values()];
}

export function searchFlightCase(spectra, flightCase, { analyses, lastSecond, controlShift }, onProgress) {
  const { radius, step, flights } = flightCase;
  const evidence = spectra.map((spectrum, index) => {
    const analysis = analyses[index];
    const harmonics = index === 0 && analysis.signal === 'saab' ? [1, 2] : flightSignals[analysis.signal];
    return harmonicEvidence(spectrum, { ...analysis, harmonics });
  });
  const primary = { id: 'primary', signals: [analyses[0].signal], positions: [0], points: [], bestIndex: -1 };
  const makeRun = (id, positions) => ({
    id, signals: positions.map((index) => analyses[index].signal), positions, points: [], bestIndex: -1,
  });
  const secondary = analyses.length === 2 ? makeRun('secondary', [1]) : null;
  const joint = secondary && makeRun('jointOwn', [0, 1]);
  const control = makeRun('lateOwn', secondary ? [0, 1] : [0]);
  const side = Math.round(2 * radius / step) + 1;
  const timeStep = Math.max(1, Math.ceil(lastSecond / 60));
  const starts = Array.from({ length: Math.floor(lastSecond / timeStep) + 1 }, (_, index) => index * timeStep);
  if (starts.at(-1) !== lastSecond) starts.push(lastSecond);
  const later = starts.map((time) => time + controlShift);

  for (let row = 0; row < side; row++) {
    const north = radius - row * step;
    for (let column = 0; column < side; column++) {
      const east = column * step - radius;
      const tracks = flights.map((flight) => receiverTracks(flight, east, north, flightCase));
      const first = fitsAcrossSegments(tracks[0], evidence[0], starts);
      const laterFirst = fitsAcrossSegments(tracks[0], evidence[0], later);
      savePoint(primary, strongestFit(first), east, north);
      if (secondary) {
        const second = fitsAcrossSegments(tracks[1], evidence[1], starts);
        const laterSecond = fitsAcrossSegments(tracks[1], evidence[1], later);
        savePoint(secondary, strongestFit(second), east, north);
        savePoint(joint, strongestFit(first, second), east, north);
        savePoint(control, strongestFit(laterFirst, laterSecond), east, north);
      } else {
        savePoint(control, strongestFit(laterFirst), east, north);
      }
    }
    onProgress?.(row + 1, side);
  }
  const runs = secondary ? [joint, primary, secondary, control] : [primary, control];
  const checks = {};
  const anchor = primary.points[primary.bestIndex];
  if (anchor && analyses[0].signal === 'saab') {
    const heldHarmonic = harmonicEvidence(spectra[0], { ...analyses[0], harmonics: [3] });
    const tracks = receiverTracks(flights[0], anchor.east, anchor.north, flightCase);
    const [fit] = fitsAcrossSegments(tracks, heldHarmonic, [anchor.start], anchor.fits[0].emittedHz);
    checks.harmonic = fit?.score ?? null;
  }
  if (anchor && secondary) {
    const tracks = receiverTracks(flights[1], anchor.east, anchor.north, flightCase);
    const [fit] = fitsAcrossSegments(tracks, evidence[1], [anchor.start]);
    checks.second = fit?.score ?? null;
    if (fit) {
      const locked = makeRun('heldOut', [0, 1]);
      locked.bestIndex = primary.bestIndex;
      locked.points = new Array(primary.points.length).fill(null);
      locked.points[locked.bestIndex] = { ...anchor, score: (anchor.score + fit.score) / 2, fits: [anchor.fits[0], fit] };
      runs.push(locked);
    }
  }
  return { runs, checks, timeStep };
}
