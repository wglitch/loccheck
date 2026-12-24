import { traceBetween } from './guided-track.js';
import { parseTemplate } from './tone-search.js';
import { groupTracks, readProfiles, writeProfiles } from './tone-tracks.js';
import { decodeFileAudio } from './media-audio.js';
import { setSaabAudio, setSaabProfiles } from './saab-view.js';
import { readRecording, recordingFilename } from './live/recordings.js';

const byId = (id) => document.getElementById(id);
const media = byId('media');
const plot = byId('plot');
const contrastPlot = byId('plot-contrast');
const plots = [plot, contrastPlot];
const plotDialog = byId('plot-dialog');
const plotWorkspace = byId('plot-workspace');
const plotHome = plotWorkspace.parentNode;
const expandPlot = byId('plot-expand');
const controls = Object.fromEntries(['window', 'band', 'scale', 'zoom', 'pan'].map((id) => [id, byId(id)]));
const margins = { left: 54, right: 12, top: 10, bottom: 30 };
const sampleRate = 8192;
const palette = [[20, 19, 46], [88, 71, 168], [198, 79, 174], [255, 212, 154]];

let sourceUrl;
let samples;
let spectrum;
let worker;
let selection = 0;
let decodeController;
const tracks = [];
let profileRecording;
let profileStorageKey;
let draftTrack;
let marker;
let groups = [];
let toneWorker;
let flightTemplate;
let templateRequest = 0;
let searchTracks = [];
let searchPolarity = 1;
let scanWorker;
let scanResults = [];
let selectedHit;
let guide;
let pairResult;
let pairOverlay;
let pairWorker;
let pairRequest = 0;
let renderedView;
const trackColors = ['#d3b3ff', '#81e0de', '#f099c5', '#a8d1ff'];

function viewport() {
  const duration = spectrum?.duration ?? 1;
  const span = duration / Number(controls.zoom.value);
  const start = (duration - span) * Number(controls.pan.value) / 1000;
  return { start, span, topHz: Number(controls.band.value) };
}

function chartSize(canvas) {
  return {
    width: Math.max(1, canvas.clientWidth - margins.left - margins.right),
    height: Math.max(1, canvas.clientHeight - margins.top - margins.bottom),
  };
}

function formatTime(seconds) {
  const minutes = Math.floor(seconds / 60);
  return minutes + ':' + (seconds % 60).toFixed(1).padStart(4, '0');
}

function cell(time, hz) {
  const column = Math.min(spectrum.columns - 1, Math.max(0, Math.floor(time / spectrum.duration * spectrum.columns)));
  const bin = Math.min(spectrum.bins - 1, Math.max(0, Math.round(hz / spectrum.hzPerBin)));
  return { columnOffset: column * spectrum.bins, bin };
}

function intensity(columnOffset, bin, scale) {
  const values = spectrum.values;
  const level = values[columnOffset + bin];
  if (scale === 'absolute') return (level + 95) / 80;

  const distance = Math.max(3, Math.round(18 / spectrum.hzPerBin));
  const below = values[columnOffset + Math.max(0, bin - distance)];
  const above = values[columnOffset + Math.min(spectrum.bins - 1, bin + distance)];
  return (level - (below + above) / 2) / 30;
}

function render() {
  renderedView = viewport();
  const both = controls.scale.value === 'both';
  byId('level-label').hidden = byId('contrast-view').hidden = !both;
  renderPlot(plot, both ? 'absolute' : controls.scale.value);
  if (both) renderPlot(contrastPlot, 'contrast');
  updatePlayhead();
}

function renderPlot(canvas, scale) {
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * ratio));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * ratio));
  const context = canvas.getContext('2d');
  const { width, height } = chartSize(canvas);
  const { start, span, topHz } = viewport();
  const image = context.createImageData(width, height);

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let position = 0;
      if (spectrum) {
        const { columnOffset, bin } = cell(start + (x + 0.5) / width * span, (1 - (y + 0.5) / height) * topHz);
        position = Math.max(0, Math.min(3, intensity(columnOffset, bin, scale) * 3));
      }
      const lower = Math.min(2, Math.floor(position));
      const fraction = position - lower;
      const offset = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        image.data[offset + channel] = palette[lower][channel] * (1 - fraction) + palette[lower + 1][channel] * fraction;
      }
      image.data[offset + 3] = 255;
    }
  }

  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  layer.getContext('2d').putImageData(image, 0, 0);
  context.scale(ratio, ratio);
  context.fillStyle = '#111321';
  context.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  context.imageSmoothingEnabled = false;
  context.drawImage(layer, margins.left, margins.top);
  context.font = '11px ui-monospace, monospace';
  context.fillStyle = '#b7b9cf';
  context.strokeStyle = '#aeb0d733';
  for (let tick = 0; tick <= 4; tick++) {
    const y = margins.top + height * tick / 4;
    context.textAlign = 'right';
    context.fillText(Math.round(topHz * (1 - tick / 4)) + ' Hz', margins.left - 6, y + 4);
    context.beginPath();
    context.moveTo(margins.left, y);
    context.lineTo(margins.left + width, y);
    context.stroke();
  }
  if (spectrum) {
    for (let tick = 0; tick <= 4; tick++) {
      context.textAlign = tick === 0 ? 'left' : tick === 4 ? 'right' : 'center';
      context.fillText(formatTime(start + span * tick / 4), margins.left + width * tick / 4, margins.top + height + 18);
    }
  }
  drawTracks(context, start, span, topHz, width, height);
}

