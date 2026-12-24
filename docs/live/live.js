import { LiveSpectrogram, updatesPerSecond } from './spectrogram.js';
import { deleteRecording, listRecordings, readRecording, recordingFilename, saveRecording } from './recordings.js';

const byId = (id) => document.getElementById(id);
const micButton = byId('mic');
const recordButton = byId('record');
const freezeButton = byId('freeze');
const status = byId('status-live');
const list = byId('recordings');
const libraryStatus = byId('library-status');
const player = byId('recording-player');
const canvas = byId('live-spectrum');
const readout = byId('frequency-readout');
const controls = Object.fromEntries(['frequency', 'history', 'resolution', 'colour'].map((id) => [id, byId(id)]));
const period = 1000 / updatesPerSecond;
const dateFormat = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' });
const defaultTitle = 'Mikrofoninspelning';
const baseReadout = 'Tid · Frekvens · Nivå';
const formats = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
let microphone;
let requesting = false;
let frozen = false;
let lastFrame;
let raf;
let capture;
let saving = false;
let unsaved;
let playbackUrl;
let playbackId;
let playbackRequest = 0;

function displaySettings() {
  return { maxHz: Number(controls.frequency.value), seconds: Number(controls.history.value), scale: controls.colour.value };
}
const graph = new LiveSpectrogram(canvas, displaySettings());

function timeLabel(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function updateControls() {
  micButton.disabled = requesting || Boolean(capture) || saving;
  micButton.textContent = microphone ? 'Stäng av mikrofonen' : 'Starta mikrofonen';
  recordButton.disabled = !microphone || saving || Boolean(capture?.stopping) || !window.MediaRecorder;
  recordButton.textContent = capture ? 'Stoppa inspelning' : 'Spela in';
  recordButton.setAttribute('aria-pressed', String(Boolean(capture)));
  freezeButton.disabled = !microphone;
  freezeButton.textContent = frozen ? 'Fortsätt vyn' : 'Frys vyn';
  freezeButton.setAttribute('aria-pressed', String(frozen));
  byId('record-time').hidden = !capture;
  byId('pending-save').hidden = !unsaved;
  byId('retry-save').disabled = saving;
}

function frame(now) {
  if (!microphone) return;
  if (capture) byId('elapsed').textContent = timeLabel((capture.stopped ?? now) - capture.clock);
  if (!frozen) {
    const elapsed = lastFrame === undefined ? 1 : Math.floor((now - lastFrame) / period);
    if (elapsed > 0) {
      lastFrame = lastFrame === undefined ? now : lastFrame + elapsed * period;
      const { analyser, fft, context } = microphone;
      analyser.getFloatFrequencyData(fft);
      graph.add(fft, context.sampleRate / analyser.fftSize, elapsed - 1);
    }
  }
  raf = requestAnimationFrame(frame);
}

function configureAnalysis() {
  if (microphone) {
    microphone.analyser.fftSize = Number(controls.resolution.value);
    microphone.fft = new Float32Array(microphone.analyser.frequencyBinCount);
  }
  graph.configure(displaySettings());
  readout.textContent = baseReadout;
  lastFrame = undefined;
}

async function startMic() {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    status.textContent = 'Mikrofonen behöver en webbläsare med mikrofonstöd och en sida öppnad via HTTPS.';
    return;
  }
  requesting = true;
  updateControls();
  status.textContent = 'Väntar på mikrofonbehörighet…';
  let context;
  let stream;
  try {
    context = new AudioContext();
    const resumed = context.resume().catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 },
    } });
    await resumed;
    if (context.state !== 'running') await context.resume();
    const analyser = context.createAnalyser();
    analyser.smoothingTimeConstant = .16;
    const source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    microphone = { stream, context, source, analyser };
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => {
      if (microphone?.stream === stream) stopMic(true);
    });
    frozen = false;
    configureAnalysis();
    status.textContent = window.MediaRecorder ? 'Mikrofonen är på.' : 'Mikrofonen är på. Inspelning stöds inte i den här webbläsaren.';
    raf = requestAnimationFrame(frame);
  } catch (error) {
    stream?.getTracks().forEach((track) => track.stop());
    context?.close().catch(() => {});
    microphone = undefined;
    status.textContent = {
      NotAllowedError: 'Ge Loccheck tillgång till mikrofonen i webbläsaren och försök igen.',
      NotFoundError: 'Ingen mikrofon hittades.',
      NotReadableError: 'Mikrofonen gick inte att läsa. Kontrollera om den används av en annan app.',
    }[error.name] ?? 'Mikrofonen kunde inte starta.';
  } finally {
    requesting = false;
    updateControls();
  }
}

