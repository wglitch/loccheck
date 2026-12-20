const databaseUrl = 'https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz';
const byId = (id) => document.getElementById(id);
const knownAirlines = { MSR: 'MS', CCA: 'CA' };
let database;

async function aircraftDatabase() {
  const response = await fetch(databaseUrl);
  if (!response.ok || !response.body) throw new Error('Flygplansdatabasen gick inte att läsa.');
  return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).text();
}

byId('archive-date').value = new Date().toISOString().slice(0, 10);

byId('lookup-flight').addEventListener('submit', (event) => {
  event.preventDefault();
  const link = byId('flight-history-link');
  const message = byId('flight-message');
  const number = byId('flight-number').value.replace(/\s/g, '').toUpperCase();
  const flight = number.replace(/^[A-Z]{3}(?=\d)/, (prefix) => knownAirlines[prefix] ?? prefix);
  link.hidden = true;
  if (!/^[A-Z0-9]{2}\d{1,4}[A-Z]?$/.test(flight)) {
    message.textContent = 'Ange flygets IATA-nummer, till exempel MS760 eller CA877.';
    return;
  }
  message.textContent = 'Öppna historiken för ' + flight + ' och välj rätt datum.';
  link.href = 'https://www.flightradar24.com/data/flights/' + flight.toLowerCase();
  link.hidden = false;
});

byId('lookup-track').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = byId('find-track');
  if (button.disabled) return;
  const message = byId('track-message');
  const input = byId('aircraft').value.trim().toUpperCase();
  const date = byId('archive-date').value;
  byId('archive-result').hidden = true;
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(input) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    message.textContent = 'Kontrollera registreringen eller hexkoden och datumet.';
    return;
  }

  button.disabled = true;
  try {
    let hex = input.toLowerCase();
    if (!/^[0-9a-f]{6}$/.test(hex)) {
      message.textContent = database ? 'Söker efter registreringen…' : 'Hämtar flygplansdatabasen (cirka 9 MB)…';
      database ??= aircraftDatabase().catch((error) => {
        database = undefined;
        throw error;
      });
      const csv = await database;
      const match = csv.match(new RegExp('^([0-9a-f]{6});' + input + ';', 'im'));
      if (!match) {
        message.textContent = 'Registreringen saknas i databasen. Prova flygplanets sexställiga hexkod.';
        return;
      }
      hex = match[1].toLowerCase();
    }
    const folder = date.replaceAll('-', '/');
    byId('archive-link').href = `https://globe.adsb.lol/globe_history/${folder}/traces/${hex.slice(-2)}/trace_full_${hex}.json`;
    message.textContent = 'ICAO-adress ' + hex + ' · ' + date + ' (UTC). Öppna arkivlänken för att se om spåret finns.';
    byId('archive-result').hidden = false;
  } catch {
    message.textContent = 'Databasen gick inte att läsa. Försök igen eller ange hexkoden direkt.';
  } finally {
    button.disabled = false;
  }
});
