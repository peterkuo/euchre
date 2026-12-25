# Euchre Classic (`euchre`) — v001 Audit Report

Date: 2026-12-25
Version: `v001`

## Quality Gates Summary (6/6 PASS + `verify.mjs` 17/17 PASS + `stability-lint` 0/0)

| Gate | Script | Result | Details |
| --- | --- | --- | --- |
| Static & WebApp Kit | `node --test tools/verify.mjs` | **PASS (17/17)** | 18 locales, no duplicate IDs, zero `重做`/`讓子`/`location.reload`/CDN, bare `localStorage` guarded, `offline.html` single file + LICENSE + R042 whitelist, `sw.js` cache + `preview.mjs` allowlist, GoatCounter isolation, `history/index.json`, `QrEncode` direct call, 24/32-card & Bower bijection, JS syntax |
| Stability Lint | `node ../webapp-kit/tools/stability-lint.mjs euchre` | **PASS (0/0)** | 0 errors, 0 warnings |
| Gate 1: Differential | `node tools/test-differential.mjs` | **PASS** | 2,000 rounds across 5 rule variants (`classic`, no-StD/5pt, 32-card/15pt/EA4, Canadian Loner/EA4, 32-card/no-StD/Canadian); `loners=302`, `marches=290`, `loneMarches=75`, `euchres=355`, `misdeals=93`, `lbFollow=2823`, `EUCHRE-RECORD v1` round-trip `300/300` |
| Gate 2: Properties & Puzzles | `node tools/test-properties.mjs` | **PASS** | 200 rounds 24/32-card conservation, zero `-0`, end-state lock, strict AI vision isolation (no-peek proof & hidden dealer discard isolation), Stick the Dealer & turned-down suit enforcement, malformed/duplicate record rejection, **10/10 tactical puzzles match L6 AI** |
| Gate 3: AI Calibration | `node tools/calibrate-levels.mjs` | **PASS** | Duplicate 2v2 rotating seats, **2,500 rounds (500/pair)**, **0% illegal plays**, all 5 adjacent pairs strictly monotonic positive EV & >51% win rate: `L2>L1 (+0.304, 57.6%)`, `L3>L2 (+0.176, 52.8%)`, `L4>L3 (+0.080, 53.2%)`, `L5>L4 (+0.028, 53.6%)`, `L6>L5 (+0.022, 51.6%)`; **P95 ms**: `L1=0.01`, `L2=0.01`, `L3=0.01`, `L4=0.22`, `L5=1.74`, `L6=17.61` |
| Gate 4: Mutation Testing | `node tools/test-mutation.mjs` | **PASS (12/12)** | 12/12 targeted P0/P1 mutants **KILLED (100%)** in isolated temp directory (Left Bower suit, RB/LB order, same-color suit, March/Lone/Euchre scoring, Stick the Dealer, Canadian Loner, turned-down suit, discard leak, follow-suit LB, 3-player loner trick count) |
| Gate 5: Crypto & P2P | `node tools/test-crypto-p2p.mjs` | **PASS** | 257-bit SRA for 24-card & 32-card decks (Mode A 5×4 private hands + Mode B 21st upcard flip), 8/8 tamper/forge/prime checks rejected, voluntary-leave key handover, `PEER_PREFIX = taione-euc-`, `MAX_SPECTATORS = 8`, `RECONNECT_WINDOW_MS = 90000`, spectator filter strips `private_hand`, `dealer_discard_private`, `kitty_private` & `state_sync` hidden fields |
| Gate 6: Real Edge CDP E2E | `node tools/test-e2e-edge.mjs` | **PASS** | Desktop `1280×800` dual-pane 0px overflow; Mobile `390×844` 4 tabs preserve selected card & 0px overflow; 4×6 (24-cell) Card Tracker + `RB`/`LB` badges; Button Liveness (Eval auto-tab, empty room toast); QR `<svg>` `180×180` visible; `EUCHRE-RECORD v1` paste-to-restore; dual-tab local P2P SRA 24-card deal (`W43K`); standalone `offline.html` `file://` smoke; **0 console/page errors** |

## Known Pending Manual Checks
- Live physical iPhone/iPad Safari & Android Chrome Add-to-Home-Screen installation verification.
- Cross-network WebRTC (PeerJS Cloud) live test after GitHub Pages deployment.
- Live GoatCounter hit check after Pages goes live.
- GitHub repo creation & `webApps` directory sync deferred per cooldown strategy (see `docs/HANDOFF.md`).
