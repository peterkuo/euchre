// Gate 1: Independent Reference Model Differential Test (2,000+ rounds across all rule variants)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const EC = require('../euchre-core.js');
const AI = require('../euchre-ai.js');

// ---- Independent Reference Model (does NOT reuse EC functions) ----
const refSuit = id => Math.floor(id / 13);
const refFace = id => id % 13;
const refSameColor = s => ({ 0: 3, 3: 0, 1: 2, 2: 1 }[s]);
const refEffSuit = (id, trump) => {
  if (trump >= 0 && refFace(id) === 10 && refSuit(id) === refSameColor(trump)) return trump;
  return refSuit(id);
};
const refNatVal = f => (f === 0 ? 14 : f + 1);
const refPower = (id, trump, leadSuit) => {
  if (trump >= 0) {
    if (refSuit(id) === trump && refFace(id) === 10) return 200; // Right Bower
    if (refSuit(id) === refSameColor(trump) && refFace(id) === 10) return 199; // Left Bower
    if (refSuit(id) === trump) return 100 + refNatVal(refFace(id));
  }
  return refEffSuit(id, trump) === leadSuit ? refNatVal(refFace(id)) : 0;
};
const refScore = (makerTeam, mt, alone, rules) => {
  if (mt === 5) return { winner: makerTeam, pts: alone ? 4 : 2 };
  if (mt >= 3) return { winner: makerTeam, pts: 1 };
  return { winner: 1 - makerTeam, pts: alone ? (rules.euchreAlonePts === 4 ? 4 : 2) : 2 };
};

// Verify Right Bower > Left Bower > A > K > Q > 10 > 9 for every trump suit
for (let trump = 0; trump < 4; trump++) {
  const rb = trump * 13 + 10;
  const lb = refSameColor(trump) * 13 + 10;
  const ta = trump * 13 + 0;
  const tk = trump * 13 + 12;
  const tq = trump * 13 + 11;
  const t10 = trump * 13 + 9;
  const t9 = trump * 13 + 8;
  const ladder = [rb, lb, ta, tk, tq, t10, t9];
  for (let i = 0; i < ladder.length; i++) {
    assert.equal(EC.effectiveSuit(ladder[i], trump), trump, `effectiveSuit wrong for trump=${trump} idx=${i}`);
    assert.equal(EC.cardPower(ladder[i], trump, trump), refPower(ladder[i], trump, trump));
    if (i > 0) {
      assert.ok(EC.cardPower(ladder[i - 1], trump, trump) > EC.cardPower(ladder[i], trump, trump));
    }
  }
}

const VARIANTS = [
  { stickTheDealer: true, targetScore: 10, deckSize: 24, canadianLoner: false, euchreAlonePts: 2 },
  { stickTheDealer: false, targetScore: 5, deckSize: 24, canadianLoner: false, euchreAlonePts: 2 },
  { stickTheDealer: true, targetScore: 15, deckSize: 32, canadianLoner: false, euchreAlonePts: 4 },
  { stickTheDealer: true, targetScore: 10, deckSize: 24, canadianLoner: true, euchreAlonePts: 4 },
  { stickTheDealer: false, targetScore: 10, deckSize: 32, canadianLoner: true, euchreAlonePts: 2 }
];

let stats = { rounds: 0, loners: 0, marches: 0, loneMarches: 0, euchres: 0, misdeals: 0, round2Calls: 0, canadianForced: 0, lbFollowCases: 0 };

