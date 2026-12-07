/** Shared config and scoring — loaded by index.html and test.html */
const SB_URL = 'https://qkmukcuqosvlumsrqyay.supabase.co';
const SB_KEY = 'sb_publishable_dkJN0bxvkkW7JHXAvZ62XQ_tpxexARU';

const QUALI_PTS = [12.5, 9, 7.5];
const RACE_PTS  = [25, 18, 15];
const SPRINT_PTS = [12.5, 9, 7.5];
const FASTEST_LAP_PTS = 10;
const QUALI_MAX = QUALI_PTS.reduce((a, b) => a + b, 0);
const RACE_MAX  = RACE_PTS.reduce((a, b) => a + b, 0);

const PLAYERS = ['Ollie', 'Tom', 'Tim', 'Ralph', 'Herbie', 'Dave', 'Jason', 'NigeBot'];

/**
 * Surnames for codes already stored in 2026 predictions.
 * Jolpica is the live grid. These stay in place so a code we already know
 * keeps the surname published results were scored against. New drivers are
 * added from the API. A different spelling of the same surname (Pérez / Perez,
 * Hülkenberg / Hulkenberg) still matches, because norm() ignores accents.
 * A code is not reassigned when Jolpica sends a different person under it.
 */
const DRIVER_CODE_FALLBACK = Object.freeze({
  VER: 'Verstappen', NOR: 'Norris', LEC: 'Leclerc', PIA: 'Piastri',
  SAI: 'Sainz', HAM: 'Hamilton', RUS: 'Russell', ANT: 'Antonelli',
  ALO: 'Alonso', STR: 'Stroll', GAS: 'Gasly', OCO: 'Ocon',
  HUL: 'Hulkenberg', MAG: 'Magnussen', TSU: 'Tsunoda', LAW: 'Lawson',
  ALB: 'Albon', SAR: 'Sargeant', BOT: 'Bottas', ZHO: 'Zhou',
  BEA: 'Bearman', HAD: 'Hadjar', DOO: 'Doohan', BOR: 'Bortoleto', COL: 'Colapinto'
});

/** Live code → surname map used by scoring. Starts as the fallback and gains API drivers. */
const DRIVER_CODES = Object.assign({}, DRIVER_CODE_FALLBACK);

/**
 * Drivers announced before Jolpica lists them. familyName must be the spelling
 * Jolpica will publish, so a prediction of the code matches the result.
 * Example: { code: 'HIR', familyName: 'Hirakawa' }
 */
const DRIVER_OVERRIDES = [];

/** A weekend entry or a season list shorter than this is treated as incomplete. */
const DRIVER_ROSTER_MIN = 16;
const DRIVER_CACHE_TTL_MS = 15 * 60 * 1000;
const DRIVER_RETRY_MS = 2 * 60 * 1000;
const DRIVER_FETCH_MS = 8000;
const JOLPICA_DRIVERS = 'https://api.jolpi.ca/ergast/f1/';

const driverPackMem = Object.create(null);
let pickerDriverMap = null;
let freshDriverCodes = [];
let driverRosterNotice = '';

function foldDriverName(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function norm(s) {
  if (s == null) return '';
  const raw = String(s).trim();
  if (!raw) return '';
  const up = raw.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(DRIVER_CODES, up)) return foldDriverName(DRIVER_CODES[up]);
  return foldDriverName(raw);
}

function asDriverList(value) {
  return Array.isArray(value) ? value : [];
}

/** @returns {{ code: string, familyName: string } | null} code is '' when Jolpica did not send a 3-letter code. */
function normaliseDriver(d) {
  if (!d || typeof d !== 'object') return null;
  const familyName = String(d.familyName || '').trim();
  if (!familyName) return null;
  const raw = String(d.code == null ? '' : d.code).trim().toUpperCase();
  const code = /^[A-Z]{3}$/.test(raw) ? raw : '';
  return { code: code, familyName: familyName };
}

function uniqueCodeCount(list) {
  const seen = Object.create(null);
  let n = 0;
  asDriverList(list).forEach(d => {
    const row = normaliseDriver(d);
    if (!row || !row.code || seen[row.code]) return;
    seen[row.code] = true;
    n += 1;
  });
  return n;
}