function updatePlayhead() {
  const { start, span, topHz } = viewport();
  const time = marker?.cursor ?? media.currentTime;
  const fraction = (time - start) / span;
  for (const canvas of plots) {
    const head = canvas.nextElementSibling;
    const { width } = chartSize(canvas);
    head.hidden = !spectrum || fraction < 0 || fraction > 1;
    head.style.left = (margins.left + fraction * width) + 'px';
    head.classList.toggle('is-locked', marker?.time !== undefined);
    const hz = marker?.hz;
    head.classList.toggle('has-point', hz > 0 && hz <= topHz);
    if (hz > 0) head.style.setProperty('--playhead-point', (100 * (1 - hz / topHz)) + '%');
  }
}

function showAnalyzedStatus() {
  byId('status').textContent = media.error
    ? 'Ljudspåret är analyserat. Webbläsaren kan inte spela upp bilden i det här formatet.'
    : 'Ljudspåret är analyserat. Klicka i spektrogrammet för att söka i inspelningen.';
}

media.addEventListener('error', () => {
  if (spectrum) showAnalyzedStatus();
});

function analyze() {
  if (!samples) return;
  worker?.terminate();
  cancelToneSearch();
  byId('status').textContent = 'Beräknar spektrogram…';
  worker = new Worker(new URL('./spectrum-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    spectrum = data;
    renderScanResults();
    byId('empty').hidden = true;
    updateTrackControls();
    showAnalyzedStatus();
    render();
  };
  worker.onerror = () => {
    byId('status').textContent = 'Spektrogrammet kunde inte beräknas.';
  };
  const input = samples.slice();
  worker.postMessage({ samples: input, rate: sampleRate, size: Number(controls.window.value) }, [input.buffer]);
}

async function openFile(file, isDemo = false) {
  const request = ++selection;
  decodeController?.abort();
  decodeController = new AbortController();
  worker?.terminate();
  samples = undefined;
  spectrum = undefined;
  setSaabAudio();
  cancelToneSearch();
  pairRequest++;
  pairWorker?.terminate();
  pairWorker = undefined;
  pairResult = pairOverlay = undefined;
  byId('pair-results').hidden = true;
  byId('pair-status').textContent = '';
  stopScan();
  selectedHit = undefined;
  guide = undefined;
  scanResults = [];
  renderScanResults();
  byId('scan-panel').hidden = true;
  searchTracks = [];
  byId('tone-status').textContent = flightTemplate ? 'Flygkurva inläst.' : '';
  byId('tone-clear').hidden = true;
  tracks.length = 0;
  profileRecording = profileStorageKey = undefined;
  byId('profile-status').textContent = '';
  setSaabProfiles(tracks);
  draftTrack = undefined;
  marker = undefined;
  refreshGroups();
  updateTrackControls();
  if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  sourceUrl = URL.createObjectURL(file);
  media.classList.toggle('audio', isDemo || file.type.startsWith('audio/') || /\.(wav|wave|mp3|m4a|aac|flac|ogg|opus|aiff?|aifc)$/i.test(file.name));
  media.src = sourceUrl;
  media.hidden = false;
  byId('file-name').textContent = isDemo ? 'Demo · syntetisk flygton och nätbrum' : file.name;
  byId('empty').textContent = 'Läser ljudspåret…';
  byId('empty').hidden = false;
  byId('status').textContent = 'Avkodar ljud lokalt…';
  byId('readout').textContent = 'Tid · Frekvens · Nivå';
  controls.zoom.value = '1';
  controls.pan.value = '0';
  controls.pan.disabled = true;
  render();

  try {
    const decoded = await decodeFileAudio(file, sampleRate, decodeController.signal, () => {
      byId('status').textContent = 'Laddar den lokala ljudavkodaren och läser ljudspåret…';
    });
    if (request !== selection) return;
    samples = decoded;
    setSaabAudio(samples, sampleRate);
    profileRecording = { name: file.name, size: file.size, duration: samples.length / sampleRate };
    if (!isDemo) {
      profileStorageKey = 'loccheck-tonprofiler:' + JSON.stringify([file.name, file.size]);
      try {
        const saved = localStorage.getItem(profileStorageKey);
        if (saved) {
          tracks.push(...readProfiles(saved, profileRecording));
          setSaabProfiles(tracks);
          refreshGroups();
          byId('profile-status').textContent = 'Sparade tonprofiler återställdes för klippet.';
        }
      } catch {
        byId('profile-status').textContent = 'Sparade tonprofiler kunde inte hämtas ur webbläsaren. Du kan läsa in en exporterad JSON-fil.';
      }
    }
    analyze();
    scanRecording();
  } catch (error) {
    if (request !== selection) return;
    const messages = {
      'no-audio': 'Filen innehåller inget läsbart ljudspår.',
      load: 'Den lokala ljudavkodaren kunde inte laddas. Kontrollera uppkopplingen och välj filen igen.',
    };
    byId('status').textContent = messages[error.message] ?? 'Ljudspåret kunde inte läsas. Prova originalfilen eller ett separat WAV-ljudspår.';
    byId('empty').textContent = 'Ingen ljudanalys tillgänglig';
  }
}

function demoFile() {
  const count = sampleRate * 24;
  const bytes = new ArrayBuffer(44 + count * 2);
  const view = new DataView(bytes);
  for (const [offset, label] of [[0, 'RIFF'], [8, 'WAVE'], [12, 'fmt '], [36, 'data']]) {
    [...label].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  }
  for (const [offset, value] of [[4, bytes.byteLength - 8], [16, 16], [24, sampleRate], [28, sampleRate * 2], [40, count * 2]]) {
    view.setUint32(offset, value, true);
  }
  for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) {
    view.setUint16(offset, value, true);
  }

  let phase = 0;
  for (let index = 0; index < count; index++) {
    const time = index / sampleRate;
    const relative = time - 12;
    const hz = 105 - 22 * relative / Math.hypot(relative, 2.8);
    phase += 2 * Math.PI * hz / sampleRate;
    const flyover = Math.exp(-Math.abs(relative) / 5) * (Math.sin(phase) + 0.45 * Math.sin(2 * phase));
    const hum = Math.sin(2 * Math.PI * 50 * time);
    const noise = Math.random() - 0.5;
    const signal = 0.11 * flyover + 0.018 * hum + (time < 17 ? 0.025 : 0.07) * noise;
    view.setInt16(44 + index * 2, Math.round(signal * 32767), true);
  }
  return new File([bytes], 'demo.wav', { type: 'audio/wav' });
}

