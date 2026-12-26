# 尤克牌 (`euchre`) 專案交接

## 目標與使用情境
- 撲克牌類家族第 15 款獨立靜態 Web App：**尤克牌 (`euchre`)**，北美與大英國協國民 4 人 2v2 搭檔 24 張（9–A，可選 32 張 7–A）王牌吃墩撲克。
- 嚴格對齊 [POKER-GAME-SPEC.md](../webapp-kit/docs/POKER-GAME-SPEC.md) 全部 10 項憲法核對清單與 [KNOWLEDGE-POKER.md](../webapp-kit/docs/KNOWLEDGE-POKER.md) 靜態檢查避坑。

## 目前狀態（v001，本機 Git 初始提交完成）
- **版本**：`v001`（純文字 `v001 by TaiOne`）
- **已完成並驗收**：
  1. 完整 24/32 張尤克牌規則核心（`euchre-core.js`）：正副傑克 `effectiveSuit`、兩輪叫王與莊家換牌、Stick the Dealer、Canadian Loner、單打獨鬥 Going Alone、精確計分、嚴格視野隔離（絕不洩漏暗牌/Kitty/莊家棄牌）、`EUCHRE-RECORD v1` 序列化與驗證、10 題經典策略題庫。
  2. 人類天花板 AI 與即時評估（`euchre-ai.js`）：嚴格僅讀 `visibleState`，貝氏叫王加權 CRN＋全 5 墩雙明手 Alpha-Beta 搜尋（等價連續牌剪枝），L6 並以 3p vs 4p 雙明手驗證單打 EV。**2,500 局 Duplicate 2v2 校準全 5 對單調正報酬，L6 P95 僅 17.61ms**。
  3. UI 與互動（`index.html`、`style.css`、`app.js`）：桌機 `1280×800` 單頁雙欄、手機 `390×844` 滿版牌桌搭底部 4 輕分頁（`牌桌 / 記牌 / 紀錄 / 評估`），手牌 5 張大清晰＋`RB`/`LB` 徽章、4×6（變體 4×8）記牌矩陣、斷門追蹤表、同機防偷窺遮罩、悔棋鐵律（電腦隨時同意／真人同意制，禁用「重做」）、獨立分享 QR `<svg>` 彈窗、18 語系與 `offline.html`（`Ctrl+S`/`⌘S`）。
  4. 線上 P2P 加密（`p2p-net.js`＋`mental-poker.js`）：前綴 `taione-euc-`，支援 257-bit SRA（`deckSize: 24/32`，Mode A 發 5×4 私牌＋Mode B 翻開第 21 張候選明牌）、最多 8 人唯讀觀戰嚴格過濾暗牌/Kitty/莊家棄牌、90 秒重連視窗與主動離開交出金鑰。
  5. **6 道品質驗收 + `verify.mjs` 17/17 + `stability-lint` 0/0 全數通過**（詳見 [AUDIT_REPORT.md](../AUDIT_REPORT.md)）。

## GitHub 建倉冷卻期 — 一鍵補發布指令
> 依總控窗口冷卻策略，本專案已完成本機 Git `main` 初始提交，**尚未執行 `gh repo create`**。待全部 20 款完成並冷卻完畢後，請執行下列指令一鍵補建倉推送並同步公開清單：

```powershell
Set-Location C:\projects\webApp\euchre
node ..\webapp-kit\tools\gh-throttle.mjs wait 20  # 若可用；否則先確認無 rate limit
gh repo create euchre --public --source=. --remote=origin --description "Classic 4-player 2v2 partnership Euchre with Right/Left Bowers, Going Alone, Lv.1-6 AI, exact 5-trick solver, card tracker, and zero-trust Mental Poker P2P."
node tools/publish.mjs
gh repo edit peterkuo/euchre --homepage "https://peterkuo.github.io/euchre/"
Set-Location C:\projects\webApp
node .\webapp-kit\tools\catalog.mjs --add euchre 尤克牌
node .\webapp-kit\tools\publish-app.mjs euchre --sync --queue
```

## 本機預覽、測試與建置指令
```powershell
Set-Location C:\projects\webApp\euchre
node tools/gen-icons.mjs
node tools/offline.mjs
node tools/preview.mjs 4173
node --test tools/verify.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node tools/test-e2e-edge.mjs
```

