const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const context = {};
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(require('node:path').join(__dirname, '..', 'shared.js'), 'utf8') +
    '\nglobalThis.__api = { threeIdentical, sessionStarted, publishReady, calcScore, norm, standingsWithRoundPreview, foldDriverName, assembleDriverRoster, applyDriverRoster, loadDriverRoster, resetDriverRosterCache, isPickerDriver, driverSurnameForCode, driverRosterView, QUALI_PTS, RACE_PTS, SPRINT_PTS, FASTEST_LAP_PTS };',
  context
);
const {
  threeIdentical, sessionStarted, publishReady, calcScore, norm, standingsWithRoundPreview,
  foldDriverName, assembleDriverRoster, applyDriverRoster, loadDriverRoster, resetDriverRosterCache,
  isPickerDriver, driverSurnameForCode, driverRosterView,
  QUALI_PTS, RACE_PTS, SPRINT_PTS, FASTEST_LAP_PTS
} = context.__api;

test('three identical drivers', () => {
  assert.equal(threeIdentical('VER', 'VER', 'VER'), true);
  assert.equal(threeIdentical(' ver ', 'VER', 'Ver'), true);
  assert.equal(threeIdentical('VER', 'VER', 'NOR'), false);
  assert.equal(threeIdentical('VER', '', ''), false);
  assert.equal(threeIdentical('', '', ''), false);
  assert.equal(threeIdentical(null, null, null), false);
});

test('session lock uses the session start', () => {
  const start = '2026-03-14T07:00:00Z';
  assert.equal(sessionStarted(start, Date.parse('2026-03-14T06:59:59Z')), false);
  assert.equal(sessionStarted(start, Date.parse('2026-03-14T07:00:00Z')), true);
  assert.equal(sessionStarted(null, Date.parse(start)), false);
  assert.equal(sessionStarted('', Date.parse(start)), false);
});

test('publish waits for sprint results on a sprint weekend', () => {
  const base = { hasQual: true, hasRace: true, round: 5, fastestLapDriver: 'Norris', hasSprint: false };
  assert.equal(publishReady({ ...base, sprintWeekend: true }), false);
  assert.equal(publishReady({ ...base, sprintWeekend: true, hasSprint: true }), true);
  assert.equal(publishReady({ ...base, sprintWeekend: false }), true);
  assert.equal(publishReady({ ...base, sprintWeekend: false, round: 4, fastestLapDriver: null }), false);
  assert.equal(publishReady({ hasQual: true, hasRace: true, round: 1, fastestLapDriver: null, sprintWeekend: false, hasSprint: false }), true);
});

test('scoring still maps driver codes', () => {
  assert.equal(norm('VER'), 'verstappen');
  assert.equal(calcScore(['VER', 'NOR', 'LEC'], ['Verstappen', 'Norris', 'Leclerc'], [25, 18, 15]), 58);
});

// 2026 round 23, Abu Dhabi. Round scores are what the sheet showed; the season
// totals are what they should have been. Prior is the season after Qatar.
const SHEET_PLAYERS = ['Ollie', 'Tom', 'Tim', 'Ralph', 'Herbie', 'Dave', 'Jason', 'NigeBot'];
const ABU_DHABI_ROUND = {
  Tim: 51.5, Ralph: 47.5, Jason: 44.5, Ollie: 39.5, NigeBot: 19, Herbie: 0, Tom: 0, Dave: 0
};
const AFTER_QATAR = {
  Ollie: 786.75, Ralph: 715.5, Herbie: 665.25, Jason: 528.25,
  Tim: 402.75, NigeBot: 361.25, Tom: 210.75, Dave: 142
};
const AFTER_ABU_DHABI = [
  ['Ollie', 826.25],
  ['Ralph', 763],
  ['Herbie', 665.25],
  ['Jason', 572.75],
  ['Tim', 454.25],
  ['NigeBot', 380.25],
  ['Tom', 210.75],
  ['Dave', 142]
];
const ABU_DHABI_ID = 'abu-dhabi';

