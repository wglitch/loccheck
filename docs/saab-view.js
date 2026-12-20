import { dopplerFactor, flightSignals, receiverTracks } from './saab-search.js';
import { sampleSpectrum } from './tone-search.js';
import { trackBounds } from './tone-tracks.js';
import { worldTiles } from './map-tiles.js';

const byId = (id) => document.getElementById(id);
const map = byId('saab-map');
const original = byId('saab-original');
const corrected = byId('saab-corrected');
const plotLeft = 47;
const plotRight = 12;
const runButton = byId('saab-run');
const pairButton = byId('saab-run-pair');
const ownButton = byId('flight-run');
const casePicker = byId('flight-case');
const tileButton = byId('flight-tiles-button');
const tiles = byId('flight-tiles');
const cancelButton = byId('saab-cancel');
const progress = byId('saab-progress');
const status = byId('saab-status');
const resultPanel = byId('saab-results');
const runPicker = byId('saab-map-run');
const signalPicker = byId('saab-signal');
const runNames = {
  joint: 'Båda · gemensam start',
  joint03: 'Båda · fast start 16.40.03',
  saab: 'Saab kl. 16.40',
  vista: 'VistaJet-tjutet kl. 16.40',
  jointLater: 'Kontroll · båda kl. 16.42',
  saabLater: 'Kontroll · Saab kl. 16.42',
  otherAircraft: 'Alternativ · VistaJets bana mot Saab-spåret',
};
const localTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
const displaySeconds = new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 });

let audio;
let worker;
let result;
let input;
let selectedIndex;
let profiles = [];

export function setSaabProfiles(tracks) {
  profiles = tracks;
  for (const slot of [1, 2]) {
    const select = byId('flight-profile-' + slot);
    const previous = select.value;
    select.replaceChildren(new Option('Ställ in manuellt', ''), ...tracks.map((track, index) => {
      const { from, to, low, high } = trackBounds(track);
      return new Option('Tonspår ' + (index + 1) + ' · ' + Math.round(from) + '–' + Math.round(to) + ' s · '
        + Math.round(low) + '–' + Math.round(high) + ' Hz', index);
    }));
    select.value = previous !== '' && Number(previous) < tracks.length ? previous : '';
    select.disabled = !tracks.length;
  }
}

function stop() {
  worker?.terminate();
  worker = undefined;
  ownButton.disabled = pairButton.disabled = runButton.disabled = !audio;
  cancelButton.hidden = true;
  progress.hidden = true;
}

export function setSaabAudio(samples, rate) {
  audio = samples ? { samples, rate } : undefined;
  stop();
  result = undefined;
  resultPanel.hidden = true;
  for (const slot of [1, 2]) byId('flight-profile-' + slot).value = '';
  if (audio) {
    byId('saab-clip-start').value = '0';
    const end = String(Math.min(60, Math.floor(samples.length / rate * 10) / 10));
    for (const id of ['saab-clip-end', 'flight-to-1', 'flight-to-2']) byId(id).value = end;
    for (const id of ['flight-from-1', 'flight-from-2']) byId(id).value = '0';
  }
  showReady();
}

function showReady() {
  const example = casePicker.value === 'example';
  byId('flight-own').hidden = example;
  byId('flight-example').hidden = !example;
  status.textContent = !audio ? 'Öppna klippet för att börja.'
    : example ? 'Klart att söka. Startsekunden är fri inom kl. 16.40.'
      : 'Ange plats, tid och ett eller två flygspår.';
}

