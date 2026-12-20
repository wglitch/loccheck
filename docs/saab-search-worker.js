import { FlightTraceError, parseFlightTrace, prepareFlightCase } from './adsb-import.js';
import { flightSignals, searchFlightCase, searchSaabCase } from './saab-search.js';
import { computeSpectrum } from './spectrum.js';

function progress(completed, total) {
  self.postMessage({ type: 'progress', completed, total });
}

function stage(message) {
  self.postMessage({ type: 'stage', message });
}

async function searchImported({ files, recordings, rate, options }) {
  stage('Läser flygspåren…');
  const traces = await Promise.all(files.map(async (file, index) => {
    const prefix = 'Flygspår ' + (index + 1) + ' (' + file.name + ') · ';
    if (/\.zip$/i.test(file.name)) {
      throw new FlightTraceError(prefix + 'Packa upp ZIP-filen och välj en JSON- eller CSV-fil.');
    }
    let source;
    try {
      source = await file.text();
    } catch (error) {
      console.error(error);
      throw new FlightTraceError(prefix + 'Filen gick inte att läsa. Välj den igen.');
    }
    try {
      return parseFlightTrace(source, file.name);
    } catch (error) {
      if (!(error instanceof FlightTraceError)) throw error;
      throw new FlightTraceError(prefix + error.message);
    }
  }));
  stage('Kontrollerar flygspårens tidstäckning…');
  const latestSound = Math.max(...recordings.map((samples, index) => samples.length / rate + options.analyses[index].clipOffset));
  const flightCase = prepareFlightCase(traces, options, latestSound);
  stage('Beräknar tonbanden från ljudet…');
  const spectra = recordings.map((samples, index) => {
    const { high, signal } = options.analyses[index];
    const maxHz = Math.max(700, high * flightSignals[signal].at(-1) * 1.6);
    return computeSpectrum(samples, rate, 8192, { maxHz, framesPerSecond: 6 });
  });
  stage('Söker över kartan…');
  const result = searchFlightCase(spectra, flightCase, options, progress);
  self.postMessage({ type: 'result', ...result, flightCase, spectra }, spectra.map(({ values }) => values.buffer));
}

self.onmessage = async ({ data }) => {
  try {
    if (data.files) {
      await searchImported(data);
      return;
    }
    const { samples, rate, options } = data;
    stage('Hämtar exempelspåren…');
    let flightCase;
    try {
      const response = await fetch(new URL('./data/1640/saab-search.json', import.meta.url));
      if (!response.ok) throw new Error('HTTP ' + response.status);
      flightCase = await response.json();
    } catch (error) {
      console.error(error);
      throw new FlightTraceError('Exemplets flygspår gick inte att läsa in. Ladda om sidan och försök igen.');
    }

    // A one-second analysis window keeps the steep part of the bend visible.
    stage('Beräknar tonbanden från ljudet…');
    const maxHz = options.vista ? Math.max(2000, options.vista.high * 1.6) : 700;
    const spectrum = computeSpectrum(samples, rate, 8192, { maxHz, framesPerSecond: 6 });
    stage('Söker över kartan…');
    const runs = searchSaabCase(spectrum, flightCase, options, progress);
    self.postMessage({ type: 'result', runs, flightCase, spectrum }, [spectrum.values.buffer]);
  } catch (error) {
    if (!(error instanceof FlightTraceError)) console.error(error);
    self.postMessage({ type: 'error', message: error instanceof FlightTraceError ? error.message : null });
  }
};