function driverCodeSet(list) {
  const seen = new Set();
  asDriverList(list).forEach(d => {
    const row = normaliseDriver(d);
    if (row && row.code) seen.add(row.code);
  });
  return seen;
}

/**
 * First pool wins a code. A later driver with the same code and a different
 * surname is recorded and skipped, so scoring keeps a single surname and does
 * not throw. A driver with no 3-letter code is left out of the map.
 */
function indexDriverPools(pools) {
  const byCode = Object.create(null);
  const duplicates = [];
  const uncoded = [];
  asDriverList(pools).forEach(pool => {
    asDriverList(pool).forEach(d => {
      const row = normaliseDriver(d);
      if (!row) return;
      if (!row.code) {
        uncoded.push(row.familyName);
        return;
      }
      const existing = byCode[row.code];
      if (!existing) {
        byCode[row.code] = row.familyName;
        return;
      }
      if (foldDriverName(existing) !== foldDriverName(row.familyName)) {
        duplicates.push({ code: row.code, kept: existing, skipped: row.familyName });
      }
    });
  });
  return { byCode: byCode, duplicates: duplicates, uncoded: uncoded };
}

function fallbackDriverPool() {
  return Object.keys(DRIVER_CODE_FALLBACK).map(code => ({
    code: code,
    familyName: DRIVER_CODE_FALLBACK[code]
  }));
}

/**
 * Choose who can be picked for this weekend, and the surnames scoring may use.
 *
 * Round entry, when Jolpica has a full one, is the picker. Otherwise the
 * season list and the previous round. A short or empty season (typical before
 * round 1) also takes the previous season. Overrides are always included.
 * The built-in codes fill in only when that still is not a grid.
 *
 * byCode is the picker. scoringCodes is every driver we were given, so a
 * substitute who is not entered this weekend still scores if someone saved them.
 */
function assembleDriverRoster(opts) {
  const options = opts || {};
  const roundDrivers = asDriverList(options.roundDrivers);
  const seasonDrivers = asDriverList(options.seasonDrivers);
  const previousRoundDrivers = asDriverList(options.previousRoundDrivers);
  const previousSeasonDrivers = asDriverList(options.previousSeasonDrivers);
  const overrides = asDriverList(options.overrides != null ? options.overrides : DRIVER_OVERRIDES);

  const roundN = uniqueCodeCount(roundDrivers);
  const seasonN = uniqueCodeCount(seasonDrivers);
  const previousSeasonN = uniqueCodeCount(previousSeasonDrivers);
  const apiCount = uniqueCodeCount(roundDrivers.concat(seasonDrivers, previousRoundDrivers, previousSeasonDrivers));

  let source;
  let pickerPools;
  if (roundN >= DRIVER_ROSTER_MIN) {
    source = 'round';
    pickerPools = [overrides, roundDrivers];
  } else if (seasonN >= DRIVER_ROSTER_MIN) {
    source = 'season';
    pickerPools = [overrides, roundDrivers, seasonDrivers, previousRoundDrivers];
  } else if (apiCount > 0) {
    source = previousSeasonN > 0 && seasonN < DRIVER_ROSTER_MIN ? 'previous-season' : 'season';
    pickerPools = [overrides, roundDrivers, seasonDrivers, previousRoundDrivers, previousSeasonDrivers];
  } else {
    source = 'fallback';
    pickerPools = [overrides, fallbackDriverPool()];
  }

  let picker = indexDriverPools(pickerPools);
  if (source !== 'round' && Object.keys(picker.byCode).length < DRIVER_ROSTER_MIN) {
    picker = indexDriverPools(pickerPools.concat([fallbackDriverPool()]));
    if (apiCount === 0 && uniqueCodeCount(overrides) === 0) source = 'fallback';
  }

  const scoring = indexDriverPools([
    overrides, roundDrivers, seasonDrivers, previousRoundDrivers, previousSeasonDrivers
  ]);

  let fresh = [];
  if (source === 'round' && uniqueCodeCount(previousRoundDrivers) >= DRIVER_ROSTER_MIN) {
    const prev = driverCodeSet(previousRoundDrivers);
    const now = driverCodeSet(roundDrivers.concat(overrides));
    fresh = Object.keys(picker.byCode).filter(code => now.has(code) && !prev.has(code));
    fresh.sort((a, b) => String(picker.byCode[a]).localeCompare(String(picker.byCode[b])) || a.localeCompare(b));
  }

  return {
    byCode: picker.byCode,
    scoringCodes: scoring.byCode,
    freshCodes: fresh,
    duplicates: scoring.duplicates,
    uncoded: scoring.uncoded,
    source: source
  };
}

