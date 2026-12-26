# Euchre Classic

Play classic 4-player 2v2 partnership **Euchre** (`euchre`) right in the browser — free, zero-dependency, offline-capable, and pure casual entertainment (virtual scoring only, no real money or gambling).

- **Planned live URL:** `https://peterkuo.github.io/euchre/`
- **Author:** TaiOne (*sounds like Taiwan — hope these little tools bring Taiwan a little closer to your heart.*)
- **License:** [MIT License](./LICENSE)

## Highlights
- **Exact Bower Rules:** Right Bower (Jack of trump) > Left Bower (Jack of the same-color suit, which strictly counts as the trump suit for leading and following) > A > K > Q > 10 > 9.
- **Complete Two-Round Bidding & Variants:** Dealer pick-up & discard, Going Alone (+4 sweep), **Stick the Dealer** (default on / toggleable), **Canadian Loner**, **24-card (9–A)** default & **32-card (7–A)** deck variant, **5 / 10 / 15** target score, and **+2 / +4** euchred loner scoring.
- **Human-Ceiling Lv.1–Lv.6 AI & Real-Time Evaluation (`◎ Eval`):** Strictly vision-isolated (never peeks at hidden hands or kitty), calibrated over 2,500 duplicate 2v2 rotating-seat rounds (`L6 P95 = 17.61ms`). Combines Bayesian bid-aware CRN determinization with an exact 5-trick Alpha-Beta double-dummy solver and Going Alone EV verification.
- **4×6 / 4×8 Card Tracker & 10 Tactical Puzzles:** Tracks played cards, Right/Left Bower badges, candidate upcard, detected effective-suit voids, and bidding history. Includes 10 classic strategy puzzles with shareable `#puzzle=` deep links and QR codes.
- **Online P2P & Pass-and-Play:** 1–4 humans with AI fill-in, full-screen anti-peek curtain for local pass-and-play, consent-based undo between humans (always allowed vs AI), 4-char room code + QR, up to 8 read-only spectators, and **host-dealt 257-bit Mental Poker (SRA)** shuffling (5×4 private hands + 21st candidate upcard) with post-round proof bundles sent to clients for independent verification.
- **18 Languages & Portable Offline HTML:** Automatic language detection with 18 locales, dual-pane desktop view (`1280×800`), 4-tab full-viewport mobile view (`390×844`), and one-file offline download (`Ctrl+S` / `⌘S`).

## Install (Add to Home Screen)
- **iPhone / iPad (Safari):** Tap **Share** → **Add to Home Screen** → **Add**.
- **Android (Chrome):** Open **⋮** → **Install** or **Add to Home screen**.

## Offline & Privacy
- Core gameplay runs 100% locally with zero external CDN scripts or images.
- Online visits to the public GitHub Pages URL count aggregate page views only via GoatCounter (no room codes, URL parameters, game records, or inputs sent). Offline downloads and local previews send zero telemetry.

## Development & Verification
```powershell
node tools/gen-icons.mjs          # Regenerate pure-Node PNG icons
node tools/offline.mjs            # Rebuild standalone offline.html
node tools/preview.mjs 4173       # Local preview server
node --test tools/verify.mjs      # Static & webapp-kit checks (17/17)
node tools/test-differential.mjs  # Gate 1: 2,000-round reference differential test
node tools/test-properties.mjs    # Gate 2: Invariants, vision isolation & 10 puzzles
node tools/calibrate-levels.mjs   # Gate 3: 2,500-round Duplicate 2v2 AI calibration
node tools/test-mutation.mjs      # Gate 4: 12/12 isolated mutation testing
node tools/test-crypto-p2p.mjs    # Gate 5: 257-bit SRA & P2P adversarial test
node tools/test-e2e-edge.mjs      # Gate 6: Real headless Edge CDP E2E
```
