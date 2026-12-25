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
  '--headless=new', '--disable-gpu', '--no-sandbox',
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

  // ---- 1. Desktop 1280x800 single-page dual-pane ----
  const desk = await openTab(url + '?lang=zh-TW');
  watchErrors(desk.client, 'desktop');
  await desk.client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(800);

  const deskOverflow = await desk.client.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  assert.ok(deskOverflow <= 0, `Desktop horizontal overflow: ${deskOverflow}px`);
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

  // Button Liveness: Mode empty room code feedback (never silent!)
  await desk.client.eval('document.getElementById("modeBtn").click(); document.querySelector("#modeSegRow [data-mode=p2p]").click(); document.getElementById("joinRoomInput").value = ""; document.getElementById("joinRoomBtn").click();');
  await wait(150);
  const toastMsg = await desk.client.eval('document.getElementById("appToast").textContent');
  assert.ok(toastMsg && toastMsg.length > 0, 'Empty room code Join must show toast feedback!');
  await desk.client.eval('document.getElementById("modeDialog").close()');

  // ---- 2. Mobile 390x844 4 lightweight tabs & zero overflow ----
  const mob = await openTab(url + '?lang=zh-TW#puzzle=trump-ace-win');
  watchErrors(mob.client, 'mobile');
  await mob.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(700);
  const mobOverflow = await mob.client.eval('document.documentElement.scrollWidth - document.documentElement.clientWidth');
  assert.ok(mobOverflow <= 0, `Mobile horizontal overflow: ${mobOverflow}px`);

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
  console.log(`PASS Gate 6 Real Edge CDP E2E: Desktop 1280x800 (0px), Mobile 390x844 4-tabs (0px, selection kept), QR SVG ${qrInfo.w}x${qrInfo.h}, EUCHRE-RECORD restore, LB badge, Button Liveness, Dual-tab SRA P2P (${code}), offline.html file:// smoke, 0 errors`);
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