/**
 * Add API drivers to the scoring map. Codes already in the fallback keep their
 * surname. Pass { picker: false } to refresh scoring without changing the form.
 */
function applyDriverRoster(roster, opts) {
  const updatePicker = !opts || opts.picker !== false;
  const scoring = roster && roster.scoringCodes ? roster.scoringCodes : {};
  const picker = roster && roster.byCode ? roster.byCode : {};
  Object.keys(scoring).forEach(code => {
    if (!Object.prototype.hasOwnProperty.call(DRIVER_CODES, code) && scoring[code]) {
      DRIVER_CODES[code] = scoring[code];
    }
  });
  Object.keys(picker).forEach(code => {
    if (!Object.prototype.hasOwnProperty.call(DRIVER_CODES, code) && picker[code]) {
      DRIVER_CODES[code] = picker[code];
    }
  });
  if (updatePicker) {
    pickerDriverMap = picker;
    freshDriverCodes = roster && Array.isArray(roster.freshCodes) ? roster.freshCodes.slice() : [];
    driverRosterNotice = roster && roster.source === 'fallback'
      ? 'Driver list could not be loaded from Jolpica. Showing the built-in codes.'
      : '';
  }
  return roster;
}

function isPickerDriver(code) {
  const up = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(up)) return false;
  const map = pickerDriverMap || DRIVER_CODES;
  return Object.prototype.hasOwnProperty.call(map, up);
}

function driverSurnameForCode(code) {
  const up = String(code || '').trim().toUpperCase();
  if (Object.prototype.hasOwnProperty.call(DRIVER_CODE_FALLBACK, up)) return DRIVER_CODE_FALLBACK[up];
  if (pickerDriverMap && Object.prototype.hasOwnProperty.call(pickerDriverMap, up)) return pickerDriverMap[up];
  if (Object.prototype.hasOwnProperty.call(DRIVER_CODES, up)) return DRIVER_CODES[up];
  return '';
}

function driverRosterView() {
  const map = pickerDriverMap || DRIVER_CODES;
  const drivers = Object.keys(map).map(code => ({
    code: code,
    familyName: driverSurnameForCode(code) || map[code]
  }));
  drivers.sort((a, b) => a.familyName.localeCompare(b.familyName) || a.code.localeCompare(b.code));
  return {
    drivers: drivers,
    freshCodes: freshDriverCodes.slice(),
    notice: driverRosterNotice
  };
}

function resetDriverRosterCache() {
  Object.keys(driverPackMem).forEach(key => { delete driverPackMem[key]; });
  pickerDriverMap = null;
  freshDriverCodes = [];
  driverRosterNotice = '';
}

function jolpicaSignal(ms) {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch (e) { /* older runtimes */ }
  if (typeof AbortController === 'undefined' || typeof setTimeout !== 'function') return undefined;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function waitMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function jolpicaGet(url) {
  const once = () => {
    const signal = jolpicaSignal(DRIVER_FETCH_MS);
    const init = { headers: { Accept: 'application/json' } };
    if (signal) init.signal = signal;
    return fetch(url, init);
  };
  let res = await once();
  const retry = res && (res.status === 403 || res.status === 429 || res.status >= 500);
  if (retry && typeof setTimeout === 'function') {
    await waitMs(600);
    res = await once();
  }
  return res;
}

async function fetchJolpicaDrivers(path) {
  if (typeof fetch !== 'function') throw new Error('offline');
  const out = [];
  let offset = 0;
  for (let page = 0; page < 5; page++) {
    const res = await jolpicaGet(JOLPICA_DRIVERS + path + '.json?limit=100&offset=' + offset);
    if (!res || !res.ok) throw new Error('Jolpica HTTP ' + (res && res.status));
    const data = await res.json();
    const table = data && data.MRData && data.MRData.DriverTable;
    const batch = table && table.Drivers;
    const rows = Array.isArray(batch) ? batch : [];
    rows.forEach(d => {
      const row = normaliseDriver(d);
      if (row) out.push(row);
    });
    const total = parseInt(data && data.MRData && data.MRData.total, 10);
    offset += rows.length;
    if (!rows.length || (Number.isFinite(total) && offset >= total)) break;
  }
  return out;
}

async function tryFetchDrivers(path) {
  try {
    return { ok: true, rows: await fetchJolpicaDrivers(path) };
  } catch (e) {
    return { ok: false, rows: [] };
  }
}

function driverCacheKey(season) {
  return 'nigebot.driverRoster.v1.' + season;
}

function readDriverCache(season) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    const raw = localStorage.getItem(driverCacheKey(season));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || !Array.isArray(data.seasonDrivers)) return null;
    if (!data.rounds || typeof data.rounds !== 'object') return null;
    return data;
  } catch (e) {
    return null;
  }
}

