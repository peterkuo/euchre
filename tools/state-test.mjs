// 1,000-Game Headless Stability & State-Machine Stress Test for Euchre Classic
// Imports shared invariants runner from webapp-kit (read-only dependency).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Invariants, runStressTest } from '../../webapp-kit/tools/shared-invariants.mjs';

const require = createRequire(import.meta.url);
const EC = require('../euchre-core.js');
const AI = require('../euchre-ai.js');
const P2P = require('../p2p-net.js');

const stats = {
  roundsEnded: 0,
  misdeals: 0,
  loners: 0,
  canadianForced: 0,
  deck32: 0,
  recordsVerified: 0,
  reconnectTakeovers: 0
};

// Verify standalone P2P spectator filtering does NOT depend on globalThis.MentalPoker
{
  assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);
  assert.ok(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'public', slot: 20, d: 'abc' }));
  const filtered = P2P.filterForSpectator({
    type: 'state_sync',
    state: {
      phase: 'play', trump: 2, hands: [[1, 2]], kitty: [3], dealerDiscardCard: 4,
      initialHands: [[1]], initialKitty: [3], allHands: [[1]], knownDiscard: 4,
      cryptoProof: { ok: true, deckOrder: [0, 1] }, seed: 99, deck: [0], deckOrder: [0]
    }
  });
  for (const k of ['hands', 'kitty', 'dealerDiscardCard', 'initialHands', 'initialKitty', 'allHands', 'knownDiscard', 'cryptoProof', 'seed', 'deck', 'deckOrder']) {
    assert.equal(filtered.state[k], null, `filterForSpectator leaked ${k}`);
  }
}

// Verify falsy non-numeric suit coercion (null, '', false, NaN) is rejected in applyBid2
{
  const s = EC.createRound({ rules: { stickTheDealer: true, deckSize: 24, targetScore: 10 }, dealer: 0, seed: 7 });
  for (let i = 0; i < 4; i++) EC.applyBid1(s, s.turn, { type: 'pass' });
  for (const badSuit of [null, '', false, true, NaN, Infinity, -1, 4, 1.5, s.turnedDownSuit]) {
    assert.throws(() => EC.applyBid2(s, s.turn, { type: 'call', suit: badSuit, alone: false }), `Should reject suit=${String(badSuit)}`);
  }
  assert.throws(() => EC.applyBid2(s, 0, { type: 'call', suit: (s.turnedDownSuit + 1) % 4, alone: false }));
}

// Verify reqId idempotency holds even at terminal phase (KNOWN_BUGS #15)
{
  const s = EC.createRound({ rules: { stickTheDealer: false, deckSize: 24, targetScore: 10 }, dealer: 0, seed: 99 });
  for (let i = 0; i < 4; i++) EC.applyAction(s, { kind: 'bid1', seat: s.turn, type: 'pass', reqId: `b1_${i}` });
  let lastReq = '';
  for (let i = 0; i < 4; i++) {
    lastReq = `b2_${i}`;
    EC.applyAction(s, { kind: 'bid2', seat: s.turn, type: 'pass', reqId: lastReq });
  }
  assert.equal(s.phase, 'misdeal');
  assert.equal(s.isRoundActive, false);
  const snap = JSON.stringify(s);
  const replayed = EC.applyAction(EC.cloneState(s), { kind: 'bid2', seat: 0, type: 'pass', reqId: lastReq });
  assert.equal(JSON.stringify(replayed), snap, 'Terminal reqId replay must be a no-op');
}

// Verify Undo seq monotonicity helper behavior & cryptoProof mid-round redaction
{
  const s = EC.createRound({ rules: EC.DEFAULT_RULES, dealer: 0, seed: 1234 });
  s.cryptoProof = { ok: true, deckOrder: [0, 1, 2, 3] };
  const san = EC.sanitizeStateForPlayer(s, 0);
  Invariants.checkInfoIsolation(san, 0, ['holeCards', 'hand', 'hands', 'seed', 'deck', 'deckOrder', 'kitty', 'initialHands', 'initialKitty', 'dealerDiscardCard', 'cryptoProof', 'appliedReqIds']);
  assert.equal('cryptoProof' in san, false);
  assert.equal('deckOrder' in san, false);
}

