import { searchTones } from './tone-search.js';

self.onmessage = ({ data: { spectrum, viewport, template } }) => {
  self.postMessage(searchTones(spectrum, viewport, template));
};
