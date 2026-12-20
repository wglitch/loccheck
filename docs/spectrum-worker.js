import { computeSpectrum } from './spectrum.js';

self.onmessage = ({ data: { samples, rate, size } }) => {
  const result = computeSpectrum(samples, rate, size);
  self.postMessage(result, [result.values.buffer]);
};
