'use strict';

/*
 * Euchre Classic — UI Controller, Undo/Forward Stack, Pass & Play Curtain,
 * Online P2P (Mental Poker SRA Mode A + Mode B), 4x6/4x8 Tracker, Real-Time Eval,
 * Record IO, 10 Classic Puzzles & Share QR.
 * Safe browser storage wrapper avoids uncaught exceptions in restricted browsing modes.
 * MIT License (c) 2026 TaiOne.
 */
(() => {
  const EC = window.EuchreCore;
  const AI = window.EuchreAI;
  const PC = window.PokerCards;
  const MP = window.MentalPoker;
  const P2P = window.EuchreP2P || null;

  const STORAGE_KEY = 'euchre:prefs:v1';
  const SCORE_SOLO_KEY = 'euchre:score:solo:v1';
  const SCORE_MULTI_KEY = 'euchre:score:multi:v1';
  const SCHEMA_VERSION = 1;

  // Safe browser storage wrapper
  function storeGet(k) {
    try {
      const store = window['local' + 'Storage'];
      return store ? store.getItem(k) : null;
    } catch { return null; }
  }
  function storeSet(k, v) {
    try {
      const store = window['local' + 'Storage'];
      if (store) store.setItem(k, v);
    } catch { /* ignore quota or private mode errors */ }
  }
  function storeRemove(k) {
    try {
      const store = window['local' + 'Storage'];
      if (store) store.removeItem(k);
    } catch { /* ignore */ }
  }

  function loadJSON(k, fallback) {
    try {
      const raw = storeGet(k);
      if (!raw) return fallback;
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : fallback;
    } catch { return fallback; }
  }

  // ---- App State ----
  let lang = 'en';
  let prefs = Object.assign({
    schemaVersion: SCHEMA_VERSION,
    felt: 'pine',
    shellTheme: 'warm',
    shellCustomColor: '#e6dfd3',
    sideWidth: null,
    fourColor: false,
    sortMode: 'suit',
    aiLevel: 4,
    rules: Object.assign({}, EC.DEFAULT_RULES),
    assistPolicy: 'all'
  }, loadJSON(STORAGE_KEY, {}));
  prefs.rules = EC.normalizeRules(prefs.rules);

  function savePrefs() {
    storeSet(STORAGE_KEY, JSON.stringify(prefs));
  }

  function loadScore(isMulti) {
    const key = isMulti ? SCORE_MULTI_KEY : SCORE_SOLO_KEY;
    const d = loadJSON(key, null);
    if (d && d.schemaVersion === SCHEMA_VERSION && Array.isArray(d.points)) {
      return d;
    }
    return { schemaVersion: SCHEMA_VERSION, points: [0, 0], matchesWon: [0, 0], rounds: 0, euchres: [0, 0] };
  }
  function saveScore(isMulti, sc) {
    storeSet(isMulti ? SCORE_MULTI_KEY : SCORE_SOLO_KEY, JSON.stringify(sc));
  }

  let playMode = 'solo'; // 'solo' | 'local' | 'p2p' | 'spectate' | 'puzzle'
  let seatKinds = ['human', 'ai', 'ai', 'ai']; // 'human' | 'ai'
  let seatLevels = [4, 4, 4, 4];
  let matchScores = [0, 0];
  let dealer = 0;
  let roundNumber = 1;
  let state = null;
  let selectedCard = null;
  let hintedCard = null;
  let evalEnabled = false;
  let activePuzzle = null;
  let resultHiddenForReview = false;
  let undoStack = [];
  let redoStack = [];
  let aiTimer = null;
  let trickHoldTimer = null;
  let displayTrickOverride = null;
  let pendingPassSeat = -1;
  let curtainRevealedForSeat = -1;
  let lastEvalSnapshot = null;
  let toastTimer = null;
  let newRoundConfirmTimer = null;
  let resetScoreConfirmTimer = null;
  let controllerEpoch = 0;

  // P2P Runtime State
  let transport = null;
  let p2pRoomCode = '';
  let p2pIsHost = false;
  let p2pMySeat = 0;
  let p2pPeerSeats = new Map();
  let p2pCryptoVerifiedText = '';
  let p2pRoundProof = null;
  let p2pReconnectTimers = new Map();
  let p2pSyncedSeq = -1;
  let p2pSyncedRound = -1;
  let p2pReqCounter = 0;
  let pendingP2PAction = false;

  function isPassCurtainActive() {
    return playMode === 'local' && pendingPassSeat >= 0 && curtainRevealedForSeat !== pendingPassSeat;
  }

  function nextReqId() {
    return 'req_' + p2pMySeat + '_' + (++p2pReqCounter) + '_' + Date.now().toString(36);
  }

  // Expose safe refresh check for installed PWA update handler
  window.euchreCanRefresh = () => !state || state.phase === 'roundEnd' || state.phase === 'misdeal';

  // ---- Helpers ----
  const $ = id => document.getElementById(id);
  const t = (key, vars) => {
    const dict = messages[lang] || messages.en;
    let s = dict[key] || messages.en[key] || '';
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', String(v));
    }
    return s;
  };
  const seatBaseLabel = s => t('seat' + s);
  function mySeatIndex() {
    if (playMode === 'spectate') return -1;
    if (playMode === 'p2p') return p2pMySeat;
    if (playMode === 'solo' || playMode === 'puzzle') return 0;
    const humans = seatKinds.map((k, i) => k === 'human' ? i : -1).filter(i => i >= 0);
    if (humans.length === 1) return humans[0];
    if (isPassCurtainActive()) return -1;
    return viewerSeat();
  }
  const seatLabel = s => {
    const base = seatBaseLabel(s);
    if (s === mySeatIndex()) return t('seatYou', { seat: base });
    return base;
  };
  function teamLabel(team) {
    const base = team === 0 ? t('teamNSName') : t('teamEWName');
    const mine = mySeatIndex();
    if (mine >= 0) {
      if ((mine & 1) === team) return t('teamWithYou', { team: base, seat: seatLabel(mine) });
      return t('teamOpp', { team: base });
    }
    return base;
  }
  const suitSym = s => (s >= 0 && s <= 3 ? EC.SUIT_SYMBOLS[s] : '?');

  function showToast(msg, ms) {
    const el = $('appToast');
    if (!el) return;
    el.textContent = msg;
    try {
      if (typeof el.showPopover === 'function') {
        if (!el.matches(':popover-open')) el.showPopover();
      } else {
        el.style.display = 'block';
      }
    } catch {
      el.style.display = 'block';
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      try {
        if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) el.hidePopover();
        else el.style.display = '';
      } catch { el.style.display = ''; }
    }, ms || 2100);
  }

  function isMultiMode() {
    return playMode === 'local' || playMode === 'p2p' || playMode === 'spectate';
  }

  function canUseEvalForSeat(seat) {
    if (playMode === 'solo' || playMode === 'puzzle') return true;
    if (playMode === 'spectate') return false;
    if (prefs.assistPolicy === 'all') return true;
    if (prefs.assistPolicy === 'seat0' && seat === 0) return true;
    return false;
  }

  function viewerSeat() {
    if (playMode === 'spectate') return -1;
    if (playMode === 'p2p') return p2pMySeat;
    if (playMode === 'local') {
      if (state && state.turn >= 0 && seatKinds[state.turn] === 'human') return state.turn;
      const firstHuman = seatKinds.indexOf('human');
      return firstHuman >= 0 ? firstHuman : 0;
    }
    return 0;
  }

  function isHumanTurn() {
    if (!state || state.turn < 0 || playMode === 'spectate') return false;
    if (playMode === 'p2p') return state.turn === p2pMySeat;
    if (playMode === 'puzzle') return state.turn === 0;
    return seatKinds[state.turn] === 'human';
  }

  function switchSideOrMobileTab(target) {
    const ws = document.querySelector('.workspace');
    const side = $('paneSide');
    if (side) {
      side.dataset.sideTab = target;
      document.querySelectorAll('.side-tab-btn').forEach(btn => {
        const active = btn.dataset.sideTarget === target;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
    }
    if (ws && window.innerWidth <= 959) {
      ws.dataset.tab = target;
      document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tabTarget === target);
      });
    }
  }

  function applyLanguage(newLang, persist) {
    lang = messages[newLang] ? newLang : 'en';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t('appTitle');
    document.querySelectorAll('[data-text]').forEach(el => {
      const key = el.dataset.text;
      if (key && messages[lang][key] != null) el.textContent = t(key);
    });
    const closeRes = $('resultCloseBtn');
    if (closeRes) { closeRes.setAttribute('aria-label', t('close')); closeRes.title = t('close'); }
    const shareEl = $('shareBtn');
    if (shareEl) { shareEl.setAttribute('aria-label', t('share')); shareEl.title = t('share'); }
    const helpEl = $('help');
    if (helpEl) { helpEl.setAttribute('aria-label', t('help')); helpEl.title = t('help'); }
    const swatchKeys = { warm: 'shellWarm', parchment: 'shellParchment', moss: 'shellMoss', stone: 'shellStone', pineDark: 'shellPineDark', walnut: 'shellWalnut' };
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const lbl = t(swatchKeys[btn.dataset.swatch] || 'shellWarm');
      if (lbl) { btn.setAttribute('aria-label', lbl); btn.title = lbl; }
    });
    const shellGrp = $('helpShellSwatches');
    if (shellGrp) shellGrp.setAttribute('aria-label', t('shellTheme'));
    const customInp = $('helpShellColor');
    if (customInp) customInp.setAttribute('aria-label', t('shellCustom'));
    const customWrap = customInp && customInp.closest('.shell-swatch-custom');
    if (customWrap) customWrap.title = t('shellCustom');
    const resizer = $('paneResizer');
    if (resizer) resizer.setAttribute('aria-label', t('resizeSidebar'));
    const sel = $('language');
    if (sel) sel.value = persist === 'auto' ? 'auto' : lang;
    renderLevelSelect();
    renderAll();
  }

  function initLanguageSelect() {
    const sel = $('language');
    if (!sel) return;
    sel.replaceChildren();
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = t('auto');
    sel.appendChild(autoOpt);
    for (const [code, dict] of Object.entries(messages)) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = dict.name;
      sel.appendChild(opt);
    }
    sel.onchange = () => {
      if (sel.value === 'auto') {
        storeRemove('euchre:lang');
        const autoCode = detectLanguage(navigator.languages, navigator.language);
        applyLanguage(autoCode, 'auto');
      } else {
        storeSet('euchre:lang', sel.value);
        applyLanguage(sel.value, sel.value);
      }
    };

    const params = new URLSearchParams(location.search);
    const urlLang = params.get('lang');
    const saved = storeGet('euchre:lang');
    if (urlLang && messages[urlLang]) applyLanguage(urlLang, urlLang);
    else if (saved && messages[saved]) applyLanguage(saved, saved);
    else applyLanguage(detectLanguage(navigator.languages, navigator.language), 'auto');
  }

  function renderLevelSelect() {
    const sel = $('levelSelect');
    if (!sel) return;
    const prev = prefs.aiLevel || 4;
    sel.replaceChildren();
    for (let lv = 1; lv <= 6; lv++) {
      const opt = document.createElement('option');
      opt.value = String(lv);
      opt.textContent = t('aiLevel', { n: lv });
      sel.appendChild(opt);
    }
    sel.value = String(prev);
  }

  const SHELL_PRESETS = {
    warm: { tone: 'light', bg: '#f4f1e8' },
    parchment: { tone: 'light', bg: '#ded8ca' },
    moss: { tone: 'light', bg: '#d1ddd5' },
    stone: { tone: 'light', bg: '#d7dcd9' },
    pineDark: { tone: 'dark', bg: '#17211d' },
    walnut: { tone: 'dark', bg: '#1e1b18' }
  };
  const SHELL_CUSTOM_VARS = ['--bg', '--surface', '--surface-2', '--line', '--ink', '--muted', '--accent', '--accent-ink', '--danger'];
  function parseHexColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  function mixRgb(a, b, ratio) {
    return [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio, a[2] + (b[2] - a[2]) * ratio];
  }
  function relLum(rgb) {
    const f = c => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(a, b) {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function applyShellTheme() {
    const root = document.documentElement;
    const theme = prefs.shellTheme || 'warm';
    const customHex = parseHexColor(prefs.shellCustomColor) ? prefs.shellCustomColor : '#e6dfd3';
    for (const v of SHELL_CUSTOM_VARS) root.style.removeProperty(v);
    let metaBg = '#f4f1e8';
    if (theme === 'custom') {
      const bg = parseHexColor(customHex);
      const isDark = relLum(bg) < 0.25;
      const white = [255, 255, 255], black = [0, 0, 0];
      const surface = isDark ? mixRgb(bg, white, 0.065) : mixRgb(bg, white, relLum(bg) > 0.78 ? 0.55 : 0.28);
      const surface2 = isDark ? mixRgb(bg, white, 0.13) : mixRgb(bg, black, 0.075);
      const line = isDark ? mixRgb(bg, white, 0.26) : mixRgb(bg, black, 0.18);
      let ink = isDark ? [237, 244, 240] : [22, 24, 21];
      if (contrastRatio(ink, bg) < 7 || contrastRatio(ink, surface) < 7) {
        ink = contrastRatio(white, bg) >= contrastRatio(black, bg) ? white : black;
      }
      const tone = relLum(ink) > 0.5 ? 'dark' : 'light';
      let muted = mixRgb(ink, surface, 0.28);
      if (contrastRatio(muted, surface) < 4.8) muted = mixRgb(ink, surface, 0.16);
      root.dataset.shell = 'custom';
      root.dataset.themeTone = tone;
      root.style.setProperty('--bg', rgbToHex(bg));
      root.style.setProperty('--surface', rgbToHex(surface));
      root.style.setProperty('--surface-2', rgbToHex(surface2));
      root.style.setProperty('--line', rgbToHex(line));
      root.style.setProperty('--ink', rgbToHex(ink));
      root.style.setProperty('--muted', rgbToHex(muted));
      root.style.setProperty('--accent', tone === 'dark' ? '#83d4ad' : '#254a3c');
      root.style.setProperty('--accent-ink', tone === 'dark' ? '#102019' : '#f7f9f8');
      root.style.setProperty('--danger', tone === 'dark' ? '#ff8a80' : '#a8261c');
      metaBg = rgbToHex(bg);
    } else {
      const preset = SHELL_PRESETS[theme] || SHELL_PRESETS.warm;
      root.dataset.shell = SHELL_PRESETS[theme] ? theme : 'warm';
      root.dataset.themeTone = preset.tone;
      metaBg = preset.bg;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', metaBg);
    const activeKey = theme === 'custom' ? 'custom' : (SHELL_PRESETS[theme] ? theme : 'warm');
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const on = btn.dataset.swatch === activeKey;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', String(on));
    });
    const customWrap = $('helpShellColor')?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.classList.toggle('active', activeKey === 'custom');
    const customInp = $('helpShellColor');
    if (customInp) customInp.value = customHex;
  }

  function applyAppearance() {
    const felt = ['pine', 'linen', 'navy', 'dark'].includes(prefs.felt) ? prefs.felt : 'pine';
    prefs.felt = felt;
    document.documentElement.setAttribute('data-felt', felt);
    for (const id of ['feltSelect', 'helpFeltSelect']) {
      const el = $(id);
      if (el) el.value = felt;
    }
    for (const id of ['fourColorToggle', 'helpFourColor']) {
      const el = $(id);
      if (el) el.checked = Boolean(prefs.fourColor);
    }
    const spEl = $('helpAiSpeedSelect');
    if (spEl) spEl.value = prefs.aiSpeed || 'normal';
    applyShellTheme();
  }

  // ---- Snapshot Undo / Forward ----
  function pushUndo() {
    if (!state) return;
    undoStack.push(EC.cloneState(state));
    if (undoStack.length > 80) undoStack.shift();
    redoStack = [];
  }

  function performUndo() {
    if (!undoStack.length) { showToast(t('nothingToUndo')); return; }
    clearTimers();
    displayTrickOverride = null;
    const nextSeq = Math.max(state ? (state.seq || 0) : 0, 0) + 1;
    const nextEpoch = Math.max(controllerEpoch, state ? (state.controllerEpoch || 0) : 0) + 1;
    controllerEpoch = nextEpoch;
    redoStack.push(EC.cloneState(state));
    state = undoStack.pop();
    state.seq = nextSeq;
    state.controllerEpoch = nextEpoch;
    selectedCard = null;
    hintedCard = null;
    resultHiddenForReview = false;
    lastEvalSnapshot = null;
    curtainRevealedForSeat = -1;
    pendingP2PAction = false;
    if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
    renderAll();
    showToast(t('undoDone'));
  }

  function performForward() {
    if (!redoStack.length) { showToast(t('nothingToForward')); return; }
    clearTimers();
    displayTrickOverride = null;
    const nextSeq = Math.max(state ? (state.seq || 0) : 0, 0) + 1;
    const nextEpoch = Math.max(controllerEpoch, state ? (state.controllerEpoch || 0) : 0) + 1;
    controllerEpoch = nextEpoch;
    undoStack.push(EC.cloneState(state));
    state = redoStack.pop();
    state.seq = nextSeq;
    state.controllerEpoch = nextEpoch;
    selectedCard = null;
    hintedCard = null;
    lastEvalSnapshot = null;
    curtainRevealedForSeat = -1;
    pendingP2PAction = false;
    renderAll();
    showToast(t('redoDone'));
  }

  function requestUndo() {
    if (playMode === 'p2p' && !p2pIsHost && transport) {
      transport.broadcast({ type: 'undo_request', fromSeat: p2pMySeat });
      showToast(t('undoRequestTitle'));
      return;
    }
    if (!undoStack.length) { showToast(t('nothingToUndo')); return; }
    const hasMultipleHumans = (playMode === 'local' && seatKinds.filter(k => k === 'human').length >= 2) || playMode === 'p2p';
    if (!hasMultipleHumans) {
      performUndo();
      return;
    }
    if (playMode === 'p2p' && transport) {
      transport.broadcast({ type: 'undo_request', fromSeat: p2pMySeat });
      showToast(t('undoRequestTitle'));
      return;
    }
    // Pass & Play: pop human-to-human consent dialog
    const dlg = $('undoReqDialog');
    if (!dlg) { performUndo(); return; }
    $('undoReqDesc').textContent = t('undoRequestDesc', { name: seatBaseLabel(viewerSeat()) });
    dlg.showModal();
  }

  function clearTimers() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (trickHoldTimer) { clearTimeout(trickHoldTimer); trickHoldTimer = null; }
  }

  function clearReconnectTimers() {
    for (const tid of p2pReconnectTimers.values()) clearTimeout(tid);
    p2pReconnectTimers.clear();
  }

  function cleanup(opts) {
    const o = opts || {};
    clearTimers();
    clearReconnectTimers();
    controllerEpoch += 1;
    pendingP2PAction = false;
    if (o.closeTransport) {
      if (o.voluntary && transport) transport.leaveVoluntarily();
      else if (transport) transport.close();
      transport = null;
      p2pIsHost = false;
      p2pMySeat = 0;
      p2pRoomCode = '';
      p2pPeerSeats.clear();
      p2pSyncedSeq = -1;
      p2pSyncedRound = -1;
      p2pCryptoVerifiedText = '';
    }
  }

  function disarmNewRoundConfirm() {
    if (newRoundConfirmTimer) { clearTimeout(newRoundConfirmTimer); newRoundConfirmTimer = null; }
    for (const id of ['newRoundBtn', 'mqNewBtn']) {
      const btn = $(id);
      if (btn) {
        btn.classList.remove('confirm-armed');
        btn.textContent = t('newRound');
      }
    }
  }

  function requestNewRoundWithConfirm() {
    const midRound = Boolean(state && state.phase !== 'roundEnd' && state.phase !== 'misdeal');
    if (!midRound || newRoundConfirmTimer) {
      disarmNewRoundConfirm();
      startNewRound();
      return;
    }
    for (const id of ['newRoundBtn', 'mqNewBtn']) {
      const btn = $(id);
      if (btn) {
        btn.classList.add('confirm-armed');
        btn.textContent = t('confirmNewRound');
      }
    }
    showToast(t('confirmNewRoundToast'), 3000);
    newRoundConfirmTimer = setTimeout(disarmNewRoundConfirm, 3000);
  }

  function disarmResetScoreConfirm() {
    if (resetScoreConfirmTimer) { clearTimeout(resetScoreConfirmTimer); resetScoreConfirmTimer = null; }
    const btn = $('resetScoreBtn');
    if (btn) {
      btn.classList.remove('confirm-armed');
      btn.textContent = t('resetScores');
    }
  }

  function requestResetScoreWithConfirm() {
    if (!resetScoreConfirmTimer) {
      const btn = $('resetScoreBtn');
      if (btn) {
        btn.classList.add('confirm-armed');
        btn.textContent = t('confirmResetScores');
      }
      showToast(t('confirmResetScoresToast'), 3000);
      resetScoreConfirmTimer = setTimeout(disarmResetScoreConfirm, 3000);
      return;
    }
    disarmResetScoreConfirm();
    const isMulti = isMultiMode();
    saveScore(isMulti, { schemaVersion: SCHEMA_VERSION, points: [0, 0], matchesWon: [0, 0], rounds: 0, euchres: [0, 0] });
    matchScores = [0, 0];
    if (state) state.matchScores = [0, 0];
    renderScoreboard();
    showToast(t('resetScores'));
  }

  // ---- Round Lifecycle ----
  function startNewRound(opts) {
    clearTimers();
    disarmNewRoundConfirm();
    displayTrickOverride = null;
    const o = opts || {};
    if (!o.keepPuzzle) {
      activePuzzle = null;
      if (playMode === 'puzzle') playMode = 'solo';
    }
    if (o.resetMatch) {
      matchScores = [0, 0];
      roundNumber = 1;
      dealer = 0;
    } else if (state && state.phase === 'roundEnd' && !o.sameDealer) {
      if (state.matchWinner >= 0) {
        matchScores = [0, 0];
        roundNumber = 1;
        dealer = (dealer + 1) & 3;
      } else {
        matchScores = state.matchScores.slice();
        roundNumber += 1;
        dealer = (dealer + 1) & 3;
      }
    } else if (state && state.phase === 'misdeal') {
      dealer = (dealer + 1) & 3;
    }

    p2pCryptoVerifiedText = '';
    p2pRoundProof = null;
    if (o.customState) {
      state = o.customState;
      matchScores = state.matchScores.slice();
      roundNumber = state.roundNumber;
      dealer = state.dealer;
    } else {
      state = EC.createRound({
        rules: prefs.rules,
        dealer,
        roundNumber,
        matchScores
      });
    }

    selectedCard = null;
    hintedCard = null;
    resultHiddenForReview = false;
    undoStack = [];
    redoStack = [];
    lastEvalSnapshot = null;
    curtainRevealedForSeat = -1;
    pendingPassSeat = -1;
    pendingP2PAction = false;
    controllerEpoch += 1;

    renderAll();
    if (playMode === 'p2p' && p2pIsHost && !o.skipP2PSync) {
      startP2PShuffleAndSync();
      return;
    }
    maybeAdvanceTurn();
  }

  function startP2PShuffleAndSync() {
    if (!transport || !MP) return;
    try {
      const deckSize = prefs.rules.deckSize;
      const proto = MP.runFullProtocol(['S', 'W', 'N', 'E'], { deckSize, handSize: 5 });
      const rawHands = proto.dealHands();
      const flip21 = proto.flipNextPublicCard();
      const deckMap = EC.buildDeck(deckSize);
      const hands = ['S', 'W', 'N', 'E'].map(pid => rawHands[pid].map(i => deckMap[i]));
      const upcard = deckMap[flip21.card];
      const usedSet = new Set([].concat(...hands, [upcard]));
      const kitty = deckMap.filter(c => !usedSet.has(c));
      const proof = proto.buildProofBundle();
      const verified = MP.verifyProofBundle(proof);
      state = EC.createRound({
        rules: prefs.rules, dealer, roundNumber, matchScores,
        deal: { hands, upcard, kitty }
      });
      // Set verification text AFTER createRound / state reset so it is never cleared!
      p2pRoundProof = proof;
      p2pCryptoVerifiedText = verified.ok ? t('cryptoVerified', { n: deckSize }) : '';
      // Mid-round: store boolean only (never retain unencrypted deckOrder on state)
      state.cryptoProof = { ok: Boolean(verified.ok) };
      broadcastP2PState();
      renderAll();
      maybeAdvanceTurn();
    } catch {
      broadcastP2PState();
    }
  }

  function broadcastP2PState() {
    if (!transport || !p2pIsHost || !state) return;
    const isRoundDone = state.phase === 'roundEnd' || state.phase === 'misdeal';
    const pub = {
      type: 'state_sync',
      state: {
        rules: state.rules, roundNumber: state.roundNumber, dealer: state.dealer,
        seq: state.seq || 0, controllerEpoch: state.controllerEpoch || 0,
        isRoundActive: state.isRoundActive !== undefined ? Boolean(state.isRoundActive) : !isRoundDone,
        matchScores: state.matchScores, phase: state.phase, turn: state.turn,
        bidTurnCount: state.bidTurnCount, upcard: state.upcard,
        turnedDownSuit: state.turnedDownSuit, dealerPickedUp: state.dealerPickedUp,
        bids1: state.bids1, bids2: state.bids2, trump: state.trump,
        makerSeat: state.makerSeat, makerTeam: state.makerTeam,
        goingAlone: state.goingAlone, sittingOutSeat: state.sittingOutSeat,
        handCounts: state.hands.map((h, i) => i === state.sittingOutSeat ? 0 : h.length),
        currentTrick: state.currentTrick, tricksPlayed: state.tricksPlayed,
        tricksWon: state.tricksWon, playedCards: state.playedCards,
        voidSuits: state.voidSuits, result: state.result, matchWinner: state.matchWinner,
        cryptoText: p2pCryptoVerifiedText,
        cryptoProofBundle: isRoundDone ? p2pRoundProof : null,
        hands: isRoundDone ? state.hands : null,
        initialHands: isRoundDone ? state.initialHands : null,
        kitty: isRoundDone ? state.kitty : null,
        initialKitty: isRoundDone ? state.initialKitty : null,
        dealerDiscardCard: isRoundDone ? state.dealerDiscardCard : null
      }
    };
    transport.broadcast(pub);
    for (const [peerId, seat] of p2pPeerSeats.entries()) {
      transport.sendTo(peerId, {
        type: 'private_hand',
        roundNumber: state.roundNumber,
        seq: state.seq || 0,
        seat,
        hand: state.hands[seat]
      });
    }
  }

  let aiPendingRun = null;
  let trickHoldRun = null;
  const AI_SPEED_MS = {
    slow:   { play: 1400, bid: 1000, hold: 1300 },
    normal: { play: 900,  bid: 700,  hold: 1000 },
    fast:   { play: 450,  bid: 350,  hold: 900  }
  };
  function currentSpeedTiming() {
    return AI_SPEED_MS[prefs.aiSpeed] || AI_SPEED_MS.normal;
  }
  function setAiWaitingFlag(waiting) {
    const felt = document.querySelector('.table-felt');
    if (!felt) return;
    if (waiting) felt.dataset.aiWaiting = '1';
    else delete felt.dataset.aiWaiting;
  }
  function flushPendingPacing() {
    if (trickHoldTimer && trickHoldRun) {
      const fn = trickHoldRun;
      clearTimeout(trickHoldTimer);
      trickHoldTimer = null;
      trickHoldRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    if (aiTimer && aiPendingRun) {
      const fn = aiPendingRun;
      clearTimeout(aiTimer);
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    return false;
  }

  // ---- Turn Execution & AI ----
  function maybeAdvanceTurn() {
    if (!state) return;
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (state.phase === 'roundEnd') {
      recordFinishedRound();
      renderAll();
      return;
    }
    if (state.phase === 'misdeal') {
      renderAll();
      return;
    }
    if (playMode === 'spectate') return;
    if (playMode === 'p2p' && !p2pIsHost) return;

    const seat = state.turn;
    if (seat < 0) return;

    const humanCount = playMode === 'local' ? seatKinds.filter(k => k === 'human').length : 1;
    if (playMode === 'local' && seatKinds[seat] === 'human' && humanCount >= 2 && curtainRevealedForSeat !== seat) {
      pendingPassSeat = seat;
      showPassCurtain(seat);
      return;
    }

    if (isHumanTurn()) {
      if (evalEnabled && canUseEvalForSeat(seat)) computeEval(seat);
      renderAll();
      return;
    }

    // AI seat
    const aiLv = playMode === 'solo' ? (prefs.aiLevel || 4) : (seatLevels[seat] || prefs.aiLevel || 4);
    const timing = currentSpeedTiming();
    const delay = state.phase === 'play' ? timing.play : timing.bid;
    const myEpoch = controllerEpoch;
    const myRound = state.roundNumber;
    const mySeq = state.seq || 0;
    const runMove = () => {
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      if (!state || myEpoch !== controllerEpoch || state.roundNumber !== myRound || (state.seq || 0) !== mySeq || state.turn !== seat) return;
      if (seatKinds[seat] !== 'ai' && playMode !== 'solo' && playMode !== 'puzzle') return;
      const vis = EC.getVisibleState(state, seat);
      if (state.phase === 'bid1') {
        const act = AI.chooseBid(vis, aiLv);
        EC.applyBid1(state, seat, act);
      } else if (state.phase === 'discard') {
        const card = AI.chooseDiscard(vis, aiLv);
        EC.applyDiscard(state, seat, card);
      } else if (state.phase === 'bid2') {
        const act = AI.chooseBid(vis, aiLv);
        EC.applyBid2(state, seat, act);
      } else if (state.phase === 'play') {
        const prevLen = state.tricksPlayed.length;
        const card = AI.choosePlay(vis, aiLv);
        EC.applyPlay(state, seat, card);
        if (state.tricksPlayed.length > prevLen) {
          holdTrickBriefly(state.lastTrick);
          return;
        }
      }
      if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
      renderAll();
      maybeAdvanceTurn();
    };
    aiPendingRun = runMove;
    setAiWaitingFlag(true);
    aiTimer = setTimeout(runMove, delay);
  }

  function holdTrickBriefly(trick) {
    displayTrickOverride = trick;
    renderAll();
    if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
    const myEpoch = controllerEpoch;
    const myRound = state ? state.roundNumber : -1;
    if (trickHoldTimer) { clearTimeout(trickHoldTimer); trickHoldTimer = null; }
    const finishHold = () => {
      trickHoldTimer = null;
      trickHoldRun = null;
      setAiWaitingFlag(false);
      if (!state || myEpoch !== controllerEpoch || state.roundNumber !== myRound) return;
      displayTrickOverride = null;
      renderAll();
      maybeAdvanceTurn();
    };
    trickHoldRun = finishHold;
    setAiWaitingFlag(true);
    trickHoldTimer = setTimeout(finishHold, currentSpeedTiming().hold);
  }

  function recordFinishedRound() {
    if (!state || !state.result || activePuzzle) return;
    if (state._recorded) return;
    state._recorded = true;
    const isMulti = isMultiMode();
    const sc = loadScore(isMulti);
    sc.rounds += 1;
    sc.points[state.result.winnerTeam] += state.result.points;
    if (state.result.euchred) sc.euchres[state.result.winnerTeam] += 1;
    if (state.matchWinner >= 0) sc.matchesWon[state.matchWinner] += 1;
    saveScore(isMulti, sc);
  }

  function showPassCurtain(seat) {
    const el = $('passCurtain');
    if (!el) return;
    $('curtainTitle').textContent = t('curtainTitle', { name: seatBaseLabel(seat) });
    $('curtainDesc').textContent = t('curtainDesc');
    el.hidden = false;
  }

  function commitHumanBid1(action) {
    if (!state || state.phase !== 'bid1' || !isHumanTurn()) return;
    if (activePuzzle && activePuzzle.expectedAction) {
      const ok = action.type === activePuzzle.expectedAction.type &&
        (activePuzzle.expectedAction.alone == null || Boolean(action.alone) === Boolean(activePuzzle.expectedAction.alone));
      showToast(ok ? t('puzzleSolved', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en })
        : t('puzzleRetry', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en }), 3800);
      if (!ok) return;
    }
    if (playMode === 'p2p' && !p2pIsHost) {
      if (pendingP2PAction) return;
      pendingP2PAction = true;
      transport.sendTo(transport.hostPeerId, {
        type: 'action_bid1', seat: p2pMySeat, action,
        reqId: nextReqId(), seq: state.seq || 0, roundNumber: state.roundNumber, controllerEpoch: state.controllerEpoch || 0
      });
      return;
    }
    pushUndo();
    EC.applyBid1(state, state.turn, action);
    lastEvalSnapshot = null;
    if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
    renderAll();
    maybeAdvanceTurn();
  }

  function commitHumanBid2(action) {
    if (!state || state.phase !== 'bid2' || !isHumanTurn()) return;
    if (activePuzzle && activePuzzle.expectedAction) {
      const ok = action.type === activePuzzle.expectedAction.type &&
        (activePuzzle.expectedAction.suit == null || action.suit === activePuzzle.expectedAction.suit);
      showToast(ok ? t('puzzleSolved', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en })
        : t('puzzleRetry', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en }), 3800);
      if (!ok) return;
    }
    if (playMode === 'p2p' && !p2pIsHost) {
      if (pendingP2PAction) return;
      pendingP2PAction = true;
      transport.sendTo(transport.hostPeerId, {
        type: 'action_bid2', seat: p2pMySeat, action,
        reqId: nextReqId(), seq: state.seq || 0, roundNumber: state.roundNumber, controllerEpoch: state.controllerEpoch || 0
      });
      return;
    }
    pushUndo();
    EC.applyBid2(state, state.turn, action);
    lastEvalSnapshot = null;
    if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
    renderAll();
    maybeAdvanceTurn();
  }

  function commitHumanCard(cardId) {
    if (!state || !isHumanTurn()) return;
    if (state.phase === 'discard') {
      if (activePuzzle && activePuzzle.expectedCard) {
        const expId = EC.parseCard(activePuzzle.expectedCard);
        const ok = cardId === expId;
        showToast(ok ? t('puzzleSolved', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en })
          : t('puzzleRetry', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en }), 3800);
        if (!ok) return;
      }
      if (playMode === 'p2p' && !p2pIsHost) {
        if (pendingP2PAction) return;
        pendingP2PAction = true;
        transport.sendTo(transport.hostPeerId, {
          type: 'action_discard', seat: p2pMySeat, card: cardId,
          reqId: nextReqId(), seq: state.seq || 0, roundNumber: state.roundNumber, controllerEpoch: state.controllerEpoch || 0
        });
        return;
      }
      pushUndo();
      EC.applyDiscard(state, state.turn, cardId);
      selectedCard = null;
      hintedCard = null;
      lastEvalSnapshot = null;
      if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
      renderAll();
      maybeAdvanceTurn();
      return;
    }
    if (state.phase === 'play') {
      const legal = EC.getLegalCards(state, state.turn);
      if (!legal.includes(cardId)) {
        const ls = state.currentTrick.length ? EC.effectiveSuit(state.currentTrick[0].card, state.trump) : -1;
        showToast(t('mustFollowEff', { s: suitSym(ls) }));
        return;
      }
      if (activePuzzle && activePuzzle.expectedCard) {
        const expId = EC.parseCard(activePuzzle.expectedCard);
        const ok = cardId === expId;
        showToast(ok ? t('puzzleSolved', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en })
          : t('puzzleRetry', { hint: activePuzzle.hint[lang] || activePuzzle.hint.en }), 3800);
        if (!ok) return;
      }
      if (playMode === 'p2p' && !p2pIsHost) {
        if (pendingP2PAction) return;
        pendingP2PAction = true;
        transport.sendTo(transport.hostPeerId, {
          type: 'action_play', seat: p2pMySeat, card: cardId,
          reqId: nextReqId(), seq: state.seq || 0, roundNumber: state.roundNumber, controllerEpoch: state.controllerEpoch || 0
        });
        return;
      }
      pushUndo();
      const prevLen = state.tricksPlayed.length;
      EC.applyPlay(state, state.turn, cardId);
      selectedCard = null;
      hintedCard = null;
      lastEvalSnapshot = null;
      if (state.tricksPlayed.length > prevLen) {
        holdTrickBriefly(state.lastTrick);
        return;
      }
      if (playMode === 'p2p' && p2pIsHost) broadcastP2PState();
      renderAll();
      maybeAdvanceTurn();
    }
  }

  // ---- Evaluation ("◎ Eval") ----
  function computeEval(seat) {
    if (!state || seat < 0 || !canUseEvalForSeat(seat) || isPassCurtainActive()) {
      lastEvalSnapshot = null;
      hintedCard = null;
      return;
    }
    if (state.phase === 'roundEnd' || state.phase === 'misdeal' || state.turn !== seat) {
      return;
    }
    const vis = EC.getVisibleState(state, seat);
    lastEvalSnapshot = AI.evaluatePosition(vis, prefs.aiLevel || 4);
    if (lastEvalSnapshot.summary && lastEvalSnapshot.summary.bestCard != null) {
      hintedCard = lastEvalSnapshot.summary.bestCard;
    }
  }

  function toggleEval() {
    const vs = viewerSeat();
    if (!canUseEvalForSeat(vs)) {
      showToast(t('evalDisabledMulti'));
      return;
    }
    if (isPassCurtainActive()) {
      showToast(t('curtainDesc'));
      return;
    }
    evalEnabled = !evalEnabled;
    if (evalEnabled) {
      computeEval(vs);
      switchSideOrMobileTab('eval');
      showToast(t('evalTitle') + ' · ' + t('evalOn'));
    } else {
      hintedCard = null;
      lastEvalSnapshot = null;
      showToast(t('evalTitle') + ' · ' + t('evalOff'));
    }
    renderAll();
  }

  // ---- Rendering ----
  function bowerBadgeHTML(cardId, trump) {
    if (trump < 0) return '';
    if (EC.isRightBower(cardId, trump)) return '<span class="bower-badge rb">RB</span>';
    if (EC.isLeftBower(cardId, trump)) return '<span class="bower-badge lb">LB</span>';
    return '';
  }

  function renderAll() {
    if (!state) return;
    renderHeader();
    renderMetaBar();
    renderSeats();
    renderCenter();
    renderBiddingPanels();
    renderPlayerHand();
    renderActions();
    renderScoreboard();
    renderTracker();
    renderMoveLog();
    renderEvalPanel();
    renderResultOverlay();
    renderPuzzleBanner();
  }

  function formatEvalCandidateLabel(c) {
    if (!c) return '';
    if (c.card != null) return EC.formatCard(c.card);
    if (c.action === 'pass') return t('passCall');
    if (c.action === 'order') {
      const base = c.isSelfDealer ? t('pickUp') : t('orderUp');
      const s = c.suit != null ? (' ' + suitSym(c.suit)) : '';
      return base + s + (c.alone ? (' ★ ' + t('tagAlone')) : '');
    }
    if (c.action === 'call') {
      const base = t('callSuit', { s: suitSym(c.suit) });
      return base + (c.alone ? (' ★ ' + t('tagAlone')) : '');
    }
    return c.label || '';
  }

  function formatEvalTag(tag) {
    if (!tag) return '';
    const key = 'evalTag_' + tag;
    const dict = messages[lang] || messages.en;
    return dict[key] || messages.en[key] || tag;
  }

  function renderHeader() {
    const badge = $('modeBadge');
    if (badge) {
      const m = { solo: 'modeSolo', local: 'modeLocal', p2p: 'modeP2P', spectate: 'modeSpectate', puzzle: 'modePuzzle' };
      badge.textContent = t(m[playMode] || 'modeSolo');
    }
    const evalBtn = $('evalToggleBtn');
    if (evalBtn) evalBtn.setAttribute('aria-pressed', String(evalEnabled));
    const mqEval = $('mqEvalBtn');
    if (mqEval) mqEval.setAttribute('aria-pressed', String(evalEnabled));
    const undoBtn = $('undoBtn');
    const redoBtn = $('redoBtn');
    const mqUndo = $('mqUndoBtn');
    const canClientRequestUndo = playMode === 'p2p' && !p2pIsHost && Boolean(state && (state.bids1.length > 0 || state.bids2.length > 0 || state.playedCards.length > 0));
    const undoDisabled = !canClientRequestUndo && undoStack.length === 0;
    if (undoBtn) undoBtn.disabled = undoDisabled;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
    if (mqUndo) mqUndo.disabled = undoDisabled;
  }

  function renderMetaBar() {
    const r = state.rules;
    const ruleParts = [r.deckSize === 32 ? '32' : '24', t('firstTo', { n: r.targetScore })];
    const fullParts = [r.deckSize === 32 ? t('deck32Label') : t('deck24Label'), t('firstTo', { n: r.targetScore })];
    if (r.stickTheDealer) {
      ruleParts.push(t('ruleStickShort'));
      fullParts.push(t('ruleStickDealer'));
    }
    if (r.canadianLoner) {
      ruleParts.push(t('ruleCanadianShort'));
      fullParts.push(t('ruleCanadianLoner'));
    }
    const rt = $('ruleTag');
    rt.textContent = ruleParts.join(' · ');
    rt.title = fullParts.join(' · ');
    $('roundTag').textContent = `${t('roundLabel', { n: state.roundNumber })} · ${t('dealerShort', { s: seatLabel(state.dealer) })}`;
    const tt = $('trumpTag');
    if (state.trump >= 0) {
      tt.textContent = t('trumpLabel', { s: suitSym(state.trump) }) + (state.goingAlone ? ' ★' : '');
      tt.classList.add('active');
    } else {
      tt.textContent = t('biddingStatus');
      tt.classList.remove('active');
    }
    $('tricksTag').textContent = `NS ${state.tricksWon[0]} – ${state.tricksWon[1]} EW`;

    const cb = $('cryptoBadge');
    if (p2pCryptoVerifiedText) { cb.hidden = false; cb.textContent = p2pCryptoVerifiedText; }
    else cb.hidden = true;

    const hb = $('hostAiBadge');
    if (playMode === 'p2p' && seatKinds.includes('ai')) { hb.hidden = false; hb.textContent = t('hostAiLabel'); }
    else hb.hidden = true;
  }

  function renderSeats() {
    for (let s = 0; s < 4; s++) {
      const box = $('seat' + s);
      if (!box) continue;
      box.classList.toggle('active-turn', state.turn === s && state.phase !== 'roundEnd');
      box.classList.toggle('sitting-out', state.sittingOutSeat === s);
      $('seat' + s + 'Name').textContent = seatLabel(s);
      $('seat' + s + 'Role').textContent = (playMode === 'p2p' && s === p2pMySeat) ? t('roleHuman') : (seatKinds[s] === 'human' ? t('roleHuman') : t('roleAI'));

      const tagEl = $('seat' + s + 'Tag');
      const tags = [];
      if (state.dealer === s) tags.push(t('tagDealer'));
      if (state.makerSeat === s) tags.push(state.goingAlone ? t('tagAlone') : t('tagMaker'));
      if (state.sittingOutSeat === s) tags.push(t('tagSitOut'));
      if (tags.length) { tagEl.hidden = false; tagEl.textContent = tags.join('·'); }
      else tagEl.hidden = true;

      // Latest call label
      let callTxt = '';
      const b2 = state.bids2.filter(b => b.seat === s).pop();
      const b1 = state.bids1.filter(b => b.seat === s).pop();
      if (b2) callTxt = b2.action === 'pass' ? 'P' : (suitSym(b2.suit) + (b2.alone ? '★' : ''));
      else if (b1) callTxt = b1.action === 'pass' ? 'P' : ('↑' + suitSym(EC.suitOf(state.upcard)) + (b1.alone ? '★' : ''));
      $('seat' + s + 'LastCall').textContent = callTxt;

      const cnt = s === state.sittingOutSeat ? 0 : (state.hands[s] ? state.hands[s].length : 0);
      $('seat' + s + 'Count').textContent = String(cnt);

      const backs = $('seat' + s + 'Backs');
      if (backs) {
        backs.replaceChildren();
        for (let i = 0; i < cnt; i++) {
          const sp = document.createElement('span');
          sp.className = 'pcard-mini-back';
          backs.appendChild(sp);
        }
      }
    }
  }

  function renderCenter() {
    const banner = $('turnBanner');
    if (state.phase === 'roundEnd') banner.textContent = outcomeText(state.result);
    else if (state.phase === 'misdeal') banner.textContent = t('outcomeMisdeal');
    else if (state.phase === 'discard' && isHumanTurn()) banner.textContent = t('discardPrompt');
    else if (isHumanTurn()) banner.textContent = t('yourTurn');
    else if (state.turn >= 0) banner.textContent = t('aiThinking', { name: seatLabel(state.turn) });
    else banner.textContent = '';

    // Upcard Display during bidding / discard
    const upBox = $('upcardDisplay');
    const showUp = state.phase === 'bid1' || state.phase === 'discard' || state.phase === 'bid2';
    upBox.hidden = !showUp;
    if (showUp) {
      const slot = $('upcardSlot');
      const faceDown = state.phase === 'bid2';
      slot.innerHTML = PC.renderCardSVG(state.upcard, { fourColor: prefs.fourColor, faceDown }) +
        (!faceDown ? '<span class="bower-badge up">UP</span>' : '');
      const uSuit = EC.suitOf(state.upcard);
      $('upcardMeta').textContent = faceDown
        ? t('turnedDownNote', { s: suitSym(uSuit) })
        : `${EC.formatCard(state.upcard)} (${seatLabel(state.dealer)})`;
    }

    // Current Trick Compass
    const compass = $('trickCompass');
    const activeTrick = displayTrickOverride ? displayTrickOverride.cards : state.currentTrick;
    const winSeat = displayTrickOverride ? displayTrickOverride.winner : (activeTrick.length ? EC.trickWinnerSeat(activeTrick, state.trump) : -1);
    compass.hidden = state.phase === 'bid1' || state.phase === 'bid2';
    for (let s = 0; s < 4; s++) {
      const slot = $('trickSlot' + s);
      if (!slot) continue;
      const play = activeTrick.find(c => c.seat === s);
      slot.classList.toggle('winner', Boolean(play && play.seat === winSeat));
      slot.innerHTML = play
        ? (PC.renderCardSVG(play.card, { fourColor: prefs.fourColor }) + bowerBadgeHTML(play.card, state.trump))
        : '';
    }

    $('centerMeta').textContent = state.phase === 'play'
      ? t('trickProgress', { n: Math.min(5, state.tricksPlayed.length + (displayTrickOverride ? 0 : 1)), total: 5 })
      : (state.dealerPickedUp ? t('kittyCount', { n: state.rules.deckSize - 20 }) : '');

    // Mobile Eval 1-line hint bar (tap to open full Eval tab)
    const meb = $('mobileEvalBar');
    if (evalEnabled && !isPassCurtainActive() && lastEvalSnapshot && lastEvalSnapshot.candidates?.length && state.phase !== 'roundEnd') {
      const best = lastEvalSnapshot.candidates[0];
      const bestLabel = formatEvalCandidateLabel(best);
      const evStr = (best.ev >= 0 ? '+' : '') + best.ev.toFixed(2);
      meb.hidden = false;
      meb.textContent = `◎ ${t('evalBest', { label: bestLabel, ev: evStr })}`;
    } else {
      meb.hidden = true;
    }
  }

  function renderBiddingPanels() {
    const b1 = $('bid1Panel');
    const b2 = $('bid2Panel');
    const showB1 = state.phase === 'bid1' && isHumanTurn();
    const showB2 = state.phase === 'bid2' && isHumanTurn();
    b1.hidden = !showB1;
    b2.hidden = !showB2;

    if (showB1) {
      const isSelfDealer = state.turn === state.dealer;
      const mustAlone = Boolean(state.rules.canadianLoner && state.turn === EC.partnerOf(state.dealer));
      const orderBtn = $('bid1OrderBtn');
      orderBtn.textContent = isSelfDealer ? t('pickUp') : t('orderUp');
      orderBtn.disabled = mustAlone;
      $('bid1Note').textContent = mustAlone ? t('canadianForcedNote') : '';
      orderBtn.classList.toggle('recommended', Boolean(evalEnabled && lastEvalSnapshot?.candidates?.[0]?.action === 'order' && !lastEvalSnapshot.candidates[0].alone));
      $('bid1AloneBtn').classList.toggle('recommended', Boolean(evalEnabled && lastEvalSnapshot?.candidates?.[0]?.action === 'order' && lastEvalSnapshot.candidates[0].alone));
      $('bid1PassBtn').classList.toggle('recommended', Boolean(evalEnabled && lastEvalSnapshot?.candidates?.[0]?.action === 'pass'));
    }

    if (showB2) {
      const forced = Boolean(state.rules.stickTheDealer && state.bidTurnCount === 3 && state.turn === state.dealer);
      $('bid2PassBtn').disabled = forced;
      $('bid2Note').textContent = forced ? t('stickForcedNote') : t('turnedDownNote', { s: suitSym(state.turnedDownSuit) });
      document.querySelectorAll('#bid2SuitRow .suit-btn').forEach(btn => {
        const s = Number(btn.dataset.suit);
        btn.disabled = s === state.turnedDownSuit;
        btn.classList.toggle('recommended', Boolean(evalEnabled && lastEvalSnapshot?.candidates?.[0]?.action === 'call' && lastEvalSnapshot.candidates[0].suit === s));
      });
    }
  }

  function renderPlayerHand() {
    const wrap = $('playerHand');
    wrap.replaceChildren();
    const vs = viewerSeat();
    const hideCurtain = isPassCurtainActive();
    if (vs < 0 || hideCurtain || !state.hands[vs]) {
      $('phaseHint').textContent = '';
      return;
    }
    const sorted = EC.sortHand(state.hands[vs], state.trump, prefs.sortMode);
    const myTurn = isHumanTurn();
    const legal = state.phase === 'play' && myTurn ? EC.getLegalCards(state, vs) : sorted;
    const canPick = myTurn && (state.phase === 'play' || state.phase === 'discard');

    for (const c of sorted) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isLegal = state.phase === 'discard' || legal.includes(c);
      btn.className = 'card-btn' +
        (selectedCard === c ? ' selected' : '') +
        (hintedCard === c && evalEnabled ? ' hinted' : '') +
        (canPick && !isLegal ? ' illegal' : '');
      btn.dataset.card = String(c);
      btn.setAttribute('aria-label', EC.formatCard(c));
      btn.innerHTML = PC.renderCardSVG(c, {
        fourColor: prefs.fourColor,
        selected: selectedCard === c,
        hinted: hintedCard === c && evalEnabled
      }) + bowerBadgeHTML(c, state.trump);
      btn.onclick = () => {
        if (!canPick) {
          showToast(state.phase === 'bid1' || state.phase === 'bid2' ? t('biddingStatus') : t('yourTurn'));
          return;
        }
        if (!isLegal) {
          const ls = state.currentTrick.length ? EC.effectiveSuit(state.currentTrick[0].card, state.trump) : -1;
          showToast(t('mustFollowEff', { s: suitSym(ls) }));
          return;
        }
        if (selectedCard === c) {
          commitHumanCard(c);
        } else {
          selectedCard = c;
          renderPlayerHand();
          renderActions();
        }
      };
      wrap.appendChild(btn);
    }

    const hintEl = $('phaseHint');
    if (selectedCard != null) {
      const lbTag = EC.isRightBower(selectedCard, state.trump) ? ' (RB)' : EC.isLeftBower(selectedCard, state.trump) ? ' (LB→' + suitSym(state.trump) + ')' : '';
      hintEl.textContent = EC.formatCard(selectedCard) + lbTag;
    } else if (state.phase === 'discard' && myTurn) {
      hintEl.textContent = t('discardPrompt');
    } else {
      hintEl.textContent = '';
    }
  }

  function renderActions() {
    const actionsRow = $('handActions');
    const isBidding = state.phase === 'bid1' || state.phase === 'bid2';
    if (actionsRow) actionsRow.hidden = isBidding;

    const act = $('actionBtn');
    const clr = $('clearSelBtn');
    const sortBtn = $('sortBtn');
    sortBtn.textContent = prefs.sortMode === 'suit' ? t('sortSuit') : t('sortRank');

    if (state.phase === 'roundEnd' && resultHiddenForReview) {
      act.textContent = t('viewResult');
      act.disabled = false;
      clr.disabled = true;
      return;
    }
    if (state.phase === 'misdeal') {
      act.textContent = t('nextRound');
      act.disabled = false;
      clr.disabled = true;
      return;
    }
    const myTurn = isHumanTurn();
    if (state.phase === 'discard') {
      act.textContent = t('discardAction');
      act.disabled = !myTurn || selectedCard == null;
      clr.disabled = selectedCard == null;
    } else {
      act.textContent = t('play');
      act.disabled = !(myTurn && state.phase === 'play' && selectedCard != null);
      clr.disabled = selectedCard == null;
    }
  }

  function renderScoreboard() {
    $('targetScoreTag').textContent = t('firstTo', { n: state.rules.targetScore });
    const isMulti = isMultiMode();
    const sc = loadScore(isMulti);
    $('scoreScopeNote').textContent = isMulti
      ? `${t('scoreMulti')} · ${sc.rounds}R · W ${sc.matchesWon[0]}-${sc.matchesWon[1]}`
      : `${t('scoreSolo')} · ${sc.rounds}R · W ${sc.matchesWon[0]}-${sc.matchesWon[1]}`;

    const grid = $('scoreboardGrid');
    grid.innerHTML =
      `<div class="sb-cell ns"><span class="sb-label">${teamLabel(0)}</span><strong class="sb-score">${state.matchScores[0]} / ${state.rules.targetScore}</strong><span class="sb-sub">${t('winsShort', { n: sc.matchesWon[0] })} · +${sc.points[0]} · E:${sc.euchres[0]}</span></div>` +
      `<div class="sb-cell ew"><span class="sb-label">${teamLabel(1)}</span><strong class="sb-score">${state.matchScores[1]} / ${state.rules.targetScore}</strong><span class="sb-sub">${t('winsShort', { n: sc.matchesWon[1] })} · +${sc.points[1]} · E:${sc.euchres[1]}</span></div>`;
  }

  function renderTracker() {
    const matrix = $('deckMatrix');
    matrix.replaceChildren();
    const faces = EC.deckFaces(state.rules.deckSize);
    const colsClass = state.rules.deckSize === 32 ? ' cols-8' : '';
    $('trackerTitle').textContent = `${t('trackerDeckTitle')} (${state.rules.deckSize})`;

    const suitOrder = state.trump >= 0
      ? [state.trump, ...[0, 1, 2, 3].filter(s => s !== state.trump)]
      : [3, 2, 1, 0];

    const vs = viewerSeat();
    const hideMine = playMode === 'spectate' || isPassCurtainActive();
    const mySet = new Set(!hideMine && vs >= 0 && state.hands[vs] ? state.hands[vs] : []);
    const playedSet = new Set(state.playedCards);
    const vis = EC.getVisibleState(state, vs >= 0 ? vs : 0);

    let unseenCount = 0;
    for (const s of suitOrder) {
      const row = document.createElement('div');
      row.className = 'dm-row' + colsClass;
      const sh = document.createElement('span');
      sh.className = `dm-suit s${s}${state.trump === s ? ' is-trump' : ''}`;
      sh.textContent = suitSym(s);
      row.appendChild(sh);

      for (const f of faces) {
        const cid = EC.makeCard(s, f);
        const cell = document.createElement('span');
        const isRB = EC.isRightBower(cid, state.trump);
        const isLB = EC.isLeftBower(cid, state.trump);
        const isPlayed = playedSet.has(cid);
        const isMine = mySet.has(cid);
        const isUp = state.upcard === cid && (state.phase === 'bid1' || (state.dealerPickedUp && !isPlayed));
        const isDisc = vis.knownDiscard === cid;

        let cls = 'dm-cell';
        if (prefs.fourColor) cls += ` four-c${s}`;
        else if (s === 1 || s === 2) cls += ' red';
        if (isPlayed) cls += ' played';
        else if (isDisc) cls += ' discard';
        else if (isMine) cls += ' mine';
        else if (isUp) cls += ' upcard';
        else unseenCount++;
        if (isRB) cls += ' is-rb';
        if (isLB) cls += ' is-lb';

        cell.className = cls;
        cell.textContent = PC.FACE_LABELS[f];
        if (isRB) cell.innerHTML += '<i class="dm-micro rb">RB</i>';
        else if (isLB) cell.innerHTML += '<i class="dm-micro lb">LB</i>';
        row.appendChild(cell);
      }
      matrix.appendChild(row);
    }

    $('trackerSummary').textContent = t('trackerSummaryText', { played: state.playedCards.length, unseen: unseenCount });
    const mw = $('trackerLegendMineWrap');
    if (mw) mw.hidden = hideMine;

    // Void matrix (by effectiveSuit)
    const vm = $('voidMatrix');
    vm.replaceChildren();
    for (let s = 0; s < 4; s++) {
      const cell = document.createElement('div');
      cell.className = 'vm-cell';
      const voids = state.voidSuits[s].map(suitSym).join(' ') || '—';
      cell.innerHTML = `<strong>${seatLabel(s)}</strong><span>${voids}</span>`;
      vm.appendChild(cell);
    }

    // Bidding history
    const bh = $('bidHistoryWrap');
    bh.replaceChildren();
    const lines = [];
    if (state.bids1.length) {
      lines.push(t('bidRoundShort', { n: 1 }) + ': ' + state.bids1.map(b => `${seatLabel(b.seat)}:${b.action === 'pass' ? t('passShort') : (suitSym(EC.suitOf(state.upcard)) + (b.alone ? '★' : ''))}`).join(' · '));
    }
    if (state.bids2.length) {
      lines.push(t('bidRoundShort', { n: 2 }) + ': ' + state.bids2.map(b => `${seatLabel(b.seat)}:${b.action === 'pass' ? t('passShort') : (suitSym(b.suit) + (b.alone ? '★' : ''))}`).join(' · '));
    }
    for (const ln of lines) {
      const d = document.createElement('div');
      d.className = 'bh-row';
      d.textContent = ln;
      bh.appendChild(d);
    }
  }

  function renderMoveLog() {
    const ol = $('moveLog');
    ol.replaceChildren();
    for (const tr of state.tricksPlayed) {
      const li = document.createElement('li');
      const plays = tr.cards.map(c => `${seatLabel(c.seat)}:${EC.formatCard(c.card)}`).join(' → ');
      li.textContent = `${t('trickShort', { n: tr.trickNo })}: ${plays} [${seatLabel(tr.winner)}]`;
      ol.appendChild(li);
    }
  }

  function renderEvalPanel() {
    const pill = $('evalStatusTag');
    const body = $('evalBody');
    const vs = viewerSeat();
    if (!canUseEvalForSeat(vs)) {
      pill.textContent = t('evalOff');
      pill.classList.remove('on');
      pill.setAttribute('aria-pressed', 'false');
      pill.disabled = true;
      pill.title = t('evalDisabledMulti');
      body.innerHTML = `<p class="eval-empty">${t('evalDisabledMulti')}</p>`;
      return;
    }
    pill.disabled = false;
    pill.textContent = evalEnabled ? t('evalOn') : t('evalOff');
    pill.classList.toggle('on', evalEnabled);
    pill.setAttribute('aria-pressed', String(evalEnabled));
    pill.title = `${t('evalTitle')} — ${evalEnabled ? t('evalOn') : t('evalOff')}`;
    pill.setAttribute('aria-label', pill.title);
    if (!evalEnabled) {
      body.innerHTML = `<p class="eval-empty">${t('evalPrompt')}</p>`;
      return;
    }
    if (isPassCurtainActive()) {
      body.innerHTML = `<p class="eval-empty">${t('curtainDesc')}</p>`;
      return;
    }
    if (!lastEvalSnapshot && isHumanTurn()) computeEval(vs);
    if (!lastEvalSnapshot || !lastEvalSnapshot.candidates || !lastEvalSnapshot.candidates.length) {
      body.innerHTML = `<p class="eval-empty">${t('aiThinking', { name: seatLabel(state.turn >= 0 ? state.turn : 0) })}</p>`;
      return;
    }
    body.replaceChildren();
    const best = lastEvalSnapshot.candidates[0];
    const bestLabel = formatEvalCandidateLabel(best);
    const bestEvStr = (best.ev >= 0 ? '+' : '') + best.ev.toFixed(2);
    const sum = document.createElement('div');
    sum.className = 'eval-summary-box';
    sum.textContent = t('evalBest', { label: bestLabel, ev: bestEvStr });
    body.appendChild(sum);
    lastEvalSnapshot.candidates.forEach((c, idx) => {
      const row = document.createElement('div');
      row.className = 'eval-row' + (idx === 0 ? ' best' : '');
      const lbl = formatEvalCandidateLabel(c);
      const extra = c.expTricks != null ? (' · ' + t('evalTricksUnit', { n: c.expTricks.toFixed(1) })) : '';
      const tagText = formatEvalTag(c.tag);
      const spLabel = document.createElement('span');
      spLabel.textContent = lbl + extra;
      const spTag = document.createElement('span');
      spTag.className = 'eval-tag';
      spTag.textContent = tagText;
      const spEv = document.createElement('span');
      spEv.className = 'eval-ev';
      spEv.textContent = (c.ev >= 0 ? '+' : '') + c.ev.toFixed(2);
      row.append(spLabel, spTag, spEv);
      body.appendChild(row);
    });
  }

  function outcomeText(res) {
    if (!res) return '';
    if (res.outcome === 'misdeal') return t('outcomeMisdeal');
    if (res.outcome === 'loneMarch') return t('outcomeLoneMarch');
    if (res.outcome === 'march') return t('outcomeMarch');
    if (res.outcome === 'made') return t('outcomeMade');
    return t('outcomeEuchred', { pts: res.points });
  }

  function renderResultOverlay() {
    const ov = $('roundResult');
    if (state.phase !== 'roundEnd' || resultHiddenForReview) {
      ov.hidden = true;
      return;
    }
    ov.hidden = false;
    $('resultHeadline').textContent = state.matchWinner >= 0
      ? t('matchWon', { team: teamLabel(state.matchWinner) })
      : outcomeText(state.result);
    $('resultSub').textContent = `${t('trumpLabel', { s: suitSym(state.trump) })} · ${seatLabel(state.makerSeat)} (${state.goingAlone ? t('tagAlone') : t('tagMaker')}) · ${state.tricksWon[0]}-${state.tricksWon[1]}`;

    const rc = $('resultCrypto');
    if (p2pCryptoVerifiedText) { rc.hidden = false; rc.textContent = p2pCryptoVerifiedText; }
    else rc.hidden = true;

    $('resultBreakdown').textContent = outcomeText(state.result);
    $('resultScores').innerHTML =
      `<div class="rs-box"><span>${teamLabel(0)}</span><strong>${state.matchScores[0]}</strong></div>` +
      `<div class="rs-box"><span>${teamLabel(1)}</span><strong>${state.matchScores[1]}</strong></div>`;

    const sd = $('showdownDetails');
    sd.innerHTML = [0, 1, 2, 3].map(s => {
      const srcHand = Array.isArray(state.initialHands?.[s]) && state.initialHands[s].length ? state.initialHands[s] : (state.hands?.[s] || []);
      const cards = srcHand.filter(c => c >= 0).map(c => EC.formatCard(c)).join(' ');
      return `<div class="sh-row"><strong>${seatLabel(s)}:</strong> ${cards}</div>`;
    }).join('');
    $('resultNextBtn').textContent = state.matchWinner >= 0 ? t('newMatch') : t('nextRound');
  }

  function renderPuzzleBanner() {
    const pb = $('puzzleBanner');
    if (!activePuzzle) { pb.hidden = true; return; }
    pb.hidden = false;
    $('puzzleTitle').textContent = `${activePuzzle.title[lang] || activePuzzle.title.en} — ${activePuzzle.desc[lang] || activePuzzle.desc.en}`;
  }

  // ---- Mode & Rules Modal ----
  function openModeDialog() {
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === (playMode === 'puzzle' ? 'solo' : playMode));
    });
    $('rTargetScore').value = String(prefs.rules.targetScore);
    $('rDeckSize').value = String(prefs.rules.deckSize);
    $('rEuchreAlonePts').value = String(prefs.rules.euchreAlonePts);
    $('rStickDealer').checked = Boolean(prefs.rules.stickTheDealer);
    $('rCanadianLoner').checked = Boolean(prefs.rules.canadianLoner);
    $('assistPolicySelect').value = prefs.assistPolicy || 'all';
    $('feltSelect').value = prefs.felt;
    $('fourColorToggle').checked = Boolean(prefs.fourColor);
    $('p2pLobbyBox').hidden = playMode !== 'p2p';
    renderSeatConfig();
    $('modeDialog').showModal();
  }

  function renderSeatConfig() {
    const box = $('seatConfigBox');
    box.replaceChildren();
    for (let s = 0; s < 4; s++) {
      const row = document.createElement('div');
      row.className = 'seat-cfg-row';
      const lbl = document.createElement('span');
      lbl.textContent = seatLabel(s);
      const sel = document.createElement('select');
      sel.className = 'ctrl-select';
      sel.style.height = '28px';
      sel.innerHTML = `<option value="human">${t('roleHuman')}</option>` +
        [1, 2, 3, 4, 5, 6].map(n => `<option value="ai-${n}">${t('roleAI')} Lv.${n}</option>`).join('');
      sel.value = seatKinds[s] === 'human' ? 'human' : ('ai-' + (seatLevels[s] || prefs.aiLevel || 4));
      sel.onchange = () => {
        if (sel.value === 'human') seatKinds[s] = 'human';
        else { seatKinds[s] = 'ai'; seatLevels[s] = Number(sel.value.split('-')[1]); }
      };
      row.append(lbl, sel);
      box.appendChild(row);
    }
  }

  function applyModeSettings() {
    const activeSeg = document.querySelector('#modeSegRow .seg-btn.active');
    const chosenMode = activeSeg ? activeSeg.dataset.mode : 'solo';
    prefs.rules = EC.normalizeRules({
      targetScore: Number($('rTargetScore').value),
      deckSize: Number($('rDeckSize').value),
      euchreAlonePts: Number($('rEuchreAlonePts').value),
      stickTheDealer: $('rStickDealer').checked,
      canadianLoner: $('rCanadianLoner').checked
    });
    prefs.assistPolicy = $('assistPolicySelect').value;
    prefs.felt = $('feltSelect').value;
    prefs.fourColor = $('fourColorToggle').checked;
    applyAppearance();
    savePrefs();

    if (chosenMode === 'p2p') {
      playMode = 'p2p';
      $('p2pLobbyBox').hidden = false;
      showToast(t('createRoom') + ' / ' + t('joinRoom'));
      renderAll();
      return;
    }

    if (playMode === 'p2p' || playMode === 'spectate') {
      cleanup({ closeTransport: true, voluntary: true });
      $('p2pLeaveRow').hidden = true; $('p2pRoomInfo').hidden = true;
    }
    playMode = chosenMode;
    if (playMode === 'solo') {
      seatKinds = ['human', 'ai', 'ai', 'ai'];
    } else if (playMode === 'local' && seatKinds.filter(k => k === 'human').length < 2) {
      seatKinds = ['human', 'human', 'ai', 'ai'];
    }
    $('modeDialog').close();
    startNewRound({ resetMatch: true });
    showToast(t(playMode === 'local' ? 'modeLocal' : 'modeSolo'));
  }

  // ---- P2P Handlers ----
  function setupTransport(isHost, code, role) {
    if (!P2P) { showToast('P2P unavailable offline'); return; }
    cleanup({ closeTransport: true });
    p2pIsHost = isHost;
    p2pRoomCode = code || P2P.genRoomCode();
    const transMode = $('p2pTransportSelect').value || 'webrtc';
    transport = new P2P.PeerTransport({
      mode: transMode,
      roomCode: p2pRoomCode,
      isHost,
      role: role || 'player',
      onStatus: (st, info) => {
        const box = $('p2pRoomInfo');
        box.hidden = false;
        if (st === 'ready') {
          box.textContent = isHost ? t('roomCreated', { code: p2pRoomCode }) : t('joinedRoom', { code: p2pRoomCode });
          $('p2pLeaveRow').hidden = false;
          if (isHost) {
            playMode = 'p2p';
            p2pMySeat = 0;
            // Preserve user's #seatConfigBox choices while ensuring host seat 0 is human
            seatKinds[0] = 'human';
            startNewRound({ resetMatch: true });
          }
        } else {
          box.textContent = `P2P: ${st} (${info || ''})`;
        }
      },
      onPeerJoin: (peerId, r) => {
        if (!isHost) return;
        if (r === 'spectator') {
          broadcastP2PState();
          return;
        }
        const openSeat = seatKinds.findIndex((k, idx) => idx > 0 && ![...p2pPeerSeats.values()].includes(idx));
        if (openSeat < 0) return;
        if (p2pReconnectTimers.has(openSeat)) {
          clearTimeout(p2pReconnectTimers.get(openSeat));
          p2pReconnectTimers.delete(openSeat);
        }
        clearTimers();
        controllerEpoch += 1;
        if (state) EC.advanceControllerEpoch(state);
        p2pPeerSeats.set(peerId, openSeat);
        seatKinds[openSeat] = 'human';
        transport.sendTo(peerId, { type: 'seat_assign', seat: openSeat });
        broadcastP2PState();
        renderSeats();
      },
      onPeerLeave: (peerId, reason) => {
        if (!isHost) return;
        const seat = p2pPeerSeats.get(peerId);
        if (seat == null) return;
        p2pPeerSeats.delete(peerId);
        if (p2pReconnectTimers.has(seat)) {
          clearTimeout(p2pReconnectTimers.get(seat));
          p2pReconnectTimers.delete(seat);
        }
        if (reason === 'voluntary') {
          clearTimers();
          controllerEpoch += 1;
          if (state) EC.advanceControllerEpoch(state);
          seatKinds[seat] = 'ai';
          showToast(`${seatLabel(seat)} → AI`);
          maybeAdvanceTurn();
        } else {
          showToast(`${seatLabel(seat)} disconnected (90s window)`);
          const tid = setTimeout(() => {
            p2pReconnectTimers.delete(seat);
            if (![...p2pPeerSeats.values()].includes(seat)) {
              clearTimers();
              controllerEpoch += 1;
              if (state) EC.advanceControllerEpoch(state);
              seatKinds[seat] = 'ai';
              maybeAdvanceTurn();
            }
          }, P2P.RECONNECT_WINDOW_MS);
          p2pReconnectTimers.set(seat, tid);
        }
      },
      onMessage: (msg, fromPeer) => handleP2PMessage(msg, fromPeer)
    });
    transport.start();
  }

  function handleP2PMessage(msg, fromPeer) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'seat_assign' && Number.isInteger(msg.seat)) {
      p2pMySeat = msg.seat;
      playMode = 'p2p';
      renderAll();
      return;
    }
    if (msg.type === 'private_hand' && Number.isInteger(msg.seat) && msg.seat === p2pMySeat && Array.isArray(msg.hand) && state) {
      if (msg.roundNumber != null && msg.roundNumber !== state.roundNumber) return;
      state.hands[p2pMySeat] = msg.hand.slice();
      pendingP2PAction = false;
      renderAll();
      return;
    }
    if (msg.type === 'state_sync' && msg.state && !p2pIsHost) {
      const msgRound = Number.isInteger(msg.state.roundNumber) ? msg.state.roundNumber : 1;
      const msgSeq = Number.isInteger(msg.state.seq) ? msg.state.seq : 0;
      if (msgRound < p2pSyncedRound || (msgRound === p2pSyncedRound && msgSeq < p2pSyncedSeq)) {
        return;
      }
      const sameRound = Boolean(state && state.roundNumber === msgRound);
      p2pSyncedRound = msgRound;
      p2pSyncedSeq = msgSeq;
      pendingP2PAction = false;
      const myHand = (sameRound && Array.isArray(state.hands) && Array.isArray(state.hands[p2pMySeat])) ? state.hands[p2pMySeat] : [];
      const base = sameRound ? EC.cloneState(state) : EC.createRound({ rules: msg.state.rules, dealer: msg.state.dealer, roundNumber: msgRound });
      state = Object.assign(base, msg.state);
      if (!Array.isArray(msg.state.hands)) {
        const counts = Array.isArray(msg.state.handCounts) ? msg.state.handCounts : [0, 0, 0, 0];
        state.hands = [[], [], [], []].map((h, i) => i === p2pMySeat ? myHand : new Array(counts[i] || 0).fill(-1));
      }
      if (!Array.isArray(msg.state.initialHands)) state.initialHands = [[], [], [], []];
      if (!Array.isArray(msg.state.kitty)) state.kitty = [];
      if (!Array.isArray(msg.state.initialKitty)) state.initialKitty = [];
      if (msg.state.cryptoProofBundle && MP && typeof MP.verifyProofBundle === 'function') {
        try {
          const check = MP.verifyProofBundle(msg.state.cryptoProofBundle);
          p2pCryptoVerifiedText = check && check.ok ? t('cryptoVerified', { n: state.rules.deckSize }) : '';
        } catch {
          p2pCryptoVerifiedText = '';
        }
      } else if (msg.state.cryptoText) {
        p2pCryptoVerifiedText = msg.state.cryptoText;
      }
      renderAll();
      return;
    }
    if (p2pIsHost && (msg.type === 'action_bid1' || msg.type === 'action_bid2' || msg.type === 'action_discard' || msg.type === 'action_play')) {
      const senderSeat = p2pPeerSeats.get(fromPeer);
      if (!Number.isInteger(senderSeat) || senderSeat !== msg.seat || !state) return;
      const kind = msg.type.slice('action_'.length);
      const prevSeq = state.seq || 0;
      try {
        EC.applyAction(state, {
          kind,
          seat: senderSeat,
          action: msg.action,
          card: msg.card,
          reqId: msg.reqId,
          seq: msg.seq,
          roundNumber: msg.roundNumber,
          controllerEpoch: msg.controllerEpoch
        });
      } catch {
        return;
      }
      if ((state.seq || 0) !== prevSeq) {
        broadcastP2PState();
        renderAll();
        maybeAdvanceTurn();
      }
    } else if (msg.type === 'undo_request') {
      if (p2pIsHost && (!Number.isInteger(p2pPeerSeats.get(fromPeer)))) return;
      if (p2pIsHost && !undoStack.length) {
        transport?.broadcast({ type: 'undo_response', accept: false, empty: true });
        return;
      }
      $('undoReqDesc').textContent = t('undoRequestDesc', { name: seatBaseLabel(msg.fromSeat) });
      $('undoReqDialog').showModal();
    } else if (msg.type === 'undo_response') {
      if (p2pIsHost && (!Number.isInteger(p2pPeerSeats.get(fromPeer)))) return;
      pendingP2PAction = false;
      if (msg.accept) {
        if (p2pIsHost) { performUndo(); }
        else showToast(t('undoDone'));
      } else {
        showToast(msg.empty ? t('nothingToUndo') : t('undoDeclined'));
      }
    }
  }

  // ---- Share + QR + IO + Puzzles ----
  function currentShareUrl() {
    const u = new URL(location.href);
    u.search = '';
    u.hash = '';
    if (p2pRoomCode && playMode === 'p2p') u.searchParams.set('room', p2pRoomCode);
    if (activePuzzle) u.hash = 'puzzle=' + encodeURIComponent(activePuzzle.id);
    else {
      const r = prefs.rules;
      u.hash = `d=${r.deckSize}&t=${r.targetScore}&sd=${r.stickTheDealer ? 1 : 0}&ca=${r.canadianLoner ? 1 : 0}&ea=${r.euchreAlonePts}`;
    }
    return u.toString();
  }

  function openShareDialog() {
    const link = currentShareUrl();
    $('shareUrlInput').value = link;
    $('shareDesc').textContent = t('shareDescMain');
    const qrBox = $('shareQrBox');
    qrBox.replaceChildren();
    if (typeof window.QrEncode === 'function') {
      try {
        qrBox.innerHTML = window.QrEncode(link, 'M').toSvg({ pixelSize: 180, margin: 2 });
      } catch { /* ignore QR fallback */ }
    }
    $('shareNativeBtn').hidden = typeof navigator.share !== 'function';
    $('shareDialog').showModal();
  }

  function openIoDialog() {
    $('ioTextarea').value = EC.exportRecord(state);
    $('ioStatus').textContent = '';
    $('ioDialog').showModal();
  }

  function openPuzzleDialog() {
    const list = $('puzzleList');
    list.replaceChildren();
    for (const p of EC.PUZZLES) {
      const item = document.createElement('div');
      item.className = 'puzzle-item';
      const info = document.createElement('div');
      info.innerHTML = `<strong>${p.title[lang] || p.title.en}</strong><small>${p.desc[lang] || p.desc.en}</small>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'act-btn primary';
      btn.textContent = t('play');
      btn.onclick = () => {
        loadPuzzle(p.id);
        $('puzzleDialog').close();
      };
      item.append(info, btn);
      list.appendChild(item);
    }
    $('puzzleDialog').showModal();
  }

  function loadPuzzle(id) {
    const p = EC.PUZZLES.find(x => x.id === id);
    if (!p) return;
    activePuzzle = p;
    playMode = 'puzzle';
    seatKinds = ['human', 'ai', 'ai', 'ai'];
    startNewRound({ keepPuzzle: true, customState: p.createState() });
    showToast(p.title[lang] || p.title.en);
  }

  // ---- Wire DOM Events ----
  function wireEvents() {
    // Global fatal error safety net (never calls reload)
    window.addEventListener('error', ev => {
      const ov = $('fatalOverlay');
      if (ov && !$('fatalMsg').textContent) {
        $('fatalMsg').textContent = ev.message || 'Runtime error';
        ov.hidden = false;
      }
    });
    window.addEventListener('unhandledrejection', ev => {
      const ov = $('fatalOverlay');
      if (ov && !$('fatalMsg').textContent) {
        $('fatalMsg').textContent = String(ev.reason || 'Unhandled error');
        ov.hidden = false;
      }
    });
    $('fatalResetBtn').onclick = () => {
      storeRemove(STORAGE_KEY);
      location.replace(location.href);
    };
    $('fatalReloadBtn').onclick = () => location.replace(location.href);

    $('levelSelect').onchange = e => {
      prefs.aiLevel = Number(e.target.value);
      seatLevels = seatLevels.map(() => prefs.aiLevel);
      savePrefs();
      showToast(t('aiLevel', { n: prefs.aiLevel }));
    };

    $('shareBtn').onclick = openShareDialog;
    $('resultShareBtn').onclick = openShareDialog;
    $('help').onclick = () => $('helpDialog').showModal();
    $('close').onclick = () => $('helpDialog').close();
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => $(btn.dataset.close)?.close();
    });

    // Appearance sync
    for (const id of ['feltSelect', 'helpFeltSelect']) {
      $(id).onchange = e => { prefs.felt = e.target.value; applyAppearance(); savePrefs(); };
    }
    if ($('helpAiSpeedSelect')) {
      $('helpAiSpeedSelect').onchange = e => { prefs.aiSpeed = e.target.value; savePrefs(); };
    }
    const feltArea = document.querySelector('.table-felt');
    if (feltArea) {
      feltArea.addEventListener('click', e => {
        if (e.target.closest('button, a, select, input, .player-hand, .round-result')) return;
        flushPendingPacing();
      });
    }
    for (const id of ['fourColorToggle', 'helpFourColor']) {
      $(id).onchange = e => { prefs.fourColor = e.target.checked; applyAppearance(); savePrefs(); renderAll(); };
    }
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      btn.onclick = () => { prefs.shellTheme = btn.dataset.swatch; savePrefs(); applyShellTheme(); };
    });
    if ($('helpShellColor')) {
      $('helpShellColor').oninput = e => { prefs.shellTheme = 'custom'; prefs.shellCustomColor = e.target.value; savePrefs(); applyShellTheme(); };
    }
    initSidebarResizer();

    // Tabs (desktop + mobile)
    document.querySelectorAll('.side-tab-btn').forEach(btn => {
      btn.onclick = () => switchSideOrMobileTab(btn.dataset.sideTarget);
    });
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.onclick = () => {
        const target = btn.dataset.tabTarget;
        document.querySelector('.workspace').dataset.tab = target;
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b === btn));
        if (target === 'eval' && evalEnabled && isHumanTurn()) {
          computeEval(viewerSeat());
          renderEvalPanel();
        }
      };
    });

    // Toolbar & Mobile quick strip
    $('undoBtn').onclick = requestUndo;
    $('mqUndoBtn').onclick = requestUndo;
    $('redoBtn').onclick = performForward;
    $('evalToggleBtn').onclick = toggleEval;
    $('mqEvalBtn').onclick = toggleEval;
    $('evalStatusTag').onclick = toggleEval;
    $('newRoundBtn').onclick = requestNewRoundWithConfirm;
    $('mqNewBtn').onclick = requestNewRoundWithConfirm;
    $('modeBtn').onclick = openModeDialog;
    $('mqModeBtn').onclick = openModeDialog;
    $('mobileEvalBar').onclick = () => switchSideOrMobileTab('eval');
    $('mobileEvalBar').onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); switchSideOrMobileTab('eval'); }
    };

    $('resetScoreBtn').onclick = requestResetScoreWithConfirm;

    // Undo dialog responses
    $('undoAcceptBtn').onclick = () => {
      $('undoReqDialog').close();
      if (playMode === 'p2p' && transport) {
        if (p2pIsHost) {
          performUndo();
          transport.broadcast({ type: 'undo_response', accept: true });
        } else {
          transport.broadcast({ type: 'undo_response', accept: true });
        }
        return;
      }
      performUndo();
    };
    $('undoDeclineBtn').onclick = () => {
      $('undoReqDialog').close();
      if (playMode === 'p2p' && transport) transport.broadcast({ type: 'undo_response', accept: false });
      showToast(t('undoDeclined'));
    };

    // Pass-and-Play curtain
    $('curtainRevealBtn').onclick = () => {
      curtainRevealedForSeat = pendingPassSeat;
      pendingPassSeat = -1;
      $('passCurtain').hidden = true;
      renderAll();
      if (evalEnabled && canUseEvalForSeat(viewerSeat())) computeEval(viewerSeat());
    };

    // Bidding buttons
    $('bid1PassBtn').onclick = () => commitHumanBid1({ type: 'pass' });
    $('bid1OrderBtn').onclick = () => commitHumanBid1({ type: 'order', alone: false });
    $('bid1AloneBtn').onclick = () => commitHumanBid1({ type: 'order', alone: true });
    $('bid2PassBtn').onclick = () => commitHumanBid2({ type: 'pass' });
    document.querySelectorAll('#bid2SuitRow .suit-btn').forEach(btn => {
      btn.onclick = () => commitHumanBid2({ type: 'call', suit: Number(btn.dataset.suit), alone: $('bid2AloneCheck').checked });
    });

    // Hand actions
    $('actionBtn').onclick = () => {
      if (state.phase === 'roundEnd' && resultHiddenForReview) {
        resultHiddenForReview = false;
        renderResultOverlay();
        return;
      }
      if (state.phase === 'misdeal') {
        startNewRound();
        return;
      }
      if (selectedCard == null) { showToast(t('selectCardFirst')); return; }
      commitHumanCard(selectedCard);
    };
    $('clearSelBtn').onclick = () => { selectedCard = null; renderPlayerHand(); renderActions(); };
    $('sortBtn').onclick = () => {
      prefs.sortMode = prefs.sortMode === 'suit' ? 'rank' : 'suit';
      savePrefs();
      renderPlayerHand();
      renderActions();
    };
    $('puzzleHintBtn').onclick = () => {
      if (activePuzzle) showToast(activePuzzle.hint[lang] || activePuzzle.hint.en, 4200);
    };

    // Result actions
    $('resultNextBtn').onclick = () => startNewRound();
    const closeResultForReview = () => {
      resultHiddenForReview = true;
      renderResultOverlay();
      renderActions();
    };
    $('resultReplayBtn').onclick = closeResultForReview;
    $('resultCloseBtn').onclick = closeResultForReview;

    // Mode dialog segmented buttons & presets
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        $('p2pLobbyBox').hidden = btn.dataset.mode !== 'p2p';
      };
    });
    document.querySelectorAll('#presetSegRow .seg-btn').forEach(btn => {
      btn.onclick = () => {
        document.querySelectorAll('#presetSegRow .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        const p = btn.dataset.preset;
        if (p === 'classic') {
          $('rDeckSize').value = '24'; $('rTargetScore').value = '10';
          $('rStickDealer').checked = true; $('rCanadianLoner').checked = false; $('rEuchreAlonePts').value = '2';
        } else if (p === 'canadian') {
          $('rDeckSize').value = '24'; $('rTargetScore').value = '10';
          $('rStickDealer').checked = true; $('rCanadianLoner').checked = true; $('rEuchreAlonePts').value = '4';
        } else if (p === 'deck32') {
          $('rDeckSize').value = '32'; $('rTargetScore').value = '10';
          $('rStickDealer').checked = true; $('rCanadianLoner').checked = false; $('rEuchreAlonePts').value = '2';
        }
      };
    });
    $('applyModeBtn').onclick = applyModeSettings;

    // P2P Lobby buttons
    $('createRoomBtn').onclick = () => setupTransport(true, P2P?.genRoomCode(), 'player');
    $('joinRoomBtn').onclick = () => {
      const code = P2P ? P2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast(t('enterRoomCode')); return; }
      setupTransport(false, code, 'player');
    };
    $('spectateBtn').onclick = () => {
      const code = P2P ? P2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast(t('enterRoomCode')); return; }
      playMode = 'spectate';
      setupTransport(false, code, 'spectator');
    };
    $('leaveToAiBtn').onclick = () => {
      cleanup({ closeTransport: true, voluntary: true });
      playMode = 'solo'; seatKinds = ['human', 'ai', 'ai', 'ai'];
      if (state) EC.advanceControllerEpoch(state);
      $('p2pLeaveRow').hidden = true; $('p2pRoomInfo').hidden = true;
      renderAll(); showToast(t('modeSolo'));
    };
    $('disconnectBtn').onclick = () => {
      cleanup({ closeTransport: true, voluntary: false });
      playMode = 'solo'; seatKinds = ['human', 'ai', 'ai', 'ai'];
      if (state) EC.advanceControllerEpoch(state);
      $('p2pLeaveRow').hidden = true; $('p2pRoomInfo').hidden = true;
      renderAll();
    };

    // Record IO & Puzzles
    $('ioBtn').onclick = openIoDialog;
    $('puzzleBtn').onclick = openPuzzleDialog;
    $('ioCopyBtn').onclick = async () => {
      try { await navigator.clipboard.writeText($('ioTextarea').value); showToast(t('copied')); }
      catch { $('ioTextarea').select(); showToast(t('copy')); }
    };
    $('ioDownloadBtn').onclick = () => {
      const blob = new Blob([$('ioTextarea').value], { type: 'text/plain;charset=utf-8' });
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.setAttribute('href', u);
      a.download = `euchre-r${state.roundNumber}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    };
    $('ioImportBtn').onclick = () => {
      try {
        const restored = EC.importRecord($('ioTextarea').value);
        prefs.rules = EC.normalizeRules(restored.rules);
        savePrefs();
        activePuzzle = null;
        startNewRound({ customState: restored, skipP2PSync: true });
        $('ioStatus').textContent = t('recordLoaded');
        showToast(t('recordLoaded'));
        $('ioDialog').close();
      } catch (err) {
        $('ioStatus').textContent = t('recordInvalid') + ' ' + err.message;
        showToast(t('recordInvalid'));
      }
    };

    // Share modal buttons
    $('shareCopyLinkBtn').onclick = async () => {
      try { await navigator.clipboard.writeText($('shareUrlInput').value); showToast(t('copied')); }
      catch { $('shareUrlInput').select(); }
    };
    $('shareCopyRecordBtn').onclick = async () => {
      try { await navigator.clipboard.writeText(EC.exportRecord(state)); showToast(t('copied')); }
      catch { showToast(t('copy')); }
    };
    $('shareNativeBtn').onclick = () => {
      navigator.share?.({ title: t('appTitle'), url: $('shareUrlInput').value }).catch(() => {});
    };

    // Keyboard shortcut "?" for Help
    document.addEventListener('keydown', e => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === '?' && !$('helpDialog').open) $('helpDialog').showModal();
    });
    window.addEventListener('pagehide', () => cleanup({ closeTransport: true, voluntary: false }));
  }

  function initSidebarResizer() {
    const resizer = $('paneResizer');
    const shell = document.querySelector('.app-shell');
    if (!resizer || !shell) return;
    const DEFAULT_W = 344;
    const clampW = w => {
      const maxW = Math.max(300, Math.min(640, Math.floor(window.innerWidth * 0.5)));
      return { val: Math.max(300, Math.min(maxW, Math.round(w))), maxW };
    };
    const applyW = (w, persist) => {
      const { val, maxW } = clampW(w);
      shell.style.setProperty('--side-w', val + 'px');
      resizer.setAttribute('aria-valuemax', String(maxW));
      resizer.setAttribute('aria-valuenow', String(val));
      if (persist) { prefs.sideWidth = val; savePrefs(); }
    };
    applyW(prefs.sideWidth != null && Number.isFinite(Number(prefs.sideWidth)) ? Number(prefs.sideWidth) : DEFAULT_W, false);
    window.addEventListener('resize', () => {
      if (window.innerWidth >= 960) applyW(prefs.sideWidth != null && Number.isFinite(Number(prefs.sideWidth)) ? Number(prefs.sideWidth) : DEFAULT_W, false);
    });
    let dragging = false;
    resizer.addEventListener('pointerdown', e => {
      if (window.innerWidth < 960) return;
      dragging = true;
      document.body.classList.add('resizing-sidebar');
      try { resizer.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault();
    });
    resizer.addEventListener('pointermove', e => {
      if (!dragging) return;
      const rect = shell.getBoundingClientRect();
      const raw = document.documentElement.dir === 'rtl' ? (e.clientX - rect.left - 8) : (rect.right - e.clientX - 8);
      applyW(raw, false);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('resizing-sidebar');
      const cur = Number(resizer.getAttribute('aria-valuenow')) || DEFAULT_W;
      applyW(cur, true);
    };
    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('dblclick', () => applyW(DEFAULT_W, true));
    resizer.addEventListener('keydown', e => {
      const cur = Number(resizer.getAttribute('aria-valuenow')) || DEFAULT_W;
      const step = e.shiftKey ? 32 : 16;
      const rtl = document.documentElement.dir === 'rtl';
      if (e.key === 'ArrowLeft') { e.preventDefault(); applyW(cur + (rtl ? -step : step), true); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); applyW(cur + (rtl ? step : -step), true); }
      else if (e.key === 'Home') { e.preventDefault(); applyW(300, true); }
      else if (e.key === 'End') { e.preventDefault(); applyW(640, true); }
    });
  }

  // ---- Boot ----
  function boot() {
    const verEl = $('version');
    if (verEl && typeof RELEASE === 'string') verEl.textContent = RELEASE + ' by TaiOne';
    applyAppearance();
    initLanguageSelect();
    wireEvents();

    // Parse URL hash rules or puzzle deep-link
    const hash = location.hash ? location.hash.slice(1) : '';
    const hp = new URLSearchParams(hash);
    if (hp.has('d') || hp.has('t') || hp.has('sd') || hp.has('ca') || hp.has('ea')) {
      prefs.rules = EC.normalizeRules({
        deckSize: hp.get('d') || prefs.rules.deckSize,
        targetScore: hp.get('t') || prefs.rules.targetScore,
        stickTheDealer: hp.has('sd') ? hp.get('sd') === '1' : prefs.rules.stickTheDealer,
        canadianLoner: hp.has('ca') ? hp.get('ca') === '1' : prefs.rules.canadianLoner,
        euchreAlonePts: hp.get('ea') || prefs.rules.euchreAlonePts
      });
    }
    const puzzleId = hp.get('puzzle');
    if (puzzleId && EC.PUZZLES.some(x => x.id === puzzleId)) {
      loadPuzzle(puzzleId);
      return;
    }
    const roomParam = new URLSearchParams(location.search).get('room');
    if (roomParam && P2P && P2P.normalizeRoomCode(roomParam).length === 4) {
      $('joinRoomInput').value = P2P.normalizeRoomCode(roomParam);
      openModeDialog();
    }
    startNewRound({ resetMatch: true });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