## 檔案分工與資料保存
- `euchre-core.js`：純規則核心、正副傑克 `effectiveSuit`、視野隔離、`EUCHRE-RECORD v1`、10 題題庫。
- `euchre-ai.js`：L1–L6 AI、CRN、雙明手 5 墩 Alpha-Beta 搜尋、「◎ 評估」。
- `poker-cards.js` / `mental-poker.js` / `p2p-net.js` / `qr.js`：撲克家族共用四件套（`p2p-net.js` 排除於 `offline.html`）。
- 本機儲存鍵前綴 `euchre:`（`euchre:prefs:v1`、`euchre:score:solo:v1`、`euchre:score:multi:v1`、`euchre:lang`），採安全包裝。

## 已知限制與待實機項目
- 尚未建倉推送 GitHub Pages（待冷卻後執行上方一鍵補發布指令）。
- 待實機驗證 iPhone/iPad Safari 與 Android Chrome 加入主畫面、跨網 WebRTC（PeerJS Cloud）實連、Pages 上線後 GoatCounter 實際入帳。

## 七點式靜態審查與 1,000 局本機壓測（2026-12-26）
- **修復範圍**（最小局部 Diff，涵蓋 `euchre-core.js`、`p2p-net.js`、`app.js`，共修復 14 項）：
  - `euchre-core.js`：補齊 `seq`/`controllerEpoch`/`isRoundActive`/`appliedReqIds`、`advanceControllerEpoch`、終局前置驗證之 `applyAction` 與 `sanitizeStateForPlayer`；封堵 `applyBid2` 將 `null`/`''`/`false` 強轉 `0`（梅花）及非整數座位／牌號；修復 `cloneState` 與 `applyPlay` 在 `tricksPlayed`/`lastTrick` 鍵序不一致導致之序列化比對差異。
  - `p2p-net.js`：`filterForSpectator` 內建 `mp_card_key` 過濾（不依賴全域 `MentalPoker`）並清除 `initialHands`/`initialKitty`/`allHands`/`knownDiscard`/`cryptoProof`/`seed`/`deck`/`deckOrder`/`appliedReqIds`/`lastDrawnUid` 側通道；`close()` 清理 `heartbeatTimer`/`seenMsgIds` 與延遲關閉計時器。
  - `app.js`：集中式 `cleanup()` 與 per-seat `p2pReconnectTimers`（含離房／切模式重設與 `pagehide`）；`aiTimer`/`trickHoldTimer` 先清後設並綁定 `(controllerEpoch, roundNumber, seq)`；局中 `state.cryptoProof` 僅存 `{ ok }` 不留 `deckOrder`；P2P 房主驗證 `fromPeer -> senderSeat` 並以 `try/catch` 走 `EC.applyAction`；客端補 `reqId` 防連點、`p2pSyncedRound`/`p2pSyncedSeq` 單調防亂序、未知他家暗牌改填 `-1`（避開 `0=♣A`）、先發 `state_sync` 後發 `private_hand` 避免換局漏手牌、`roundEnd`/`misdeal` 同步真實 `initialHands`/`initialKitty`；Undo/Redo 遞增 `seq`/`controllerEpoch` 並於 P2P 由房主廣播；同機 `#passCurtain` 同步遮蔽 Eval（桌機側欄／手機提示條／按鈕）。
- **驗收結果**：
  - `node tools/state-test.mjs`：`PASS: [euchre] 1000 games, 0 errors`（含 10% 重複 `reqId`、10% 舊 `seq` 亂序、5% 重連 `controllerEpoch` 切換、每 5 步序列化與資訊隔離、24/32 張牌守恆、每 100 局記憶體穩定、`EUCHRE-RECORD v1` 50 局往返、強制叫王／偽值花色／終局 `reqId`／無 `MentalPoker` 觀戰過濾單元斷言；`misdeal` 另以獨立斷言覆蓋）。
  - `node tools/offline.mjs`：已重建。
  - `node --test tools/verify.mjs`：17/17 PASS。
  - `node C:\projects\webApp\webapp-kit\tools\stability-lint.mjs C:\projects\webApp\euchre`：0 error(s), 0 warn(s)。
  - 回歸測試：`test-properties.mjs`、`test-crypto-p2p.mjs`、`test-e2e-edge.mjs`（Edge CDP 雙視窗＋雙分頁 SRA P2P＋`offline.html`）全數 PASS（0 errors）。
- `[KNOWN_BUGS_CANDIDATE]` [P2P 遮罩佔位碰撞合法牌 ID] 客端重建脫敏手牌時以 `new Array(n).fill(0)` 填充他家暗牌，但 `0` 為合法牌 ID（如 `♣A`）-> 未知牌佔位符一律使用 `-1` 或 `null`，嚴禁使用 `0`（並注意 `cloneState` 與規則建立子物件之欄位順序須一致，以免 `JSON.stringify` 對稱比對失敗）。
