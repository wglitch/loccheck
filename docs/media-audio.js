// Above this size, read the file in chunks in the FFmpeg worker instead of
// allocating a full copy for decodeAudioData.
const MAX_BROWSER_DECODE_BYTES = 64 * 1024 * 1024;

function boxType(view, offset) {
  return String.fromCharCode(...new Uint8Array(view.buffer, offset, 4));
}

function* boxes(view, start, end) {
  while (start + 8 <= end) {
    let size = view.getUint32(start);
    let header = 8;
    if (size === 1) {
      if (start + 16 > end) throw new Error('Incomplete media box');
      size = Number(view.getBigUint64(start + 8));
      header = 16;
    } else if (size === 0) {
      size = end - start;
    }
    if (!Number.isSafeInteger(size) || size < header || size > end - start) {
      throw new Error('Invalid media box size');
    }
    const box = { start, payload: start + header, end: start + size, type: boxType(view, start + 4) };
    yield box;
    start = box.end;
  }
}

function children(view, box) {
  return [...boxes(view, box.payload, box.end)];
}

function writeType(view, offset, type) {
  for (let index = 0; index < 4; index++) {
    view.setUint8(offset + index, type.charCodeAt(index));
  }
}

export function isolateAudio(buffer) {
  const view = new DataView(buffer);
  const root = [...boxes(view, 0, view.byteLength)];
  const movie = root.find((box) => box.type === 'moov');
  if (!movie || root.some((box) => box.type === 'moof')) return false;

  const tracks = children(view, movie).filter((box) => box.type === 'trak');
  const audioTracks = tracks.filter((track) => {
    const media = children(view, track).find((box) => box.type === 'mdia');
    if (!media) return false;
    const handler = children(view, media).find((box) => box.type === 'hdlr');
    return handler && handler.payload + 12 <= handler.end && boxType(view, handler.payload + 8) === 'soun';
  });
  if (!audioTracks.length) return false;

  // Keep the original offsets to every sample and preserve the audio edit list.
  for (const track of tracks) {
    if (!audioTracks.includes(track)) writeType(view, track.start + 4, 'free');
  }

  // Some browser demuxers only accept AAC when the container identifies as ISO MP4.
  const fileType = root.find((box) => box.type === 'ftyp');
  if (fileType && fileType.payload + 8 <= fileType.end && boxType(view, fileType.payload) === 'qt  ') {
    writeType(view, fileType.payload, 'isom');
  }
  return true;
}

async function browserDecode(file, sampleRate) {
  const audio = new OfflineAudioContext(1, 1, sampleRate);
  const bytes = await file.arrayBuffer();
  const header = new DataView(bytes);
  const isMovie = /\.(mov|mp4|m4v|3gp)$/i.test(file.name)
    || (header.byteLength >= 8 && boxType(header, 4) === 'ftyp');

  try {
    return (await audio.decodeAudioData(bytes)).getChannelData(0);
  } catch (originalError) {
    if (!isMovie) throw originalError;
    const fallback = await file.arrayBuffer();
    if (!isolateAudio(fallback)) throw originalError;
    return (await audio.decodeAudioData(fallback)).getChannelData(0);
  }
}

function decodeWithFFmpeg(file, sampleRate, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./audio-decoder.js', import.meta.url));

    function cleanup() {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    }

    function abort() {
      cleanup();
      reject(signal.reason);
    }

    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      cleanup();
      if (data.error) {
        reject(new Error(data.error));
      } else {
        resolve(new Float32Array(data.samples));
      }
    };
    worker.onerror = () => {
      cleanup();
      reject(new Error('load'));
    };
    worker.postMessage({ file, sampleRate });
  });
}

export async function decodeFileAudio(file, sampleRate, signal, onFFmpeg) {
  signal.throwIfAborted();
  if (file.size <= MAX_BROWSER_DECODE_BYTES) {
    try {
      return await browserDecode(file, sampleRate);
    } catch {
      signal.throwIfAborted();
    }
  }
  onFFmpeg();
  return decodeWithFFmpeg(file, sampleRate, signal);
}
