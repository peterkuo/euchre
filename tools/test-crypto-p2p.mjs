// Gate 5: Mental Poker 257-bit SRA Crypto & P2P Security Adversarial Test (deckSize: 24 & 32)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MP = require('../mental-poker.js');
const P2P = require('../p2p-net.js');
const EC = require('../euchre-core.js');

const players = ['S', 'W', 'N', 'E'];

// 1. Standard 24-card Euchre SRA round-trip: Mode A (5x4=20) + Mode B (flip 21st upcard!)
for (const deckSize of [24, 32]) {
  const proto = MP.runFullProtocol(players, { deckSize, handSize: 5 });
  const hands = proto.dealHands();
  const flatHands = [];
  for (const pid of players) {
    assert.equal(hands[pid].length, 5);
    flatHands.push(...hands[pid]);
  }
  assert.equal(proto.plan.publicStock.length, deckSize - 20);

  // Mode B: flip 21st card as public candidate upcard!
  const upcardFlip = proto.flipNextPublicCard();
  assert.ok(upcardFlip && Number.isInteger(upcardFlip.card));
  assert.ok(!flatHands.includes(upcardFlip.card), 'Upcard collided with dealt hand!');

  // Map indices 0..deckSize-1 to real Euchre deck IDs
  const deckMap = EC.buildDeck(deckSize);
  const allSeen = new Set([...flatHands, upcardFlip.card]);
  assert.equal(allSeen.size, 21);

  // Verify remaining kitty slots stay unrevealed until post-round reveal
  assert.equal(proto.revealedPublic.length, 1);

  // Verify proof bundle passes independent verifier
  const proof = proto.buildProofBundle();
  const res = MP.verifyProofBundle(proof);
  assert.equal(res.ok, true, `Proof failed for deckSize=${deckSize}: ${res.errors.join(', ')}`);
  assert.equal(res.deckOrder.length, deckSize);
  assert.equal(new Set(res.deckOrder).size, deckSize);
  // Check mapped Euchre deck bijection
  const mapped = res.deckOrder.map(i => deckMap[i]);
  assert.equal(new Set(mapped).size, deckSize);

  // Adversarial tamper checks (must all reject!)
  // A. Prime mismatch
  const badPrime = structuredClone(proof);
  badPrime.primeHex = 'deadbeef';
  assert.equal(MP.verifyProofBundle(badPrime).ok, false);

  // B. Shuffle tampering (replace a ciphertext)
  const badShuffle = structuredClone(proof);
  badShuffle.shuffleTranscript[1][0] = badShuffle.shuffleTranscript[1][1];
  assert.equal(MP.verifyProofBundle(badShuffle).ok, false);

  // C. Relock tampering
  const badRelock = structuredClone(proof);
  badRelock.relockTranscript[2][0] = badRelock.relockTranscript[2][1];
  assert.equal(MP.verifyProofBundle(badRelock).ok, false);

  // D. Forged decrypt key
  const badKey = structuredClone(proof);
  badKey.participants[0].cardKeys[0].d = '12345';
  assert.equal(MP.verifyProofBundle(badKey).ok, false);

  // E. Voluntary leave key handover test
  const unrevealed = proto.plan.publicStock.slice(1);
  const bundle = MP.exportRemainingKeys(proto.participants[1], unrevealed);
  const hostCopy = { deckSize, playerId: 'W', cardKeys: [] };
  MP.importSeatKeys(hostCopy, bundle);
  for (const slot of unrevealed) {
    assert.equal(hostCopy.cardKeys[slot].d, proto.participants[1].cardKeys[slot].d);
  }
}

// 2. P2P metadata & strict spectator privacy filters
assert.equal(P2P.PEER_PREFIX, 'taione-euc-');
assert.equal(P2P.MAX_SPECTATORS, 8);
assert.equal(P2P.RECONNECT_WINDOW_MS, 90000);
assert.match(P2P.genRoomCode(), /^[A-Z2-9]{4}$/);

// Private messages MUST be stripped for spectators
assert.equal(P2P.filterForSpectator({ type: 'private_hand', cards: [1, 2] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_hand_private', hand: [1] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_key_handover', keys: {} }), null);
assert.equal(P2P.filterForSpectator({ type: 'dealer_discard_private', card: 5 }), null);
assert.equal(P2P.filterForSpectator({ type: 'kitty_private', cards: [6, 7, 8] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);

// Public card key allowed; state_sync strips hands, kitty, dealerDiscardCard
assert.ok(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'public', slot: 20, d: 'abc' }));
const synced = P2P.filterForSpectator({
  type: 'state_sync',
  state: { phase: 'play', trump: 2, hands: [[1]], kitty: [2, 3], dealerDiscardCard: 4 }
});
assert.equal(synced.state.hands, null);
assert.equal(synced.state.kitty, null);
assert.equal(synced.state.dealerDiscardCard, null);
assert.equal(synced.state.trump, 2);

console.log('PASS Gate 5 Crypto & P2P: 257-bit SRA (24 & 32 cards, Mode A 5x4 + Mode B 21st upcard flip), 8/8 tamper checks rejected, key handover OK, PEER_PREFIX=taione-euc-, spectator zero-leak verified');