function stopMic(interrupted = false) {
  if (!microphone) return;
  const session = microphone;
  microphone = undefined;
  cancelAnimationFrame(raf);
  if (capture) stopRecording();
  session.source.disconnect();
  for (const track of session.stream.getTracks()) track.stop();
  session.context.close().catch(() => {});
  frozen = false;
  status.textContent = interrupted ? 'Mikrofonen kopplades från.' : 'Mikrofonen är av. Senaste vyn ligger kvar.';
  updateControls();
}

function startRecording() {
  if (!microphone || saving || capture) return;
  if (unsaved && !window.confirm('Starta en ny inspelning och rensa den osparade inspelningen?')) return;
  let recorder;
  try {
    const mimeType = formats.find((type) => MediaRecorder.isTypeSupported?.(type));
    recorder = new MediaRecorder(microphone.stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 128000 });
    const session = {
      id: crypto.randomUUID(), recorder, chunks: [], started: Date.now(), clock: performance.now(),
      name: byId('record-name').value.trim() || defaultTitle,
    };
    recorder.ondataavailable = ({ data }) => { if (data.size) session.chunks.push(data); };
    recorder.onstop = () => finishRecording(session);
    recorder.onerror = () => { session.interrupted = true; };
    recorder.start(1000);
    capture = session;
    unsaved = undefined;
    byId('elapsed').textContent = '0:00';
    status.textContent = 'Spelar in.';
  } catch {
    status.textContent = 'Inspelningen kunde inte starta. Mikrofonen kan fortfarande användas i livevyn.';
  }
  updateControls();
}

function stopRecording() {
  if (!capture || capture.stopping) return;
  capture.stopping = true;
  capture.stopped = performance.now();
  if (capture.recorder.state !== 'inactive') capture.recorder.stop();
  status.textContent = 'Tar hand om den sista delen av inspelningen…';
  updateControls();
}

function finishRecording(session) {
  if (capture !== session) return;
  capture = undefined;
  const { id, started, name, clock, stopped, recorder, chunks } = session;
  const type = recorder.mimeType || chunks[0]?.type || 'application/octet-stream';
  const audio = new Blob(chunks, { type });
  if (!audio.size) {
    status.textContent = 'Inspelningen innehöll inget sparbart ljud. Prova att spela in igen.';
    updateControls();
    return;
  }
  unsaved = { id, started, name, duration: (stopped ?? performance.now()) - clock, type, audio };
  persistRecording(session.interrupted);
}

async function persistRecording(interrupted = false) {
  if (!unsaved || saving) return;
  saving = true;
  status.textContent = 'Sparar inspelningen i webbläsaren…';
  updateControls();
  try {
    await saveRecording(unsaved);
    unsaved = undefined;
    status.textContent = interrupted ? 'Inspelningen avbröts. Ljudet fram till avbrottet är sparat.' : 'Inspelningen är sparad.';
    await refreshRecordings();
  } catch {
    status.textContent = 'Inspelningen kunde inte sparas i webbläsaren. Du kan hämta ljudfilen här.';
  } finally {
    saving = false;
    updateControls();
  }
}

