const METRES_PER_DEGREE = 111195;
const MAX_TRACK_GAP_S = 35;

export class FlightTraceError extends Error {}

function utcLabel(seconds) {
  return new Date(seconds * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

function unixSeconds(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return NaN;
  const number = Number(value);
  if (Number.isFinite(number)) return number > 1e11 ? number / 1000 : number;
  return /(?:Z|[+-]\d\d:?\d\d)$/i.test(value) ? Date.parse(value) / 1000 : NaN;
}

function readCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const fields = (line) => line.split(',').map((field) => field.trim().replace(/^"|"$/g, ''));
  const header = fields(lines.shift()).map((part) => part.toLowerCase());
  const time = header.indexOf('timestamp');
  const lat = header.indexOf('lat');
  const lon = header.indexOf('lon');
  const metres = header.indexOf('altitude_m');
  const feet = header.indexOf('altitude_ft');
  if (Math.min(time, lat, lon) < 0 || (metres < 0 && feet < 0)) {
    throw new FlightTraceError('CSV-filen behöver rubrikerna timestamp,lat,lon och altitude_m eller altitude_ft.');
  }
  return lines.filter((line) => line.trim()).map((line) => {
    const row = fields(line);
    return [unixSeconds(row[time]), row[lat], row[lon], row[metres < 0 ? feet : metres], metres < 0 ? 0.3048 : 1];
  });
}

export function parseFlightTrace(source, filename) {
  const text = source.replace(/^\uFEFF/, '').trim();
  let label = filename.replace(/\.[^.]+$/, '');
  let rows;
  if (text.startsWith('{') || /\.json$/i.test(filename)) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new FlightTraceError('Filen innehåller ogiltig JSON. Ladda ner spårfilen igen.');
    }
    if (Array.isArray(data?.trace) && Number.isFinite(unixSeconds(data.timestamp))) {
      // readsb full traces store seconds relative to the file timestamp, with altitude in feet.
      const epoch = unixSeconds(data.timestamp);
      rows = data.trace.filter(Array.isArray).map((row) => [epoch + Number(row[0]), row[1], row[2], row[3], 0.3048]);
      label = data.r || data.icao || label;
    } else if (Array.isArray(data?.path)) {
      // OpenSky tracks use absolute Unix timestamps and barometric altitude in metres.
      rows = data.path.filter(Array.isArray).map(([time, lat, lon, altitude]) => [unixSeconds(time), lat, lon, altitude, 1]);
      label = data.callsign || data.icao24 || label;
    } else {
      throw new FlightTraceError('JSON-filen saknar spårdata i readsb/ADSB.lol- eller OpenSky-format. Välj den nedladdade spårfilen.');
    }
  } else {
    rows = readCsv(text);
  }

  const pointsByTime = new Map();
  for (const [time, latitude, longitude, height, scale] of rows) {
    if ([latitude, longitude, height].some((value) => value == null || value === '')) continue;
    const lat = Number(latitude);
    const lon = Number(longitude);
    const alt = Number(height) * scale;
    if ([time, lat, lon, alt].every(Number.isFinite) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      pointsByTime.set(time, { time, lat, lon, alt });
    }
  }
  if (pointsByTime.size < 2) throw new FlightTraceError('Flygspåret behöver minst två tidsstämplade positioner med höjd.');
  return { id: String(label).trim() || 'Flygspår', points: [...pointsByTime.values()].sort((a, b) => a.time - b.time) };
}

function monotoneDerivatives(times, values) {
  const widths = times.slice(1).map((time, index) => time - times[index]);
  const gradients = widths.map((width, index) => (values[index + 1] - values[index]) / width);
  const tangents = [gradients[0]];
  for (let index = 1; index < gradients.length; index++) {
    const before = gradients[index - 1];
    const after = gradients[index];
    const w0 = 2 * widths[index] + widths[index - 1];
    const w1 = widths[index] + 2 * widths[index - 1];
    tangents.push(before * after > 0 ? (w0 + w1) / (w0 / before + w1 / after) : 0);
  }
  tangents.push(gradients.at(-1));
  return tangents;
}

function interpolateStates(points) {
  const times = points.map(({ time }) => time);
  const dimensions = [0, 1, 2].map((axis) => points.map(({ xyz }) => xyz[axis]));
  const tangents = dimensions.map((values) => monotoneDerivatives(times, values));
  const first = times[0];
  const states = [];
  let interval = 0;
  for (let sample = 0; first + sample <= times.at(-1); sample++) {
    const time = first + sample;
    while (times[interval + 1] < time) interval++;
    const duration = times[interval + 1] - times[interval];
    const u = (time - times[interval]) / duration;
    const v = 1 - u;
    const position = [];
    const velocity = [];
    for (let axis = 0; axis < 3; axis++) {
      const start = dimensions[axis][interval];
      const end = dimensions[axis][interval + 1];
      const before = tangents[axis][interval];
      const after = tangents[axis][interval + 1];
      position.push((1 + 2 * u) * v * v * start + u * v * v * duration * before
        + u * u * (1 + 2 * v) * end - u * u * v * duration * after);
      velocity.push(6 * u * v * (end - start) / duration + v * (1 - 3 * u) * before + u * (3 * u - 2) * after);
    }
    states.push([...position, ...velocity]);
  }
  return { first, step: 1, states };
}

export function prepareFlightCase(traces, settings, latestSound) {
  const { referenceUTC, latitude, longitude, radius, micHeight, lastSecond, controlShift } = settings;
  const epoch = Date.parse(referenceUTC) / 1000;
  const longitudeScale = METRES_PER_DEGREE * Math.cos(latitude * Math.PI / 180);
  const flights = traces.map((trace, index) => {
    const path = trace.points.map(({ time, lat, lon, alt }) => ({
      time: time - epoch,
      xyz: [((lon - longitude + 540) % 360 - 180) * longitudeScale, (lat - latitude) * METRES_PER_DEGREE, alt],
    }));
    const first = path.findIndex(({ time }) => time >= -300);
    const last = path.findIndex(({ time }) => time > lastSecond + latestSound + controlShift + 30);
    const points = first < 0 ? [] : path.slice(Math.max(0, first - 1), last < 0 ? undefined : last + 1);
    const sections = [];
    let section = [];
    for (const point of points) {
      const previous = section.at(-1);
      const elapsed = previous ? point.time - previous.time : Infinity;
      const speed = previous ? Math.hypot(...point.xyz.map((number, axis) => number - previous.xyz[axis])) / elapsed : 0;
      if (elapsed > MAX_TRACK_GAP_S || speed >= 330) {
        if (section.length >= 2) sections.push(section);
        section = [];
      }
      section.push(point);
    }
    if (section.length >= 2) sections.push(section);

    const segments = sections.map(interpolateStates).filter(({ states }) => states.length >= 2);
    if (!segments.length) {
      const start = trace.points[0].time;
      const end = trace.points.at(-1).time;
      throw new FlightTraceError('Flygspår ' + (index + 1) + ' (' + trace.id + ') saknar sammanhängande positioner i sökfönstret. '
        + 'Filen sträcker sig från ' + utcLabel(start) + ' till ' + utcLabel(end) + '. '
        + 'Tidigaste angivna inspelningsstart är ' + utcLabel(epoch) + '. '
        + 'Kontrollera datum och tidszon eller välj en fil som täcker passagen.');
    }
    return { id: trace.id, segments };
  });

  return { referenceUTC, latitude, longitude, radius, step: radius / 12,
    micHeight, soundSpeed: 340, metresPerDegree: METRES_PER_DEGREE, flights };
}