function scoreRows(raceId, byPlayer) {
  return Object.entries(byPlayer).map(([player, total]) => ({
    race_id: raceId,
    player_name: player,
    total_score: total
  }));
}

function abuDhabiPreview(roundScores, raceId = ABU_DHABI_ID) {
  return {
    raceId,
    playerScores: Object.entries(roundScores).map(([player, total]) => ({ player, total }))
  };
}

// The helper runs in a vm, so its arrays are not deep-equal to arrays from this file.
function sameBoard(actual, expected) {
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
}

test('Abu Dhabi round scores plus the Qatar totals are the stated season', () => {
  const summed = SHEET_PLAYERS
    .map(p => [p, AFTER_QATAR[p] + ABU_DHABI_ROUND[p]])
    .sort((a, b) => b[1] - a[1]);
  assert.deepEqual(summed, AFTER_ABU_DHABI);
});

test('season sheet includes the round before it is published', () => {
  const saved = scoreRows('qatar', AFTER_QATAR);
  const board = standingsWithRoundPreview(saved, SHEET_PLAYERS, abuDhabiPreview(ABU_DHABI_ROUND));
  sameBoard(board, AFTER_ABU_DHABI);
});

test('season sheet does not count the round twice after it is published', () => {
  const saved = scoreRows('qatar', AFTER_QATAR).concat(scoreRows(ABU_DHABI_ID, ABU_DHABI_ROUND));
  const board = standingsWithRoundPreview(saved, SHEET_PLAYERS, abuDhabiPreview(ABU_DHABI_ROUND));
  sameBoard(board, AFTER_ABU_DHABI);
});

test('previewed round replaces a different saved score for that race', () => {
  const stale = { ...ABU_DHABI_ROUND, Tim: 10 };
  const saved = scoreRows('qatar', AFTER_QATAR).concat(scoreRows(ABU_DHABI_ID, stale));
  const board = standingsWithRoundPreview(saved, SHEET_PLAYERS, abuDhabiPreview(ABU_DHABI_ROUND));
  sameBoard(board, AFTER_ABU_DHABI);
});

test('race id type and numeric strings do not double-count or concatenate', () => {
  const saved = [
    { race_id: 'qatar', player_name: 'Ollie', total_score: '786.75' },
    { race_id: 23, player_name: 'Ollie', total_score: 39.5 },
    { race_id: 23, player_name: 'Tim', total_score: '51.5' }
  ];
  const preview = {
    raceId: '23',
    playerScores: [{ player: 'Ollie', total: 39.5 }, { player: 'Tim', total: 51.5 }]
  };
  const board = standingsWithRoundPreview(saved, ['Ollie', 'Tim'], preview);
  sameBoard(board, [['Ollie', 826.25], ['Tim', 51.5]]);
});

test('results sheet passes the previewed round into season standings', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'test.html'), 'utf8');
  assert.match(html, /fetchSeasonStandings\(d\.season,\s*roundNum,\s*d\)/);
  assert.match(html, /return standingsWithRoundPreview\(scores,\s*PLAYERS,\s*preview\)/);
});

// Jolpica's 2026 Abu Dhabi entry. Pérez, Lindblad and Camara are in it.
// Iwasa, Vandoorne and Vesti were not in the previous race.
const ABU_DHABI_ENTRY = [
  ['ALB', 'Albon'], ['ALO', 'Alonso'], ['ANT', 'Antonelli'], ['BEA', 'Bearman'],
  ['BOR', 'Bortoleto'], ['BOT', 'Bottas'], ['CAM', 'Camara'], ['COL', 'Colapinto'],
  ['CRA', 'Crawford'], ['GAS', 'Gasly'], ['HAD', 'Hadjar'], ['HAM', 'Hamilton'],
  ['HUL', 'Hülkenberg'], ['IWA', 'Iwasa'], ['LAW', 'Lawson'], ['LEC', 'Leclerc'],
  ['LIN', 'Lindblad'], ['NOR', 'Norris'], ['PIA', 'Piastri'], ['PER', 'Pérez'],
  ['RUS', 'Russell'], ['SAI', 'Sainz'], ['STR', 'Stroll'], ['VAN', 'Vandoorne'],
  ['VER', 'Verstappen'], ['VES', 'Vesti']
].map(([code, familyName]) => ({ code, familyName }));