function runSearch(withVista) {
  if (!audio || worker) return;
  const start = byId('saab-clip-start').valueAsNumber;
  const end = byId('saab-clip-end').valueAsNumber;
  const firstSecond = byId('saab-first-second').valueAsNumber;
  const lastSecond = byId('saab-last-second').valueAsNumber;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > audio.samples.length / audio.rate
    || end - start < 5 || !Number.isInteger(firstSecond) || !Number.isInteger(lastSecond)
    || firstSecond < 0 || lastSecond > 59 || firstSecond > lastSecond) {
    status.textContent = 'Välj minst fem sekunder inom klippet och ett giltigt intervall för startsekunden (0–59).';
    return;
  }

  const firstSample = Math.round(start * audio.rate);
  const samples = audio.samples.slice(firstSample, Math.round(end * audio.rate));
  const clipStart = firstSample / audio.rate;
  const vista = withVista ? {
    from: Math.max(0, byId('vista-clip-start').valueAsNumber - clipStart),
    low: byId('vista-low').valueAsNumber,
    high: byId('vista-high').valueAsNumber,
  } : undefined;
  if (vista && (!Number.isFinite(vista.from) || samples.length / audio.rate - vista.from < 5
    || !Number.isFinite(vista.low) || !Number.isFinite(vista.high) || vista.low < 40
    || vista.high > 1600 || vista.high - vista.low < 20)) {
    status.textContent = 'Välj minst fem sekunder för tjutet och ett frekvensband inom 40–1 600 Hz.';
    return;
  }
  startWorker({ samples, rate: audio.rate, options: { firstSecond, lastSecond, clipStart, vista } }, [samples.buffer]);
}

function readClipTime(value) {
  const parts = /^(?:(\d+):([0-5]\d)|(\d+))([.,]\d+)?$/.exec(value.trim());
  if (!parts) return NaN;
  const [, minutes, seconds, totalSeconds, fraction = ''] = parts;
  return Number(minutes ?? 0) * 60 + Number((seconds ?? totalSeconds) + fraction.replace(',', '.'));
}

function useProfile(slot) {
  const select = byId('flight-profile-' + slot);
  if (!audio || select.value === '') return;
  const { from, to, low, high } = trackBounds(profiles[Number(select.value)]);
  const duration = audio.samples.length / audio.rate;
  if (low < 20 || high > 1800 || duration < 5) {
    select.value = '';
    status.textContent = 'Välj ett tonspår inom 20–1 800 Hz och ett klipp på minst fem sekunder.';
    return;
  }
  const intervalStart = Math.floor(Math.max(0, Math.min(from, duration - 5)) * 1000) / 1000;
  const margin = Math.max(5, (high - low) / 10);
  byId('flight-from-' + slot).value = intervalStart;
  byId('flight-to-' + slot).value = Math.min(duration, Math.ceil(Math.max(to, intervalStart + 5) * 1000) / 1000);
  byId('flight-low-' + slot).value = Math.max(20, Math.floor(low - margin));
  byId('flight-high-' + slot).value = Math.min(1800, Math.ceil(high + margin));
  byId('flight-signal-' + slot).value = 'vista';
  status.textContent = 'Flygspår ' + slot + ' använder tonprofilens tid och frekvensband. Välj ett ADS‑B-spår och kör sökningen.';
}