function readFrequency(time, hz) {
  const { columnOffset, bin } = cell(time, hz);
  const frequency = bin * spectrum.hzPerBin;
  const db = spectrum.values[columnOffset + bin].toFixed(1);
  byId('readout').textContent = formatTime(time) + ' · ' + frequency.toFixed(1) + ' Hz · ' + db + ' dBFS';
  return frequency;
}

function seekMedia(time) {
  if (media.readyState) media.currentTime = Math.min(time, media.duration);
}

function lockMarker(time) {
  if (time <= (draftTrack.at(-1)?.time ?? -1)) {
    byId('track-status').textContent = 'Välj nästa tid längre åt höger än den senaste punkten.';
    return;
  }
  marker.cursor = marker.time = time;
  seekMedia(time);
  updateTrackControls();
  updatePlayhead();
}

function addTrackPoint(time, hz) {
  if (hz <= 0 || time <= (draftTrack.at(-1)?.time ?? -1)) {
    byId('track-status').textContent = 'Markera nästa punkt längre åt höger och över 0 Hz.';
    return;
  }
  draftTrack.push({ time, hz });
  if (marker) {
    marker.time = undefined;
    marker.hz = undefined;
  }
  updateTrackControls();
  render();
}

function inspect(event, seek = false) {
  if (!spectrum) return;
  const canvas = event.currentTarget;
  const bounds = canvas.getBoundingClientRect();
  const { width, height } = chartSize(canvas);
  const x = (event.clientX - bounds.left - margins.left) / width;
  const y = (event.clientY - bounds.top - margins.top) / height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  const { start, span, topHz } = viewport();
  const time = start + x * span;
  const frequency = readFrequency(marker?.time ?? time, (1 - y) * topHz);
  if (marker) {
    if (marker.time !== undefined) {
      marker.hz = frequency;
      if (seek) addTrackPoint(marker.time, frequency);
      updatePlayhead();
    } else if (seek) {
      lockMarker(time);
    }
    return;
  }
  if (seek && guide) {
    const point = { time, hz: frequency };
    if (!guide.start || guide.preview) {
      guide = { start: point };
      byId('tone-status').textContent = 'Tryck ungefär där samma stråk slutar.';
    } else {
      const endpoints = [guide.start, point].sort((a, b) => a.time - b.time);
      if (endpoints[1].time - endpoints[0].time < 1) {
        byId('tone-status').textContent = 'Välj en andra punkt minst en sekund från den första.';
        return;
      }
      const radius = Math.min(40, Math.max(8, topHz * 22 / height));
      const preview = traceBetween(spectrum, ...endpoints, radius);
      if (preview.length) {
        guide.preview = preview;
        byId('tone-status').textContent = 'Förslag ' + formatTime(preview[0].time) + '–'
          + formatTime(preview.at(-1).time) + '. Spara stråket eller tryck igen för en ny markering.';
      } else {
        guide = {};
        byId('tone-status').textContent = 'Hittade ingen sammanhängande linje där. Prova två punkter närmare varandra längs stråket.';
      }
    }
    updateTrackControls();
    render();
  } else if (seek && draftTrack) {
    addTrackPoint(time, frequency);
  } else if (seek) {
    seekMedia(time);
  }
}