function driversPayload(drivers) {
  return { MRData: { total: String(drivers.length), DriverTable: { Drivers: drivers } } };
}

function jsonResponse(body, ok = true) {
  return { ok, json: async () => body };
}

test('accents fold so Pérez and Hülkenberg match stored spellings', () => {
  assert.equal(foldDriverName('Pérez'), 'perez');
  assert.equal(foldDriverName('Hülkenberg'), 'hulkenberg');
  assert.equal(foldDriverName('Camara'), foldDriverName('Câmara'));
  assert.equal(norm('HUL'), 'hulkenberg');
  assert.equal(norm('Hülkenberg'), norm('Hulkenberg'));
});

test('Abu Dhabi entry lists Pérez, Lindblad and Camara and flags the new names', () => {
  const previous = ABU_DHABI_ENTRY.filter(d => !['IWA', 'VAN', 'VES'].includes(d.code));
  const roster = assembleDriverRoster({
    roundDrivers: ABU_DHABI_ENTRY,
    previousRoundDrivers: previous,
    seasonDrivers: ABU_DHABI_ENTRY,
    overrides: [{ code: 'ZZZ', familyName: 'Substitute' }]
  });
  assert.equal(roster.source, 'round');
  assert.equal(roster.byCode.PER, 'Pérez');
  assert.equal(roster.byCode.LIN, 'Lindblad');
  assert.equal(roster.byCode.CAM, 'Camara');
  assert.equal(roster.byCode.ZZZ, 'Substitute');
  sameBoard(roster.freshCodes, ['IWA', 'ZZZ', 'VAN', 'VES']);
});

test('an upcoming round with no entry uses the season list', () => {
  const roster = assembleDriverRoster({
    roundDrivers: [],
    seasonDrivers: ABU_DHABI_ENTRY,
    previousRoundDrivers: ABU_DHABI_ENTRY.filter(d => d.code !== 'CAM')
  });
  assert.equal(roster.source, 'season');
  assert.equal(roster.byCode.PER, 'Pérez');
  assert.equal(roster.byCode.LIN, 'Lindblad');
  assert.equal(roster.byCode.CAM, 'Camara');
  sameBoard(roster.freshCodes, []);
});

test('a short season list falls back to the previous season', () => {
  const roster = assembleDriverRoster({
    seasonDrivers: [{ code: 'AAA', familyName: 'Alpha' }],
    previousSeasonDrivers: ABU_DHABI_ENTRY
  });
  assert.equal(roster.source, 'previous-season');
  assert.equal(roster.byCode.AAA, 'Alpha');
  assert.equal(roster.byCode.PER, 'Pérez');
  assert.equal(roster.byCode.SAR, undefined);
});

test('an empty grid uses the built-in codes', () => {
  const roster = assembleDriverRoster({});
  assert.equal(roster.source, 'fallback');
  assert.equal(roster.byCode.VER, 'Verstappen');
  assert.equal(roster.byCode.PER, undefined);
  assert.equal(roster.freshCodes.length, 0);
});

test('a missing code or a duplicate code does not break scoring', () => {
  const round = ABU_DHABI_ENTRY.concat([
    { code: 'VER', familyName: 'Not Verstappen' },
    { code: 'HUL', familyName: 'Hulkenberg' },
    { code: '', familyName: 'Ghost' },
    { familyName: 'Also Ghost' },
    { code: 'AB', familyName: 'Short' }
  ]);
  const roster = assembleDriverRoster({
    roundDrivers: round,
    previousRoundDrivers: ABU_DHABI_ENTRY
  });
  assert.equal(roster.byCode.VER, 'Verstappen');
  assert.ok(roster.duplicates.some(d => d.code === 'VER' && d.kept === 'Verstappen' && d.skipped === 'Not Verstappen'));
  assert.equal(roster.duplicates.some(d => d.code === 'HUL'), false);
  sameBoard(roster.uncoded, ['Ghost', 'Also Ghost', 'Short']);
  assert.equal(calcScore(['VER', null, ''], ['Verstappen', 'Norris', 'Leclerc'], RACE_PTS), 25);
  assert.equal(calcScore(['GHO'], ['Ghost'], RACE_PTS), 0);
  assert.equal(calcScore(['Ghost'], ['Ghost'], RACE_PTS), 25);
  assert.equal(norm('VER'), 'verstappen');
});