function runOwnSearch() {
  if (!audio || worker) return;
  const number = (id) => byId(id).valueAsNumber;
  const latitude = number('flight-latitude');
  const longitude = number('flight-longitude');
  const width = number('flight-width');
  const micHeight = number('flight-height');
  const time = byId('flight-start').value;
  const zone = byId('flight-zone').value;
  const epoch = time ? Date.parse(time + (zone === 'utc' ? 'Z' : '')) : NaN;
  const lastSecond = number('flight-window');
  if (!Number.isFinite(epoch)) {
    status.textContent = 'Ange datum och klockslag i ”Tidigaste möjliga inspelningsstart”. Välj den tidszon som klockslaget gäller.';
    return;
  }
  if (!Number.isInteger(lastSecond) || lastSecond < 0) {
    status.textContent = 'Ange ”Startfönster framåt” i hela sekunder. Använd 0 om du vet exakt när klippet startade.';
    return;
  }
  if (![latitude, longitude, width, micHeight].every(Number.isFinite)
    || Math.abs(latitude) > 84 || Math.abs(longitude) > 180 || width < 1 || width > 100) {
    status.textContent = 'Ange latitud inom ±84°, longitud inom ±180°, kartbredd 1–100 km och mikrofonhöjd i meter.';
    return;
  }
  const slots = [1, 2].filter((slot) => byId('flight-file-' + slot).files.length);
  if (slots[0] !== 1) {
    status.textContent = 'Välj ett ADS‑B-spår för flygspår 1.';
    return;
  }

  const recordings = [];
  const files = [];
  const analyses = [];
  const duration = audio.samples.length / audio.rate;
  const roundedEnd = Math.round(duration * 10) / 10;
  for (const slot of slots) {
    const file = byId('flight-file-' + slot).files[0];
    const from = readClipTime(byId('flight-from-' + slot).value);
    const enteredEnd = readClipTime(byId('flight-to-' + slot).value);
    const to = enteredEnd === roundedEnd ? Math.min(enteredEnd, duration) : enteredEnd;
    const low = number('flight-low-' + slot);
    const high = number('flight-high-' + slot);
    const signal = byId('flight-signal-' + slot).value;
    const maxHz = 1800 / flightSignals[signal].at(-1);
    const prefix = 'Flygspår ' + slot + ' · ';
    if (![from, to].every(Number.isFinite)) {
      status.textContent = prefix + 'Ange ”Ljud från” och ”Ljud till” i sekunder eller som min:sek, till exempel 70 eller 1:10.';
      return;
    }
    if (from >= duration || to > duration) {
      status.textContent = prefix + 'Välj ett ljudintervall inom klippets ' + displaySeconds.format(duration) + ' sekunder.';
      return;
    }
    const first = Math.round(from * audio.rate);
    const last = Math.round(to * audio.rate);
    if (last - first < 5 * audio.rate) {
      status.textContent = prefix + 'Låt det gå minst fem sekunder mellan ”Ljud från” och ”Ljud till”.';
      return;
    }
    if (!Number.isFinite(low) || low < 20 || !Number.isFinite(high) || high - low < 5 || high > maxHz) {
      status.textContent = prefix + 'Välj ett frekvensband inom 20–' + displaySeconds.format(maxHz)
        + ' Hz och minst 5 Hz mellan gränserna.'
        + (signal === 'saab' ? ' Ange grundtonens band. Det tredje tonbandet får ligga som högst vid 1 800 Hz.' : '');
      return;
    }
    recordings.push(audio.samples.slice(first, last));
    const profile = byId('flight-profile-' + slot).value;
    analyses.push({ signal, low, high, clipOffset: first / audio.rate, profile: profile === '' ? undefined : profiles[Number(profile)] });
    files.push(file);
  }
  if (files.length === 2 && files[0].name === files[1].name && files[0].size === files[1].size
    && files[0].lastModified === files[1].lastModified
    && analyses[1].clipOffset < analyses[0].clipOffset + recordings[0].length / audio.rate
    && analyses[0].clipOffset < analyses[1].clipOffset + recordings[1].length / audio.rate) {
    status.textContent = 'Välj två flygspår eller två skilda ljudintervall ur samma flygspår.';
    return;
  }

  const options = { analyses, latitude, longitude, radius: width * 500, micHeight, zone,
    lastSecond, controlShift: Math.max(120, lastSecond + 60), referenceUTC: new Date(epoch).toISOString() };
  startWorker({ files, recordings, rate: audio.rate, options }, recordings.map((samples) => samples.buffer));
}