function writeDriverCache(season, pack) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    localStorage.setItem(driverCacheKey(season), JSON.stringify({
      seasonDrivers: pack.seasonDrivers || [],
      rounds: pack.rounds || {},
      previousSeasonDrivers: pack.previousSeasonDrivers || []
    }));
  } catch (e) { /* private mode or a full disk: the in-memory list still works */ }
}

function cloneDriverPack(data) {
  const previous = Array.isArray(data.previousSeasonDrivers) ? data.previousSeasonDrivers : [];
  return {
    freshUntil: 0,
    seasonDrivers: Array.isArray(data.seasonDrivers) ? data.seasonDrivers : [],
    rounds: Object.assign(Object.create(null), data.rounds || {}),
    previousSeasonDrivers: previous,
    previousSeasonTried: previous.length > 0
  };
}

function emptyDriverPack() {
  return {
    freshUntil: 0,
    seasonDrivers: [],
    rounds: Object.create(null),
    previousSeasonDrivers: [],
    previousSeasonTried: false
  };
}

/**
 * Drivers for a season and round. Uses Jolpica, then the last list saved in
 * this browser, then the built-in codes. Always resolves.
 */
async function loadDriverRoster(season, round) {
  try {
    const seasonNum = parseInt(season, 10);
    const seasonKey = String(Number.isFinite(seasonNum) ? seasonNum : (season || ''));
    const roundNum = parseInt(round, 10);
    const hasRound = Number.isFinite(roundNum) && roundNum > 0;
    const now = Date.now();

    let pack = driverPackMem[seasonKey];
    if (!pack || !(pack.freshUntil > now)) {
      const cached = readDriverCache(seasonKey);
      pack = cached ? cloneDriverPack(cached) : emptyDriverPack();
      // One at a time. A burst of Jolpica calls is often answered with 403,
      // which would drop the previous race and hide "new this weekend".
      let gotNetwork = false;
      const seasonRes = await tryFetchDrivers(seasonKey + '/drivers');
      if (seasonRes.ok) {
        pack.seasonDrivers = seasonRes.rows;
        gotNetwork = true;
      }
      if (hasRound) {
        const roundRes = await tryFetchDrivers(seasonKey + '/' + roundNum + '/drivers');
        if (roundRes.ok) {
          pack.rounds[String(roundNum)] = roundRes.rows;
          gotNetwork = true;
        }
        if (roundNum > 1) {
          const prevRes = await tryFetchDrivers(seasonKey + '/' + (roundNum - 1) + '/drivers');
          if (prevRes.ok) {
            pack.rounds[String(roundNum - 1)] = prevRes.rows;
            gotNetwork = true;
          }
        }
      }
      pack.freshUntil = now + (gotNetwork ? DRIVER_CACHE_TTL_MS : DRIVER_RETRY_MS);
      driverPackMem[seasonKey] = pack;
      if (gotNetwork) writeDriverCache(seasonKey, pack);
    } else if (hasRound && !Array.isArray(pack.rounds[String(roundNum)])) {
      const roundRes = await tryFetchDrivers(seasonKey + '/' + roundNum + '/drivers');
      if (roundRes.ok) {
        pack.rounds[String(roundNum)] = roundRes.rows;
        if (roundNum > 1 && !Array.isArray(pack.rounds[String(roundNum - 1)])) {
          const prevRes = await tryFetchDrivers(seasonKey + '/' + (roundNum - 1) + '/drivers');
          if (prevRes.ok) pack.rounds[String(roundNum - 1)] = prevRes.rows;
        }
        writeDriverCache(seasonKey, pack);
      }
    }

    const roundDrivers = hasRound && Array.isArray(pack.rounds[String(roundNum)]) ? pack.rounds[String(roundNum)] : [];
    const previousRoundDrivers = hasRound && roundNum > 1 && Array.isArray(pack.rounds[String(roundNum - 1)])
      ? pack.rounds[String(roundNum - 1)]
      : [];
    const thin = uniqueCodeCount(roundDrivers) < DRIVER_ROSTER_MIN
      && uniqueCodeCount(pack.seasonDrivers) < DRIVER_ROSTER_MIN;
    if (thin && !pack.previousSeasonTried && Number.isFinite(seasonNum) && seasonNum > 1950) {
      pack.previousSeasonTried = true;
      const prev = await tryFetchDrivers((seasonNum - 1) + '/drivers');
      if (prev.ok) {
        pack.previousSeasonDrivers = prev.rows;
        writeDriverCache(seasonKey, pack);
      } else {
        pack.freshUntil = Date.now() + DRIVER_RETRY_MS;
      }
    }

    return assembleDriverRoster({
      roundDrivers: roundDrivers,
      seasonDrivers: pack.seasonDrivers,
      previousRoundDrivers: previousRoundDrivers,
      previousSeasonDrivers: pack.previousSeasonDrivers
    });
  } catch (e) {
    return assembleDriverRoster({});
  }
}