function drawTracks(context, start, span, topHz, width, height) {
  context.save();
  context.beginPath();
  context.rect(margins.left, margins.top, width, height);
  context.clip();
  const position = ({ time, hz }) => [
    margins.left + (time - start) / span * width,
    margins.top + (1 - hz / topHz) * height,
  ];
  function drawSegment(points, index, marked, dashed = false) {
    context.strokeStyle = context.fillStyle = trackColors[index % trackColors.length];
    context.lineWidth = marked ? 1.5 : 2;
    context.setLineDash(dashed ? [4, 3] : []);
    context.beginPath();
    points.forEach((point, pointIndex) => {
      const [x, y] = position(point);
      if (pointIndex === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke();
    if (!marked) return;
    for (const point of points) {
      context.beginPath();
      context.arc(...position(point), 3, 0, 2 * Math.PI);
      context.fill();
    }
  }
  const manual = draftTrack ? [...tracks, draftTrack] : tracks;
  manual.forEach((points, index) => drawSegment(points, index, true));
  searchTracks.forEach((segments, index) => {
    segments.forEach((points) => drawSegment(points, manual.length + index, false, searchPolarity < 0));
  });
  pairOverlay?.tracks.forEach(({ model, measured }, index) => {
    drawSegment(model, index, false, true);
    measured.forEach((segment) => drawSegment(segment, index, false));
  });
  if (guide?.preview) drawSegment(guide.preview, manual.length + searchTracks.length, false);
  else if (guide?.start) drawSegment([guide.start], manual.length + searchTracks.length, true);
  context.restore();
}

function updateTrackControls() {
  byId('profile-export').disabled = !tracks.length;
  byId('profile-import').disabled = !spectrum || Boolean(draftTrack || guide);
  byId('pair-run').disabled = !spectrum || Boolean(pairWorker);
  byId('guide-track').disabled = !spectrum || Boolean(guide || draftTrack);
  byId('guide-accept').hidden = !guide?.preview;
  byId('guide-cancel').hidden = !guide;
  byId('tone-search').disabled = !spectrum || Boolean(toneWorker || guide);
  byId('track-add').disabled = !spectrum || Boolean(draftTrack || guide);
  const markerButton = byId('track-lock');
  markerButton.disabled = byId('track-add').disabled;
  markerButton.setAttribute('aria-pressed', String(Boolean(marker)));
  byId('track-change-time').hidden = marker?.time === undefined;
  byId('track-finish').disabled = !draftTrack || draftTrack.length < 2;
  byId('track-undo').disabled = !draftTrack && !tracks.length;
  byId('track-undo').textContent = draftTrack?.length ? 'Ångra punkt'
    : draftTrack ? 'Avbryt spår' : 'Ta bort senaste spår';
  let instruction = 'Öppna en inspelning för att markera tonspår.';
  if (marker) {
    instruction = marker.time === undefined
      ? 'Tryck i spektrogrammet där du vill låsa tiden. Välj minst två punkter längs samma stråk.'
      : 'Tiden är låst vid ' + formatTime(marker.time) + '. Tryck på höjden där stråket korsar den vita linjen.';
    if (draftTrack.length) instruction = draftTrack.length + (draftTrack.length === 1 ? ' punkt · ' : ' punkter · ') + instruction;
  } else if (draftTrack) {
    instruction = 'Tryck längs samma ton från vänster till höger. Spara sedan spåret.';
  } else if (spectrum && tracks.length) {
    instruction = tracks.length + ' sparade tonspår.';
  } else if (spectrum) {
    instruction = '';
  }
  byId('track-status').textContent = instruction;
}

function saveProfiles() {
  if (profileStorageKey) {
    try {
      if (tracks.length) localStorage.setItem(profileStorageKey, writeProfiles(profileRecording, tracks));
      else localStorage.removeItem(profileStorageKey);
      byId('profile-status').textContent = tracks.length ? 'Tonprofilerna är sparade i den här webbläsaren.' : '';
    } catch {
      byId('profile-status').textContent = 'Automatisk sparning är inte tillgänglig. Exportera tonprofilerna som JSON.';
    }
  }
  setSaabProfiles(tracks);
  updateTrackControls();
  refreshGroups();
  render();
}

function refreshGroups() {
  groups = groupTracks(tracks, Number(byId('track-tolerance').value));
  const select = byId('track-group');
  const previous = select.value;
  select.replaceChildren(...groups.flatMap((group, index) => {
    if (!group.fit) return [];
    return [new Option('Spår ' + group.tracks.map(({ index }) => index + 1).sort((a, b) => a - b).join(', '), index)];
  }));
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
  byId('track-group-label').hidden = select.options.length < 2;
  renderComparison();
}

function renderComparison() {
  const select = byId('track-group');
  const group = select.value ? groups[Number(select.value)] : undefined;
  const result = byId('track-result');
  result.hidden = tracks.length < 2;
  const canvas = byId('track-plot');
  const legend = byId('track-legend');
  canvas.hidden = legend.hidden = !group;
  if (!group) {
    byId('track-summary').textContent = 'Ingen grupp inom toleransen. Spåren behöver överlappa i tid.';
    return;
  }
  const { fit, tracks: members } = group;
  const singles = groups.filter((item) => !item.fit).length;
  byId('track-summary').textContent = members.length + ' spår · '
    + formatTime(fit.start) + '–' + formatTime(fit.end) + ' · största RMS-skillnad '
    + fit.distance.toFixed(1) + ' %' + (singles ? ' · ' + singles + ' spår utan grupp' : '');

  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const low = Math.floor(Math.min(100, ...fit.curves.flat(), ...fit.mean.map((value, i) => value - fit.deviation[i])) - 2);
  const high = Math.ceil(Math.max(100, ...fit.curves.flat(), ...fit.mean.map((value, i) => value + fit.deviation[i])) + 2);
  const left = 46;
  const top = 14;
  const innerWidth = width - left - 12;
  const innerHeight = height - top - 28;
  const x = (index) => left + index / (fit.mean.length - 1) * innerWidth;
  const y = (value) => top + (high - value) / (high - low) * innerHeight;
  ctx.fillStyle = '#111321';
  ctx.fillRect(0, 0, width, height);
  ctx.font = '11px ui-monospace, monospace';
  ctx.fillStyle = '#b7b9cf';
  ctx.strokeStyle = '#aeb0d733';
  for (let tick = 0; tick <= 4; tick++) {
    const value = low + (high - low) * tick / 4;
    ctx.fillText(Math.round(value) + ' %', 0, y(value) + 4);
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(left + innerWidth, y(value));
    ctx.stroke();
  }
  ctx.fillText(formatTime(fit.start), left, height - 8);
  ctx.textAlign = 'right';
  ctx.fillText(formatTime(fit.end), width - 12, height - 8);
  ctx.beginPath();
  fit.mean.forEach((value, i) => ctx.lineTo(x(i), y(value + fit.deviation[i])));
  for (let i = fit.mean.length - 1; i >= 0; i--) {
    ctx.lineTo(x(i), y(fit.mean[i] - fit.deviation[i]));
  }
  ctx.closePath();
  ctx.fillStyle = '#ffcf9150';
  ctx.fill();
  const drawLine = (curve, color, weight) => {
    ctx.beginPath();
    curve.forEach((value, index) => ctx.lineTo(x(index), y(value)));
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.stroke();
  };
  fit.curves.forEach((curve, index) => drawLine(curve, trackColors[members[index].index % trackColors.length], 1));
  drawLine(fit.mean, '#ffcf91', 2);
}

function cancelToneSearch() {
  toneWorker?.terminate();
  toneWorker = undefined;
}

function findTones() {
  const view = viewport();
  if (!spectrum || toneWorker) return;
  if (view.span > 90 || view.span < 5) {
    byId('tone-status').textContent = 'Visa ett tidsfönster mellan 5 och 90 sekunder med tidszoom.';
    return;
  }
  toneWorker = new Worker(new URL('./tone-search-worker.js', import.meta.url), { type: 'module' });
  updateTrackControls();
  byId('tone-status').textContent = 'Söker efter tonspår i den synliga vyn…';
  toneWorker.onmessage = ({ data }) => {
    cancelToneSearch();
    pairOverlay = undefined;
    searchTracks = data.tracks;
    searchPolarity = 1;
    selectedHit = undefined;
    renderScanResults();
    byId('tone-clear').hidden = !searchTracks.length;
    const reference = flightTemplate ? 'Flygkurva' : 'Gemensam Dopplerform';
    const offset = Number.isFinite(data.offset) ? ' · tidsförskjutning ' + data.offset + ' s' : '';
    byId('tone-status').textContent = searchTracks.length
      ? reference + ' · ' + searchTracks.length + ' tonspår med lokalt stöd' + offset
        + ' · poäng ' + data.score.toFixed(1) + ', omvänd kontroll ' + data.control.toFixed(1)
        + (data.control >= data.score ? ' · svagt stöd jämfört med kontrollen' : '')
      : 'Inga överlappande tonblock passerade gränsen i den synliga vyn.';
    updateTrackControls();
    refreshGroups();
    render();
  };
  toneWorker.onerror = () => {
    cancelToneSearch();
    updateTrackControls();
    byId('tone-status').textContent = 'Sökningen kunde inte slutföras.';
  };
  toneWorker.postMessage({ spectrum, viewport: view, template: flightTemplate });
}

function stopScan() {
  scanWorker?.terminate();
  scanWorker = undefined;
  byId('scan-progress').hidden = true;
  byId('scan-button').textContent = 'Sök i hela klippet';
}

function renderScanResults() {
  byId('scan-results').replaceChildren(...scanResults.map((result) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const kind = result.kind === 'ridge' ? 'Enskilt tonspår' : result.polarity < 0 ? 'Dalar' : 'Toppar';
    button.textContent = kind + ' · ' + formatTime(result.start) + '–' + formatTime(result.end)
      + ' · ' + Math.round(result.lowHz) + '–' + Math.round(result.highHz) + ' Hz'
      + ' · ' + result.resolution
      + (result.score <= result.control ? ' · svagt stöd' : '');
    button.disabled = !spectrum;
    button.setAttribute('aria-pressed', String(result === selectedHit));
    button.addEventListener('click', () => showScanResult(result));
    item.append(button);
    return item;
  }));
}

function showScanResult(result) {
  cancelToneSearch();
  selectedHit = result;
  pairOverlay = undefined;
  searchTracks = result.tracks;
  searchPolarity = result.polarity;
  const duration = spectrum.duration;
  const targetSpan = (result.end - result.start) * 1.25;
  const zoom = [8, 4, 2, 1].find((factor) => duration / factor >= targetSpan) ?? 1;
  controls.zoom.value = String(zoom);
  const span = duration / zoom;
  const start = (result.start + result.end - span) / 2;
  controls.pan.value = zoom === 1 ? '0' : String(Math.round(1000 * start / (duration - span)));
  controls.pan.disabled = zoom === 1;
  const band = [...controls.band.options].find((option) => Number(option.value) >= result.highHz * 1.03);
  controls.band.value = band?.value ?? '2000';
  if (media.readyState) media.currentTime = Math.min(result.start, media.duration);
  byId('tone-clear').hidden = false;
  byId('tone-status').textContent = result.kind === 'ridge'
    ? 'Enskilt uppmätt tonspår · ' + result.resolution + ' analysfönster'
    : (result.polarity < 0 ? 'Dalspår (streckade)' : 'Toppspår')
      + ' · poäng ' + result.score.toFixed(1) + ', omvänd kontroll ' + result.control.toFixed(1);
  updateTrackControls();
  renderScanResults();
  render();
  plot.scrollIntoView({ block: 'center' });
}

function scanRecording() {
  if (!samples || scanWorker) return;
  byId('scan-panel').hidden = false;
  byId('scan-button').textContent = 'Avbryt sökning';
  const progress = byId('scan-progress');
  progress.removeAttribute('value');
  progress.hidden = false;
  const status = byId('scan-status');
  status.textContent = 'Söker efter enskilda tonspår, toppar och dalar i två upplösningar…';
  scanWorker = new Worker(new URL('./scan-worker.js', import.meta.url), { type: 'module' });
  scanWorker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      if (data.total > 0) {
        progress.max = data.total;
        progress.value = data.completed;
        status.textContent = 'Analyserar tidsfönster ' + data.completed + ' av ' + data.total + '…';
      }
      return;
    }
    stopScan();
    scanResults = data.results;
    status.textContent = scanResults.length
      ? scanResults.length + ' förslag. Välj ett för att visa spåren i spektrogrammet.'
      : 'Inga återkommande spår hittades i de analyserade frekvensbanden.';
    renderScanResults();
  };
  scanWorker.onerror = () => {
    stopScan();
    status.textContent = 'Helklippsanalysen kunde inte slutföras.';
  };
  const input = samples.slice();
  scanWorker.postMessage({ samples: input, rate: sampleRate }, [input.buffer]);
}

