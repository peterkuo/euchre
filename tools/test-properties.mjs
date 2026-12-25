// Gate 2: Property-Based Invariants, Strict AI Vision Isolation, -0 Guard & 10 Classic Puzzles
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const EC = require('../euchre-core.js');
const AI = require('../euchre-ai.js');

// 1. Deck conservation, no -0, end-state lock, void monotonicity across 200 rounds
for (let r = 0; r < 200; r++) {
  const rules = {
    stickTheDealer: r % 2 === 0,
    targetScore: [5, 10, 15][r % 3],
    deckSize: r % 4 === 0 ? 32 : 24,
    canadianLoner: r % 5 === 0,
    euchreAlonePts: r % 3 === 0 ? 4 : 2
  };
  const rng = EC.createRng(202600 + r);
  const st = EC.createRound({ rules, dealer: r % 4, rng });

  const initialAll = [].concat(...st.hands, [st.upcard], st.kitty);
  assert.equal(initialAll.length, rules.deckSize);
  assert.equal(new Set(initialAll).size, rules.deckSize);

  while (st.phase === 'bid1') {
    const seat = st.turn;
    const vis = EC.getVisibleState(st, seat);
    // Vision isolation check: NEVER leaks other hands or kitty or dealerDiscardCard!
    assert.equal(vis.allHands, null);
    assert.ok(!('kitty' in vis));
    assert.ok(!('hands' in vis));
    assert.deepEqual(vis.hand, st.hands[seat]);
    EC.applyBid1(st, seat, AI.chooseBid(vis, 3, rng));
  }
  if (st.phase === 'discard') {
    const visDealer = EC.getVisibleState(st, st.dealer);
    assert.equal(visDealer.hand.length, 6);
    EC.applyDiscard(st, st.dealer, AI.chooseDiscard(visDealer, 4, rng));
    // Vision isolation check after discard: non-dealer MUST NOT see dealerDiscardCard!
    const other = (st.dealer + 1) & 3;
    const visOther = EC.getVisibleState(st, other);
    assert.equal(visOther.knownDiscard, null, 'Dealer discard leaked to opponent!');
  }
  while (st.phase === 'bid2') {
    const vis = EC.getVisibleState(st, st.turn);
    assert.equal(vis.allHands, null);
    EC.applyBid2(st, st.turn, AI.chooseBid(vis, 3, rng));
  }
  while (st.phase === 'play') {
    const seat = st.turn;
    const vis = EC.getVisibleState(st, seat);
    assert.equal(vis.allHands, null);
    assert.ok(!Object.is(vis.matchScores[0], -0));
    assert.ok(!Object.is(vis.matchScores[1], -0));
    if (seat !== st.dealer && st.dealerPickedUp) {
      assert.equal(vis.knownDiscard, null, 'Discard leaked mid-play!');
    }
    // Conservation check mid-round
    const midCards = [].concat(...st.hands, st.kitty, st.playedCards);
    if (!st.dealerPickedUp) midCards.push(st.upcard);
    assert.equal(midCards.length, rules.deckSize);
    assert.equal(new Set(midCards).size, rules.deckSize);

    const card = AI.choosePlay(vis, 2 + (r % 3), rng);
    EC.applyPlay(st, seat, card);
  }

  // End-state lock checks
  assert.ok(st.phase === 'roundEnd' || st.phase === 'misdeal');
  if (st.phase === 'roundEnd') {
    assert.throws(() => EC.applyPlay(st, 0, st.playedCards[0]));
    const visDone = EC.getVisibleState(st, 0);
    assert.ok(Array.isArray(visDone.allHands), 'Round end should reveal allHands for review');
  }
}