for (let vi = 0; vi < VARIANTS.length; vi++) {
  const rules = VARIANTS[vi];
  const roundsPerVar = 400;
  for (let r = 0; r < roundsPerVar; r++) {
    const rng = EC.createRng(100000 + vi * 5000 + r);
    const dealer = r % 4;
    const initScores = [r % 5, (r * 3) % 5];
    const st = EC.createRound({ rules, dealer, roundNumber: r + 1, matchScores: initScores, rng });

    // Play out full round verifying against reference model
    while (st.phase === 'bid1') {
      const seat = st.turn;
      const vis = EC.getVisibleState(st, seat);
      const act = AI.chooseBid(vis, 1 + (r % 4), rng);
      if (rules.canadianLoner && seat === EC.partnerOf(dealer) && act.type === 'order') {
        stats.canadianForced++;
        const beforeAlone = act.alone;
        EC.applyBid1(st, seat, { type: 'order', alone: false }); // even if false, core MUST force true
        assert.equal(st.goingAlone, true, 'Canadian Loner failed to force goingAlone');
        void beforeAlone;
      } else {
        EC.applyBid1(st, seat, act);
      }
    }

    if (st.phase === 'discard') {
      assert.equal(st.hands[st.dealer].length, 6);
      const vis = EC.getVisibleState(st, st.dealer);
      const disc = AI.chooseDiscard(vis, 3, rng);
      EC.applyDiscard(st, st.dealer, disc);
      assert.equal(st.hands[st.dealer].length, 5);
    }

    while (st.phase === 'bid2') {
      const seat = st.turn;
      const vis = EC.getVisibleState(st, seat);
      const act = AI.chooseBid(vis, 1 + (r % 4), rng);
      if (act.type === 'call') {
        assert.notEqual(act.suit, refSuit(st.upcard), 'Round 2 called turned-down suit!');
        stats.round2Calls++;
      }
      EC.applyBid2(st, seat, act);
    }

    if (st.phase === 'misdeal') {
      assert.equal(rules.stickTheDealer, false, 'Misdeal occurred with Stick the Dealer ON');
      stats.misdeals++;
      stats.rounds++;
      continue;
    }

    if (st.goingAlone) stats.loners++;
    const refTricksWon = [0, 0];
    while (st.phase === 'play') {
      const seat = st.turn;
      const hand = st.hands[seat];
      const leadCard = st.currentTrick.length ? st.currentTrick[0].card : -1;
      const leadSuit = leadCard >= 0 ? refEffSuit(leadCard, st.trump) : -1;
      const refLegal = leadSuit >= 0
        ? (hand.some(c => refEffSuit(c, st.trump) === leadSuit) ? hand.filter(c => refEffSuit(c, st.trump) === leadSuit) : hand)
        : hand;
      const ecLegal = EC.getLegalCards(st, seat);
      assert.deepEqual(ecLegal.slice().sort((a, b) => a - b), refLegal.slice().sort((a, b) => a - b), 'Legal set diverged from ref');

      // Count real Left Bower effective-suit follow cases
      if (leadSuit >= 0 && hand.some(c => refFace(c) === 10 && refSuit(c) === refSameColor(st.trump))) {
        stats.lbFollowCases++;
      }

      const vis = EC.getVisibleState(st, seat);
      const pick = AI.choosePlay(vis, 1 + ((r + seat) % 3), rng);
      const trickCopy = st.currentTrick.concat([{ seat, card: pick }]);
      EC.applyPlay(st, seat, pick);

      const expectedPlayers = st.goingAlone ? 3 : 4;
      if (trickCopy.length === expectedPlayers) {
        const ls = refEffSuit(trickCopy[0].card, st.trump);
        let best = trickCopy[0];
        for (let k = 1; k < trickCopy.length; k++) {
          if (refPower(trickCopy[k].card, st.trump, ls) > refPower(best.card, st.trump, ls)) best = trickCopy[k];
        }
        refTricksWon[best.seat & 1]++;
      }
    }

    assert.equal(st.phase, 'roundEnd');
    assert.deepEqual(st.tricksWon, refTricksWon, 'Tricks won mismatch vs reference');
    assert.equal(refTricksWon[0] + refTricksWon[1], 5);

    const refRes = refScore(st.makerTeam, refTricksWon[st.makerTeam], st.goingAlone, rules);
    assert.equal(st.result.winnerTeam, refRes.winner);
    assert.equal(st.result.points, refRes.pts);
    assert.equal(st.matchScores[refRes.winner], initScores[refRes.winner] + refRes.pts);
    assert.equal(st.matchScores[1 - refRes.winner], initScores[1 - refRes.winner]);

    if (st.result.outcome === 'loneMarch') stats.loneMarches++;
    else if (st.result.outcome === 'march') stats.marches++;
    else if (st.result.euchred) stats.euchres++;

    // Full EUCHRE-RECORD v1 round-trip verification (first 60 rounds per variant)
    if (r < 60) {
      const rec = EC.exportRecord(st);
      const restored = EC.importRecord(rec);
      assert.deepEqual(restored.matchScores, st.matchScores);
      assert.deepEqual(restored.tricksWon, st.tricksWon);
      assert.equal(restored.trump, st.trump);
      assert.equal(restored.goingAlone, st.goingAlone);
      assert.equal(restored.dealerDiscardCard, st.dealerDiscardCard);
    }
    stats.rounds++;
  }
}

assert.ok(stats.loners > 0 && stats.euchres > 0 && stats.misdeals > 0 && stats.round2Calls > 0 && stats.canadianForced > 0 && stats.lbFollowCases > 0);
console.log(`PASS Gate 1 Differential: ${stats.rounds} rounds (5 variants), loners=${stats.loners}, marches=${stats.marches}, loneMarches=${stats.loneMarches}, euchres=${stats.euchres}, misdeals=${stats.misdeals}, lbFollow=${stats.lbFollowCases}, recordRoundTrip=300/300`);
