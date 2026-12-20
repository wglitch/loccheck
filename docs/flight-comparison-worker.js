import { compareFlightPair } from './flight-comparison.js';

self.onmessage = ({ data: { spectrum, flights, mode } }) => {
  self.postMessage(compareFlightPair(spectrum, flights, mode));
};