function startWorker(message, transfer) {
  input = message.options;
  result = undefined;
  resultPanel.hidden = true;
  status.textContent = 'Startar platssökningen…';
  progress.removeAttribute('value');
  progress.hidden = false;
  ownButton.disabled = pairButton.disabled = runButton.disabled = true;
  cancelButton.hidden = false;

  let active;
  try {
    active = new Worker(new URL('./saab-search-worker.js', import.meta.url), { type: 'module' });
  } catch (error) {
    console.error(error);
    stop();
    status.textContent = 'Analysmodulen kunde inte starta. Ladda om Loccheck och försök igen.';
    return;
  }
  worker = active;
  let started = false;
  function reportFailure() {
    if (worker !== active) return;
    const lastStatus = status.textContent.replace(/…$/, '');
    stop();
    status.textContent = started
      ? 'Bakgrundsanalysen avbröts under platssökningen. Senaste steg · ' + lastStatus
        + '. Försök igen med ett kortare ljudintervall.'
      : 'Analysmodulen kunde inte starta. Ladda om Loccheck och försök igen.';
  }
  active.onmessage = ({ data }) => {
    if (worker !== active) return;
    started = true;
    if (data.type === 'stage') {
      status.textContent = data.message;
      return;
    }
    if (data.type === 'progress') {
      progress.max = data.total;
      progress.value = data.completed;
      status.textContent = 'Söker över kartan · ' + data.completed + ' av ' + data.total + ' rader…';
      return;
    }
    if (data.type === 'error') {
      if (data.message) {
        stop();
        status.textContent = data.message;
      } else {
        reportFailure();
      }
      return;
    }
    stop();
    if (!data.runs.some(({ bestIndex }) => bestIndex >= 0)) {
      status.textContent = 'Sökningen kördes klart men hittade ingen modellkurva som ryms i de valda ljudintervallen och frekvensbanden. '
        + 'Kontrollera att flygspåret täcker hela ljudintervallet eller prova ett bredare frekvensband.';
      return;
    }
    result = data;
    showResults();
  };
  active.onerror = (error) => {
    if (worker !== active) return;
    console.error(error);
    reportFailure();
  };
  active.onmessageerror = reportFailure;
  try {
    active.postMessage(message, transfer);
  } catch (error) {
    console.error(error);
    reportFailure();
  }
}

function runName(id) {
  const { flights } = result.flightCase;
  if (id === 'primary') return 'Flygspår 1 · ' + flights[0].id;
  if (id === 'secondary') return 'Flygspår 2 · ' + flights[1].id;
  if (id === 'jointOwn') return 'Båda · gemensam start';
  if (id === 'lateOwn') return 'Kontroll · senare tidsfönster';
  if (id === 'heldOut') return 'Spår 2 vid spår 1:s plats och tid';
  return runNames[id];
}

