const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const context = {};
vm.createContext(context);
vm.runInContext(
  fs.readFileSync(require('node:path').join(__dirname, '..', 'shared.js'), 'utf8') +
    '\nglobalThis.__api = { threeIdentical, sessionStarted, publishReady, calcScore, norm, standingsWithRoundPreview };',
  context
);
const { threeIdentical, sessionStarted, publishReady, calcScore, norm, standingsWithRoundPreview } = context.__api;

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