test('predictions page takes the driver list from the roster', () => {
  const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /loadDriverRoster\(season, round\)/);
  assert.match(html, /isPickerDriver\(/);
  assert.match(html, /id="driverRosterNote"/);
});

function recompute2026Totals(fixture) {
  const resBy = {};
  fixture.results.forEach(r => { resBy[r.race_id] = r; });
  const totals = {};
  SHEET_PLAYERS.forEach(p => { totals[p] = 0; });
  fixture.races.forEach(race => {
    const res = resBy[race.id];
    if (!res) return;
    const round = parseInt(race.round, 10);
    const qTop3 = [res.quali_p1, res.quali_p2, res.quali_p3];
    const rTop3 = [res.race_p1, res.race_p2, res.race_p3];
    const sTop3 = [res.sprint_p1, res.sprint_p2, res.sprint_p3];
    SHEET_PLAYERS.forEach(player => {
      const p = fixture.predictions.find(x => x.race_id === race.id && x.player_name === player);
      const qPreds = p ? [p.quali_p1, p.quali_p2, p.quali_p3] : [null, null, null];
      const rPreds = p ? [p.race_p1, p.race_p2, p.race_p3] : [null, null, null];
      const sPreds = p ? [p.sprint_p1, p.sprint_p2, p.sprint_p3] : [null, null, null];
      const qScore = res.quali_p1 ? calcScore(qPreds, qTop3, QUALI_PTS) : 0;
      const rScore = res.race_p1 ? calcScore(rPreds, rTop3, RACE_PTS) : 0;
      let sScore = res.sprint_p1 ? calcScore(sPreds, sTop3, SPRINT_PTS) : 0;
      if (player === 'NigeBot') sScore = 0;
      const flPred = p ? p.fastest_lap : null;
      const flScore = (round > 1 && res.race_p1 && res.fastest_lap && flPred && norm(flPred) === norm(res.fastest_lap))
        ? FASTEST_LAP_PTS : 0;
      totals[player] += qScore + rScore + sScore + flScore;
    });
  });
  return SHEET_PLAYERS.map(p => [p, totals[p]]).sort((a, b) => b[1] - a[1]);
}

