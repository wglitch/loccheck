const POINTS = 81;

export function trackBounds(track) {
  let low = Infinity;
  let high = -Infinity;
  for (const { hz } of track) {
    low = Math.min(low, hz);
    high = Math.max(high, hz);
  }
  return { from: track[0].time, to: track.at(-1).time, low, high };
}

export function writeProfiles(recording, tracks) {
  return JSON.stringify({ format: 'loccheck-tonprofiler', version: 1, recording, tracks });
}

export function readProfiles(text, recording) {
  const data = JSON.parse(text);
  // An array of point sequences also supports exporting marks from an older open tab.
  const tracks = Array.isArray(data) ? data : data?.tracks;
  if ((!Array.isArray(data) && (data?.format !== 'loccheck-tonprofiler' || data.version !== 1))
    || !Array.isArray(tracks) || !tracks.length) {
    throw new Error('Välj en JSON-fil med sparade tonprofiler från Loccheck.');
  }
  const original = data.recording;
  if (original && (original.name !== recording.name || original.size !== recording.size
    || Math.abs(original.duration - recording.duration) > 0.1)) {
    throw new Error('Profilerna hör till klippet ”' + original.name + '”. Öppna det innan du läser in profilerna.');
  }
  return tracks.map((track) => {
    if (!Array.isArray(track) || track.length < 2) throw new Error('Varje tonprofil behöver minst två punkter.');
    let previous = -1;
    return track.map((point) => {
      const { time, hz } = point ?? {};
      if (!Number.isFinite(time) || time < 0 || time <= previous || time > recording.duration
        || !Number.isFinite(hz) || hz <= 0 || hz > 2000) {
        throw new Error('En tonprofil innehåller en ogiltig punkt eller ligger utanför klippet.');
      }
      previous = time;
      return { time, hz };
    });
  });
}

function frequencyAt(track, time) {
  const right = track.findIndex((point) => point.time >= time);
  if (right <= 0) return track[right === 0 ? 0 : track.length - 1].hz;
  const before = track[right - 1];
  const after = track[right];
  const weight = (time - before.time) / (after.time - before.time);
  return before.hz + (after.hz - before.hz) * weight;
}

function compare(tracks) {
  const start = Math.max(...tracks.map((track) => track.points[0].time));
  const end = Math.min(...tracks.map((track) => track.points.at(-1).time));
  const shortest = Math.min(...tracks.map((track) => track.points.at(-1).time - track.points[0].time));
  if (end - start < Math.max(1, shortest / 2)) return null;

  const curves = tracks.map(({ points }) => {
    const baseline = frequencyAt(points, start);
    return Array.from({ length: POINTS }, (_, index) => {
      const time = start + (end - start) * index / (POINTS - 1);
      return 100 * frequencyAt(points, time) / baseline;
    });
  });
  const mean = Array.from({ length: POINTS }, (_, index) =>
    curves.reduce((sum, curve) => sum + curve[index], 0) / curves.length);
  const deviation = mean.map((value, index) => Math.sqrt(
    curves.reduce((sum, curve) => sum + (curve[index] - value) ** 2, 0) / curves.length,
  ));
  let distance = 0;
  for (let first = 0; first < curves.length; first++) {
    for (let second = first + 1; second < curves.length; second++) {
      const rms = Math.sqrt(curves[first].reduce((sum, value, index) =>
        sum + (100 * Math.log(value / curves[second][index])) ** 2, 0) / POINTS);
      distance = Math.max(distance, rms);
    }
  }
  return { start, end, curves, mean, deviation, distance };
}

export function groupTracks(tracks, tolerance) {
  const groups = tracks.map((points, index) => ({ tracks: [{ points, index }], fit: null }));
  while (true) {
    let best;
    for (let first = 0; first < groups.length; first++) {
      for (let second = first + 1; second < groups.length; second++) {
        const members = [...groups[first].tracks, ...groups[second].tracks];
        const fit = compare(members);
        if (fit && fit.distance <= tolerance && (!best || fit.distance < best.fit.distance)) {
          best = { first, second, tracks: members, fit };
        }
      }
    }
    if (!best) return groups;
    groups[best.first] = { tracks: best.tracks, fit: best.fit };
    groups.splice(best.second, 1);
  }
}
