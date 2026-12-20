/* global createFFmpegCore */
const coreUrl = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core';

self.onmessage = async ({ data: { file, sampleRate } }) => {
  let stage = 'load';
  try {
    importScripts(coreUrl + '.js');
    const core = await createFFmpegCore({
      mainScriptUrlOrBlob: coreUrl + '.js#' + btoa(JSON.stringify({ wasmURL: coreUrl + '.wasm' })),
    });
    let missingAudio = false;
    core.setLogger(({ message }) => {
      if (/Stream map .* matches no streams/i.test(message)) missingAudio = true;
    });

    stage = 'decode';
    core.FS.mkdir('/mnt');
    core.FS.mount(core.FS.filesystems.WORKERFS, { blobs: [{ name: 'recording', data: file }] }, '/mnt');
    core.exec(
      '-i', '/mnt/recording', '-map', '0:a:0', '-vn',
      '-af', 'pan=mono|c0=c0,aresample=' + sampleRate + ':first_pts=0',
      '-c:a', 'pcm_f32le', '-f', 'f32le', '/audio.f32',
    );
    if (missingAudio) throw new Error('no-audio');
    if (core.ret !== 0) throw new Error('decode');
    const raw = core.FS.readFile('/audio.f32');
    if (!raw.byteLength) throw new Error('no-audio');

    self.postMessage({ samples: raw.buffer }, [raw.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message === 'no-audio' ? 'no-audio' : stage });
  }
};