function showResults() {
  const best = new Map(result.runs.map((run) => [run.id, run.points[run.bestIndex]]));
  byId('saab-scores').replaceChildren(...result.runs.map(({ id }) => {
    const item = document.createElement('li');
    const point = best.get(id);
    item.textContent = runName(id) + ' · ' + (point ? point.score.toFixed(2) + ' kontrastpoäng' : 'ingen passning i sökintervallet');
    return item;
  }));

  const own = Boolean(input.analyses);
  const two = own ? input.analyses.length === 2 : Boolean(input.vista);
  const mainRun = own ? (two ? 'jointOwn' : 'primary') : (two ? 'joint' : 'saab');
  const primary = best.get(mainRun);
  const controlIds = own ? ['lateOwn'] : two ? ['jointLater'] : ['saabLater', 'otherAircraft'];
  const controls = controlIds.map((id) => best.get(id)).filter(Boolean);
  let outcome = 'Kontrollera tonbanden vid den valda platsen.';
  if (!primary || primary.score <= 0.01) {
    outcome = two ? 'Inget tydligt gemensamt stöd i de valda banden.'
      : 'Ingen tydlig positiv kontrast i det valda tonbandet.';
  } else if (controls.length) {
    const gap = primary.score - Math.max(...controls.map(({ score }) => score));
    outcome = gap >= 0.005
      ? 'Sökningen vid den uppgivna tiden ligger ' + gap.toFixed(2) + ' poäng över bästa kontrollsökning.'
      : 'En kontrollsökning fick lika hög eller högre poäng. Platsstödet är tvetydigt.';
  }
  const pinned = best.get('joint03');
  if (primary && pinned) {
    outcome += ' Start 16.40.03 ligger ' + (primary.score - pinned.score).toFixed(2)
      + ' poäng från bästa gemensamma träffen.';
  }
  if (own && primary?.score > 0.01) {
    const { radius, step } = result.flightCase;
    const centre = Math.round(radius / step);
    const index = centre * (2 * centre + 1) + centre;
    const point = result.runs.find(({ id }) => id === mainRun).points[index];
    if (point) outcome += ' Mittpunktens bästa passning ligger ' + (primary.score - point.score).toFixed(2)
      + ' poäng från bästa rutan.';
  }
  byId('saab-outcome').textContent = outcome;

  const checks = byId('flight-checks');
  const parts = [];
  if (own && result.checks.harmonic != null) {
    parts.push('Tredje tonen gav ' + result.checks.harmonic.toFixed(2)
      + ' poäng vid den plats, tid och tonhöjd som bestämdes av de två första.');
  }
  if (own && result.checks.second != null) {
    parts.push('Spår 2 gav ' + result.checks.second.toFixed(2) + ' poäng vid spår 1:s plats och tid'
      + (best.get('secondary') ? ', jämfört med ' + best.get('secondary').score.toFixed(2) + ' vid fri sökning.' : '.'));
  } else if (own && result.checks.second === null) {
    parts.push('Spår 2 saknade en modellpassning inom tonintervallet vid spår 1:s plats och tid.');
  }
  if (own && !controls.length) parts.push('Det senare tidsfönstret gick inte att poängsätta med de valda spåren och banden.');
  checks.textContent = parts.join(' ');
  checks.hidden = !parts.length;
  runPicker.replaceChildren(...result.runs.map(({ id }) => new Option(runName(id), id)));
  runPicker.value = result.runs.find(({ bestIndex }) => bestIndex >= 0).id;
  const names = own ? result.flightCase.flights.map(({ id }) => id) : ['Saab · grundton och övertoner', 'VistaJet · tjut'];
  signalPicker.replaceChildren(...names.map((name, index) => new Option(name, String(index))));
  signalPicker.value = two ? '1' : '0';
  tiles.replaceChildren();
  tiles.hidden = true;
  tileButton.hidden = !own;
  tileButton.textContent = 'Visa kartbakgrund';
  byId('flight-example-map').hidden = own;
  byId('flight-attribution').hidden = own;
  status.textContent = 'Sökningen är klar. Välj en ruta för att granska tonbanden.';
  if (own && result.timeStep > 1) status.textContent += ' Starttiden prövades i steg på cirka ' + result.timeStep + ' sekunder.';
  resultPanel.hidden = false;
  selectBest();
}

function activeRun() {
  return result.runs.find(({ id }) => id === runPicker.value);
}

function selectBest() {
  const { bestIndex, points } = activeRun();
  selectedIndex = points[bestIndex]?.score > 0.01 ? bestIndex : -1;
  updateSelection();
}

function mapProjection() {
  const { latitude, radius, metresPerDegree } = result.flightCase;
  const northing = (lat) => Math.asinh(Math.tan(lat * Math.PI / 180));
  const top = northing(latitude + radius / metresPerDegree);
  const bottom = northing(latitude - radius / metresPerDegree);
  return {
    x: (east) => (east + radius) / (2 * radius) * map.clientWidth,
    y: (north) => (top - northing(latitude + north / metresPerDegree)) / (top - bottom) * map.clientHeight,
    north: (y) => (Math.atan(Math.sinh(top - y / map.clientHeight * (top - bottom))) * 180 / Math.PI
      - latitude) * metresPerDegree,
  };
}

function prepareCanvas(canvas) {
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  return ctx;
}

