const MAX_COLUMNS = 1200;
const MAX_HZ = 2000;

function transform(real, imaginary) {
  const size = real.length;
  for (let index = 1, reversed = 0; index < size; index++) {
    let bit = size >> 1;
    while (reversed & bit) {
      reversed ^= bit;
      bit >>= 1;
    }
    reversed ^= bit;
    if (index < reversed) {
      const value = real[index];
      real[index] = real[reversed];
      real[reversed] = value;
    }
  }
  for (let width = 2; width <= size; width *= 2) {
    const half = width / 2;
    const stepReal = Math.cos(-2 * Math.PI / width);
    const stepImaginary = Math.sin(-2 * Math.PI / width);
    for (let start = 0; start < size; start += width) {
      let phaseReal = 1;
      let phaseImaginary = 0;
      for (let offset = 0; offset < half; offset++) {
        const left = start + offset;
        const right = left + half;
        const a = real[right] * phaseReal - imaginary[right] * phaseImaginary;
        const b = real[right] * phaseImaginary + imaginary[right] * phaseReal;
        real[right] = real[left] - a;
        imaginary[right] = imaginary[left] - b;
        real[left] += a;
        imaginary[left] += b;
        const nextPhase = phaseReal * stepReal - phaseImaginary * stepImaginary;
        phaseImaginary = phaseReal * stepImaginary + phaseImaginary * stepReal;
        phaseReal = nextPhase;
      }
    }
  }
}

export function computeSpectrum(samples, rate, size, { maxHz = MAX_HZ, maxColumns = MAX_COLUMNS, framesPerSecond = 24 } = {}) {
  const duration = samples.length / rate;
  const columns = Math.min(maxColumns, Math.max(1, Math.ceil(duration * framesPerSecond)));
  const bins = Math.floor(Math.min(maxHz, rate / 2) * size / rate) + 1;
  const values = new Float32Array(columns * bins);
  const real = new Float64Array(size);
  const imaginary = new Float64Array(size);
  const window = Float64Array.from(real, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / (size - 1)));
  const normalization = 2 / window.reduce((sum, value) => sum + value, 0);

  for (let column = 0; column < columns; column++) {
    const start = Math.round((column + 0.5) * samples.length / columns) - size / 2;
    imaginary.fill(0);
    for (let index = 0; index < size; index++) {
      real[index] = (samples[start + index] ?? 0) * window[index];
    }
    transform(real, imaginary);
    for (let bin = 0; bin < bins; bin++) {
      const amplitude = Math.hypot(real[bin], imaginary[bin]) * normalization;
      values[column * bins + bin] = 20 * Math.log10(Math.max(1e-8, bin === 0 ? amplitude / 2 : amplitude));
    }
  }
  return { duration, columns, bins, values, hzPerBin: rate / size };
}