function download(recording) {
  const url = URL.createObjectURL(recording.audio);
  const link = document.createElement('a');
  link.href = url;
  link.download = recordingFilename(recording);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function stopPlayback() {
  player.pause();
  player.removeAttribute('src');
  player.load();
  if (playbackUrl) URL.revokeObjectURL(playbackUrl);
  playbackUrl = playbackId = undefined;
  byId('playback').hidden = true;
}

async function withRecording(id, action) {
  try {
    const recording = await readRecording(id);
    if (!recording) throw new Error('Inspelningen kunde inte läsas.');
    action(recording);
  } catch {
    libraryStatus.textContent = 'Inspelningen kunde inte öppnas från webbläsarens lagring.';
  }
}

function listen(id) {
  const request = ++playbackRequest;
  withRecording(id, (recording) => {
    if (request !== playbackRequest) return;
    stopPlayback();
    playbackId = id;
    playbackUrl = URL.createObjectURL(recording.audio);
    player.src = playbackUrl;
    byId('playback-name').textContent = recording.name;
    byId('playback').hidden = false;
    player.play().catch(() => {});
  });
}

async function remove(recording) {
  if (!window.confirm('Ta bort ”' + recording.name + '” från den här webbläsaren?')) return;
  playbackRequest++;
  try {
    await deleteRecording(recording.id);
    if (playbackId === recording.id) stopPlayback();
    await refreshRecordings();
  } catch {
    libraryStatus.textContent = 'Inspelningen kunde inte tas bort.';
  }
}

function recordingRow(recording) {
  const li = document.createElement('li');
  const info = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = recording.name;
  const metadata = document.createElement('p');
  metadata.textContent = dateFormat.format(recording.started) + ' · ' + timeLabel(recording.duration);
  info.append(title, metadata);
  const actions = document.createElement('div');
  actions.className = 'recording-actions';
  const play = document.createElement('button');
  play.textContent = 'Lyssna';
  play.onclick = () => listen(recording.id);
  const save = document.createElement('button');
  save.textContent = 'Hämta fil';
  save.onclick = () => withRecording(recording.id, download);
  const analysis = document.createElement('a');
  analysis.textContent = 'Analysera';
  analysis.href = '../?inspelning=' + encodeURIComponent(recording.id);
  analysis.target = '_blank';
  analysis.rel = 'noopener';
  const trash = document.createElement('button');
  trash.textContent = 'Ta bort';
  trash.onclick = () => remove(recording);
  actions.append(play, save, analysis, trash);
  li.append(info, actions);
  return li;
}

async function refreshRecordings() {
  try {
    const recordings = await listRecordings();
    list.replaceChildren(...recordings.map(recordingRow));
    libraryStatus.textContent = recordings.length ? '' : 'Inga sparade inspelningar ännu.';
  } catch {
    libraryStatus.textContent = 'Webbläsarens lokala lagring gick inte att öppna.';
  }
}

micButton.addEventListener('click', () => microphone ? stopMic() : startMic());
recordButton.addEventListener('click', () => capture ? stopRecording() : startRecording());
freezeButton.addEventListener('click', () => {
  frozen = !frozen;
  if (!frozen) graph.cursor = undefined;
  status.textContent = frozen ? (capture ? 'Vyn är fryst. Inspelningen fortsätter.' : 'Vyn är fryst. Tryck i historiken för att läsa av den.')
    : capture ? 'Spelar in.' : 'Mikrofonen är på.';
  updateControls();
});
for (const control of Object.values(controls)) control.addEventListener('change', () => {
  configureAnalysis();
  if (frozen && microphone) {
    frozen = false;
    status.textContent = capture ? 'Spelar in.' : 'Mikrofonen är på.';
    updateControls();
  }
});
for (const type of ['pointermove', 'click']) canvas.addEventListener(type, (event) => {
  readout.textContent = graph.inspect(event, type === 'click' && (frozen || !microphone)) || baseReadout;
});
byId('retry-save').addEventListener('click', () => persistRecording());
byId('download-pending').addEventListener('click', () => { if (unsaved) download(unsaved); });
window.addEventListener('beforeunload', (event) => {
  if (!capture && !saving && !unsaved) return;
  event.preventDefault();
  event.returnValue = '';
});
refreshRecordings();