byId('scan-button').addEventListener('click', () => {
  if (scanWorker) {
    stopScan();
    byId('scan-status').textContent = 'Sökningen avbröts.';
  } else {
    scanRecording();
  }
});

byId('guide-track').addEventListener('click', () => {
  cancelToneSearch();
  guide = {};
  byId('tone-status').textContent = 'Tryck ungefär där stråket börjar.';
  updateTrackControls();
  plot.scrollIntoView({ block: 'center' });
});
byId('guide-cancel').addEventListener('click', () => {
  guide = undefined;
  byId('tone-status').textContent = '';
  updateTrackControls();
  render();
});
byId('guide-accept').addEventListener('click', () => {
  tracks.push(guide.preview);
  guide = undefined;
  byId('tone-status').textContent = 'Stråket är sparat i Jämför tonspår.';
  saveProfiles();
});
byId('tone-search').addEventListener('click', findTones);
byId('tone-clear').addEventListener('click', () => {
  cancelToneSearch();
  searchTracks = [];
  pairOverlay = undefined;
  selectedHit = undefined;
  renderScanResults();
  byId('tone-clear').hidden = true;
  byId('tone-status').textContent = flightTemplate ? 'Flygkurva inläst.' : '';
  updateTrackControls();
  refreshGroups();
  render();
});
byId('tone-unload').addEventListener('click', () => {
  templateRequest++;
  flightTemplate = undefined;
  byId('tone-unload').hidden = true;
  byId('tone-clear').click();
});
async function loadFlightTemplate(read, label, band) {
  const request = ++templateRequest;
  try {
    const template = parseTemplate(await read());
    if (request !== templateRequest) return;
    flightTemplate = template;
    byId('tone-unload').hidden = false;
    byId('tone-clear').click();
    if (band) {
      controls.band.value = band;
      render();
    }
    byId('tone-status').textContent = label + ' inläst. Välj Hitta gemensamma tonspår för att testa den.';
  } catch {
    if (request === templateRequest) {
      byId('tone-status').textContent = 'Kunde inte läsa flygkurvan. Prova att välja den igen.';
    }
  }
}

