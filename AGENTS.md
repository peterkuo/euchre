# Euchre Classic (`euchre`) — Project Instructions

- Use Traditional Chinese (Taiwan) when collaborating; keep HTML default text, README, and GitHub metadata in English.
- Read `docs/HANDOFF.md` and `docs/KNOWLEDGE.md` before making changes, and check `../webapp-kit/docs/POKER-GAME-SPEC.md` and `../webapp-kit/docs/KNOWLEDGE-POKER.md`.
- Maintain strict independent Git repository inside `C:\projects\webApp\euchre` (never init Git in parent folders).
- Preserve all static safety guards (`verify.mjs`): no `location.reload` (even in comments), no bare `localStorage` in `app.js`, no `重做` / `讓子`, exclude `p2p-net.js` from `offline.html`, keep `PEER_PREFIX = 'taione-euc-'`, and keep `directory-names.json` distinct from the project ID.
- Always run `node tools/offline.mjs`, `node --test tools/verify.mjs`, and relevant Gate 1–6 tests after changes.