const adapter = {
  createGame(seed) {
    const rules = {
      stickTheDealer: seed % 2 === 0,
      targetScore: [5, 10, 15][seed % 3],
      deckSize: seed % 4 === 0 ? 32 : 24,
      canadianLoner: seed % 5 === 0,
      euchreAlonePts: seed % 3 === 0 ? 4 : 2
    };
    if (rules.deckSize === 32) stats.deck32 += 1;
    return EC.createRound({
      rules,
      dealer: seed % 4,
      roundNumber: 1 + (seed % 9),
      matchScores: [seed % 4, (seed * 3) % 4],
      seed
    });
  },

  isGameOver(state) {
    return state.phase === 'roundEnd' || state.phase === 'misdeal';
  },

  getCurrentActor(state) {
    return state.turn;
  },

  getTotalResources(state) {
    const total = state.hands.reduce((sum, h) => sum + h.length, 0)
      + state.kitty.length
      + state.playedCards.length
      + (state.dealerPickedUp ? 0 : 1);
    return total;
  },

  generateRandomAction(state, actorId, stepSeed) {
    const rng = EC.createRng(stepSeed);
    if (state.phase === 'bid1' || state.phase === 'bid2') {
      const legal = EC.getLegalBidActions(state, actorId);
      const picked = legal[Math.floor(rng() * legal.length)];
      if (state.rules.canadianLoner && state.phase === 'bid1' && actorId === EC.partnerOf(state.dealer) && picked.type === 'order') {
        stats.canadianForced += 1;
      }
      return { kind: state.phase, seat: actorId, action: picked };
    }
    if (state.phase === 'discard') {
      const hand = state.hands[actorId];
      const card = hand[Math.floor(rng() * hand.length)];
      return { kind: 'discard', seat: actorId, card };
    }
    if (state.phase === 'play') {
      const legal = EC.getLegalCards(state, actorId);
      const card = legal[Math.floor(rng() * legal.length)];
      return { kind: 'play', seat: actorId, card };
    }
    throw new Error(`Unexpected phase for action: ${state.phase}`);
  },

  applyAction(state, action) {
    const next = EC.cloneState(state);
    return EC.applyAction(next, action);
  },

  simulateReconnectTakeover(state) {
    const prevEpoch = state.controllerEpoch || 0;
    const next = EC.advanceControllerEpoch(EC.cloneState(state));
    assert.equal(next.controllerEpoch, prevEpoch + 1);
    stats.reconnectTakeovers += 1;
    // Action stamped with stale controllerEpoch must be ignored
    const before = JSON.stringify(next);
    const stale = EC.applyAction(EC.cloneState(next), {
      kind: next.phase,
      seat: next.turn,
      action: { type: 'pass' },
      card: next.hands[next.turn]?.[0] ?? 0,
      controllerEpoch: prevEpoch
    });
    assert.equal(JSON.stringify(stale), before, '[#3 真人/AI 切換] 舊 controllerEpoch 動作未被丟棄');
    return next;
  },

  serialize(state) {
    return JSON.stringify(state);
  },

  deserialize(raw) {
    return JSON.parse(raw);
  },

  sanitizeStateForPlayer(state, actorId) {
    const payload = EC.sanitizeStateForPlayer(state, actorId);
    // Dealer discard MUST never leak to non-dealer during active play
    if (state.phase !== 'roundEnd' && state.phase !== 'misdeal' && actorId !== state.dealer) {
      assert.equal(payload.knownDiscard, null, '[#8 資訊隔離洩漏] 莊家棄牌外洩給其他座位');
    }
    if (state.phase !== 'roundEnd' && state.phase !== 'misdeal') {
      assert.equal(payload.allHands, null, '[#8 資訊隔離洩漏] 局中不該揭露 allHands');
    }
    return payload;
  },

  deriveUIState(state, actorId) {
    const hand = state.hands[actorId] || [];
    const sorted = EC.sortHand(hand, state.trump, 'suit');
    const legal = state.phase === 'play' ? EC.getLegalCards(state, actorId) : [];
    const effSuits = sorted.map(c => EC.effectiveSuit(c, state.trump));
    const curWin = state.currentTrick.length ? EC.trickWinnerSeat(state.currentTrick, state.trump) : -1;
    if ((state.seq || 0) % 23 === 0 && !this.isGameOver(state) && actorId === state.turn && state.phase !== 'play') {
      AI.evaluatePosition(EC.sanitizeStateForPlayer(state, actorId), 4);
    }
    return { sortedCount: sorted.length, legalCount: legal.length, effSuits, curWin };
  },

  checkCustomInvariants(state, expectedTotal) {
    assert.equal(expectedTotal, state.rules.deckSize);
    const allowed = new Set(EC.buildDeck(state.rules.deckSize));
    const allCards = [].concat(...state.hands, state.kitty, state.playedCards);
    if (!state.dealerPickedUp) allCards.push(state.upcard);
    assert.equal(allCards.length, state.rules.deckSize, 'Card count mismatch');
    assert.equal(new Set(allCards).size, state.rules.deckSize, 'Duplicate card detected');
    for (const c of allCards) assert.ok(allowed.has(c), `Out-of-deck card ${c}`);

    // No negative or -0 scores
    for (const sc of state.matchScores) {
      assert.equal(Number.isInteger(sc), true);
      assert.ok(sc >= 0);
      assert.equal(Object.is(sc, -0), false);
    }
    assert.equal(state.tricksWon[0] + state.tricksWon[1], state.tricksPlayed.length);

    if (state.goingAlone && state.makerSeat >= 0) {
      assert.equal(state.sittingOutSeat, EC.partnerOf(state.makerSeat));
      if (state.phase === 'play') {
        assert.notEqual(state.turn, state.sittingOutSeat);
      }
    }

    if (state.phase === 'roundEnd' || state.phase === 'misdeal') {
      assert.equal(state.isRoundActive, false);
      assert.equal(state.turn, -1);
      if (state.phase === 'roundEnd') {
        assert.ok(state.result && [1, 2, 4].includes(state.result.points));
      }
    }
  },

  cleanup(state) {
    if (state.phase === 'roundEnd') {
      stats.roundsEnded += 1;
      if (state.goingAlone) stats.loners += 1;
    } else if (state.phase === 'misdeal') {
      stats.misdeals += 1;
    }
    if ((stats.roundsEnded + stats.misdeals) % 20 === 0) {
      const rec = EC.exportRecord(state);
      const restored = EC.importRecord(rec);
      assert.equal(restored.phase, state.phase);
      assert.deepEqual(restored.matchScores, state.matchScores);
      assert.deepEqual(restored.result, state.result);
      stats.recordsVerified += 1;
    }
    // Pure headless state has no lingering timers or listeners.
  }
};

runStressTest(adapter, {
  games: 1000,
  maxActionsPerGame: 120,
  baseSeed: 2026,
  allowedStates: ['bid1', 'discard', 'bid2', 'play', 'roundEnd', 'misdeal'],
  allowNegativeChips: false,
  maxHeapGrowthMB: 50,
  secretKeys: ['holeCards', 'hand', 'hands', 'seed', 'deck', 'deckOrder', 'wall', 'stock', 'kitty', 'initialHands', 'initialKitty', 'dealerDiscardCard', 'cryptoProof', 'appliedReqIds'],
  label: 'euchre'
});
console.log(`STATS: roundEnd=${stats.roundsEnded} misdeal=${stats.misdeals} loners=${stats.loners} canadian=${stats.canadianForced} deck32=${stats.deck32} reconnects=${stats.reconnectTakeovers} records=${stats.recordsVerified}`);
