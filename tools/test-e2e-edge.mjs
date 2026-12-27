// Gate 6: Real Headless Microsoft Edge CDP Dual-Viewport, Button Liveness Audit & Dual-Tab P2P E2E
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { isAllowedPreviewFile } from './preview.mjs';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER = EDGE_PATHS.find(p => existsSync(p));
if (!BROWSER) throw new Error('No Chromium/Edge binary found for E2E.');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (isAllowedPreviewFile(file)) {
      try {
        const data = await readFile(join(rootDir, file));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(data);
        return;
      } catch { /* fallthrough */ }
    }
    res.writeHead(404).end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('Eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const rootDir = resolve('.');
const { server, url } = await startStaticServer(rootDir);
const userData = mkdtempSync(join(tmpdir(), 'euc-edge-'));
const debugPort = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(BROWSER, [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-extensions',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userData}`,
  'about:blank'
], { stdio: 'ignore' });

async function getJSON(u) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(u); if (r.ok) return r.json(); } catch { /* retry */ }
    await wait(150);
  }
  throw new Error('CDP endpoint timeout: ' + u);
}

async function openTab(targetUrl) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const info = await res.json();
  const c = new CDPClient(info.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  return { client: c, id: info.id };
}

try {
  await getJSON(`http://127.0.0.1:${debugPort}/json/version`);
  const errors = [];
  const tabsToClose = [];
  function watchErrors(client, label) {
    tabsToClose.push(client);
    client.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params?.exceptionDetails;
        errors.push(`[${label}] exception: ${d?.exception?.description || d?.text}`);
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push(`[${label}] console.error: ${JSON.stringify(m.params.args)}`);
    });
  }

  // ---- 1. Desktop 1280x800 single-page dual-pane (left 100% full-height felt table) ----
  const desk = await openTab(url + '?lang=zh-TW');
  watchErrors(desk.client, 'desktop');
  await desk.client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(800);

  const deskOverflow = await desk.client.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  assert.ok(deskOverflow <= 0, `Desktop horizontal overflow: ${deskOverflow}px`);
  const deskLayout = await desk.client.eval(`(() => {
    const rect = el => { const r = el.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const tr = rect(document.querySelector('.pane-table'));
    const hb = rect(document.querySelector('.topbar'));
    const sr = rect(document.getElementById('paneSide'));
    const cr = rect(document.querySelector('#playerHand .card-btn'));
    const tbClip = [...document.querySelectorAll('.side-toolbar button')].map(b => ({ id: b.id, sw: b.scrollWidth, cw: b.clientWidth }));
    return { tr, hb, sr, cr, tbClip };
  })()`);
  assert.ok(Math.abs(deskLayout.tr.top - deskLayout.hb.top) <= 2 && deskLayout.tr.top <= 16,
    `Desktop left table top must align with topbar inside right sidebar: table=${deskLayout.tr.top}, topbar=${deskLayout.hb.top}`);
  assert.ok(deskLayout.tr.height >= 740, `Desktop left table must span full height: ${deskLayout.tr.height}px`);
  assert.ok(deskLayout.tr.right <= deskLayout.hb.left + 1, `Topbar must sit inside right column, not above table`);
  assert.ok(deskLayout.hb.width >= 306 && deskLayout.hb.width <= 346, `Right sidebar topbar width out of range: ${deskLayout.hb.width}`);
  assert.ok(deskLayout.cr.width >= 100, `Desktop card width should scale generously (>=100px), got ${deskLayout.cr.width}`);
  const r163AndResizer = await desk.client.eval(`(() => {
    const langInHeader = !!document.querySelector('header #language');
    const langInHelp = !!document.querySelector('#helpDialog #language');
    const resizer = document.getElementById('paneResizer');
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="pineDark"]').click();
    const darkTone = document.documentElement.dataset.themeTone;
    const darkCellBg = getComputedStyle(document.querySelector('#deckMatrix .dm-cell')).backgroundColor;
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="warm"]').click();
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    resizer.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    const widenedVal = Number(resizer.getAttribute('aria-valuenow'));
    resizer.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const resetVal = Number(resizer.getAttribute('aria-valuenow'));
    return { langInHeader, langInHelp, darkTone, darkCellBg, widenedVal, resetVal, containerType: getComputedStyle(document.getElementById('paneSide')).containerType };
  })()`);
  assert.equal(r163AndResizer.langInHeader, false, 'R100: #language must not stay in header');
  assert.equal(r163AndResizer.langInHelp, true, 'R100: #language must reside inside #helpDialog');
  assert.equal(r163AndResizer.darkTone, 'dark', 'R163 pineDark must activate dark tone');
  assert.notEqual(r163AndResizer.darkCellBg, 'rgb(255, 253, 248)', 'R163 dark mode tracker cell must not stay light cream');
  assert.ok(r163AndResizer.widenedVal >= 400);
  assert.equal(r163AndResizer.resetVal, 344);
  assert.equal(r163AndResizer.containerType, 'inline-size');
  for (const b of deskLayout.tbClip) {
    assert.ok(b.sw <= b.cw + 2, `Sidebar toolbar button ${b.id} clipped: ${b.sw} > ${b.cw}`);
  }

  // Compass + (You) consistency check across seats, scoreboard, tracker voids
  const deskSeats = await desk.client.eval(`({
    s0: document.getElementById('seat0Name').textContent,
    s1: document.getElementById('seat1Name').textContent,
    sb: document.getElementById('scoreboardGrid').textContent,
    vm: document.getElementById('voidMatrix').textContent
  })`);
  assert.ok(deskSeats.s0.includes('南') && deskSeats.s0.includes('你'), `seat0Name must show compass + you: ${deskSeats.s0}`);
  assert.ok(deskSeats.s1.includes('西') && !deskSeats.s1.includes('你'), `seat1Name must show opponent compass only: ${deskSeats.s1}`);
  assert.ok(deskSeats.sb.includes('南') && deskSeats.sb.includes('你'), `scoreboard must show player compass + you: ${deskSeats.sb}`);
  assert.ok(deskSeats.vm.includes('南') && deskSeats.vm.includes('你'), `voidMatrix must show player compass + you: ${deskSeats.vm}`);

  // Hit-testing on hand card button (center & bottom half)
  const hitInfo = await desk.client.eval(`(() => {
    const btn = document.querySelector('#playerHand .card-btn');
    const r = btn.getBoundingClientRect();
    const mid = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const bot = document.elementFromPoint(r.left + r.width / 2, r.top + r.height * 0.78);
    return { hitMid: mid === btn || btn.contains(mid), hitBot: bot === btn || btn.contains(bot) };
  })()`);
  assert.ok(hitInfo.hitMid && hitInfo.hitBot, `Hand card button hit-test failed: ${JSON.stringify(hitInfo)}`);

  const matrixCells = await desk.client.eval('document.querySelectorAll("#deckMatrix .dm-cell").length');
  assert.equal(matrixCells, 24, `Expected 24 cells (4x6) in card tracker, got ${matrixCells}`);
  const handCards = await desk.client.eval('document.querySelectorAll("#playerHand .card-btn").length');
  assert.ok(handCards === 5 || handCards === 6, `Expected 5-6 cards in hand, got ${handCards}`);

  // Button Liveness: click Eval -> must auto-switch right side tab to "eval" & aria-pressed=true
  await desk.client.eval('document.getElementById("evalToggleBtn").click()');
  await wait(250);
  const evalPressed = await desk.client.eval('document.getElementById("evalToggleBtn").getAttribute("aria-pressed")');
  const sideTab = await desk.client.eval('document.getElementById("paneSide").dataset.sideTab');
  assert.equal(evalPressed, 'true');
  assert.equal(sideTab, 'eval', 'Clicking Eval must auto-switch to Eval panel!');

  // False Affordance check: #evalStatusTag must be a real <button> that toggles eval on/off
  const evalPillOff = await desk.client.eval(`(() => {
    const p = document.getElementById('evalStatusTag');
    const tag = p.tagName;
    const before = { text: p.textContent, pressed: p.getAttribute('aria-pressed') };
    p.click();
    return { tag, before, after: { text: p.textContent, pressed: p.getAttribute('aria-pressed') }, sync: document.getElementById('evalToggleBtn').getAttribute('aria-pressed') };
  })()`);
  assert.equal(evalPillOff.tag, 'BUTTON', '#evalStatusTag must be a real <button>, not a <span>');
  assert.equal(evalPillOff.before.pressed, 'true');
  assert.equal(evalPillOff.after.pressed, 'false');
  assert.equal(evalPillOff.sync, 'false');
  assert.notEqual(evalPillOff.before.text, evalPillOff.after.text, '#evalStatusTag label must update when toggled');
  await desk.client.eval('document.getElementById("evalStatusTag").click()');
  await wait(100);
  const evalPillOn = await desk.client.eval('document.getElementById("evalStatusTag").getAttribute("aria-pressed")');
  assert.equal(evalPillOn, 'true', '#evalStatusTag must toggle back on');
  await desk.client.eval('document.getElementById("evalStatusTag").click()');

  // Button Liveness: Share QR <svg> visible check
  await desk.client.eval('document.getElementById("shareBtn").click()');
  await wait(200);
  const qrInfo = await desk.client.eval('(() => { const s = document.querySelector("#shareQrBox svg"); if (!s) return null; const r = s.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height) }; })()');
  assert.ok(qrInfo && qrInfo.w > 100 && qrInfo.h > 100, `QR <svg> not rendered visibly: ${JSON.stringify(qrInfo)}`);
  await desk.client.eval('document.getElementById("shareDialog").close()');

  // Button Liveness: Record IO paste-to-restore
  await desk.client.eval('document.getElementById("sideTabRecord").click(); document.getElementById("ioBtn").click();');
  await wait(150);
  const recTextLen = await desk.client.eval('document.getElementById("ioTextarea").value.startsWith("EUCHRE-RECORD v1")');
  assert.equal(recTextLen, true, 'Record textarea must export EUCHRE-RECORD v1');
  await desk.client.eval('document.getElementById("ioImportBtn").click()');
  await wait(200);
  const ioClosed = await desk.client.eval('!document.getElementById("ioDialog").open');
  assert.equal(ioClosed, true, 'Importing valid record must close #ioDialog');

  // Puzzle #2 (lb-follow) deep-link check: Left Bower LB badge must render!
  await desk.client.eval('location.hash = "puzzle=lb-follow";');
  await desk.client.send('Page.reload');
  await wait(700);
  const lbBadge = await desk.client.eval('document.querySelectorAll(".bower-badge.lb").length');
  assert.ok(lbBadge >= 1, 'Puzzle lb-follow must show LB badge on Left Bower!');

  // Button Liveness: Mode empty room code feedback & Online Lobby title!
  await desk.client.eval('document.getElementById("modeBtn").click(); document.querySelector("#modeSegRow [data-mode=p2p]").click();');
  await wait(80);
  assert.match(await desk.client.eval('document.querySelector("#p2pLobbyBox .p2p-lobby-title")?.textContent || ""'), /連線大廳/);
  await desk.client.eval('document.getElementById("joinRoomInput").value = ""; document.getElementById("joinRoomBtn").click();');
  await wait(150);
  const toastMsg = await desk.client.eval('document.getElementById("appToast").textContent');
  assert.ok(toastMsg && toastMsg.length > 0, 'Empty room code Join must show toast feedback!');
  await desk.client.eval('document.getElementById("modeDialog").close()');

  // Play out one fresh solo round to verify showdown overlay × close button + player compass label in showdown
  await desk.client.send('Page.navigate', { url: url + '?lang=zh-TW' });
  await wait(700);
  let roundEnded = false;
  for (let step = 0; step < 60; step++) {
    const res = await desk.client.eval(`(() => {
      const rr = document.getElementById('roundResult');
      if (rr && !rr.hidden) return 'done';
      const b1 = document.getElementById('bid1Panel');
      if (b1 && !b1.hidden) {
        const order = document.getElementById('bid1OrderBtn');
        const alone = document.getElementById('bid1AloneBtn');
        if (order && !order.disabled) order.click();
        else if (alone && !alone.disabled) alone.click();
        else document.getElementById('bid1PassBtn').click();
        return 'bid1';
      }
      const b2 = document.getElementById('bid2Panel');
      if (b2 && !b2.hidden) {
        const btn = [...document.querySelectorAll('#bid2SuitRow .suit-btn')].find(b => !b.disabled);
        if (btn) btn.click();
        return 'bid2';
      }
      const act = document.getElementById('actionBtn');
      const ha = document.getElementById('handActions');
      const legal = document.querySelector('#playerHand .card-btn:not(.illegal)');
      if (legal && ha && !ha.hidden) {
        legal.click();
        if (act && !act.disabled) act.click();
        return 'play';
      }
      if (act && !act.disabled && ha && !ha.hidden) {
        act.click();
        return 'next';
      }
      return 'wait';
    })()`);
    if (res === 'done') { roundEnded = true; break; }
    await wait(320);
  }
  assert.ok(roundEnded, 'Expected to finish one round and display #roundResult showdown overlay');
  const showdownCheck = await desk.client.eval(`(() => {
    const txt = document.getElementById('showdownDetails').textContent;
    const closeBtn = document.getElementById('resultCloseBtn');
    const closeExists = Boolean(closeBtn && closeBtn.tagName === 'BUTTON' && closeBtn.getBoundingClientRect().width >= 28);
    closeBtn.click();
    return {
      hasCompassYou: txt.includes('南') && txt.includes('你'),
      closeExists,
      hiddenAfterClose: document.getElementById('roundResult').hidden,
      actText: document.getElementById('actionBtn').textContent,
      actDisabled: document.getElementById('actionBtn').disabled
    };
  })()`);
  assert.ok(showdownCheck.hasCompassYou, 'Showdown details must include player compass + you');
  assert.ok(showdownCheck.closeExists, '#resultCloseBtn must be a visible button');
  assert.equal(showdownCheck.hiddenAfterClose, true, 'Clicking × must close #roundResult overlay');
  assert.equal(showdownCheck.actDisabled, false, 'Action button must reopen result overlay after closing');
  await desk.client.eval('document.getElementById("actionBtn").click()');
  await wait(100);
  assert.equal(await desk.client.eval('document.getElementById("roundResult").hidden'), false, 'Clicking View Result must reopen #roundResult');

  // ---- 2. Mobile 390x844 4 lightweight tabs & zero overflow ----
  const mob = await openTab(url + '?lang=zh-TW#puzzle=trump-ace-win');
  watchErrors(mob.client, 'mobile');
  await mob.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(700);
  const mobOverflow = await mob.client.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  assert.ok(mobOverflow <= 0, `Mobile horizontal overflow: ${mobOverflow}px`);
  const mobMeta = await mob.client.eval(`(() => {
    const hb = document.querySelector('.topbar').getBoundingClientRect();
    const s0 = document.getElementById('seat0Name');
    return { topW: hb.width, s0Text: s0.textContent, s0Clipped: s0.scrollWidth > s0.clientWidth + 1 };
  })()`);
  assert.ok(mobMeta.topW >= 380, `Mobile topbar must stay full-width across top: ${mobMeta.topW}`);
  assert.ok(mobMeta.s0Text.includes('南') && mobMeta.s0Text.includes('你'), `Mobile seat0Name must show compass + you: ${mobMeta.s0Text}`);
  assert.equal(mobMeta.s0Clipped, false, `Mobile seat0Name must not clip: ${mobMeta.s0Text}`);

  // Select a card, switch across Tracker / Record / Eval / Table -> selected card MUST persist!
  await mob.client.eval('document.querySelector("#playerHand .card-btn").click()');
  await wait(120);
  const selBefore = await mob.client.eval('document.querySelector("#playerHand .card-btn.selected")?.dataset.card');
  assert.ok(selBefore != null, 'Card selection must work on mobile');
  for (const tab of ['tabTracker', 'tabRecord', 'tabEval', 'tabTable']) {
    await mob.client.eval(`document.getElementById("${tab}").click()`);
    await wait(100);
    const ov = await mob.client.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
    assert.ok(ov <= 0, `Mobile overflow on ${tab}: ${ov}px`);
  }
  const selAfter = await mob.client.eval('document.querySelector("#playerHand .card-btn.selected")?.dataset.card');
  assert.equal(selAfter, selBefore, 'Selected card must survive mobile tab switches!');

  // ---- 3. Dual-Tab Local P2P SRA 24-card deal + 21st upcard flip ----
  const hostTab = await openTab(url + '?lang=en');
  const peerTab = await openTab(url + '?lang=en');
  watchErrors(hostTab.client, 'p2p-host');
  watchErrors(peerTab.client, 'p2p-peer');
  await wait(600);
  const roomCode = await hostTab.client.eval(`(() => {
    document.getElementById("modeBtn").click();
    document.querySelector("#modeSegRow [data-mode=p2p]").click();
    document.getElementById("p2pTransportSelect").value = "local";
    document.getElementById("createRoomBtn").click();
    return document.getElementById("p2pRoomInfo").textContent;
  })()`);
  await wait(500);
  const mCode = (await hostTab.client.eval('document.getElementById("p2pRoomInfo").textContent')).match(/([A-Z2-9]{4})/);
  assert.ok(mCode, `Host failed to create local P2P room: ${roomCode}`);
  const code = mCode[1];
  const cryptoVisible = await hostTab.client.eval('document.getElementById("cryptoBadge").textContent');
  assert.ok(cryptoVisible.includes('SRA'), `Host cryptoBadge must show SRA verification: ${cryptoVisible}`);

  await peerTab.client.eval(`(() => {
    document.getElementById("modeBtn").click();
    document.querySelector("#modeSegRow [data-mode=p2p]").click();
    document.getElementById("p2pTransportSelect").value = "local";
    document.getElementById("joinRoomInput").value = "${code}";
    document.getElementById("joinRoomBtn").click();
  })()`);
  await wait(600);
  const peerCards = await peerTab.client.eval('document.querySelectorAll("#playerHand .card-btn").length');
  assert.equal(peerCards, 5, `Joined P2P peer must receive 5 private cards, got ${peerCards}`);
  const peerLabels = await peerTab.client.eval('[0,1,2,3].map(i => document.getElementById("seat" + i + "Name").textContent)');
  assert.ok(peerLabels.some(l => l.includes('(You)') && !l.includes('South')), `Joined P2P peer should show its own compass + (You), got ${JSON.stringify(peerLabels)}`);

  // ---- 4. Standalone offline.html via file:// ----
  const offUrl = pathToFileURL(join(rootDir, 'offline.html')).href;
  const offTab = await openTab(offUrl);
  watchErrors(offTab.client, 'offline');
  await wait(500);
  const offTitle = await offTab.client.eval('document.getElementById("appTitle").textContent');
  assert.ok(offTitle.includes('Euchre') || offTitle.includes('尤克牌'), 'offline.html failed to render title: ' + offTitle);
  const offCells = await offTab.client.eval('document.querySelectorAll("#deckMatrix .dm-cell").length');
  assert.equal(offCells, 24, 'offline.html card tracker failed to render');

  assert.deepEqual(errors, [], 'Browser errors detected:\n' + errors.join('\n'));
  console.log(`PASS Gate 6 Real Edge CDP E2E: Desktop 1280x800 full-height table (0px, cardW=${Math.round(deskLayout.cr.width)}px), Mobile 390x844 4-tabs (0px, selection kept), seat compass+You, hit-test, Eval pill button toggle, Showdown × close, QR SVG ${qrInfo.w}x${qrInfo.h}, EUCHRE-RECORD restore, LB badge, Button Liveness, Dual-tab SRA P2P (${code}), offline.html file:// smoke, 0 errors`);
} catch (err) {
  console.error('FAIL Gate 6 E2E:', err.message);
  process.exitCode = 1;
} finally {
  try { server.closeAllConnections?.(); } catch { /* ignore */ }
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  try { rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(process.exitCode || 0);
}