test('Jolpica roster load, cache, and 2026 totals', async () => {
  context.setTimeout = setTimeout;
  const store = Object.create(null);
  context.localStorage = {
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); }
  };

  resetDriverRosterCache();
  context.fetch = async () => { throw new Error('jolpica down'); };
  const offline = await loadDriverRoster(2026, 5);
  assert.equal(offline.source, 'fallback');
  assert.equal(offline.byCode.VER, 'Verstappen');
  assert.equal(offline.byCode.PER, undefined);
  applyDriverRoster(offline);
  assert.match(driverRosterView().notice, /Jolpica/);
  assert.equal(isPickerDriver('PER'), false);
  assert.equal(isPickerDriver('VER'), true);

  resetDriverRosterCache();
  const previousSeason = ABU_DHABI_ENTRY.filter(d =>
    ['PER', 'LIN', 'CAM', 'VER', 'NOR', 'LEC', 'PIA', 'SAI', 'HAM', 'RUS', 'ANT', 'ALO', 'STR', 'GAS', 'HUL', 'ALB', 'HAD', 'BEA'].includes(d.code)
  );
  context.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/2026/drivers')) return jsonResponse(driversPayload(previousSeason));
    if (u.includes('/2027/')) return jsonResponse(driversPayload([]));
    throw new Error('unexpected ' + u);
  };
  const preseason = await loadDriverRoster(2027, 1);
  assert.equal(preseason.source, 'previous-season');
  assert.equal(preseason.byCode.PER, 'Pérez');
  assert.equal(preseason.byCode.LIN, 'Lindblad');
  assert.equal(preseason.byCode.CAM, 'Camara');

  resetDriverRosterCache();
  let fetches = 0;
  const previous = ABU_DHABI_ENTRY.filter(d => !['IWA', 'VAN', 'VES'].includes(d.code));
  context.fetch = async (url) => {
    fetches += 1;
    const u = String(url);
    if (u.includes('/2026/23/drivers')) return jsonResponse(driversPayload(ABU_DHABI_ENTRY));
    if (u.includes('/2026/22/drivers')) return jsonResponse(driversPayload(previous));
    if (u.includes('/2026/drivers')) return jsonResponse(driversPayload(ABU_DHABI_ENTRY));
    throw new Error('unexpected ' + u);
  };
  const live = await loadDriverRoster(2026, 23);
  assert.equal(live.byCode.PER, 'Pérez');
  sameBoard(live.freshCodes, ['IWA', 'VAN', 'VES']);
  const fetchesAfterLive = fetches;
  context.fetch = async () => { fetches += 1; throw new Error('jolpica down'); };
  const cached = await loadDriverRoster(2026, 23);
  assert.equal(fetches, fetchesAfterLive);
  assert.equal(cached.byCode.CAM, 'Camara');

  resetDriverRosterCache();
  const fromDisk = await loadDriverRoster(2026, 23);
  assert.ok(fetches > fetchesAfterLive);
  assert.equal(fromDisk.source, 'round');
  assert.equal(fromDisk.byCode.LIN, 'Lindblad');
  assert.equal(fromDisk.byCode.PER, 'Pérez');

  applyDriverRoster(fromDisk);
  assert.equal(driverRosterView().notice, '');
  assert.equal(isPickerDriver('PER'), true);
  assert.equal(isPickerDriver('LIN'), true);
  assert.equal(isPickerDriver('CAM'), true);
  assert.equal(isPickerDriver('SAR'), false);
  assert.equal(norm('PER'), 'perez');
  assert.equal(norm('LIN'), 'lindblad');
  assert.equal(norm('CAM'), 'camara');
  assert.equal(norm('VER'), 'verstappen');
  assert.equal(norm('HUL'), 'hulkenberg');
  assert.equal(driverSurnameForCode('HUL'), 'Hulkenberg');
  assert.equal(driverSurnameForCode('PER'), 'Pérez');
  assert.equal(calcScore(['PER', 'LIN', 'CAM'], ['Pérez', 'Lindblad', 'Camara'], RACE_PTS), 58);
  assert.equal(calcScore(['VER', 'NOR', 'LEC'], ['Verstappen', 'Norris', 'Leclerc'], RACE_PTS), 58);
  assert.equal(calcScore(['XXX', ''], ['Ghost', null], RACE_PTS), 0);

  const fixture = JSON.parse(fs.readFileSync(require('node:path').join(__dirname, 'fixtures', '2026-scoring.json'), 'utf8'));
  sameBoard(recompute2026Totals(fixture), AFTER_ABU_DHABI);

  resetDriverRosterCache();
  const seen = Object.create(null);
  context.fetch = async (url) => {
    const u = String(url);
    if (!seen[u]) {
      seen[u] = true;
      return { ok: false, status: 403, json: async () => ({}) };
    }
    if (u.includes('/2026/23/drivers')) return jsonResponse(driversPayload(ABU_DHABI_ENTRY));
    if (u.includes('/2026/22/drivers')) return jsonResponse(driversPayload(previous));
    if (u.includes('/2026/drivers')) return jsonResponse(driversPayload(ABU_DHABI_ENTRY));
    throw new Error('unexpected ' + u);
  };
  const retried = await loadDriverRoster(2026, 23);
  assert.equal(retried.source, 'round');
  sameBoard(retried.freshCodes, ['IWA', 'VAN', 'VES']);
  assert.equal(retried.byCode.PER, 'Pérez');
});