function drawMap() {
  const ctx = prepareCanvas(map);
  const { x, y } = mapProjection();
  const { step, flights } = result.flightCase;
  const { points, bestIndex, positions, signals } = activeRun();
  const best = points[bestIndex];
  const comparable = result.runs.filter((run) => input.analyses
    ? run.positions.join() === positions.join() : run.signals.join() === signals.join());
  const strongestScore = Math.max(...comparable.map((run) => run.points[run.bestIndex]?.score ?? 0));
  if (strongestScore > 0.01) {
    const span = Math.min(5, strongestScore);
    for (const point of points) {
      if (!point) continue;
      const intensity = Math.max(0, 1 - (strongestScore - point.score) / span);
      if (intensity === 0) continue;
      const left = x(point.east - step / 2);
      const top = y(point.north + step / 2);
      ctx.fillStyle = 'rgba(0, 104, 139, ' + (0.74 * intensity) + ')';
      ctx.fillRect(left, top, x(point.east + step / 2) - left, y(point.north - step / 2) - top);
    }
  }

  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  for (const flightIndex of positions) {
    ctx.strokeStyle = flightIndex === 0 ? '#75254f' : '#2c536f';
    const flight = flights[flightIndex];
    for (const { states } of flight.segments ?? [flight]) {
      ctx.beginPath();
      for (const [east, north] of states) ctx.lineTo(x(east), y(north));
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);

  function marker(east, north, size, stroke, fill) {
    ctx.beginPath();
    ctx.arc(x(east), y(north), size, 0, 2 * Math.PI);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
  marker(0, 0, 4.5, '#15384a', '#8ae3ff');
  if (best?.score > 0.01) marker(best.east, best.north, 7, '#ac481c', '#ffc376');
  const selected = points[selectedIndex];
  if (selected) {
    marker(selected.east, selected.north, 10, '#222431');
    marker(selected.east, selected.north, 8, '#fff');
  }

  const scaleY = map.clientHeight - 14;
  const scale = result.flightCase.radius >= 10000 ? 5000 : result.flightCase.radius >= 2500 ? 1000 : 500;
  ctx.strokeStyle = '#263636';
  ctx.fillStyle = '#243333';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(12, scaleY);
  ctx.lineTo(12 + x(scale) - x(0), scaleY);
  ctx.stroke();
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText(scale >= 1000 ? scale / 1000 + ' km' : scale + ' m', 12, scaleY - 5);
}

const colors = [[20, 19, 46], [88, 71, 168], [198, 79, 174], [255, 212, 154]];

function drawSpectrum(canvas, spectrum, fit, factors, { from, lowHz, highHz, harmonics, clipOffset, marks = [] }, warp) {
  const ctx = prepareCanvas(canvas);
  const left = plotLeft;
  const top = 7;
  const width = Math.max(1, canvas.clientWidth - left - plotRight);
  const height = Math.max(1, canvas.clientHeight - top - 24);
  const swatch = ctx.createImageData(width, height);
  const duration = spectrum.duration - from;
  const range = highHz - lowHz;

  for (let x = 0; x < width; x++) {
    const time = from + (x + 0.5) * duration / width;
    for (let y = 0; y < height; y++) {
      const shownHz = lowHz + (1 - (y + 0.5) / height) * range;
      const hz = shownHz * (warp ? factors[x] : 1);
      const band = sampleSpectrum(spectrum, time, hz);
      const side = (sampleSpectrum(spectrum, time, Math.max(0, hz - 8)) + sampleSpectrum(spectrum, time, hz + 8)) / 2;
      const tone = Number.isFinite(band - side) ? Math.min(3, Math.max(0, (band - side) / 12)) : 0;
      const lo = Math.min(2, Math.floor(tone));
      const weight = tone - lo;
      const offset = 4 * (y * width + x);
      for (let channel = 0; channel < 3; channel++) {
        swatch.data[offset + channel] = colors[lo][channel] * (1 - weight) + colors[lo + 1][channel] * weight;
      }
      swatch.data[offset + 3] = 255;
    }
  }

  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  layer.getContext('2d').putImageData(swatch, 0, 0);
  ctx.fillStyle = '#111321';
  ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  ctx.drawImage(layer, left, top);
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillStyle = '#c9cbe0';

  for (let tick = 0; tick <= 4; tick++) {
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(lowHz + range * (1 - tick / 4)) + ' Hz', left - 4, top + tick * height / 4 + 4);
    if (tick % 2 !== 0) continue;
    ctx.textAlign = tick === 0 ? 'left' : tick === 4 ? 'right' : 'center';
    ctx.fillText((clipOffset + from + duration * tick / 4).toFixed(0) + ' s', left + tick * width / 4, top + height + 17);
  }

  ctx.strokeStyle = '#ffe0a2';
  ctx.lineWidth = 1.1;
  ctx.setLineDash([3, 3]);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();
  for (const harmonic of harmonics) {
    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const frequency = fit.emittedHz * harmonic * (warp ? 1 : factors[x]);
      ctx.lineTo(left + x + 0.5, top + (1 - (frequency - lowHz) / range) * height);
    }
    ctx.stroke();
  }
  ctx.fillStyle = '#81e0de';
  for (const { time, hz, factor } of marks) {
    if (warp && !Number.isFinite(factor)) continue;
    const frequency = warp ? hz / factor : hz;
    const x = left + (time - clipOffset - from) / duration * width;
    const y = top + (1 - (frequency - lowHz) / range) * height;
    ctx.beginPath();
    ctx.arc(x, y, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function updateSelection() {
  if (!result || !map.clientWidth) return;
  const run = activeRun();
  const point = run.points[selectedIndex];
  byId('saab-center').disabled = run.id === 'heldOut';
  const plotPanel = original.closest('.saab-spectra');
  plotPanel.hidden = !point;
  drawMap();
  const selected = byId('saab-selected');
  if (!point) {
    selected.textContent = selectedIndex < 0 && run.bestIndex >= 0
      ? 'Ingen tydlig positiv kontrast i den valda sökningen. Du kan ändå granska en ruta.'
      : 'Flygspåret täcker inte valet inom angivet tidsintervall.';
    return;
  }

  const { flightCase } = result;
  const own = Boolean(input.analyses);
  const lat = flightCase.latitude + point.north / flightCase.metresPerDegree;
  const longitudeOffset = point.east / (flightCase.metresPerDegree * Math.cos(flightCase.latitude * Math.PI / 180));
  const lon = ((flightCase.longitude + longitudeOffset + 540) % 360) - 180;
  const startTime = new Date(Date.parse(flightCase.referenceUTC) + (point.start - (input.clipStart ?? 0)) * 1000);
  const time = own ? ownClock(startTime) : localTime.format(startTime);
  const scores = point.fits.map((fit, index) => {
    const name = own ? flightCase.flights[run.positions[index]].id : run.signals[index] === 'vista' ? 'Tjut' : 'Saab-spår';
    return name + ' ' + fit.emittedHz + ' Hz, ' + fit.score.toFixed(2);
  });
  const coordinates = Math.abs(lat).toFixed(3) + '° ' + (lat < 0 ? 'S' : 'N')
    + ', ' + Math.abs(lon).toFixed(3) + '° ' + (lon < 0 ? 'V' : 'E');
  selected.textContent = coordinates + ' · Skattad start ' + time + ' · ' + scores.join(' · ') + ' kontrastpoäng';
  const joint = run.signals.length > 1;
  byId('saab-signal-label').hidden = !joint;
  const index = joint ? Number(signalPicker.value) : 0;
  const isVista = run.signals[index] === 'vista';
  const analysis = own ? input.analyses[run.positions[index]] : undefined;
  const spectrum = own ? result.spectra[run.positions[index]] : result.spectrum;
  const from = own ? 0 : isVista ? input.vista.from : 0;
  const clipOffset = own ? analysis.clipOffset : input.clipStart;
  const firstArrival = point.start + (own ? clipOffset : from);
  const span = spectrum.duration - from;
  const fit = point.fits[index];
  const tracks = receiverTracks(flightCase.flights[run.positions[index]], point.east, point.north, flightCase);
  const overlap = ({ times }) => Math.min(firstArrival + span, times.at(-1)) - Math.max(firstArrival, times[0]);
  const track = tracks.reduce((best, candidate) => overlap(candidate) > overlap(best) ? candidate : best);
  const band = { from, clipOffset, harmonics: flightSignals[run.signals[index]], lowHz: 0, highHz: 350 };
  if (analysis?.profile) {
    band.marks = analysis.profile.map(({ time, hz }) => ({ time, hz, factor: dopplerFactor(track, point.start + time) }));
  }
  byId('saab-profile-legend').hidden = !band.marks;
  if (isVista) {
    const { low, high } = analysis ?? input.vista;
    band.lowHz = Math.max(0, Math.floor(Math.min(low, fit.emittedHz) / 50) * 50 - 50);
    band.highHz = Math.ceil(Math.max(high, fit.emittedHz) / 50) * 50;
  } else {
    const peak = Array.from({ length: 60 }, (_, i) =>
      dopplerFactor(track, firstArrival + (i + 0.5) * span / 60)).filter(Number.isFinite);
    band.highHz = Math.max(350, Math.ceil(Math.max(1, ...peak) * fit.emittedHz * 3 / 50) * 50);
    if (!own) band.highHz = Math.min(600, band.highHz);
  }
  for (const [canvas, warp] of [[original, false], [corrected, true]]) {
    const width = Math.max(1, canvas.clientWidth - plotLeft - plotRight);
    const factors = Float32Array.from({ length: width }, (_, x) =>
      dopplerFactor(track, firstArrival + (x + 0.5) * span / width));
    drawSpectrum(canvas, spectrum, fit, factors, band, warp);
  }

}

function ownClock(date) {
  if (input.zone === 'utc') return date.toISOString().slice(11, 19) + ' UTC';
  return date.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function selectCell(row, column) {
  if (activeRun().id === 'heldOut') return;
  const { radius, step } = result.flightCase;
  const side = Math.round(2 * radius / step) + 1;
  const limit = (index) => Math.max(0, Math.min(side - 1, index));
  selectedIndex = limit(row) * side + limit(column);
  updateSelection();
}

runButton.addEventListener('click', () => runSearch(false));
ownButton.addEventListener('click', runOwnSearch);
for (const slot of [1, 2]) byId('flight-profile-' + slot).addEventListener('change', () => useProfile(slot));
casePicker.addEventListener('change', () => {
  stop();
  result = undefined;
  resultPanel.hidden = true;
  showReady();
});
tileButton.addEventListener('click', () => {
  if (!tiles.hidden) {
    tiles.hidden = true;
    byId('flight-attribution').hidden = true;
    tileButton.textContent = 'Visa kartbakgrund';
    return;
  }
  if (!tiles.children.length) tiles.replaceChildren(...worldTiles(result.flightCase));
  tiles.hidden = false;
  byId('flight-attribution').hidden = false;
  tileButton.textContent = 'Dölj kartbakgrund';
});
pairButton.addEventListener('click', () => runSearch(true));
cancelButton.addEventListener('click', () => {
  stop();
  status.textContent = 'Platssökningen avbröts.';
});
runPicker.addEventListener('change', () => {
  if (!input.analyses || activeRun().id === 'heldOut' || selectedIndex < 0) selectBest();
  else updateSelection();
});
signalPicker.addEventListener('change', updateSelection);
byId('saab-best').addEventListener('click', selectBest);
byId('saab-center').addEventListener('click', () => {
  const { radius, step } = result.flightCase;
  selectCell(Math.round(radius / step), Math.round(radius / step));
});
map.addEventListener('click', (event) => {
  if (!result) return;
  const bounds = map.getBoundingClientRect();
  const { radius, step } = result.flightCase;
  const east = ((event.clientX - bounds.left) / bounds.width * 2 - 1) * radius;
  const north = mapProjection().north(event.clientY - bounds.top);
  selectCell(Math.round((radius - north) / step), Math.round((east + radius) / step));
});
map.addEventListener('keydown', (event) => {
  const moves = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
  const move = moves[event.key];
  if (!move || !result) return;
  event.preventDefault();
  const { radius, step } = result.flightCase;
  const side = Math.round(2 * radius / step) + 1;
  const index = Math.max(0, selectedIndex);
  selectCell(Math.floor(index / side) + move[0], index % side + move[1]);
});
new ResizeObserver(updateSelection).observe(resultPanel);
