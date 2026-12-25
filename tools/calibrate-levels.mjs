// Gate 3: Duplicate 2v2 Rotating-Seat AI Calibration (L1-L6 Monotonic + Speed P95)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const EC = require('../euchre-core.js');
const AI = require('../euchre-ai.js');

const PAIRS = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]];
const DEALS_PER_PAIR = 250; // x2 duplicate seat-swaps = 500 rounds per pair = 2,500 rounds total!
const latencies = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
let illegalPlays = 0;

function p95(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}

function playOne(baseDeal, dealer, rules, levels, seed) {
  const rng = EC.createRng(seed);
  const st = EC.createRound({ rules, dealer, roundNumber: (seed % 50) + 1, deal: baseDeal });
  while (st.phase === 'bid1') {
    const seat = st.turn;
    const vis = EC.getVisibleState(st, seat);
    const t0 = performance.now();
    const act = AI.chooseBid(vis, levels[seat], rng);
    latencies[levels[seat]].push(performance.now() - t0);
    EC.applyBid1(st, seat, act);
  }
  if (st.phase === 'discard') {
    const vis = EC.getVisibleState(st, st.dealer);
    const t0 = performance.now();
    const card = AI.chooseDiscard(vis, levels[st.dealer], rng);
    latencies[levels[st.dealer]].push(performance.now() - t0);
    EC.applyDiscard(st, st.dealer, card);
  }
  while (st.phase === 'bid2') {
    const seat = st.turn;
    const vis = EC.getVisibleState(st, seat);
    const t0 = performance.now();
    const act = AI.chooseBid(vis, levels[seat], rng);
    latencies[levels[seat]].push(performance.now() - t0);
    EC.applyBid2(st, seat, act);
  }
  while (st.phase === 'play') {
    const seat = st.turn;
    const vis = EC.getVisibleState(st, seat);
    const t0 = performance.now();
    const card = AI.choosePlay(vis, levels[seat], rng);
    latencies[levels[seat]].push(performance.now() - t0);
    const legal = EC.getLegalCards(st, seat);
    if (!legal.includes(card)) illegalPlays++;
    EC.applyPlay(st, seat, card);
  }
  if (st.phase === 'misdeal') return 0;
  return st.result.winnerTeam === 0 ? st.result.points : -st.result.points;
}

const rules = EC.DEFAULT_RULES;
const results = [];
for (const [lo, hi] of PAIRS) {
  let hiPtsDiff = 0;
  let hiWins = 0;
  let tot = 0;
  for (let d = 0; d < DEALS_PER_PAIR; d++) {
    const rng = EC.createRng(90000 + lo * 10000 + d);
    const deck = EC.shuffle(EC.buildDeck(rules.deckSize), rng);
    const deal = {
      hands: [deck.slice(0, 5), deck.slice(5, 10), deck.slice(10, 15), deck.slice(15, 20)],
      upcard: deck[20],
      kitty: deck.slice(21)
    };
    const dealer = d % 4;
    // Game A: Hi = NS (0,2), Lo = EW (1,3)
    const nsDiffA = playOne(deal, dealer, rules, [hi, lo, hi, lo], 1000 + lo * 500 + d * 2);
    hiPtsDiff += nsDiffA;
    if (nsDiffA > 0) hiWins++;
    tot++;
    // Game B (Duplicate): Hi = EW (1,3), Lo = NS (0,2)
    const nsDiffB = playOne(deal, dealer, rules, [lo, hi, lo, hi], 1000 + lo * 500 + d * 2 + 1);
    const hiDiffB = nsDiffB === 0 ? 0 : -nsDiffB;
    hiPtsDiff += hiDiffB;
    if (hiDiffB > 0) hiWins++;
    tot++;
  }
  const avgEV = hiPtsDiff / tot;
  const winPct = (hiWins / tot) * 100;
  results.push({ pair: `L${hi}>L${lo}`, avgEV, winPct });
}

assert.equal(illegalPlays, 0, `Illegal plays detected: ${illegalPlays}`);
console.log(`Duplicate 2v2 Calibration Results (${DEALS_PER_PAIR * 2} rounds/pair, ${DEALS_PER_PAIR * 2 * PAIRS.length} total):`);
for (const r of results) {
  console.log(`  ${r.pair}: avgEV=${r.avgEV >= 0 ? '+' : ''}${r.avgEV.toFixed(3)} pts/hand, win=${r.winPct.toFixed(1)}%`);
}
const p95Summary = [1, 2, 3, 4, 5, 6].map(lv => `L${lv}=${p95(latencies[lv]).toFixed(2)}ms`).join(', ');
console.log('Decision P95:', p95Summary);

for (const r of results) {
  assert.ok(r.avgEV > 0, `Non-monotonic AI level detected: ${r.pair} avgEV=${r.avgEV.toFixed(3)}`);
}
for (let lv = 1; lv <= 5; lv++) {
  assert.ok(p95(latencies[lv]) <= 400, `L${lv} P95 exceeded 400ms`);
}
assert.ok(p95(latencies[6]) <= 1000, `L6 P95 exceeded 1000ms`);
console.log('PASS Gate 3 AI Calibration: all 5 adjacent pairs strictly monotonic, 0% illegal plays, P95 within limits');
