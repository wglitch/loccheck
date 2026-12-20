export function traceBetween(spectrum, first, last, radiusHz) {
  const { columns, duration, bins, hzPerBin, values } = spectrum;
  const firstColumn = Math.max(0, Math.floor(first.time / duration * columns));
  const lastColumn = Math.min(columns - 1, Math.floor(last.time / duration * columns));
  const stride = Math.max(1, Math.ceil((lastColumn - firstColumn) / 300));
  const radius = Math.max(2, Math.ceil(radiusHz / hzPerBin));
  const width = 2 * radius + 1;
  const side = Math.max(2, Math.round(5 / hzPerBin));
  const maxStep = Math.max(1, Math.ceil(3 / hzPerBin));
  const frames = [];
  let previous = new Float64Array(width);

  for (let column = firstColumn; column <= lastColumn; column += stride) {
    const time = (column + 0.5) * duration / columns;
    const weight = Math.max(0, Math.min(1, (time - first.time) / (last.time - first.time)));
    const center = Math.round((first.hz + (last.hz - first.hz) * weight) / hzPerBin);
    const scores = new Float64Array(width).fill(-Infinity);
    const pointers = new Int32Array(width).fill(-1);
    const evidence = new Float64Array(width).fill(-Infinity);
    for (let offset = 0; offset < width; offset++) {
      const bin = center + offset - radius;
      if (bin <= side || bin + side >= bins) continue;
      const index = column * bins + bin;
      const peak = values[index];
      const contrast = peak - Math.max(values[index - side], values[index + side]);
      const localPeak = peak >= values[index - 1] && peak >= values[index + 1];
      evidence[offset] = localPeak ? contrast : -Infinity;
      const reward = Math.max(-4, Math.min(18, contrast)) - (localPeak ? 0 : 4)
        - 1.8 * ((offset - radius) / radius) ** 2;
      for (let from = Math.max(0, offset - maxStep); from <= Math.min(width - 1, offset + maxStep); from++) {
        const score = previous[from] + reward - (from - offset) ** 2 * hzPerBin ** 2 * 0.55;
        if (score > scores[offset]) {
          scores[offset] = score;
          pointers[offset] = from;
        }
      }
    }
    frames.push({ time, center, pointers, evidence });
    previous = scores;
  }

  let offset = previous.reduce((best, value, index) => value > previous[best] ? index : best, 0);
  const runs = [];
  let run = [];
  const minContrast = 1.8;
  for (const frame of frames.reverse()) {
    if (offset < 0) break;
    if (frame.evidence[offset] >= minContrast) {
      run.push({ time: frame.time, hz: (frame.center + offset - radius) * hzPerBin });
    } else if (run.length) {
      runs.push(run);
      run = [];
    }
    offset = frame.pointers[offset];
  }
  if (run.length) runs.push(run);
  const longest = runs.reduce((best, candidate) =>
    candidate.length > best.length ? candidate : best, []);
  return longest.length >= 3 && longest[0].time - longest.at(-1).time >= 0.5 ? longest.reverse() : [];
}
