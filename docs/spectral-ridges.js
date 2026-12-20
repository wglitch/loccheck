const MAX_PER_FRAME = 24;
const MAX_RESULTS = 18;

function peaksAt(spectrum, column) {
  const { values, bins, hzPerBin } = spectrum;
  const offset = column * bins;
  const radius = Math.max(2, Math.round(5 / hzPerBin));
  const first = Math.max(radius, Math.ceil(30 / hzPerBin));
  const peaks = [];
  for (let bin = first; bin < bins - radius; bin++) {
    const level = values[offset + bin];
    const left = values[offset + bin - 1];
    const right = values[offset + bin + 1];
    if (level <= left || level < right || level < -95) continue;
    const floor = Math.max(values[offset + bin - radius], values[offset + bin + radius]);
    const prominence = level - floor;
    if (prominence < 4) continue;
    const curvature = left - 2 * level + right;
    const fraction = curvature < 0 ? 0.5 * (left - right) / curvature : 0;
    peaks.push({ hz: (bin + fraction) * hzPerBin, level, prominence });
  }
  peaks.sort((a, b) => b.level - a.level);
  return peaks.slice(0, MAX_PER_FRAME);
}

function finish(track, found) {
  const { points, segments } = track;
  if (points.length < 8) return;
  const span = points.at(-1).time - points[0].time;
  if (span < 2.5) return;
  const frequencies = points.map(({ hz }) => hz).sort((a, b) => a - b);
  const low = frequencies[Math.floor(0.1 * (frequencies.length - 1))];
  const high = frequencies[Math.ceil(0.9 * (frequencies.length - 1))];
  if (high - low < Math.max(4, low * 0.045)) return;
  const score = Math.sqrt(span) * points.reduce((sum, point) =>
    sum + Math.min(point.prominence, 24) * Math.max(0.2, (point.level + 95) / 55), 0) / points.length;
  const measured = segments.filter((segment) => segment.length >= 2);
  if (measured.length) found.push({ score, tracks: [measured] });
}

export function followSpectralRidges(spectrum) {
  const timeStep = spectrum.duration / spectrum.columns;
  const gap = Math.max(0.55, timeStep * 2.2);
  let active = [];
  const found = [];
  for (let column = 0; column < spectrum.columns; column++) {
    const time = (column + 0.5) * timeStep;
    active = active.filter((track) => {
      if (time - track.points.at(-1).time <= gap) return true;
      finish(track, found);
      return false;
    });
    const peaks = peaksAt(spectrum, column);
    const matches = [];
    for (const track of active) {
      const last = track.points.at(-1);
      const elapsed = time - last.time;
      const tolerance = Math.max(spectrum.hzPerBin * 1.15, 1.75 + elapsed * (3 + 0.025 * last.hz));
      const predicted = last.hz + track.velocity * elapsed;
      for (const peak of peaks) {
        const shift = Math.abs(peak.hz - last.hz);
        const error = Math.abs(peak.hz - predicted);
        if (error <= tolerance && shift <= tolerance * 1.8) {
          matches.push({ track, peak, error: (error + 0.25 * shift) / tolerance });
        }
      }
    }

    matches.sort((a, b) => a.error - b.error);
    const usedTracks = new Set();
    const usedPeaks = new Set();
    for (const { track, peak } of matches) {
      if (usedTracks.has(track) || usedPeaks.has(peak)) continue;
      usedTracks.add(track);
      usedPeaks.add(peak);
      const last = track.points.at(-1);
      const point = { ...peak, time };
      const elapsed = time - last.time;
      if (elapsed > timeStep * 1.5) track.segments.push([]);
      track.points.push(point);
      track.segments.at(-1).push(point);
      const velocity = (point.hz - last.hz) / elapsed;
      track.velocity = track.points.length === 2 ? velocity : 0.6 * track.velocity + 0.4 * velocity;
    }

    for (const peak of peaks) {
      if (usedPeaks.has(peak)) continue;
      const point = { ...peak, time };
      active.push({ points: [point], segments: [[point]], velocity: 0 });
    }
  }

  for (const track of active) finish(track, found);
  return found.sort((a, b) => b.score - a.score).slice(0, MAX_RESULTS);
}
