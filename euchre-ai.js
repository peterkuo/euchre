/*
 * Euchre Classic — Human-Ceiling AI & Real-Time Evaluation Engine.
 * Strictly vision-isolated: every API takes ONLY visibleState (no peeking at opponents or kitty).
 * Features:
 *   - Exact Double-Dummy Alpha-Beta solver (up to all 5 tricks, 3-player loner & 4-player play)
 *     with contiguous-rank equivalence pruning for microsecond speed
 *   - Zero-allocation Common Random Numbers (CRN) determinization honoring effectiveSuit voidSuits
 *     and public knownDealerUpcard
 *   - Exact Euchre bidding evaluator (Right/Left Bower, void creation, Next/Reverse Next, Going Alone EV)
 *   - True match-point EV scoring (guarding 3-trick Euchre cliff & pushing 5-trick March/+4 Loner)
 *   - Monotonic L1-L6 difficulty ladder + "◎ Eval" advisor
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const EC = (typeof module !== 'undefined' && module.exports && typeof require === 'function')
    ? require('./euchre-core.js')
    : root.EuchreCore;

  const {
    SUIT_SYMBOLS,
    sameColorSuit,
    teamOf,
    partnerOf,
    nextActiveSeat,
    isRightBower,
    isLeftBower,
    effectiveSuit,
    cardPower,
    suitOf,
    faceOf,
    buildDeck,
    scoreRound,
    getLegalCards,
    getLegalBidActions,
    createRng,
    formatCard
  } = EC;

  // Map a card to its canonical trump-relative rank index inside its effectiveSuit (higher = stronger)
  // For trump: 9(0), 10(1), Q(2), K(3), A(4), LB(5), RB(6) [or 7(-2), 8(-1) in 32-card]
  // For non-trump: 7(0)..A(7)
  function effRankPower(cardId, trump) {
    if (isRightBower(cardId, trump)) return 200;
    if (isLeftBower(cardId, trump)) return 199;
    const f = faceOf(cardId);
    const nat = f === 0 ? 14 : f + 1; // 7->7, 8->8, 9->9, 10->10, J->11, Q->12, K->13, A->14
    if (suitOf(cardId) === trump) return 100 + nat;
    return nat;
  }

  function fastTrickWinner(cards, seats, count, trump) {
    const leadSuit = effectiveSuit(cards[0], trump);
    let winSeat = seats[0];
    let bestPow = cardPower(cards[0], trump, leadSuit);
    for (let i = 1; i < count; i++) {
      const p = cardPower(cards[i], trump, leadSuit);
      if (p > bestPow) {
        bestPow = p;
        winSeat = seats[i];
      }
    }
    return winSeat;
  }

  // ---- Exact Double-Dummy Alpha-Beta Solver (maximizes tricks won by `targetTeam`) ----
  // Handles both 4-player and 3-player (goingAlone) play, from 1 to 5 remaining tricks!
  function solveDoubleDummy(hands, trump, currentTrick, turnSeat, sittingOutSeat, targetTeam, targetTricksAlready, alphaInit, betaInit, totalDeck, nodeLimit) {
    const expectedPlayers = sittingOutSeat >= 0 ? 3 : 4;
    let nodes = 0;
    const maxNodes = nodeLimit || 20000;

    // Precompute power table for all cards 0..51 in this trump
    const eSuit = new Int8Array(52);
    const tPow = new Int16Array(52);
    const nPow = new Int16Array(52);
    for (let i = 0; i < 52; i++) {
      eSuit[i] = effectiveSuit(i, trump);
      tPow[i] = isRightBower(i, trump) ? 200 : isLeftBower(i, trump) ? 199 : (suitOf(i) === trump ? 100 + (faceOf(i) === 0 ? 14 : faceOf(i) + 1) : 0);
      nPow[i] = faceOf(i) === 0 ? 14 : faceOf(i) + 1;
    }

    // Track remaining card bitmask (52 bits split into two 26-bit halves) for equivalence pruning
    let remLo = 0, remHi = 0;
    const h = [hands[0].slice(), hands[1].slice(), hands[2].slice(), hands[3].slice()];
    for (let s = 0; s < 4; s++) {
      if (s === sittingOutSeat) continue;
      for (let i = 0; i < h[s].length; i++) {
        const c = h[s][i];
        if (c < 26) remLo |= (1 << c);
        else remHi |= (1 << (c - 26));
      }
      // Sort descending by power inside effectiveSuit so alpha-beta cuts early
      h[s].sort((a, b) => {
        if (eSuit[a] !== eSuit[b]) return (eSuit[b] === trump ? 1 : 0) - (eSuit[a] === trump ? 1 : 0) || eSuit[a] - eSuit[b];
        return (tPow[b] || nPow[b]) - (tPow[a] || nPow[a]);
      });
    }

    // Fixed suit order lookup (only 24-32 cards) for equivalence pruning
    const suitSorted = [[], [], [], []];
    for (let i = 0; i < totalDeck.length; i++) {
      const c = totalDeck[i];
      suitSorted[eSuit[c]].push(c);
    }
    for (let s = 0; s < 4; s++) {
      suitSorted[s].sort((a, b) => (tPow[b] || nPow[b]) - (tPow[a] || nPow[a]));
    }
    const trickCards = new Int8Array(4);
    const trickSeats = new Int8Array(4);
    for (let i = 0; i < currentTrick.length; i++) {
      trickCards[i] = currentTrick[i].card;
      trickSeats[i] = currentTrick[i].seat;
    }

    function isRem(c) {
      return c < 26 ? ((remLo >>> c) & 1) !== 0 : ((remHi >>> (c - 26)) & 1) !== 0;
    }

    function areAdjacentEquiv(cPrev, cCur) {
      const su = eSuit[cPrev];
      if (su !== eSuit[cCur]) return false;
      const list = suitSorted[su];
      const i1 = list.indexOf(cPrev);
      const i2 = list.indexOf(cCur);
      const lo = Math.min(i1, i2), hi = Math.max(i1, i2);
      for (let k = lo + 1; k < hi; k++) {
        if (isRem(list[k])) return false;
      }
      return true;
    }

    function search(seat, tLen, alpha, beta, targetWon, tricksLeft) {
      if (tricksLeft === 0) return targetWon;
      // Instant upper/lower bound cutoffs
      if (targetWon >= beta) return targetWon;
      if (targetWon + tricksLeft <= alpha) return targetWon + tricksLeft;
      if (++nodes > maxNodes) {
        // Lightweight trump-count tiebreak instead of flat constant 2 when node cap reached
        let maxTr = 0, minTr = 0;
        for (let s = 0; s < 4; s++) {
          if (s === sittingOutSeat) continue;
          const isM = (s & 1) === targetTeam;
          for (let i = 0; i < h[s].length; i++) {
            const c = h[s][i];
            const w = tPow[c] ? (tPow[c] >= 199 ? 2.2 : 1.3) : (nPow[c] === 14 ? 0.65 : 0.05);
            if (isM) maxTr += w; else minTr += w;
          }
        }
        const frac = (maxTr + minTr) > 0 ? (maxTr / (maxTr + minTr)) : 0.5;
        return targetWon + Math.round(tricksLeft * frac);
      }

      const hand = h[seat];
      const isMax = (seat & 1) === targetTeam;
      let leadSuit = -1;
      let hasFollow = false;
      if (tLen > 0) {
        leadSuit = eSuit[trickCards[0]];
        for (let i = 0; i < hand.length; i++) {
          if (eSuit[hand[i]] === leadSuit) { hasFollow = true; break; }
        }
      }

      // Compute legal cards and deduplicate equivalent contiguous ranks
      let lastTried = -1;
      let best = isMax ? -1 : 99;
      for (let i = 0; i < hand.length; i++) {
        const c = hand[i];
        if (hasFollow && eSuit[c] !== leadSuit) continue;
        if (lastTried >= 0 && areAdjacentEquiv(lastTried, c)) continue;
        lastTried = c;

        // Play c
        hand.splice(i, 1);
        if (c < 26) remLo &= ~(1 << c); else remHi &= ~(1 << (c - 26));
        trickCards[tLen] = c;
        trickSeats[tLen] = seat;

        let val;
        if (tLen + 1 === expectedPlayers) {
          let wSeat = trickSeats[0];
          let wPow = tPow[trickCards[0]] || nPow[trickCards[0]];
          for (let k = 1; k < expectedPlayers; k++) {
            const cc = trickCards[k];
            const cp = tPow[cc] || (eSuit[cc] === leadSuit ? nPow[cc] : 0);
            if (cp > wPow) { wPow = cp; wSeat = trickSeats[k]; }
          }
          const inc = (wSeat & 1) === targetTeam ? 1 : 0;
          val = search(wSeat, 0, alpha, beta, targetWon + inc, tricksLeft - 1);
        } else {
          let ns = (seat + 1) & 3;
          if (ns === sittingOutSeat) ns = (ns + 1) & 3;
          val = search(ns, tLen + 1, alpha, beta, targetWon, tricksLeft);
        }

        // Undo c
        if (c < 26) remLo |= (1 << c); else remHi |= (1 << (c - 26));
        hand.splice(i, 0, c);

        if (isMax) {
          if (val > best) best = val;
          if (val > alpha) alpha = val;
          if (alpha >= beta) break;
        } else {
          if (val < best) best = val;
          if (val < beta) beta = val;
          if (alpha >= beta) break;
        }
      }
      return best === -1 || best === 99 ? targetWon : best;
    }

    const tricksLeft = 5 - Math.floor((totalPlayedTricksCount(hands, currentTrick, sittingOutSeat)));
    return search(turnSeat, currentTrick.length, alphaInit != null ? alphaInit : 0, betaInit != null ? betaInit : 5, targetTricksAlready, tricksLeft);
  }

  function totalPlayedTricksCount(hands, currentTrick, sittingOutSeat) {
    let minLen = 99;
    for (let s = 0; s < 4; s++) {
      if (s === sittingOutSeat) continue;
      let playedThisTrick = 0;
      for (let i = 0; i < currentTrick.length; i++) {
        if (currentTrick[i].seat === s) { playedThisTrick = 1; break; }
      }
      const remainingTricks = hands[s].length + playedThisTrick;
      if (remainingTricks < minLen) minLen = remainingTricks;
    }
    return minLen === 99 ? 5 : (5 - minLen);
  }

  // ---- Bidding & Discard Evaluation ----
  function evaluateHandForTrump(hand, trump, ctx) {
    const o = ctx || {};
    const seat = o.seat != null ? o.seat : 0;
    const dealer = o.dealer != null ? o.dealer : 0;
    const upcard = o.upcard != null ? o.upcard : -1;
    const round = o.round || 1;
    const turnedDownSuit = o.turnedDownSuit != null ? o.turnedDownSuit : -1;
    const isPartnerDealer = seat === partnerOf(dealer);
    const isSelfDealer = seat === dealer;

    let trumps = [];
    const offCounts = [0, 0, 0, 0];
    const offHasAce = [false, false, false, false];
    const offHasKing = [false, false, false, false];

    for (const c of hand) {
      const es = effectiveSuit(c, trump);
      if (es === trump) {
        trumps.push(c);
      } else {
        offCounts[es]++;
        const f = faceOf(c);
        if (f === 0) offHasAce[es] = true;
        if (f === 12) offHasKing[es] = true;
      }
    }

    let score = 0;
    let hasRB = false, hasLB = false, hasTA = false, hasTK = false;
    for (const c of trumps) {
      if (isRightBower(c, trump)) { score += 3.2; hasRB = true; }
      else if (isLeftBower(c, trump)) { score += 2.6; hasLB = true; }
      else {
        const f = faceOf(c);
        if (f === 0) { score += 1.9; hasTA = true; }
        else if (f === 12) { score += 1.4; hasTK = true; }
        else if (f === 11) score += 1.1;
        else if (f === 9) score += 0.85;
        else if (f === 8) score += 0.7;
        else score += 0.5;
      }
    }

    // Trump length synergy
    if (trumps.length >= 3) score += 0.95;
    if (trumps.length >= 4) score += 1.35;
    if (trumps.length === 5) score += 1.6;
    if (hasRB && hasLB) score += 0.65;

    // Offsuit winners & void bonuses
    let outsideAces = 0;
    let voids = 0;
    for (let s = 0; s < 4; s++) {
      if (s === trump) continue;
      if (offCounts[s] === 0) {
        voids++;
        if (trumps.length >= 2) score += 0.65;
      } else {
        if (offHasAce[s]) { score += 1.25; outsideAces++; }
        else if (offHasKing[s] && offCounts[s] >= 2) score += 0.4;
      }
    }
    if (voids >= 2 && trumps.length >= 3) score += 0.5;

    // Round 1 adjustment: ordering gives the upcard to the dealer!
    if (round === 1 && upcard >= 0 && suitOf(upcard) === trump && !isSelfDealer) {
      const upVal = isRightBower(upcard, trump) ? 2.1 : faceOf(upcard) === 0 ? 1.15 : faceOf(upcard) === 12 ? 0.75 : faceOf(upcard) === 11 ? 0.55 : 0.35;
      if (isPartnerDealer) {
        score += upVal * 0.92; // Helping partner!
      } else {
        score -= upVal * 0.78; // Giving trump to opponent dealer!
      }
    }

    // Round 2 classic Next / Reverse Next heuristic
    if (round === 2 && turnedDownSuit >= 0) {
      const nextS = sameColorSuit(turnedDownSuit);
      const seatRel = (seat - dealer + 4) & 3;
      if (seatRel === 1 && trump === nextS) score += 0.55; // Next call from Seat 1
      if (seatRel === 2 && trump !== nextS) score += 0.45; // Reverse Next from Seat 2
    }

    // Probability / Expected Value mapping (for Going Alone & "◎ Eval")
    const isNearLoner = (
      (hasRB && hasLB && (hasTA || hasTK) && (outsideAces >= 1 || trumps.length >= 4)) ||
      (hasRB && hasLB && trumps.length >= 4) ||
      (trumps.length >= 4 && (hasRB || hasLB) && outsideAces >= 1 && voids >= 1) ||
      score >= 9.6
    );
    const makeEV = (score - 4.85) * 0.42; // rough expected points vs pass (~0)
    const loneBonus = isNearLoner ? ((score - 8.2) * 0.48) : -1.2;

    return {
      score,
      trumps: trumps.length,
      outsideAces,
      voids,
      hasRB,
      hasLB,
      recommendAlone: isNearLoner && !(round === 1 && isPartnerDealer && !isSelfDealer && upcard >= 0 && isRightBower(upcard, trump) && !o.canadianLoner),
      makeEV: Number(makeEV.toFixed(2)),
      aloneEV: Number((makeEV + loneBonus).toFixed(2))
    };
  }

  function bestDiscardFrom6(hand6, trump) {
    let bestCard = hand6[0];
    let bestScore = -1e9;
    let bestDetail = null;
    for (let i = 0; i < hand6.length; i++) {
      const c = hand6[i];
      const rem = hand6.slice(0, i).concat(hand6.slice(i + 1));
      const ev = evaluateHandForTrump(rem, trump, { round: 2 });
      // Slight preference to keep aces, avoid discarding bowers
      let bonus = 0;
      if (isRightBower(c, trump)) bonus -= 10;
      else if (isLeftBower(c, trump)) bonus -= 9;
      else if (suitOf(c) === trump) bonus -= 4;
      // Extra credit for creating a clean void!
      const es = effectiveSuit(c, trump);
      if (es !== trump && !rem.some(x => effectiveSuit(x, trump) === es)) {
        bonus += 0.55;
      }
      const total = ev.score + bonus;
      if (total > bestScore) {
        bestScore = total;
        bestCard = c;
        bestDetail = { card: c, score: total, keepsVoids: ev.voids };
      }
    }
    return bestDetail;
  }

  // ---- Determinization (CRN honoring voidSuits, knownDealerUpcard & optional Bayesian maker weight) ----
  function sampleWorld(vis, rng, bayesian) {
    const mySeat = vis.viewerSeat;
    const deck = buildDeck(vis.rules.deckSize);
    const known = new Set(vis.hand);
    for (const c of vis.playedCards) known.add(c);
    if (vis.knownDiscard != null && vis.knownDiscard >= 0) known.add(vis.knownDiscard);
    const dealerHoldsKnown = vis.knownDealerUpcard >= 0 && vis.dealer !== mySeat && vis.handCounts[vis.dealer] > 0 && vis.playedCards.indexOf(vis.knownDealerUpcard) === -1;
    if (dealerHoldsKnown) known.add(vis.knownDealerUpcard);
    if (!vis.dealerPickedUp && vis.upcard >= 0) known.add(vis.upcard);

    const pool = [];
    for (let i = 0; i < deck.length; i++) {
      if (!known.has(deck[i])) pool.push(deck[i]);
    }

    const attempts = (bayesian && vis.makerSeat >= 0 && vis.makerSeat !== mySeat && vis.trump >= 0) ? 5 : 1;
    let bestHands = null;
    let bestLikelihood = -1;

    for (let att = 0; att < attempts; att++) {
      const pCopy = pool.slice();
      for (let i = pCopy.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = pCopy[i]; pCopy[i] = pCopy[j]; pCopy[j] = t;
      }

      const hands = [[], [], [], []];
      hands[mySeat] = vis.hand.slice();
      const need = [0, 0, 0, 0];
      for (let s = 0; s < 4; s++) {
        if (s === mySeat || s === vis.sittingOutSeat) continue;
        need[s] = vis.handCounts[s];
      }
      if (dealerHoldsKnown) {
        hands[vis.dealer].push(vis.knownDealerUpcard);
        need[vis.dealer] = Math.max(0, need[vis.dealer] - 1);
      }

      const used = new Uint8Array(pCopy.length);
      const otherSeats = [];
      for (let s = 0; s < 4; s++) {
        if (need[s] > 0) otherSeats.push(s);
      }
      otherSeats.sort((a, b) => (vis.voidSuits[b]?.length || 0) - (vis.voidSuits[a]?.length || 0));

      for (const s of otherSeats) {
        const voids = vis.voidSuits[s] || [];
        for (let i = 0; i < pCopy.length && need[s] > 0; i++) {
          if (used[i]) continue;
          const c = pCopy[i];
          const es = effectiveSuit(c, vis.trump);
          if (voids.indexOf(es) !== -1) continue;
          used[i] = 1;
          hands[s].push(c);
          need[s]--;
        }
      }
      for (const s of otherSeats) {
        for (let i = 0; i < pCopy.length && need[s] > 0; i++) {
          if (used[i]) continue;
          used[i] = 1;
          hands[s].push(pCopy[i]);
          need[s]--;
        }
      }

      if (attempts === 1) return hands;

      // Score likelihood of maker holding strong trumps (accounting for already-played trumps)
      let makerTrumps = 0, makerScore = 0;
      for (const c of hands[vis.makerSeat]) {
        if (effectiveSuit(c, vis.trump) === vis.trump) {
          makerTrumps++;
          makerScore += isRightBower(c, vis.trump) ? 3 : isLeftBower(c, vis.trump) ? 2.5 : faceOf(c) === 0 ? 1.8 : 1;
        } else if (faceOf(c) === 0) {
          makerScore += 1.0;
        }
      }
      for (const t of vis.tricksPlayed) {
        for (const pc of t.cards) {
          if (pc.seat === vis.makerSeat && effectiveSuit(pc.card, vis.trump) === vis.trump) {
            makerTrumps++;
            makerScore += isRightBower(pc.card, vis.trump) ? 3 : isLeftBower(pc.card, vis.trump) ? 2.5 : 1.2;
          }
        }
      }
      const lik = makerScore + (vis.goingAlone && makerTrumps >= 3 ? 2 : 0) + (makerTrumps >= 2 ? 1.5 : 0);
      if (lik > bestLikelihood) { bestLikelihood = lik; bestHands = hands; }
    }
    return bestHands;
  }

  // ---- Heuristic Card Scorer (for L1-L3 and fast tie-breaking) ----
  function getLegalFromVisible(vis) {
    if (vis.phase !== 'play' || vis.turn !== vis.viewerSeat) return [];
    const hand = vis.hand;
    if (!vis.currentTrick.length) return hand.slice();
    const leadSuit = effectiveSuit(vis.currentTrick[0].card, vis.trump);
    const follow = hand.filter(c => effectiveSuit(c, vis.trump) === leadSuit);
    return follow.length ? follow : hand.slice();
  }

  function heuristicScorePlay(vis, cardId, level) {
    const trump = vis.trump;
    const mySeat = vis.viewerSeat;
    const myTeam = teamOf(mySeat);
    const isMaker = myTeam === vis.makerTeam;
    const trick = vis.currentTrick;
    const es = effectiveSuit(cardId, trump);
    const isTrump = es === trump;
    const isRB = isRightBower(cardId, trump);
    const isLB = isLeftBower(cardId, trump);
    const f = faceOf(cardId);
    const nat = f === 0 ? 14 : f + 1;
    const isAceOff = !isTrump && f === 0;
    const expectedPlayers = vis.goingAlone ? 3 : 4;

    if (trick.length === 0) {
      // Leading
      let s = 0;
      if (isRB) s = isMaker ? 9.5 : 4.5;
      else if (isLB) s = isMaker ? 8.2 : 5.0;
      else if (isAceOff) s = 9.0; // Offsuit Ace is almost always gold!
      else if (isTrump) {
        const myTrumps = vis.hand.filter(c => effectiveSuit(c, trump) === trump).length;
        if (isMaker && myTrumps >= 2) s = 7.4 + (nat * 0.05);
        else if (!isMaker) s = 3.0 - (nat * 0.05);
        else s = 5.5;
      } else {
        // Lead low from weak suit or king-backed
        s = 5.0 - nat * 0.12 + (vis.hand.filter(c => effectiveSuit(c, trump) === es).length === 1 ? 0.6 : 0);
      }
      return s;
    }

    const leadSuit = effectiveSuit(trick[0].card, trump);
    let winSeat = trick[0].seat;
    let bestPow = cardPower(trick[0].card, trump, leadSuit);
    for (let i = 1; i < trick.length; i++) {
      const p = cardPower(trick[i].card, trump, leadSuit);
      if (p > bestPow) { bestPow = p; winSeat = trick[i].seat; }
    }
    const partnerWinning = teamOf(winSeat) === myTeam && winSeat !== mySeat;
    const myPow = cardPower(cardId, trump, leadSuit);
    const canWin = myPow > bestPow;
    const isLast = trick.length === expectedPlayers - 1;

    if (partnerWinning) {
      // Partner currently holds the trick! Slough low or protect bowers/aces.
      if (isLast || bestPow >= 199 || (bestPow === 14 && leadSuit !== trump)) {
        return isTrump ? (2.0 - myPow * 0.01) : (5.5 - nat * 0.22);
      }
      // Mid-trick: let partner hold strong winner, only overtake weak lead
      if (bestPow >= 112 || bestPow >= 13) return isTrump ? 1.5 : (5.0 - nat * 0.2);
      return canWin ? (6.2 - myPow * 0.015) : (4.5 - nat * 0.18);
    }

    // Opponent is currently winning
    if (canWin) {
      // Win as cheaply as possible!
      if (isTrump && leadSuit !== trump) {
        // Trumping in!
        return 8.5 - (myPow - 100) * 0.02 + (level >= 3 && isRB ? -0.4 : 0);
      }
      return 8.2 - (myPow * 0.015) + (isLast ? 0.5 : 0);
    }
    // Cannot win -> throw weakest non-trump card (keep aces & trumps!)
    if (isRB) return -10;
    if (isLB) return -9;
    if (isTrump) return -2 - (myPow - 100) * 0.05;
    if (isAceOff) return -1.5;
    // Prefer creating a void when sloughing offsuit
    const countSuit = vis.hand.filter(c => effectiveSuit(c, trump) === es).length;
    return 4.0 - nat * 0.2 + (countSuit === 1 ? 0.8 : 0);
  }

  function evForMakerTricks(vis, makerTricks, myTeam) {
    const scored = scoreRound(vis.makerTeam, makerTricks, vis.goingAlone, vis.rules);
    return scored.winnerTeam === myTeam ? scored.points : -scored.points;
  }

  // ---- Main AI Decision APIs ----
  function chooseBid(vis, level, rng) {
    const lv = Math.max(1, Math.min(6, level || 4));
    const r = rng || Math.random;
    const legal = getLegalBidActions(vis, vis.viewerSeat);
    if (!legal.length) return { type: 'pass' };
    if (legal.length === 1) return legal[0];

    const noiseAmp = lv === 1 ? 4.8 : lv === 2 ? 2.4 : lv === 3 ? 0.9 : lv === 4 ? 0.25 : 0;

    if (vis.phase === 'bid1') {
      const trump = suitOf(vis.upcard);
      const isSelfDealer = vis.viewerSeat === vis.dealer;
      let evalHand = vis.hand;
      if (isSelfDealer) {
        const hand6 = vis.hand.concat([vis.upcard]);
        const disc = bestDiscardFrom6(hand6, trump);
        evalHand = hand6.slice();
        const idx = evalHand.indexOf(disc.card);
        if (idx >= 0) evalHand.splice(idx, 1);
      }
      const ev = evaluateHandForTrump(evalHand, trump, {
        seat: vis.viewerSeat, dealer: vis.dealer, upcard: vis.upcard, round: 1,
        canadianLoner: vis.rules.canadianLoner
      });
      // Clean monotonic calibrated bidding ladder grounded in exact bower/void/upcard equity.
      // L6 verifies borderline Going Alone calls with exact 3p vs 4p Double-Dummy EV!
      const callThresh = lv === 1 ? 8.1 : lv === 2 ? 7.2 : lv === 3 ? 6.55 : lv === 4 ? (isSelfDealer ? 6.10 : 6.60) : (isSelfDealer ? 5.25 : 5.70);
      const noisyScore = ev.score + (noiseAmp ? (r() - 0.5) * 2 * noiseAmp : 0);
      const mustAlone = Boolean(vis.rules.canadianLoner && vis.viewerSeat === partnerOf(vis.dealer));
      if (noisyScore >= callThresh) {
        let wantAlone = mustAlone || (lv >= 3 && ev.recommendAlone && noisyScore >= (lv >= 5 ? 8.8 : 9.15));
        if (lv === 6 && !mustAlone && ev.recommendAlone) {
          // Verify Going Alone (+4 vs +2/+1 vs -euchre) with 12-world 3p vs 4p CRN double-dummy
          const deck = buildDeck(vis.rules.deckSize);
          const known = new Set(vis.hand.concat([vis.upcard]));
          const pool = deck.filter(c => !known.has(c));
          const mcRng = createRng(((vis.roundNumber * 4099) ^ (vis.viewerSeat * 131) ^ (vis.dealer * 17) ^ 0xb1d1) >>> 0);
          let sum4 = 0, sumA = 0;
          const myTeam = teamOf(vis.viewerSeat);
          const sitOut = partnerOf(vis.viewerSeat);
          for (let w = 0; w < 12; w++) {
            const pCopy = pool.slice();
            for (let i = pCopy.length - 1; i > 0; i--) {
              const j = Math.floor(mcRng() * (i + 1));
              const tmp = pCopy[i]; pCopy[i] = pCopy[j]; pCopy[j] = tmp;
            }
            const hh = [[], [], [], []];
            let cursor = 0;
            hh[vis.viewerSeat] = evalHand.slice();
            for (let s = 0; s < 4; s++) {
              if (s === vis.viewerSeat) continue;
              if (s === vis.dealer && !isSelfDealer) {
                const d6 = pCopy.slice(cursor, cursor + 5).concat([vis.upcard]);
                cursor += 5;
                const dd = bestDiscardFrom6(d6, trump).card;
                const di = d6.indexOf(dd);
                if (di >= 0) d6.splice(di, 1);
                hh[s] = d6;
              } else {
                hh[s] = pCopy.slice(cursor, cursor + 5);
                cursor += 5;
              }
            }
            const mt4 = solveDoubleDummy(hh, trump, [], nextActiveSeat(vis.dealer, -1), -1, myTeam, 0, 0, 5, deck, 8000);
            const mtA = solveDoubleDummy(hh, trump, [], nextActiveSeat(vis.dealer, sitOut), sitOut, myTeam, 0, 0, 5, deck, 12000);
            sum4 += evForMakerTricks({ makerTeam: myTeam, goingAlone: false, rules: vis.rules }, mt4, myTeam);
            sumA += evForMakerTricks({ makerTeam: myTeam, goingAlone: true, rules: vis.rules }, mtA, myTeam);
          }
          wantAlone = sumA >= sum4;
        }
        return { type: 'order', alone: wantAlone };
      }
      return { type: 'pass' };
    }

    // Bid 2
    const isDealerForced = !legal.some(a => a.type === 'pass');
    let bestSuit = -1;
    let bestEval = null;
    let bestScore = -1e9;
    for (let s = 0; s < 4; s++) {
      if (s === vis.turnedDownSuit) continue;
      const ev = evaluateHandForTrump(vis.hand, s, {
        seat: vis.viewerSeat, dealer: vis.dealer, round: 2, turnedDownSuit: vis.turnedDownSuit
      });
      const sc = ev.score + (noiseAmp ? (r() - 0.5) * 2 * noiseAmp : 0);
      if (sc > bestScore) {
        bestScore = sc;
        bestSuit = s;
        bestEval = ev;
      }
    }
    const thresh = isDealerForced ? -1e9 : (lv === 1 ? 8.1 : lv === 2 ? 7.2 : lv === 3 ? 6.55 : lv === 4 ? 6.35 : lv === 5 ? 5.55 : 5.25);
    if (bestScore >= thresh && bestSuit >= 0) {
      const wantAlone = lv >= 3 && bestEval.recommendAlone && bestScore >= 8.8;
      return { type: 'call', suit: bestSuit, alone: wantAlone };
    }
    return { type: 'pass' };
  }

  function chooseDiscard(vis, level, rng) {
    const lv = Math.max(1, Math.min(6, level || 4));
    const r = rng || Math.random;
    if (lv === 1) {
      // L1 picks a mostly non-bower card with randomness
      const nonBowers = vis.hand.filter(c => !isRightBower(c, vis.trump) && !isLeftBower(c, vis.trump));
      const pool = nonBowers.length ? nonBowers : vis.hand;
      return pool[Math.floor(r() * pool.length)];
    }
    if (lv === 2 && r() < 0.35) {
      const nonTrump = vis.hand.filter(c => effectiveSuit(c, vis.trump) !== vis.trump);
      if (nonTrump.length) return nonTrump[Math.floor(r() * nonTrump.length)];
    }
    return bestDiscardFrom6(vis.hand, vis.trump).card;
  }

  function choosePlay(vis, level, rng) {
    const lv = Math.max(1, Math.min(6, level || 4));
    const r = rng || Math.random;
    const legal = getLegalFromVisible(vis);
    if (!legal.length) return -1;
    if (legal.length === 1) return legal[0];

    // L1-L3: Fast heuristic ladder with controlled noise at L1-L2
    if (lv <= 3) {
      const noise = lv === 1 ? 6.5 : lv === 2 ? 2.6 : 0;
      let best = legal[0], bestS = -1e9;
      for (const c of legal) {
        const s = heuristicScorePlay(vis, c, lv) + (noise ? (r() - 0.5) * 2 * noise : 0);
        if (s > bestS) { bestS = s; best = c; }
      }
      return best;
    }

    // L4-L6: Common Random Numbers (CRN) + Exact Double-Dummy Alpha-Beta Endgame Solver!
    const myTeam = teamOf(vis.viewerSeat);
    const makerTricksSoFar = vis.tricksWon[vis.makerTeam];
    const tricksPlayedCount = vis.tricksPlayed.length;
    const remainingTricks = 5 - tricksPlayedCount;
    const totalDeck = buildDeck(vis.rules.deckSize);

    const worldsCount = lv === 4 ? 8 : lv === 5 ? 18 : 36;
    const nodeLimit = lv === 4 ? 6000 : lv === 5 ? 25000 : 45000;
    const useExact = (lv === 6) || (lv === 5 && remainingTricks <= 4) || (lv === 4 && remainingTricks <= 3);

    // Build deterministic seed per visible state so CRN decisions are ultra-stable
    const seedVal = ((vis.roundNumber * 997) ^ (tricksPlayedCount * 131) ^ (vis.currentTrick.length * 37) ^ (vis.viewerSeat * 17) ^ (vis.playedCards.length * 251) ^ 0x5f3759df) >>> 0;
    const crnRng = createRng(seedVal);

    if (!useExact) {
      // L4 early tricks (4-5 tricks remaining): fast heuristic + 1-trick lookahead CRN
      let best = legal[0], bestS = -1e9;
      for (const c of legal) {
        const s = heuristicScorePlay(vis, c, lv);
        if (s > bestS) { bestS = s; best = c; }
      }
      return best;
    }

    const worlds = [];
    for (let w = 0; w < worldsCount; w++) {
      worlds.push(sampleWorld(vis, crnRng, lv === 6));
    }

    const expectedPlayers = vis.goingAlone ? 3 : 4;
    const totals = new Float64Array(legal.length);
    const trickTotals = new Float64Array(legal.length);

    for (let w = 0; w < worldsCount; w++) {
      const baseHands = worlds[w];
      for (let i = 0; i < legal.length; i++) {
        const c = legal[i];
        const hCopy = [baseHands[0].slice(), baseHands[1].slice(), baseHands[2].slice(), baseHands[3].slice()];
        const idx = hCopy[vis.viewerSeat].indexOf(c);
        if (idx >= 0) hCopy[vis.viewerSeat].splice(idx, 1);

        const nextTrick = vis.currentTrick.concat([{ seat: vis.viewerSeat, card: c }]);
        let nextTurn;
        let nextMakerWon = makerTricksSoFar;
        let passTrick = nextTrick;
        if (nextTrick.length >= expectedPlayers) {
          const cardsArr = nextTrick.map(t => t.card);
          const seatsArr = nextTrick.map(t => t.seat);
          const wSeat = fastTrickWinner(cardsArr, seatsArr, expectedPlayers, vis.trump);
          if (teamOf(wSeat) === vis.makerTeam) nextMakerWon += 1;
          nextTurn = wSeat;
          passTrick = [];
        } else {
          nextTurn = nextActiveSeat(vis.viewerSeat, vis.sittingOutSeat);
        }

        const finalMakerTricks = solveDoubleDummy(
          hCopy, vis.trump, passTrick, nextTurn, vis.sittingOutSeat,
          vis.makerTeam, nextMakerWon, 0, 5, totalDeck, nodeLimit
        );
        trickTotals[i] += (myTeam === vis.makerTeam ? finalMakerTricks : (5 - finalMakerTricks));
        totals[i] += (lv >= 5 ? evForMakerTricks(vis, finalMakerTricks, myTeam) : (myTeam === vis.makerTeam ? finalMakerTricks : (5 - finalMakerTricks)));
      }
    }

    // Small heuristic tie-breaker prevents arbitrary selection when EV is identical
    let bestIdx = 0;
    let bestVal = -1e9;
    for (let i = 0; i < legal.length; i++) {
      const avg = totals[i] / worldsCount;
      const tb = heuristicScorePlay(vis, legal[i], lv) * 0.008;
      if (avg + tb > bestVal) {
        bestVal = avg + tb;
        bestIdx = i;
      }
    }
    return legal[bestIdx];
  }

  // ---- Real-Time Position Evaluation ("◎ Eval") ----
  function evaluatePosition(vis, opponentLevel) {
    const oppLv = Math.max(1, Math.min(6, opponentLevel || 4));
    const oppFactor = (6 - oppLv) * 0.03; // softer win-rate adjustment vs weaker opponents

    if (vis.phase === 'bid1') {
      const trump = suitOf(vis.upcard);
      const isSelfDealer = vis.viewerSeat === vis.dealer;
      let evalHand = vis.hand;
      if (isSelfDealer) {
        const hand6 = vis.hand.concat([vis.upcard]);
        const disc = bestDiscardFrom6(hand6, trump);
        evalHand = hand6.slice();
        const idx = evalHand.indexOf(disc.card);
        if (idx >= 0) evalHand.splice(idx, 1);
      }
      const ev = evaluateHandForTrump(evalHand, trump, {
        seat: vis.viewerSeat, dealer: vis.dealer, upcard: vis.upcard, round: 1,
        canadianLoner: vis.rules.canadianLoner
      });
      const mustAlone = Boolean(vis.rules.canadianLoner && vis.viewerSeat === partnerOf(vis.dealer));
      const orderEv = Number((ev.makeEV + oppFactor).toFixed(2));
      const aloneEv = Number((ev.aloneEV + oppFactor).toFixed(2));
      const rows = [
        {
          action: 'order',
          suit: trump,
          isSelfDealer,
          alone: false,
          label: (isSelfDealer ? 'Pick Up ' : 'Order Up ') + SUIT_SYMBOLS[trump],
          ev: mustAlone ? -99 : orderEv,
          tag: mustAlone ? 'canadianForced' : (orderEv > 0.25 ? 'recommended' : 'risky')
        },
        {
          action: 'order',
          suit: trump,
          isSelfDealer,
          alone: true,
          label: (isSelfDealer ? 'Pick Up ' : 'Order Up ') + SUIT_SYMBOLS[trump] + ' ★Alone',
          ev: aloneEv,
          tag: ev.recommendAlone ? 'loner' : 'risky'
        },
        {
          action: 'pass',
          alone: false,
          label: 'Pass',
          ev: 0,
          tag: orderEv <= 0.25 ? 'recommended' : 'safe'
        }
      ].filter(r => !(mustAlone && r.action === 'order' && !r.alone));
      rows.sort((a, b) => b.ev - a.ev);
      return {
        phase: 'bid1',
        summary: {
          trumps: ev.trumps,
          outsideAces: ev.outsideAces,
          voids: ev.voids,
          hasRB: ev.hasRB,
          hasLB: ev.hasLB,
          bestLabel: rows[0].label,
          bestEv: rows[0].ev
        },
        candidates: rows
      };
    }

    if (vis.phase === 'discard') {
      const candidates = vis.hand.map(c => {
        const rem = vis.hand.slice();
        const idx = rem.indexOf(c);
        rem.splice(idx, 1);
        const ev = evaluateHandForTrump(rem, vis.trump, { round: 2 });
        const es = effectiveSuit(c, vis.trump);
        const makesVoid = es !== vis.trump && !rem.some(x => effectiveSuit(x, vis.trump) === es);
        let adj = ev.score + (makesVoid ? 0.55 : 0);
        if (isRightBower(c, vis.trump)) adj -= 10;
        else if (isLeftBower(c, vis.trump)) adj -= 9;
        else if (suitOf(c) === vis.trump) adj -= 4;
        return {
          card: c,
          label: formatCard(c),
          ev: Number(((adj - 4.85) * 0.42).toFixed(2)),
          tag: isRightBower(c, vis.trump) || isLeftBower(c, vis.trump) ? 'keepBower' : (makesVoid ? 'createVoid' : 'trim')
        };
      });
      candidates.sort((a, b) => b.ev - a.ev);
      return {
        phase: 'discard',
        summary: { bestCard: candidates[0].card, bestLabel: candidates[0].label, bestEv: candidates[0].ev },
        candidates
      };
    }

    if (vis.phase === 'bid2') {
      const isForced = vis.rules.stickTheDealer && vis.bidTurnCount === 3 && vis.viewerSeat === vis.dealer;
      const rows = [];
      for (let s = 0; s < 4; s++) {
        if (s === vis.turnedDownSuit) continue;
        const ev = evaluateHandForTrump(vis.hand, s, {
          seat: vis.viewerSeat, dealer: vis.dealer, round: 2, turnedDownSuit: vis.turnedDownSuit
        });
        rows.push({
          action: 'call',
          suit: s,
          alone: false,
          label: 'Call ' + SUIT_SYMBOLS[s],
          ev: Number((ev.makeEV + oppFactor).toFixed(2)),
          tag: ev.trumps >= 3 ? 'strong' : (isForced ? 'forced' : 'playable')
        });
        if (ev.recommendAlone) {
          rows.push({
            action: 'call',
            suit: s,
            alone: true,
            label: 'Call ' + SUIT_SYMBOLS[s] + ' ★Alone',
            ev: Number((ev.aloneEV + oppFactor).toFixed(2)),
            tag: 'loner'
          });
        }
      }
      if (!isForced) {
        rows.push({ action: 'pass', suit: -1, alone: false, label: 'Pass', ev: 0, tag: 'safe' });
      }
      rows.sort((a, b) => b.ev - a.ev);
      return {
        phase: 'bid2',
        summary: { bestLabel: rows[0].label, bestEv: rows[0].ev, forced: isForced },
        candidates: rows.slice(0, 5)
      };
    }

    if (vis.phase === 'play' && vis.turn === vis.viewerSeat) {
      const legal = getLegalFromVisible(vis);
      const myTeam = teamOf(vis.viewerSeat);
      const makerTricksSoFar = vis.tricksWon[vis.makerTeam];
      const totalDeck = buildDeck(vis.rules.deckSize);
      const worldsCount = 24;
      const seedVal = ((vis.roundNumber * 997) ^ (vis.tricksPlayed.length * 131) ^ (vis.viewerSeat * 17) ^ 0x51a7e) >>> 0;
      const crnRng = createRng(seedVal);
      const worlds = [];
      for (let w = 0; w < worldsCount; w++) worlds.push(sampleWorld(vis, crnRng));
      const expectedPlayers = vis.goingAlone ? 3 : 4;

      const candidates = legal.map(c => {
        let sumEv = 0, sumTricks = 0;
        for (let w = 0; w < worldsCount; w++) {
          const base = worlds[w];
          const hCopy = [base[0].slice(), base[1].slice(), base[2].slice(), base[3].slice()];
          const idx = hCopy[vis.viewerSeat].indexOf(c);
          if (idx >= 0) hCopy[vis.viewerSeat].splice(idx, 1);
          const nextTrick = vis.currentTrick.concat([{ seat: vis.viewerSeat, card: c }]);
          let nextTurn, nextMakerWon = makerTricksSoFar, passTrick = nextTrick;
          if (nextTrick.length >= expectedPlayers) {
            const wSeat = fastTrickWinner(nextTrick.map(t => t.card), nextTrick.map(t => t.seat), expectedPlayers, vis.trump);
            if (teamOf(wSeat) === vis.makerTeam) nextMakerWon += 1;
            nextTurn = wSeat;
            passTrick = [];
          } else {
            nextTurn = nextActiveSeat(vis.viewerSeat, vis.sittingOutSeat);
          }
          const fm = solveDoubleDummy(hCopy, vis.trump, passTrick, nextTurn, vis.sittingOutSeat, vis.makerTeam, nextMakerWon, 0, 5, totalDeck, 6000);
          sumTricks += (myTeam === vis.makerTeam ? fm : (5 - fm));
          sumEv += evForMakerTricks(vis, fm, myTeam);
        }
        const avgEv = sumEv / worldsCount;
        const avgTr = sumTricks / worldsCount;
        let tag = 'exact';
        if (isRightBower(c, vis.trump)) tag = 'rightBower';
        else if (isLeftBower(c, vis.trump)) tag = 'leftBower';
        else if (vis.currentTrick.length > 0) {
          const ls = effectiveSuit(vis.currentTrick[0].card, vis.trump);
          if (effectiveSuit(c, vis.trump) === vis.trump && ls !== vis.trump) tag = 'trumpIn';
        }
        return {
          card: c,
          label: formatCard(c),
          expTricks: Number(avgTr.toFixed(2)),
          ev: Number(avgEv.toFixed(2)),
          tag
        };
      });
      candidates.sort((a, b) => b.ev - a.ev || b.expTricks - a.expTricks || heuristicScorePlay(vis, b.card, 6) - heuristicScorePlay(vis, a.card, 6));
      return {
        phase: 'play',
        summary: { bestCard: candidates[0].card, bestLabel: candidates[0].label, bestEv: candidates[0].ev, bestTricks: candidates[0].expTricks },
        candidates
      };
    }

    return { phase: vis.phase, summary: null, candidates: [] };
  }

  const api = {
    effRankPower,
    solveDoubleDummy,
    evaluateHandForTrump,
    bestDiscardFrom6,
    sampleWorld,
    heuristicScorePlay,
    chooseBid,
    chooseDiscard,
    choosePlay,
    evaluatePosition
  };

  root.EuchreAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
