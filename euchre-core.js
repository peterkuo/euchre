/*
 * Euchre Classic — Pure Rule Engine, Bowers Core, Record Codec & 10 Classic Puzzles.
 * Supports:
 *   - 24-card deck (9, 10, J, Q, K, A) default; 32-card deck (7-A) variant
 *   - Standard card IDs 0..51 (suit = id/13|0: 0=C, 1=D, 2=H, 3=S; face = id%13: 0=A, 6=7..12=K)
 *   - Right Bower (J of trump) & Left Bower (J of same-color suit, effectiveSuit === trump)
 *   - Two-round bidding, dealer pick-up & discard, Going Alone, Canadian Loner, Stick the Dealer
 *   - Strict visibleState isolation (never leaks other hands, kitty, or dealer discard)
 *   - EUCHRE-RECORD v1 full export/import with validation
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./poker-cards.js')
    : root.PokerCards;

  const SUIT_CODES = ['C', 'D', 'H', 'S'];
  const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'];
  const FACES_24 = [8, 9, 10, 11, 12, 0]; // 9, 10, J, Q, K, A
  const FACES_32 = [6, 7, 8, 9, 10, 11, 12, 0]; // 7, 8, 9, 10, J, Q, K, A
  const RANK_ORDER_VAL = [14, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]; // face -> natural value (A=14, K=13..)
  const SEAT_CODES = ['S', 'W', 'N', 'E'];

  const DEFAULT_RULES = {
    stickTheDealer: true,
    targetScore: 10,     // 5 | 10 | 15
    deckSize: 24,        // 24 (9-A) | 32 (7-A)
    canadianLoner: false,
    euchreAlonePts: 2    // 2 | 4
  };

  function normalizeRules(input) {
    const r = input || {};
    const target = Number(r.targetScore);
    const deck = Number(r.deckSize);
    const eaPts = Number(r.euchreAlonePts);
    return {
      stickTheDealer: r.stickTheDealer !== undefined ? Boolean(r.stickTheDealer) : true,
      targetScore: (target === 5 || target === 10 || target === 15) ? target : 10,
      deckSize: (deck === 24 || deck === 32) ? deck : 24,
      canadianLoner: Boolean(r.canadianLoner),
      euchreAlonePts: (eaPts === 4) ? 4 : 2
    };
  }

  function suitOf(id) { return (id / 13) | 0; }
  function faceOf(id) { return id % 13; }
  function makeCard(suit, face) { return suit * 13 + face; }
  function sameColorSuit(suit) { return suit >= 0 && suit <= 3 ? (3 - suit) : -1; }
  function teamOf(seat) { return seat & 1; } // 0 = NS (seats 0, 2), 1 = EW (seats 1, 3)
  function partnerOf(seat) { return (seat + 2) & 3; }
  function nextSeat(seat) { return (seat + 1) & 3; }

  function nextActiveSeat(seat, sittingOutSeat) {
    let s = (seat + 1) & 3;
    if (s === sittingOutSeat) s = (s + 1) & 3;
    return s;
  }

  function isRightBower(cardId, trump) {
    return trump >= 0 && suitOf(cardId) === trump && faceOf(cardId) === 10;
  }

  function isLeftBower(cardId, trump) {
    return trump >= 0 && suitOf(cardId) === sameColorSuit(trump) && faceOf(cardId) === 10;
  }

  function isBower(cardId, trump) {
    return isRightBower(cardId, trump) || isLeftBower(cardId, trump);
  }

  function effectiveSuit(cardId, trump) {
    if (trump >= 0 && isLeftBower(cardId, trump)) return trump;
    return suitOf(cardId);
  }

  function cardPower(cardId, trump, leadSuit) {
    if (trump >= 0) {
      if (isRightBower(cardId, trump)) return 200;
      if (isLeftBower(cardId, trump)) return 199;
      if (suitOf(cardId) === trump) return 100 + RANK_ORDER_VAL[faceOf(cardId)];
    }
    if (leadSuit >= 0 && effectiveSuit(cardId, trump) === leadSuit) {
      return RANK_ORDER_VAL[faceOf(cardId)];
    }
    return 0;
  }

  function sortRankKey(cardId, trump) {
    if (trump >= 0) {
      if (isRightBower(cardId, trump)) return 1000;
      if (isLeftBower(cardId, trump)) return 999;
      if (suitOf(cardId) === trump) return 900 + RANK_ORDER_VAL[faceOf(cardId)];
    }
    return RANK_ORDER_VAL[faceOf(cardId)];
  }

  function deckFaces(deckSize) {
    return deckSize === 32 ? FACES_32.slice() : FACES_24.slice();
  }

  function buildDeck(deckSize) {
    const faces = deckFaces(deckSize);
    const out = [];
    for (let s = 0; s < 4; s++) {
      for (const f of faces) out.push(makeCard(s, f));
    }
    return out;
  }

  function createRng(seed) {
    let s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffle(arr, rng) {
    const r = rng || Math.random;
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function sortHand(cards, trump, mode) {
    const copy = cards.slice();
    if (mode === 'rank') {
      copy.sort((a, b) => sortRankKey(b, trump) - sortRankKey(a, trump) || suitOf(b) - suitOf(a));
    } else {
      const suitRank = s => {
        if (trump >= 0 && s === trump) return 4;
        return [0, 1, 3, 2][s]; // alternate colors: C, D, S, H
      };
      copy.sort((a, b) => {
        const sa = effectiveSuit(a, trump);
        const sb = effectiveSuit(b, trump);
        if (sa !== sb) return suitRank(sb) - suitRank(sa);
        return sortRankKey(b, trump) - sortRankKey(a, trump);
      });
    }
    return copy;
  }

  function formatCard(id) {
    return PC ? PC.cardLabel(id) : (SUIT_SYMBOLS[suitOf(id)] + faceOf(id));
  }

  function cardCode(id) {
    return PC ? PC.cardCode(id) : (SUIT_CODES[suitOf(id)] + faceOf(id));
  }

  function parseCard(code) {
    return PC ? PC.parseCard(code) : -1;
  }

  function trickWinnerSeat(trick, trump) {
    if (!trick || !trick.length) return -1;
    const leadSuit = effectiveSuit(trick[0].card, trump);
    let best = trick[0];
    let bestPow = cardPower(best.card, trump, leadSuit);
    for (let i = 1; i < trick.length; i++) {
      const p = cardPower(trick[i].card, trump, leadSuit);
      if (p > bestPow) {
        bestPow = p;
        best = trick[i];
      }
    }
    return best.seat;
  }

  function getLegalCards(state, seat) {
    if (!state || state.phase !== 'play' || state.turn !== seat) return [];
    const hand = state.hands[seat] || [];
    if (!state.currentTrick.length) return hand.slice();
    const leadSuit = effectiveSuit(state.currentTrick[0].card, state.trump);
    const follow = hand.filter(c => effectiveSuit(c, state.trump) === leadSuit);
    return follow.length ? follow : hand.slice();
  }

  function getLegalBidActions(state, seat) {
    if (!state || state.turn !== seat) return [];
    if (state.phase === 'bid1') {
      const mustAlone = Boolean(state.rules.canadianLoner && seat === partnerOf(state.dealer));
      const actions = [{ type: 'pass' }];
      if (mustAlone) {
        actions.push({ type: 'order', alone: true, forcedAlone: true });
      } else {
        actions.push({ type: 'order', alone: false });
        actions.push({ type: 'order', alone: true });
      }
      return actions;
    }
    if (state.phase === 'bid2') {
      const isDealerForced = Boolean(state.rules.stickTheDealer && state.bidTurnCount === 3 && seat === state.dealer);
      const actions = [];
      if (!isDealerForced) actions.push({ type: 'pass' });
      for (let s = 0; s < 4; s++) {
        if (s === state.turnedDownSuit) continue;
        actions.push({ type: 'call', suit: s, alone: false });
        actions.push({ type: 'call', suit: s, alone: true });
      }
      return actions;
    }
    return [];
  }

  function scoreRound(makerTeam, makerTricks, goingAlone, rules) {
    const r = normalizeRules(rules);
    if (makerTricks >= 5) {
      return {
        winnerTeam: makerTeam,
        points: goingAlone ? 4 : 2,
        outcome: goingAlone ? 'loneMarch' : 'march',
        euchred: false
      };
    }
    if (makerTricks >= 3) {
      return {
        winnerTeam: makerTeam,
        points: 1,
        outcome: 'made',
        euchred: false
      };
    }
    return {
      winnerTeam: 1 - makerTeam,
      points: goingAlone ? r.euchreAlonePts : 2,
      outcome: goingAlone && r.euchreAlonePts === 4 ? 'euchredAlone4' : 'euchred',
      euchred: true
    };
  }

  function createRound(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const dealer = Number.isInteger(o.dealer) ? ((o.dealer % 4) + 4) % 4 : 0;
    const matchScores = Array.isArray(o.matchScores) ? [o.matchScores[0] | 0, o.matchScores[1] | 0] : [0, 0];
    const roundNumber = Number.isInteger(o.roundNumber) && o.roundNumber >= 1 ? o.roundNumber : 1;

    let hands, upcard, kitty;
    if (o.deal) {
      hands = o.deal.hands.map(h => h.slice());
      upcard = o.deal.upcard;
      kitty = o.deal.kitty.slice();
    } else {
      const deck = shuffle(buildDeck(rules.deckSize), o.rng || createRng(o.seed != null ? o.seed : ((Date.now() ^ (Math.random() * 0x7fffffff)) >>> 0)));
      hands = [
        deck.slice(0, 5),
        deck.slice(5, 10),
        deck.slice(10, 15),
        deck.slice(15, 20)
      ];
      upcard = deck[20];
      kitty = deck.slice(21);
    }

    const initialHands = hands.map(h => h.slice());
    return {
      version: 'EUCHRE-RECORD v1',
      rules,
      roundNumber,
      dealer,
      matchScores: matchScores.slice(),
      initialMatchScores: matchScores.slice(),
      hands,
      initialHands,
      upcard,
      kitty,
      initialKitty: kitty.slice(),
      turnedDownSuit: -1,
      dealerPickedUp: false,
      dealerDiscardCard: null,
      phase: 'bid1',        // bid1 | discard | bid2 | play | roundEnd | misdeal
      turn: nextSeat(dealer),
      bidTurnCount: 0,
      bids1: [],            // [{ seat, action: 'pass'|'order', alone }]
      bids2: [],            // [{ seat, action: 'pass'|'call', suit, alone }]
      trump: -1,
      makerSeat: -1,
      makerTeam: -1,
      goingAlone: false,
      sittingOutSeat: -1,
      tricksPlayed: [],     // [{ trickNo, leadSeat, cards:[{seat,card}], winner }]
      currentTrick: [],     // [{ seat, card }]
      tricksWon: [0, 0],    // [NS, EW]
      playedCards: [],      // flat list of cards played in order
      playSequence: [],     // [{ seat, card }]
      voidSuits: [[], [], [], []], // per seat, confirmed void effective suits
      result: null,
      matchWinner: -1,
      lastTrick: null,
      cryptoProof: null,
      seq: 0,
      controllerEpoch: 0,
      isRoundActive: true,
      appliedReqIds: []
    };
  }

  function cloneState(s) {
    return {
      version: s.version,
      rules: Object.assign({}, s.rules),
      roundNumber: s.roundNumber,
      dealer: s.dealer,
      matchScores: s.matchScores.slice(),
      initialMatchScores: s.initialMatchScores.slice(),
      hands: s.hands.map(h => h.slice()),
      initialHands: s.initialHands.map(h => h.slice()),
      upcard: s.upcard,
      kitty: Array.isArray(s.kitty) ? s.kitty.slice() : [],
      initialKitty: Array.isArray(s.initialKitty) ? s.initialKitty.slice() : [],
      turnedDownSuit: s.turnedDownSuit,
      dealerPickedUp: s.dealerPickedUp,
      dealerDiscardCard: s.dealerDiscardCard,
      phase: s.phase,
      turn: s.turn,
      bidTurnCount: s.bidTurnCount,
      bids1: s.bids1.map(b => Object.assign({}, b)),
      bids2: s.bids2.map(b => Object.assign({}, b)),
      trump: s.trump,
      makerSeat: s.makerSeat,
      makerTeam: s.makerTeam,
      goingAlone: s.goingAlone,
      sittingOutSeat: s.sittingOutSeat,
      tricksPlayed: s.tricksPlayed.map(t => ({
        trickNo: t.trickNo, leadSeat: t.leadSeat,
        cards: t.cards.map(c => ({ seat: c.seat, card: c.card })),
        winner: t.winner
      })),
      currentTrick: s.currentTrick.map(c => ({ seat: c.seat, card: c.card })),
      tricksWon: s.tricksWon.slice(),
      playedCards: s.playedCards.slice(),
      playSequence: s.playSequence.map(p => ({ seat: p.seat, card: p.card })),
      voidSuits: s.voidSuits.map(v => v.slice()),
      result: s.result ? Object.assign({}, s.result) : null,
      matchWinner: s.matchWinner,
      lastTrick: s.lastTrick ? {
        trickNo: s.lastTrick.trickNo, leadSeat: s.lastTrick.leadSeat,
        cards: s.lastTrick.cards.map(c => ({ seat: c.seat, card: c.card })),
        winner: s.lastTrick.winner
      } : null,
      cryptoProof: s.cryptoProof ? Object.assign({}, s.cryptoProof) : null,
      seq: Number.isInteger(s.seq) ? s.seq : 0,
      controllerEpoch: Number.isInteger(s.controllerEpoch) ? s.controllerEpoch : 0,
      isRoundActive: s.isRoundActive !== undefined ? Boolean(s.isRoundActive) : (s.phase !== 'roundEnd' && s.phase !== 'misdeal'),
      appliedReqIds: Array.isArray(s.appliedReqIds) ? s.appliedReqIds.slice() : []
    };
  }

  function applyBid1(state, seat, action) {
    if (!Number.isInteger(seat) || state.phase !== 'bid1' || state.turn !== seat) {
      throw new Error('Invalid bid1 turn');
    }
    const act = action || { type: 'pass' };
    if (act.type === 'pass') {
      state.bids1.push({ seat, action: 'pass', alone: false });
      state.bidTurnCount += 1;
      if (state.bidTurnCount >= 4) {
        state.turnedDownSuit = suitOf(state.upcard);
        state.phase = 'bid2';
        state.bidTurnCount = 0;
        state.turn = nextSeat(state.dealer);
      } else {
        state.turn = nextSeat(seat);
      }
      state.seq = (state.seq || 0) + 1;
      return state;
    }
    if (act.type === 'order') {
      let alone = Boolean(act.alone);
      if (state.rules.canadianLoner && seat === partnerOf(state.dealer)) {
        alone = true;
      }
      state.bids1.push({ seat, action: 'order', alone });
      state.trump = suitOf(state.upcard);
      state.makerSeat = seat;
      state.makerTeam = teamOf(seat);
      state.goingAlone = alone;
      state.sittingOutSeat = alone ? partnerOf(seat) : -1;
      state.dealerPickedUp = true;
      state.hands[state.dealer].push(state.upcard);
      state.phase = 'discard';
      state.turn = state.dealer;
      state.seq = (state.seq || 0) + 1;
      return state;
    }
    throw new Error('Unknown bid1 action: ' + act.type);
  }

  function applyDiscard(state, seat, cardId) {
    if (!Number.isInteger(seat) || state.phase !== 'discard' || seat !== state.dealer || state.turn !== state.dealer) {
      throw new Error('Invalid discard turn');
    }
    if (typeof cardId !== 'number' || !Number.isInteger(cardId)) {
      throw new Error('Invalid discard card id');
    }
    const hand = state.hands[state.dealer];
    const idx = hand.indexOf(cardId);
    if (idx === -1) throw new Error('Discard card not in dealer hand');
    hand.splice(idx, 1);
    state.dealerDiscardCard = cardId;
    state.kitty.push(cardId);
    state.phase = 'play';
    state.turn = nextActiveSeat(state.dealer, state.sittingOutSeat);
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  function applyBid2(state, seat, action) {
    if (!Number.isInteger(seat) || state.phase !== 'bid2' || state.turn !== seat) {
      throw new Error('Invalid bid2 turn');
    }
    const act = action || { type: 'pass' };
    if (act.type === 'pass') {
      if (state.rules.stickTheDealer && state.bidTurnCount === 3 && seat === state.dealer) {
        throw new Error('Stick the Dealer: dealer must call trump');
      }
      state.bids2.push({ seat, action: 'pass', suit: -1, alone: false });
      state.bidTurnCount += 1;
      if (state.bidTurnCount >= 4) {
        state.phase = 'misdeal';
        state.turn = -1;
        state.isRoundActive = false;
        state.result = { winnerTeam: -1, points: 0, outcome: 'misdeal', euchred: false, makerTricks: 0 };
      } else {
        state.turn = nextSeat(seat);
      }
      state.seq = (state.seq || 0) + 1;
      return state;
    }
    if (act.type === 'call') {
      if (typeof act.suit !== 'number' || !Number.isInteger(act.suit) || act.suit < 0 || act.suit > 3 || act.suit === state.turnedDownSuit) {
        throw new Error('Invalid trump suit in round 2');
      }
      const suit = act.suit;
      const alone = Boolean(act.alone);
      state.bids2.push({ seat, action: 'call', suit, alone });
      state.trump = suit;
      state.makerSeat = seat;
      state.makerTeam = teamOf(seat);
      state.goingAlone = alone;
      state.sittingOutSeat = alone ? partnerOf(seat) : -1;
      state.phase = 'play';
      state.turn = nextActiveSeat(state.dealer, state.sittingOutSeat);
      state.seq = (state.seq || 0) + 1;
      return state;
    }
    throw new Error('Unknown bid2 action: ' + act.type);
  }

  function applyPlay(state, seat, cardId) {
    if (!Number.isInteger(seat) || state.phase !== 'play' || state.turn !== seat) {
      throw new Error('Invalid play turn');
    }
    if (typeof cardId !== 'number' || !Number.isInteger(cardId)) {
      throw new Error('Invalid play card id');
    }
    const legal = getLegalCards(state, seat);
    if (legal.indexOf(cardId) === -1) {
      throw new Error('Illegal card play (must follow effective suit)');
    }
    const hand = state.hands[seat];
    const idx = hand.indexOf(cardId);
    hand.splice(idx, 1);

    // Void inference based on effectiveSuit!
    if (state.currentTrick.length > 0) {
      const leadSuit = effectiveSuit(state.currentTrick[0].card, state.trump);
      const playedEff = effectiveSuit(cardId, state.trump);
      if (playedEff !== leadSuit && state.voidSuits[seat].indexOf(leadSuit) === -1) {
        state.voidSuits[seat].push(leadSuit);
      }
    }

    state.currentTrick.push({ seat, card: cardId });
    state.playedCards.push(cardId);
    state.playSequence.push({ seat, card: cardId });

    const expectedPlayers = state.goingAlone ? 3 : 4;
    if (state.currentTrick.length >= expectedPlayers) {
      const winner = trickWinnerSeat(state.currentTrick, state.trump);
      const completed = {
        trickNo: state.tricksPlayed.length + 1,
        leadSeat: state.currentTrick[0].seat,
        cards: state.currentTrick.map(c => ({ seat: c.seat, card: c.card })),
        winner
      };
      state.tricksPlayed.push(completed);
      state.lastTrick = completed;
      state.tricksWon[teamOf(winner)] += 1;
      state.currentTrick = [];

      if (state.tricksPlayed.length >= 5) {
        const mt = state.tricksWon[state.makerTeam];
        const scored = scoreRound(state.makerTeam, mt, state.goingAlone, state.rules);
        state.result = Object.assign({ makerTricks: mt }, scored);
        state.matchScores[scored.winnerTeam] += scored.points;
        if (state.matchScores[0] >= state.rules.targetScore) state.matchWinner = 0;
        else if (state.matchScores[1] >= state.rules.targetScore) state.matchWinner = 1;
        state.phase = 'roundEnd';
        state.turn = -1;
        state.isRoundActive = false;
      } else {
        state.turn = winner;
      }
    } else {
      state.turn = nextActiveSeat(seat, state.sittingOutSeat);
    }
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  function advanceControllerEpoch(state) {
    if (!state || typeof state !== 'object') return state;
    state.controllerEpoch = (state.controllerEpoch || 0) + 1;
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  // Unified guarded action dispatcher: reqId idempotency, roundNumber, seq & controllerEpoch checked BEFORE terminal phase.
  function applyAction(state, envelope) {
    if (!state || !envelope || typeof envelope !== 'object') return state;
    if (!Array.isArray(state.appliedReqIds)) state.appliedReqIds = [];
    if (envelope.reqId && state.appliedReqIds.indexOf(envelope.reqId) !== -1) {
      return state;
    }
    if (envelope.roundNumber !== undefined && envelope.roundNumber !== state.roundNumber) {
      return state;
    }
    if (typeof envelope.seq === 'number' && Number.isFinite(envelope.seq) && envelope.seq < (state.seq || 0)) {
      return state;
    }
    if (typeof envelope.controllerEpoch === 'number' && Number.isFinite(envelope.controllerEpoch) && envelope.controllerEpoch < (state.controllerEpoch || 0)) {
      return state;
    }
    if (state.phase === 'roundEnd' || state.phase === 'misdeal') {
      return state;
    }
    const seat = envelope.seat !== undefined ? envelope.seat : state.turn;
    if (!Number.isInteger(seat) || seat < 0 || seat > 3 || seat !== state.turn) {
      return state;
    }
    const kind = envelope.kind || state.phase;
    if (kind === 'bid1') {
      applyBid1(state, seat, envelope.action || envelope);
    } else if (kind === 'discard') {
      applyDiscard(state, seat, envelope.card);
    } else if (kind === 'bid2') {
      applyBid2(state, seat, envelope.action || envelope);
    } else if (kind === 'play') {
      applyPlay(state, seat, envelope.card);
    } else {
      throw new Error('Unknown action kind: ' + kind);
    }
    if (envelope.reqId) {
      state.appliedReqIds.push(envelope.reqId);
      if (state.appliedReqIds.length > 64) state.appliedReqIds.shift();
    }
    return state;
  }

  // Strictly isolated visible state — AI and evaluation ONLY receive this!
  function getVisibleState(state, seat) {
    const isRoundDone = state.phase === 'roundEnd' || state.phase === 'misdeal';
    const isDealerSelf = seat === state.dealer;
    const upcardStillInDealerHand = Boolean(
      state.dealerPickedUp && state.playedCards.indexOf(state.upcard) === -1 &&
      state.dealerDiscardCard !== state.upcard &&
      !isRoundDone &&
      state.sittingOutSeat !== state.dealer
    );
    // Note: Peers don't know whether dealer discarded upcard or not!
    // Wait: if we expose `knownDealerUpcard` when dealer discarded upcard, that would leak dealerDiscardCard!
    // So for non-dealer seats, dealer is assumed to hold upcard ONLY until either upcard is played OR dealer fails to follow suit of upcard (or shows void).
    let publicKnownUpcard = -1;
    if (state.dealerPickedUp && !isDealerSelf && !isRoundDone && state.playedCards.indexOf(state.upcard) === -1 && state.sittingOutSeat !== state.dealer) {
      const uEff = effectiveSuit(state.upcard, state.trump);
      if (state.voidSuits[state.dealer].indexOf(uEff) === -1) {
        publicKnownUpcard = state.upcard;
      }
    }
    if (isDealerSelf && upcardStillInDealerHand) {
      publicKnownUpcard = state.upcard;
    }

    const handCounts = state.hands.map((h, i) => (i === state.sittingOutSeat ? 0 : h.length));
    const myHand = (seat >= 0 && seat < 4) ? state.hands[seat].slice() : [];
    const knownDiscard = (isDealerSelf || isRoundDone) ? state.dealerDiscardCard : null;

    return {
      rules: Object.assign({}, state.rules),
      roundNumber: state.roundNumber,
      viewerSeat: seat,
      dealer: state.dealer,
      matchScores: state.matchScores.slice(),
      phase: state.phase,
      turn: state.turn,
      bidTurnCount: state.bidTurnCount,
      upcard: state.upcard,
      turnedDownSuit: state.turnedDownSuit,
      dealerPickedUp: state.dealerPickedUp,
      knownDealerUpcard: publicKnownUpcard,
      knownDiscard,
      bids1: state.bids1.map(b => Object.assign({}, b)),
      bids2: state.bids2.map(b => Object.assign({}, b)),
      trump: state.trump,
      makerSeat: state.makerSeat,
      makerTeam: state.makerTeam,
      goingAlone: state.goingAlone,
      sittingOutSeat: state.sittingOutSeat,
      hand: myHand,
      handCounts,
      currentTrick: state.currentTrick.map(c => ({ seat: c.seat, card: c.card })),
      tricksPlayed: state.tricksPlayed.map(t => ({
        trickNo: t.trickNo, leadSeat: t.leadSeat, winner: t.winner,
        cards: t.cards.map(c => ({ seat: c.seat, card: c.card }))
      })),
      tricksWon: state.tricksWon.slice(),
      playedCards: state.playedCards.slice(),
      voidSuits: state.voidSuits.map(v => v.slice()),
      result: state.result ? Object.assign({}, state.result) : null,
      matchWinner: state.matchWinner,
      allHands: isRoundDone ? state.hands.map(h => h.slice()) : null
    };
  }

  function sanitizeStateForPlayer(state, seat) {
    const safe = getVisibleState(state, seat);
    safe.seq = Number.isInteger(state.seq) ? state.seq : 0;
    safe.controllerEpoch = Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    safe.isRoundActive = state.isRoundActive !== undefined ? Boolean(state.isRoundActive) : (state.phase !== 'roundEnd' && state.phase !== 'misdeal');
    for (const key of ['hands', 'initialHands', 'kitty', 'initialKitty', 'dealerDiscardCard', 'cryptoProof', 'seed', 'deck', 'deckOrder', 'appliedReqIds', 'playSequence', 'lastDrawnUid', 'undoStack', 'redoStack']) {
      delete safe[key];
    }
    return safe;
  }

  // Export & Import EUCHRE-RECORD v1
  function exportRecord(state) {
    const obj = {
      format: 'EUCHRE-RECORD v1',
      rules: normalizeRules(state.rules),
      roundNumber: state.roundNumber,
      dealer: state.dealer,
      initialMatchScores: state.initialMatchScores.slice(),
      upcard: cardCode(state.upcard),
      deal: state.initialHands.map(h => h.map(cardCode)),
      kitty: state.initialKitty.map(cardCode),
      bids1: state.bids1.map(b => ({ s: b.seat, a: b.action, l: b.alone ? 1 : 0 })),
      discard: state.dealerDiscardCard != null ? cardCode(state.dealerDiscardCard) : null,
      bids2: state.bids2.map(b => ({ s: b.seat, a: b.action, t: b.suit, l: b.alone ? 1 : 0 })),
      plays: state.playSequence.map(p => ({ s: p.seat, c: cardCode(p.card) }))
    };
    return 'EUCHRE-RECORD v1\n' + JSON.stringify(obj, null, 2);
  }

  function importRecord(text) {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Empty record');
    const raw = text.trim();
    const jsonText = raw.startsWith('EUCHRE-RECORD v1')
      ? raw.slice('EUCHRE-RECORD v1'.length).trim()
      : raw;
    let obj;
    try { obj = JSON.parse(jsonText); } catch { throw new Error('Invalid JSON record'); }
    if (!obj || obj.format !== 'EUCHRE-RECORD v1') throw new Error('Unsupported record format');
    const rules = normalizeRules(obj.rules);
    if (!Array.isArray(obj.deal) || obj.deal.length !== 4) throw new Error('Invalid deal array');
    const parsedHands = obj.deal.map(h => {
      if (!Array.isArray(h) || h.length !== 5) throw new Error('Each seat must start with 5 cards');
      return h.map(c => {
        const id = parseCard(c);
        if (id < 0 || id > 51) throw new Error('Invalid card code: ' + c);
        return id;
      });
    });
    const upcard = parseCard(obj.upcard);
    if (upcard < 0 || upcard > 51) throw new Error('Invalid upcard');
    const kitty = Array.isArray(obj.kitty) ? obj.kitty.map(c => {
      const id = parseCard(c);
      if (id < 0 || id > 51) throw new Error('Invalid kitty card: ' + c);
      return id;
    }) : [];

    // Validate exact deck conservation & uniqueness
    const allowedSet = new Set(buildDeck(rules.deckSize));
    const seen = new Set();
    const allCards = [].concat(...parsedHands, [upcard], kitty);
    if (allCards.length !== rules.deckSize) throw new Error('Deck size mismatch');
    for (const id of allCards) {
      if (!allowedSet.has(id)) throw new Error('Card out of rule deck: ' + cardCode(id));
      if (seen.has(id)) throw new Error('Duplicate card in record: ' + cardCode(id));
      seen.add(id);
    }

    const st = createRound({
      rules,
      dealer: obj.dealer,
      roundNumber: obj.roundNumber || 1,
      matchScores: Array.isArray(obj.initialMatchScores) ? obj.initialMatchScores : [0, 0],
      deal: { hands: parsedHands, upcard, kitty }
    });

    for (const b of (obj.bids1 || [])) {
      applyBid1(st, b.s, b.a === 'order' ? { type: 'order', alone: Boolean(b.l) } : { type: 'pass' });
    }
    if (obj.discard != null && st.phase === 'discard') {
      const did = parseCard(obj.discard);
      if (did < 0) throw new Error('Invalid discard card');
      applyDiscard(st, st.dealer, did);
    }
    for (const b of (obj.bids2 || [])) {
      applyBid2(st, b.s, b.a === 'call' ? { type: 'call', suit: b.t, alone: Boolean(b.l) } : { type: 'pass' });
    }
    for (const p of (obj.plays || [])) {
      const cid = parseCard(p.c);
      if (cid < 0) throw new Error('Invalid play card: ' + p.c);
      applyPlay(st, p.s, cid);
    }
    return st;
  }

  // Helper to build exact puzzle states cleanly from card codes
  function buildPuzzleState(spec) {
    const rules = normalizeRules(spec.rules || DEFAULT_RULES);
    const allDeck = buildDeck(rules.deckSize);
    const used = new Set();
    const take = code => {
      const id = parseCard(code);
      if (id < 0 || used.has(id)) throw new Error('Bad puzzle card: ' + code);
      used.add(id);
      return id;
    };
    const hands = spec.hands.map(h => h.map(take));
    const upcard = take(spec.upcard);
    const kitty = allDeck.filter(c => !used.has(c));
    const st = createRound({
      rules,
      dealer: spec.dealer,
      matchScores: spec.matchScores || [0, 0],
      deal: { hands, upcard, kitty: kitty.slice(0, rules.deckSize - 21) }
    });
    if (spec.history) {
      for (const h of spec.history) {
        if (h.t === 'b1') applyBid1(st, st.turn, h.a);
        else if (h.t === 'disc') applyDiscard(st, st.turn, parseCard(h.c));
        else if (h.t === 'b2') applyBid2(st, st.turn, h.a);
        else if (h.t === 'p') applyPlay(st, st.turn, parseCard(h.c));
      }
    }
    return st;
  }

  // 10 Classic Euchre Tactical Puzzles (verified unique card sets)
  const PUZZLE_SPECS = [
    {
      id: 'rb-loner',
      title: { en: '1. Right-Left Bower Loner', 'zh-TW': '1. 正副傑克單打衝 +4' },
      desc: {
        en: 'Dealer (West) turned up ♥10. You hold ♥J, ♦J, ♥A, ♥K, ♠A. Should you Order Up with Partner or Go Alone?',
        'zh-TW': '莊家（西）翻出 ♥10。你握有正傑克 ♥J、副傑克 ♦J、♥A、♥K 與旁門 ♠A。該找搭檔還是單打獨鬥？'
      },
      hint: {
        en: 'You control 4 top trumps (RB, LB, A, K) plus an outside Ace — near-certain 5 tricks for +4!',
        'zh-TW': '正副傑克＋王牌 A/K 再加旁門 ♠A，幾乎篤定全贏 5 墩拿 +4！'
      },
      expectedAction: { type: 'order', alone: true },
      dealer: 1, upcard: 'H10',
      hands: [
        ['HJ', 'DJ', 'HA', 'HK', 'SA'],
        ['H9', 'C9', 'C10', 'D9', 'S9'],
        ['HQ', 'CA', 'CK', 'DA', 'DK'],
        ['CQ', 'CJ', 'DQ', 'SQ', 'SK']
      ],
      history: [{ t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }]
        .slice(0, 2) // Wait: dealer=1 -> first turn is 2(N), then 3(E), then 0(S)!
    },
    {
      id: 'lb-follow',
      title: { en: '2. Left Bower Trap', 'zh-TW': '2. 副傑克變花色陷阱' },
      desc: {
        en: 'Spades are trump. West led ♣A. You hold ♣J (Left Bower!), ♣9, ♥A, ♦K, ♠9. Which card is legal and wins?',
        'zh-TW': '黑桃為王牌，西家領出 ♣A。你手上有 ♣J（副傑克！）、♣9、♥A、♦K、♠9。記住副傑克屬於黑桃！'
      },
      hint: {
        en: '♣J counts as a SPADE, not a club! You must follow ♣ with ♣9 — playing ♣J is illegal.',
        'zh-TW': '♣J 在黑桃為王時是「副傑克（王牌）」不是梅花，你必須出 ♣9 跟花！'
      },
      expectedCard: 'C9',
      dealer: 0, upcard: 'S9',
      hands: [
        ['CJ', 'C9', 'HA', 'DK', 'D9'],
        ['CA', 'CQ', 'S10', 'D10', 'H9'],
        ['CK', 'HK', 'HQ', 'DQ', 'SQ'],
        ['SJ', 'SA', 'SK', 'DA', 'C10']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'order', alone: false } },
        { t: 'disc', c: 'S9' },
        { t: 'p', c: 'CA' }
      ]
    },
    {
      id: 'short-suit-discard',
      title: { en: '3. Short-Suit Discard', 'zh-TW': '3. 清短門棄牌技巧' },
      desc: {
        en: 'You are Dealer (South) and picked up ♣Q. Your hand has ♣J, ♣A, ♣Q, ♠J, ♠A, ♥9. Discard one card to create a void!',
        'zh-TW': '你是莊家（南）撿起 ♣Q。現有 ♣J、♣A、♣Q、♠J、♠A、♥9。棄掉哪一張能製造缺門將吃？'
      },
      hint: {
        en: 'Discard ♥9! Going two-suited (all trumps + ♠A) lets you trump any ♥ or ♦ lead.',
        'zh-TW': '棄掉 ♥9！只留王牌與旁門 ♠A，紅心與方塊都能隨時用王牌將吃！'
      },
      expectedCard: 'H9',
      dealer: 0, upcard: 'CQ',
      hands: [
        ['CJ', 'CA', 'SJ', 'SA', 'H9'],
        ['CK', 'C10', 'D9', 'DA', 'HK'],
        ['C9', 'S9', 'S10', 'DQ', 'HQ'],
        ['SQ', 'SK', 'D10', 'DK', 'HA']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'order', alone: false } }
      ]
    },
    {
      id: 'lead-trump-maker',
      title: { en: '4. Cash Ace vs Draw Trump', 'zh-TW': '4. 叫王方先兌現旁門 A' },
      desc: {
        en: 'North (partner) ordered up ♦K. You lead first holding ♦J (Right Bower), ♦9, ♣A, ♠K, ♥9. What is the highest-EV lead?',
        'zh-TW': '搭檔北家叫莊家撿起 ♦K。你先攻，手持正傑克 ♦J、♦9、♣A、♠K、♥9。哪一張期望得分最高？'
      },
      hint: {
        en: 'Cash your outside Ace (♣A) first while keeping the Right Bower (♦J) to control opponents’ trump leads!',
        'zh-TW': '先兌現旁門 ♣A 穩吃一墩，保留正傑克 ♦J 隨時掌控局勢並壓制敵方王牌！'
      },
      expectedCard: 'CA',
      dealer: 3, upcard: 'DK',
      hands: [
        ['DJ', 'D9', 'CA', 'SK', 'H9'],
        ['D10', 'HQ', 'SQ', 'C9', 'CQ'],
        ['HJ', 'DA', 'DQ', 'SA', 'S9'],
        ['HA', 'HK', 'H10', 'S10', 'CK']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'order', alone: false } },
        { t: 'disc', c: 'CK' }
      ]
    },
    {
      id: 'stick-dealer-call',
      title: { en: '5. Stick the Dealer', 'zh-TW': '5. 強制莊家叫王（Stick the Dealer）' },
      desc: {
        en: 'All 3 players passed in round 2 after ♠9 was turned down. As Dealer (South), you MUST call ♣, ♦, or ♥.',
        'zh-TW': '♠9 已翻蓋，第二輪三人全 Pass。開啟強制叫王規則，你身為莊家（南）必須從 ♣/♦/♥ 選一花色！'
      },
      hint: {
        en: 'Clubs gives you the Left Bower (♠J) plus ♣A and ♣K — a strong 3-trump hand!',
        'zh-TW': '叫梅花 ♣ 可讓手上的 ♠J 變身副傑克，搭配 ♣A、♣K 共有三張大王牌！'
      },
      expectedAction: { type: 'call', suit: 0, alone: false },
      dealer: 0, upcard: 'S9',
      hands: [
        ['SJ', 'CA', 'CK', 'H9', 'D9'],
        ['SA', 'SK', 'DQ', 'DA', 'HQ'],
        ['SQ', 'S10', 'CQ', 'C9', 'HA'],
        ['HJ', 'DJ', 'DK', 'D10', 'C10']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } },
        { t: 'b2', a: { type: 'pass' } }, { t: 'b2', a: { type: 'pass' } }, { t: 'b2', a: { type: 'pass' } }
      ]
    },
    {
      id: 'euchre-trump-in',
      title: { en: '6. Defend & Euchre', 'zh-TW': '6. 副傑克將吃反殺敵方' },
      desc: {
        en: 'EW called Hearts trump (1 trick each so far). West leads ♣A. You are void in clubs holding ♦J (Left Bower), ♠A, ♠9, ♦9.',
        'zh-TW': '東西方叫紅心 ♥ 為王（目前各 1 墩）。西家領出 ♣A，你梅花缺門，持有副傑克 ♦J、♠A、♠9、♦9。'
      },
      hint: {
        en: 'Trump in with the Left Bower (♦J) immediately — it beats every heart except ♥J!',
        'zh-TW': '立刻用副傑克 ♦J 將吃 ♣A！它只輸正傑克 ♥J，搶下關鍵領出權邁向反殺 +2！'
      },
      expectedCard: 'DJ',
      dealer: 0, upcard: 'H9',
      hands: [
        ['DJ', 'SA', 'S9', 'D9', 'C9'],
        ['CA', 'CK', 'H10', 'HA', 'DA'],
        ['CQ', 'C10', 'DQ', 'HQ', 'SQ'],
        ['HJ', 'HK', 'SK', 'S10', 'DK']
      ],
      history: [
        { t: 'b1', a: { type: 'order', alone: false } },
        { t: 'disc', c: 'C9' },
        { t: 'p', c: 'CA' }
      ]
    },
    {
      id: 'slough-partner-winning',
      title: { en: '7. Save Your Bower', 'zh-TW': '7. 隊友已贏墩，省下王牌' },
      desc: {
        en: '♣ are trump. West led ♦Q, North (partner) played ♦A (currently winning!). You hold ♣9 (trump) and ♦9. Don’t waste trump!',
        'zh-TW': '梅花為王。西家出 ♦Q，搭檔北家已出 ♦A 暫居最大！你手上有 ♦9 與王牌 ♣9，該出哪張？'
      },
      hint: {
        en: 'Follow ♦9 cleanly and save your trump for a trick your partner cannot win.',
        'zh-TW': '跟出 ♦9 讓隊友吃下這墩，絕不浪費王牌！（此處也必須依規則跟方塊）'
      },
      expectedCard: 'D9',
      dealer: 2, upcard: 'CQ',
      hands: [
        ['D9', 'C9', 'SA', 'HA', 'HK'],
        ['DQ', 'D10', 'S10', 'H10', 'C10'],
        ['DA', 'DK', 'CA', 'CK', 'H9'],
        ['CJ', 'SJ', 'SQ', 'S9', 'HQ']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'order', alone: false } },
        { t: 'disc', c: 'H9' },
        { t: 'p', c: 'S10' }
      ].slice(0, 4) // Adjusted below
    },
    {
      id: 'reverse-next-call',
      title: { en: '8. Next Call (Round 2)', 'zh-TW': '8. 第二輪同色系（Next）叫王' },
      desc: {
        en: 'Dealer (East) turned down ♥9. You sit left of dealer (South) holding ♦J, ♦A, ♦K, ♣A, ♠9. Call the best suit!',
        'zh-TW': '莊家（東）翻蓋了 ♥9。你在莊家左手邊，持有 ♦J、♦A、♦K、♣A、♠9，第二輪該叫哪門花色？'
      },
      hint: {
        en: 'Calling ♦ (Next, same color as turned-down ♥) hits your massive ♦J-A-K trump suit — even strong enough to go alone or secure a point!',
        'zh-TW': '呼叫同色系的方塊 ♦（Next），你擁有正傑克 ♦J＋A/K＋旁門 ♣A，勝率極高！'
      },
      expectedAction: { type: 'call', suit: 1, alone: true },
      dealer: 3, upcard: 'H9',
      hands: [
        ['DJ', 'DA', 'DK', 'CA', 'S9'],
        ['HA', 'HK', 'HQ', 'C9', 'SQ'],
        ['HJ', 'D9', 'D10', 'CK', 'SA'],
        ['H10', 'CQ', 'C10', 'SK', 'S10']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }
      ]
    },
    {
      id: 'trump-ace-win',
      title: { en: '9. Force Out Left Bower', 'zh-TW': '9. 王牌對決搶墩' },
      desc: {
        en: '♦ are trump. West leads ♥J (Left Bower!). You hold ♦J (Right Bower!) and ♦9. Win the trick!',
        'zh-TW': '方塊 ♦ 為王牌。西家甩出副傑克 ♥J，你持有正傑克 ♦J 與 ♦9。壓制贏下關鍵一墩！'
      },
      hint: {
        en: 'Only the Right Bower (♦J) can beat the Left Bower (♥J)!',
        'zh-TW': '全場唯一能壓過副傑克 ♥J 的牌就是正傑克 ♦J！'
      },
      expectedCard: 'DJ',
      dealer: 0, upcard: 'DQ',
      hands: [
        ['DJ', 'D9', 'CA', 'SA', 'HA'],
        ['HJ', 'D10', 'DA', 'CK', 'SK'],
        ['DK', 'CQ', 'C9', 'SQ', 'S9'],
        ['HK', 'H10', 'H9', 'C10', 'S10']
      ],
      history: [
        { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } },
        { t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'order', alone: false } },
        { t: 'disc', c: 'HA' },
        { t: 'p', c: 'HJ' }
      ]
    },
    {
      id: 'canadian-loner-test',
      title: { en: '10. Partner Order-Up Loner', 'zh-TW': '10. Canadian Loner 幫莊家叫牌強制單打' },
      desc: {
        en: 'Canadian Loner rule is ON. Your partner (North) is Dealer with ♠K turned up. You hold ♠J, ♣J, ♠A, ♥A, ♦A. Order up!',
        'zh-TW': '啟用 Canadian Loner 變體：北家搭檔為莊家並翻出 ♠K。你手握正副傑克＋雙邊 A，叫搭檔撿牌會自動單打衝 +4！'
      },
      hint: {
        en: 'Ordering up your partner automatically triggers Going Alone under Canadian Loner.',
        'zh-TW': '此變體下叫搭檔撿牌強制單打，你擁有一手夢幻大牌必能衝下 +4！'
      },
      expectedAction: { type: 'order', alone: true },
      rules: { stickTheDealer: true, targetScore: 10, deckSize: 24, canadianLoner: true, euchreAlonePts: 2 },
      dealer: 2, upcard: 'SK',
      hands: [
        ['SJ', 'CJ', 'SA', 'HA', 'DA'],
        ['SQ', 'S10', 'S9', 'H9', 'D9'],
        ['CA', 'CK', 'CQ', 'HK', 'DK'],
        ['C9', 'C10', 'HQ', 'H10', 'DQ']
      ],
      history: [{ t: 'b1', a: { type: 'pass' } }]
    }
  ];

  // Fix puzzle 7 history so seat 0 plays on trick 1 after W(1) leads DQ and N(2) plays DA? Wait:
  // dealer = 2 (N) -> first leader is 3 (E). Let's make dealer = 0 (S) -> W(1) leads DQ, N(2) plays DA, E(3) plays D10, S(0) plays D9!
  PUZZLE_SPECS[6] = {
    id: 'slough-partner-winning',
    title: { en: '7. Partner Is Winning', 'zh-TW': '7. 隊友已吃大，別浪費王牌' },
    desc: {
      en: '♣ are trump. West led ♦Q, North (partner) won with ♦A, East dropped ♦10. You hold ♦9, ♦K, ♣9, ♠A, ♥K. Play safe!',
      'zh-TW': '梅花為王。西家出 ♦Q、搭檔北家出 ♦A 暫居最大、東家出 ♦10。跟出最小 ♦9，保留 ♦K 與王牌！'
    },
    hint: {
      en: 'Play ♦9! Your partner already holds the trick — save ♦K for a future lead.',
      'zh-TW': '出 ♦9 即可讓搭檔吃下這墩，保留大牌 ♦K 下回合再攻！'
    },
    expectedCard: 'D9',
    dealer: 0, upcard: 'CQ',
    hands: [
      ['D9', 'DK', 'C9', 'SA', 'HK'],
      ['DQ', 'S10', 'H10', 'C10', 'SQ'],
      ['DA', 'CA', 'CK', 'H9', 'S9'],
      ['D10', 'CJ', 'SJ', 'HQ', 'HA']
    ],
    history: [
      { t: 'b1', a: { type: 'order', alone: false } },
      { t: 'disc', c: 'HK' },
      { t: 'p', c: 'DQ' },
      { t: 'p', c: 'DA' },
      { t: 'p', c: 'D10' }
    ]
  };
  // Update desc for puzzle 7 consistency (HK was discarded)
  PUZZLE_SPECS[6].desc.en = '♣ are trump. West led ♦Q, North (partner) won with ♦A, East dropped ♦10. You hold ♦9, ♦K, ♣9, ♠A. Play safe!';
  PUZZLE_SPECS[6].desc['zh-TW'] = '梅花為王。西家出 ♦Q、搭檔北家出 ♦A 暫居最大、東家出 ♦10。你手握 ♦9、♦K、♣9、♠A，出哪張最聰明？';

  // Ensure puzzle 0 (rb-loner) starts at turn=0 (dealer=1 -> 2,3,0 => 2 passes)
  PUZZLE_SPECS[0].history = [{ t: 'b1', a: { type: 'pass' } }, { t: 'b1', a: { type: 'pass' } }];
  // Ensure puzzle 3 (lead-trump-maker) starts at turn=0 after dealer 3 discards
  // dealer=3 -> bid1 order starts at turn=0(S): pass, 1(W): pass, 2(N): order, 3(E): discard -> play turn = nextActiveSeat(3)=0(S)! OK!
  // Ensure puzzle 5 (euchre-trump-in) dealer=0(S) -> bid1 turn=1(W) orders up, dealer=0(S) discards C9 -> play turn=1(W) leads CA -> turn=2(N)...
  // Wait! In puzzle 5 we want seat 0 (S) to play! So set dealer = 3(E):
  PUZZLE_SPECS[5] = {
    id: 'euchre-trump-in',
    title: { en: '6. Defend & Euchre', 'zh-TW': '6. 副傑克將吃反殺敵方' },
    desc: {
      en: 'West called Hearts trump. West led ♣A, North played ♣9, East played ♣Q. You are void in clubs holding ♦J (Left Bower!), ♠A, ♠9, ♦9.',
      'zh-TW': '西家叫紅心 ♥ 為王並領出 ♣A，北家出 ♣9、東家出 ♣Q。你梅花缺門，持有副傑克 ♦J、♠A、♠9、♦9！'
    },
    hint: {
      en: 'Trump in with the Left Bower (♦J) immediately — it beats every heart except ♥J!',
      'zh-TW': '立刻用副傑克 ♦J 將吃 ♣A！它只輸正傑克 ♥J，搶下關鍵墩邁向反殺 +2！'
    },
    expectedCard: 'DJ',
    dealer: 2, upcard: 'H9',
    hands: [
      ['DJ', 'SA', 'S9', 'D9', 'DK'],
      ['CA', 'CK', 'H10', 'HA', 'DA'],
      ['C9', 'C10', 'DQ', 'HQ', 'SQ'],
      ['CQ', 'HJ', 'HK', 'SK', 'S10']
    ],
    history: [
      { t: 'b1', a: { type: 'pass' } }, // 3(E)
      { t: 'b1', a: { type: 'pass' } }, // 0(S)
      { t: 'b1', a: { type: 'order', alone: false } }, // 1(W)
      { t: 'disc', c: 'DK' } // Oops, dealer is 2(N), discard from N! Let's fix dealer=1(W)
    ]
  };
  PUZZLE_SPECS[5] = {
    id: 'euchre-trump-in',
    title: { en: '6. Defend & Euchre', 'zh-TW': '6. 副傑克將吃反殺敵方' },
    desc: {
      en: 'West (Dealer) picked up ♥9. North led ♣9, East played ♣Q, West played ♣A. You are void in clubs holding ♦J (Left Bower!), ♠A, ♠9, ♦9, ♦K.',
      'zh-TW': '西家（莊）撿起 ♥9。北家出 ♣9、東家 ♣Q、西家 ♣A 暫居最大。你梅花缺門，快用副傑克 ♦J 將吃奪墩！'
    },
    hint: {
      en: 'Trump in with the Left Bower (♦J) to steal West’s ♣A trick and march toward a +2 Euchre!',
      'zh-TW': '立刻用副傑克 ♦J 將吃西家 ♣A，搶下關鍵墩邁向反殺 +2！'
    },
    expectedCard: 'DJ',
    dealer: 1, upcard: 'H9',
    hands: [
      ['DJ', 'SA', 'S9', 'D9', 'DK'],
      ['CA', 'CK', 'H10', 'HA', 'DA'],
      ['C9', 'C10', 'DQ', 'HQ', 'SQ'],
      ['CQ', 'HJ', 'HK', 'SK', 'S10']
    ],
    history: [
      { t: 'b1', a: { type: 'pass' } }, // 2(N)
      { t: 'b1', a: { type: 'pass' } }, // 3(E)
      { t: 'b1', a: { type: 'pass' } }, // 0(S)
      { t: 'b1', a: { type: 'order', alone: false } }, // 1(W) picks up H9
      { t: 'disc', c: 'DA' }, // W discards DA
      { t: 'p', c: 'C9' },    // N leads C9
      { t: 'p', c: 'CQ' },    // E plays CQ
      { t: 'p', c: 'CA' }     // Wait: play turn order is 2(N), 3(E), 0(S), 1(W)! So make dealer=0(S)? No, play starts at dealer+1!
    ]
  };
  // To make S(0) play 4th: play starts at W(1) => dealer = 0(S)! Wait: we want W(1) as maker, W leads CA, N plays C9, E plays CQ, S plays DJ!
  // For W(1) to lead trick 1: dealer = 0(S), OR trick 1 already happened. Simply dealer = 3(E), N(2) is partner? No, dealer=0(S) -> W(1) leads!
  // Even cleaner: W(1) is dealer+1 (leader), E(3) is maker!
  PUZZLE_SPECS[5] = {
    id: 'euchre-trump-in',
    title: { en: '6. Ruff Low, Save Bower', 'zh-TW': '6. 小王牌將吃，保留副傑克' },
    desc: {
      en: 'EW ordered up ♥9 (you discarded ♦K). West led ♣A, North played ♣9, East played ♣Q. You are void in clubs holding ♦J (Left Bower!), ♥9, ♠A, ♠9, ♦9.',
      'zh-TW': '東西方叫莊家撿起 ♥9（你已棄 ♦K）。西家領出 ♣A、北家 ♣9、東家 ♣Q。你梅花缺門，同時有副傑克 ♦J 與 ♥9，該出哪張？'
    },
    hint: {
      en: 'Ruff cheaply with ♥9 to steal the ♣A trick while keeping your powerful Left Bower (♦J) for later!',
      'zh-TW': '用最小王牌 ♥9 將吃即可搶下 ♣A 這墩，省下超強副傑克 ♦J 留待後面抓大牌！'
    },
    expectedCard: 'H9',
    dealer: 0, upcard: 'H9',
    hands: [
      ['DJ', 'SA', 'S9', 'D9', 'DK'],
      ['CA', 'CK', 'H10', 'HA', 'DA'],
      ['C9', 'C10', 'DQ', 'HQ', 'SQ'],
      ['CQ', 'HJ', 'HK', 'SK', 'S10']
    ],
    history: [
      { t: 'b1', a: { type: 'pass' } }, // 1(W)
      { t: 'b1', a: { type: 'pass' } }, // 2(N)
      { t: 'b1', a: { type: 'order', alone: false } }, // 3(E) orders up S(0)
      { t: 'disc', c: 'DK' }, // Wait, dealer is S(0), discard from S(0)! Let's keep DJ, SA, S9, D9 + discard DK -> fine!
      { t: 'p', c: 'CA' },    // 1(W)
      { t: 'p', c: 'C9' },    // 2(N)
      { t: 'p', c: 'CQ' }     // 3(E) -> now turn = 0(S)!
    ]
  };
  PUZZLE_SPECS[5].desc.en = 'EW ordered up ♥9 (you discarded ♦K). West led ♣A, North played ♣9, East played ♣Q. You are void in clubs holding ♦J (Left Bower!), ♥9, ♠A, ♠9, ♦9.';
  PUZZLE_SPECS[5].desc['zh-TW'] = '東西方叫莊家撿起 ♥9（你已棄 ♦K）。西家領出 ♣A、北家 ♣9、東家 ♣Q。你梅花缺門，同時有副傑克 ♦J 與 ♥9，該出哪張？';

  // Ensure puzzle 9 (trump-ace-win) turn = 0(S): dealer=0(S) -> play starts at W(1) leads HJ, N(2) plays DK, E(3) plays H10, S(0) plays DJ!
  PUZZLE_SPECS[8] = {
    id: 'trump-ace-win',
    title: { en: '9. Beat the Left Bower', 'zh-TW': '9. 正傑克鎮壓副傑克' },
    desc: {
      en: '♦ are trump. West led ♥J (Left Bower!), North played ♦K, East played ♦10. You hold ♦J (Right Bower!) and ♦9. Win the trick!',
      'zh-TW': '方塊 ♦ 為王牌。西家甩出副傑克 ♥J，北家出 ♦K、東家出 ♦10。你握有正傑克 ♦J 與 ♦9，壓制贏下關鍵一墩！'
    },
    hint: {
      en: 'Only the Right Bower (♦J) can beat the Left Bower (♥J)!',
      'zh-TW': '全場唯一能壓過副傑克 ♥J 的牌就是正傑克 ♦J！'
    },
    expectedCard: 'DJ',
    dealer: 0, upcard: 'DQ',
    hands: [
      ['DJ', 'D9', 'CA', 'SA', 'HA'],
      ['HJ', 'DA', 'CK', 'SK', 'H9'],
      ['DK', 'CQ', 'C9', 'SQ', 'S9'],
      ['D10', 'HK', 'H10', 'C10', 'S10']
    ],
    history: [
      { t: 'b1', a: { type: 'pass' } }, // 1(W)
      { t: 'b1', a: { type: 'pass' } }, // 2(N)
      { t: 'b1', a: { type: 'pass' } }, // 3(E)
      { t: 'b1', a: { type: 'order', alone: false } }, // 0(S)
      { t: 'disc', c: 'HA' }, // 0(S) discards HA
      { t: 'p', c: 'HJ' },    // 1(W)
      { t: 'p', c: 'DK' },    // 2(N)
      { t: 'p', c: 'D10' }    // 3(E) -> turn = 0(S)!
    ]
  };
  // Ensure puzzle 1 (lb-follow): dealer=0 -> W(1) leads CA, N(2) plays CK, E(3) plays C10, S(0) must play C9 (not CJ!).
  PUZZLE_SPECS[1].history = [
    { t: 'b1', a: { type: 'pass' } }, // 1(W)
    { t: 'b1', a: { type: 'pass' } }, // 2(N)
    { t: 'b1', a: { type: 'pass' } }, // 3(E)
    { t: 'b1', a: { type: 'order', alone: false } }, // 0(S)
    { t: 'disc', c: 'D9' },
    { t: 'p', c: 'CA' }, // 1(W)
    { t: 'p', c: 'CK' }, // 2(N)
    { t: 'p', c: 'C10' } // 3(E) -> turn = 0(S)!
  ];
  PUZZLE_SPECS[1].desc.en = 'Spades are trump (you discarded ♦9). West led ♣A, North played ♣K, East played ♣10. You hold ♣J (Left Bower!), ♣9, ♥A, ♦K. Which card is legal?';
  PUZZLE_SPECS[1].desc['zh-TW'] = '黑桃為王牌（你已棄 ♦9）。西家領出 ♣A、北家 ♣K、東家 ♣10。你手上有 ♣J（副傑克！）、♣9、♥A、♦K。哪張牌才是合法跟花？';

  // Ensure puzzle 2 (short-suit-discard) turn = 0(S): dealer=0 -> W(1) pass, N(2) order -> turn=0(S) discard!
  PUZZLE_SPECS[2].history = [
    { t: 'b1', a: { type: 'pass' } }, // 1(W)
    { t: 'b1', a: { type: 'order', alone: false } } // 2(N) -> dealer=0(S) discard!
  ];
  // Ensure puzzle 3 (lead-trump-maker) turn = 0(S): dealer=3(E) -> 0(S) pass, 1(W) pass, 2(N) order, 3(E) discard -> play turn = 0(S)! (already OK!)
  // Ensure puzzle 4 (stick-dealer-call) turn = 0(S): dealer=0 -> b1: 1,2,3,0 pass; b2: 1,2,3 pass -> turn=0(S)! (already OK!)
  // Ensure puzzle 6 (slough-partner-winning) turn = 0(S): dealer=0 -> b1: 1(W) order, 0(S) discard HK, p: 1(W) DQ, 2(N) DA, 3(E) D10 -> turn=0(S)! (already OK!)
  // Ensure puzzle 7 (reverse-next-call) turn = 0(S): dealer=3(E) -> b1: 0,1,2,3 pass -> b2 turn = 0(S)! (already OK!)
  // Ensure puzzle 9 (canadian-loner-test) turn = 0(S): dealer=2(N) -> b1: 3(E) pass -> turn = 0(S)! (already OK!)

  const PUZZLES = PUZZLE_SPECS.map(spec => ({
    id: spec.id,
    title: spec.title,
    desc: spec.desc,
    hint: spec.hint,
    expectedCard: spec.expectedCard || null,
    expectedAction: spec.expectedAction || null,
    createState: () => buildPuzzleState(spec)
  }));

  const api = {
    SUIT_CODES,
    SUIT_SYMBOLS,
    SEAT_CODES,
    FACES_24,
    FACES_32,
    RANK_ORDER_VAL,
    DEFAULT_RULES,
    normalizeRules,
    suitOf,
    faceOf,
    makeCard,
    sameColorSuit,
    teamOf,
    partnerOf,
    nextSeat,
    nextActiveSeat,
    isRightBower,
    isLeftBower,
    isBower,
    effectiveSuit,
    cardPower,
    sortRankKey,
    deckFaces,
    buildDeck,
    createRng,
    shuffle,
    sortHand,
    formatCard,
    cardCode,
    parseCard,
    trickWinnerSeat,
    getLegalCards,
    getLegalBidActions,
    scoreRound,
    createRound,
    cloneState,
    applyBid1,
    applyDiscard,
    applyBid2,
    applyPlay,
    advanceControllerEpoch,
    applyAction,
    getVisibleState,
    sanitizeStateForPlayer,
    exportRecord,
    importRecord,
    PUZZLES
  };

  root.EuchreCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