function calcScore(preds, results, pts) {
  let total = 0;
  preds.forEach((pred, pi) => {
    if (!pred) return;
    const ei = results.findIndex(r => norm(r) === norm(pred));
    if (ei === pi) total += pts[pi];
    else if (ei !== -1 && Math.abs(ei - pi) === 1) total += pts[ei] / 2;
  });
  return total;
}

function blankPick(s) {
  if (s == null) return '';
  return String(s).trim();
}

/** True when all three podium slots are filled with the same driver. */
function threeIdentical(a, b, c) {
  const x = blankPick(a).toUpperCase();
  const y = blankPick(b).toUpperCase();
  const z = blankPick(c).toUpperCase();
  return x !== '' && x === y && y === z;
}

/** True once the session start time has been reached. Missing time means not locked. */
function sessionStarted(iso, nowMs) {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return false;
  const now = nowMs == null ? Date.now() : nowMs;
  return now >= t;
}

/**
 * Publish stays off until qualifying, the race, and (from round 2) fastest lap
 * are in, and until sprint results are in on a sprint weekend.
 */
function publishReady(o) {
  const roundNum = parseInt(o.round, 10);
  if (!o.hasQual || !o.hasRace) return false;
  if (!(roundNum === 1 || o.fastestLapDriver)) return false;
  if (o.sprintWeekend && !o.hasSprint) return false;
  return true;
}

/**
 * Season totals for the Man Cave results sheet.
 *
 * The scores table has a round only after it is published. Pass the round
 * being reported as preview ({ raceId, playerScores: [{ player, total }] })
 * and those scores replace any saved rows for that race, so the round is
 * counted once before publish and once after.
 * Returns [player, points] pairs, highest first. Named players with no rows
 * stay at 0.
 */
function standingsWithRoundPreview(dbScores, players, preview) {
  let scores = Array.isArray(dbScores) ? dbScores : [];
  const roundScores = preview && preview.playerScores;
  const raceId = preview && preview.raceId != null && preview.raceId !== ''
    ? String(preview.raceId)
    : '';
  if (raceId && roundScores && roundScores.length) {
    scores = scores
      .filter(s => String(s.race_id) !== raceId)
      .concat(roundScores.map(ps => ({
        player_name: ps.player,
        total_score: ps.total ?? 0
      })));
  }
  const totals = {};
  players.forEach(p => { totals[p] = 0; });
  scores.forEach(s => {
    if (totals[s.player_name] != null) totals[s.player_name] += Number(s.total_score);
  });
  return Object.entries(totals).sort((a, b) => b[1] - a[1]);
}