byId('tone-template').addEventListener('change', (event) => {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = '';
  if (file) loadFlightTemplate(() => file.text(), 'Flygkurva');
});

for (const button of document.querySelectorAll('[data-flight]')) {
  button.addEventListener('click', () => {
    const { flight, band } = button.dataset;
    loadFlightTemplate(async () => {
      const response = await fetch(new URL('./data/1640/' + flight + '-centrum.json', import.meta.url));
      if (!response.ok) throw new Error('Flygkurvan saknas');
      return response.text();
    }, flight, band);
  });
}

function showPairTrack(key) {
  if (!pairResult) return;
  byId('tone-clear').click();
  pairOverlay = pairResult[key];
  controls.band.value = key === 'saab' && pairOverlay.tracks.every(({ model }) =>
    model.every(({ hz }) => hz <= 300)) ? '300' : key === 'saab' ? '600' : '2000';
  controls.zoom.value = '1';
  controls.pan.value = '0';
  controls.pan.disabled = true;
  byId('tone-clear').hidden = false;
  byId('tone-status').textContent = key === 'saab' ? 'Saab med vald gemensam starttid'
    : key === 'vista' ? 'VistaJet med vald gemensam starttid' : 'VistaJet med fritt vald starttid';
  render();
}

function describePair(result) {
  const offset = (seconds) => (seconds > 0 ? '+' : '') + seconds + ' s';
  const measure = ({ score, support }) => score.toFixed(1) + ' poäng, '
    + Math.round(100 * support) + ' % av punkterna stöds';
  return 'Gemensam förskjutning ' + offset(result.shift) + '. Saab: ' + measure(result.saab)
    + '. VistaJet låst: ' + measure(result.vista) + '. VistaJet fri: ' + measure(result.free)
    + ' vid ' + offset(result.free.shift) + '.';
}

