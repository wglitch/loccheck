let connection;
const filenameDate = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'medium' });

export function recordingFilename({ name, started, type }) {
  const extension = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('webm') ? 'webm' : 'bin';
  const date = filenameDate.format(started).replace(/[^\d-]+/g, '-');
  return name.replace(/[\\/:*?"<>|]/g, '-') + '-' + date + '.' + extension;
}

function openDatabase() {
  connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('loccheck-recordings', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('recordings', { keyPath: 'id' });
      request.result.createObjectStore('audio');
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        connection = undefined;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

async function transaction(stores, mode, action) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    let result;
    try {
      result = action(tx);
    } catch (error) {
      tx.abort();
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(result());
    tx.onabort = () => reject(tx.error ?? new Error('Datalagringen avbröts.'));
  });
}

export function saveRecording({ audio, ...info }) {
  return transaction(['recordings', 'audio'], 'readwrite', (tx) => {
    tx.objectStore('recordings').put(info);
    tx.objectStore('audio').put(audio, info.id);
    return () => undefined;
  });
}

export function listRecordings() {
  return transaction('recordings', 'readonly', (tx) => {
    const request = tx.objectStore('recordings').getAll();
    return () => request.result.sort((a, b) => b.started - a.started);
  });
}

export function readRecording(id) {
  return transaction(['recordings', 'audio'], 'readonly', (tx) => {
    const info = tx.objectStore('recordings').get(id);
    const audio = tx.objectStore('audio').get(id);
    return () => info.result && audio.result ? { ...info.result, audio: audio.result } : undefined;
  });
}

export function deleteRecording(id) {
  return transaction(['recordings', 'audio'], 'readwrite', (tx) => {
    tx.objectStore('recordings').delete(id);
    tx.objectStore('audio').delete(id);
    return () => undefined;
  });
}