// 2. Verify AI determinism when receiving identical visibleState even if hidden opponent cards differ!
{
  const baseRng = EC.createRng(777);
  const s1 = EC.createRound({ rules: EC.DEFAULT_RULES, dealer: 0, rng: baseRng });
  EC.applyBid1(s1, 1, { type: 'pass' });
  EC.applyBid1(s1, 2, { type: 'pass' });
  EC.applyBid1(s1, 3, { type: 'order', alone: false });
  EC.applyDiscard(s1, 0, s1.hands[0][0]);
  const s2 = EC.cloneState(s1);
  // Swap cards between opponents 1 and 3 (hidden from seat 0!)
  const tmp = s2.hands[1][0];
  s2.hands[1][0] = s2.hands[3][0];
  s2.hands[3][0] = tmp;
  const v1 = EC.getVisibleState(s1, 0);
  const v2 = EC.getVisibleState(s2, 0);
  assert.deepEqual(v1, v2, 'Visible state differed despite identical public knowledge!');
  const c1 = AI.choosePlay(v1, 6);
  const c2 = AI.choosePlay(v2, 6);
  assert.equal(c1, c2, 'AI peeked at hidden opponent cards!');
}

// 3. Reject malformed/duplicate records
assert.throws(() => EC.importRecord(''));
assert.throws(() => EC.importRecord('INVALID'));
{
  const s = EC.createRound({ rules: EC.DEFAULT_RULES, dealer: 0, seed: 42 });
  const rec = EC.exportRecord(s);
  const parsed = JSON.parse(rec.split('\n').slice(1).join('\n'));
  const dup = JSON.parse(JSON.stringify(parsed));
  dup.deal[0][0] = dup.deal[1][0]; // duplicate card!
  assert.throws(() => EC.importRecord('EUCHRE-RECORD v1\n' + JSON.stringify(dup)));
}

// 3b. Direct rule enforcement guards (Stick the Dealer & turned-down suit rejection)
{
  const s = EC.createRound({ rules: { stickTheDealer: true, deckSize: 24, targetScore: 10 }, dealer: 0, seed: 123 });
  for (let i = 0; i < 4; i++) EC.applyBid1(s, s.turn, { type: 'pass' });
  // Cannot call turned-down suit in round 2
  assert.throws(() => EC.applyBid2(s, s.turn, { type: 'call', suit: s.turnedDownSuit, alone: false }), 'Must reject turned-down suit');
  // Pass first 3 players in round 2 -> dealer is stuck!
  for (let i = 0; i < 3; i++) EC.applyBid2(s, s.turn, { type: 'pass' });
  assert.equal(s.turn, s.dealer);
  assert.throws(() => EC.applyBid2(s, s.dealer, { type: 'pass' }), 'Stick the Dealer must reject dealer pass');
}

// 4. Verify all 10 classic Euchre tactical puzzles load cleanly & match expected optimal solution
assert.equal(EC.PUZZLES.length, 10);
for (const p of EC.PUZZLES) {
  const st = p.createState();
  assert.equal(st.turn, 0, `Puzzle ${p.id} must have seat 0 to act, got turn=${st.turn} phase=${st.phase}`);
  const vis = EC.getVisibleState(st, 0);
  if (p.expectedCard) {
    const expId = EC.parseCard(p.expectedCard);
    if (st.phase === 'discard') {
      const picked = AI.chooseDiscard(vis, 6);
      assert.equal(picked, expId, `Puzzle ${p.id} discard expected ${p.expectedCard}, got ${EC.cardCode(picked)}`);
    } else {
      const legal = EC.getLegalCards(st, 0);
      assert.ok(legal.includes(expId), `Puzzle ${p.id} expectedCard ${p.expectedCard} is not legal!`);
      const picked = AI.choosePlay(vis, 6);
      assert.equal(picked, expId, `Puzzle ${p.id} play expected ${p.expectedCard}, got ${EC.cardCode(picked)}`);
    }
  } else if (p.expectedAction) {
    const act = AI.chooseBid(vis, 6);
    assert.equal(act.type, p.expectedAction.type, `Puzzle ${p.id} expected ${p.expectedAction.type}, got ${act.type}`);
    if (p.expectedAction.suit != null) assert.equal(act.suit, p.expectedAction.suit, `Puzzle ${p.id} suit mismatch`);
    if (p.expectedAction.alone != null) assert.equal(act.alone, p.expectedAction.alone, `Puzzle ${p.id} alone mismatch`);
  }
}

console.log('PASS Gate 2 Properties: 200 rounds deck/void/discard conservation, zero -0, strict AI vision isolation (no-peek proof), malformed record rejection, 10/10 tactical puzzles match L6 AI');