byId('pair-run').addEventListener('click', async () => {
  if (!spectrum || pairWorker) return;
  const request = ++pairRequest;
  const status = byId('pair-status');
  const current = spectrum;
  const mode = byId('pair-mode').value;
  const specs = [['saab', 'SCT263', [1, 2, 3]], ['vista', 'VJT453', [1]]].map(([key, id, harmonics]) => {
    const read = (field) => byId('pair-' + key + '-' + field).valueAsNumber;
    return { id, harmonics, start: read('start'), end: Math.min(read('end'), current.duration),
      low: read('low'), high: read('high') };
  });
  if (specs.some(({ start, end, low, high, harmonics }) =>
    ![start, end, low, high].every(Number.isFinite) || start < 0 || end - start < 5
    || low < 20 || high <= low || high * harmonics.at(-1) > 1900)) {
    status.textContent = 'Ange två giltiga tidsintervall på minst fem sekunder och stigande frekvensgränser.';
    return;
  }
  status.textContent = 'Jämför båda spåren…';
  byId('pair-run').disabled = true;
  byId('pair-results').hidden = true;
  try {
    const flights = await Promise.all(specs.map(async (spec) => {
      const response = await fetch(new URL('./data/1640/' + spec.id + '-centrum.json', import.meta.url));
      if (!response.ok) throw new Error('Flygkurvan saknas');
      return { ...spec, points: parseTemplate(await response.text()) };
    }));
    if (request !== pairRequest) return;
    pairWorker = new Worker(new URL('./flight-comparison-worker.js', import.meta.url), { type: 'module' });
    pairWorker.onmessage = ({ data }) => {
      pairWorker.terminate();
      pairWorker = undefined;
      updateTrackControls();
      if (!data) {
        status.textContent = 'Flygkurvorna täcker inte de valda intervallen.';
        return;
      }
      pairResult = data;
      status.textContent = describePair(data);
      byId('pair-results').hidden = false;
      showPairTrack('vista');
    };
    pairWorker.onerror = () => {
      pairWorker.terminate();
      pairWorker = undefined;
      status.textContent = 'Jämförelsen kunde inte slutföras.';
      updateTrackControls();
    };
    pairWorker.postMessage({ spectrum: current, flights, mode });
  } catch {
    if (request !== pairRequest) return;
    status.textContent = 'Flygkurvorna kunde inte läsas.';
    updateTrackControls();
  }
});
byId('pair-show-saab').addEventListener('click', () => showPairTrack('saab'));
byId('pair-show-vista').addEventListener('click', () => showPairTrack('vista'));
byId('pair-show-free').addEventListener('click', () => showPairTrack('free'));

byId('track-add').addEventListener('click', () => {
  draftTrack = [];
  updateTrackControls();
});
byId('track-lock').addEventListener('click', () => {
  media.pause();
  draftTrack = [];
  marker = {};
  updateTrackControls();
  plot.focus({ preventScroll: true });
});
byId('track-change-time').addEventListener('click', () => {
  marker.time = marker.hz = undefined;
  updateTrackControls();
  updatePlayhead();
  plot.focus({ preventScroll: true });
});
byId('track-finish').addEventListener('click', () => {
  tracks.push(draftTrack);
  draftTrack = undefined;
  marker = undefined;
  saveProfiles();
});
byId('track-undo').addEventListener('click', () => {
  if (draftTrack?.length) draftTrack.pop();
  else if (draftTrack) {
    draftTrack = undefined;
    marker = undefined;
  }
  else {
    tracks.pop();
    saveProfiles();
    return;
  }
  updateTrackControls();
  refreshGroups();
  render();
});
byId('profile-export').addEventListener('click', () => {
  const json = writeProfiles(profileRecording, tracks);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = profileRecording.name.replace(/\.[^.]+$/, '') + '-tonprofiler.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
byId('profile-import').addEventListener('change', async (event) => {
  const field = event.currentTarget;
  const file = field.files[0];
  field.value = '';
  if (!file || !profileRecording) return;
  const recording = profileRecording;
  try {
    const restored = readProfiles(await file.text(), recording);
    if (profileRecording !== recording) return;
    const existing = new Set(tracks.map((track) => JSON.stringify(track)));
    for (const track of restored) {
      const signature = JSON.stringify(track);
      if (existing.has(signature)) continue;
      tracks.push(track);
      existing.add(signature);
    }
    saveProfiles();
  } catch (error) {
    if (profileRecording !== recording) return;
    byId('profile-status').textContent = error instanceof SyntaxError
      ? 'Tonprofilfilen innehåller ogiltig JSON.' : error.message;
  }
});
byId('track-tolerance').addEventListener('change', refreshGroups);
byId('track-group').addEventListener('change', renderComparison);
new ResizeObserver(renderComparison).observe(byId('track-result'));

for (const id of ['file', 'audio-file']) {
  byId(id).addEventListener('change', (event) => {
    const file = event.currentTarget.files[0];
    if (file) openFile(file);
    event.currentTarget.value = '';
  });
}
byId('demo').addEventListener('click', () => openFile(demoFile(), true));
const drop = byId('drop');
drop.addEventListener('dragover', (event) => {
  event.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  drop.classList.remove('over');
  const file = event.dataTransfer.files[0];
  if (file) openFile(file);
});
controls.window.addEventListener('change', analyze);
for (const name of ['band', 'scale']) controls[name].addEventListener('change', render);
controls.zoom.addEventListener('change', () => {
  const { span } = viewport();
  const travel = (spectrum?.duration ?? 1) - span;
  const cursor = marker?.cursor ?? media.currentTime;
  const { start, span: previousSpan } = renderedView ?? viewport();
  const centre = cursor >= start && cursor <= start + previousSpan ? cursor : start + previousSpan / 2;
  controls.pan.disabled = travel === 0;
  controls.pan.value = travel ? String(Math.round(1000 * (centre - span / 2) / travel)) : '0';
  render();
});
controls.pan.addEventListener('input', render);

expandPlot.addEventListener('click', () => {
  if (plotDialog.open) {
    plotDialog.close();
    return;
  }
  plotDialog.append(plotWorkspace);
  plotDialog.showModal();
  expandPlot.textContent = 'Stäng stor vy';
  expandPlot.focus();
  render();
});
plotDialog.addEventListener('close', () => {
  plotHome.insertBefore(plotWorkspace, plotDialog);
  expandPlot.textContent = 'Stor vy';
  expandPlot.focus({ preventScroll: true });
  render();
});

function handlePlotKey(event) {
  if (!spectrum) return;
  const { key } = event;
  const time = marker?.cursor ?? media.currentTime;
  if (marker && key === 'Enter') {
    event.preventDefault();
    if (marker.time === undefined) lockMarker(time);
    else addTrackPoint(marker.time, marker.hz ?? readFrequency(marker.time, viewport().topHz / 2));
  } else if (marker?.time !== undefined && (key === 'ArrowUp' || key === 'ArrowDown')) {
    event.preventDefault();
    const { topHz } = viewport();
    const step = spectrum.hzPerBin * (event.shiftKey ? 10 : 1);
    const hz = (marker.hz ?? topHz / 2) + (key === 'ArrowUp' ? step : -step);
    marker.hz = readFrequency(marker.time, Math.min(topHz, Math.max(spectrum.hzPerBin, hz)));
    updatePlayhead();
  } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
    event.preventDefault();
    if (marker?.time !== undefined) return;
    const { start, span } = viewport();
    const next = time + (key === 'ArrowLeft' ? -1 : 1);
    const target = marker ? Math.max(start, Math.min(start + span, next))
      : Math.max(0, Math.min(spectrum.duration, next));
    if (marker) marker.cursor = target;
    seekMedia(target);
    updatePlayhead();
  }
}

for (const canvas of plots) {
  canvas.addEventListener('pointermove', (event) => inspect(event));
  canvas.addEventListener('click', (event) => inspect(event, true));
  canvas.addEventListener('keydown', handlePlotKey);
}
media.addEventListener('timeupdate', updatePlayhead);
new ResizeObserver(render).observe(plot);

const savedRecording = new URLSearchParams(location.search).get('inspelning');
if (savedRecording) {
  const initialSelection = selection;
  readRecording(savedRecording).then((recording) => {
    if (selection !== initialSelection) return;
    if (!recording) throw new Error('Inspelningen saknas.');
    return openFile(new File([recording.audio], recordingFilename(recording), { type: recording.type }));
  }).catch(() => {
    if (selection === initialSelection) {
      byId('status').textContent = 'Inspelningen kunde inte hämtas från den här webbläsaren. Öppna ljudfilen direkt om du har sparat en kopia.';
    }
  });
}
