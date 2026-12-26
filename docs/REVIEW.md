# 產品評審團審查意見：`euchre`

> 修繕進度：已於 v002 完成 Top 3 與關鍵 Bug 修繕
> 審閱日期：2026-12-26｜審閱模式：多觀點產品評審團（唯讀審閱，未修改任何程式碼）
> 綜合評分：**77 / 100**（🟡 75-89 堪用待打磨）｜美學 82 · 介面合理性 72 · 極簡 71 · 傳播 76 · 護城河 84
> 一句總評：核心規則與 5 墩雙明手 AI 堪稱特級大師水準，但手機三層按鈕過小易誤觸、評估面板中英夾雜、P2P 悔棋不同步與單機版 SRA 自證宣稱落差拖累了整體完成度。

---

## 1. 一句總評與五維短評

> **總評：核心引擎與 AI 實力是特級大師級的，但手機介面與多語系外殼像趕工打包的工程原型——底層算得飛快精準，表層卻讓拇指與非英語玩家處處碰壁。**

| 審查維度 | 分數 | 一句短評 |
| --- | --- | --- |
| 🎨 美學與視覺氣質 | **82** | 無印米白與松綠牌桌節制耐看、`RB`/`LB` 徽章清晰，但「◎ 評估」與追蹤器外露未翻譯的英文與 camelCase 工程標籤破壞氣質。 |
| 🖐️ 互動／流程與介面合理性 | **72** | 雙欄與 4 分頁架構對題，但手機版三層共 12 顆按鈕全縮水到 30–38px、`↺ New` 無防誤觸且直接清空復原堆疊，P2P 悔棋亦會不同步。 |
| ✂️ 80/20 減法極簡（KISS） | **71** | 68 顆按鈕散落四處，單「AI 建議」就拆出 `Hint`、`◎ Eval` 與 `Eval` 分頁三個重複入口，規則縮寫 `StD`/`CA` 對新手極不友善。 |
| 🚀 病毒傳播與分享動機 | **76** | 獨立 QR `<svg>` 與 `#puzzle=` 深連結架構完整，但題庫答對沒進度感、戰績分享缺成績單鉤子，難以觸發社群轉傳。 |
| 🏰 差異化護城河 | **84** | `effectiveSuit` 全鏈路貫穿、17.61ms 5 墩雙明手 AI 與 L6 單打 3p/4p EV 驗證，技術護城河在純靜態尤克牌中極為罕見。 |

---

## 2. 七問直擊

### 2.1 賣點是什麼？
- **核心賣點**：為**想練成進階牌技的北美／大英國協尤克牌（Euchre）玩家**，提供一款「離線免註冊、自帶雙明手 5 墩計算機與 4×6 副傑克記牌板」的單人練功與親友同桌工具。
- **情境與差異化**：一般線上 Euchre 多半是抽水廣告、強制真人配對或會偷看暗牌作弊的電腦；本案真正的強項是**嚴格視野隔離的 L1–L6 AI**、**即時期望值剖析（`◎ Eval`）**與 **10 題經典戰術題庫**。但目前首屏把 `Solo vs AI`、`Online P2P`、`Card Tracker` 與各種變體全擺在同一個起跑線上，導致「練功教練」這個核心賣點被混雜的功能群淹沒。

### 2.2 功能有達到宣稱嗎？（功能核實）
逐條核實 `README.md`、`docs/HANDOFF.md` 與介面按鈕 vs 實際 JS 實作，發現 **4 處實作落差與漏洞**：

1. **Mental Poker SRA 在線上 P2P 並非真正零信任多方加密（`app.js` `startP2PShuffleAndSync`）**
   - **宣稱**：`#p2pLobbyBox` 與 `README.md` 宣稱支援 257-bit SRA 加密發牌，並於局後以金鑰證明驗證公平性。
   - **實作**：`startP2PShuffleAndSync()` 是在**房主單機記憶體內**跑完 `MP.runFullProtocol(['S','W','N','E'])` 並自驗一次 `verifyProofBundle(proof)`，再由房主把明文 `{ type: 'private_hand', hand }` 逐一 `sendTo` 各客端，最後僅透過 `state_sync.cryptoText` 傳一段「已驗證」字串給客端顯示。客端全程沒拿過密文牌堆、沒持有私鑰、也沒在局後收到 `proof` 重算驗證——對房主作弊毫無防禦力，屬於「房主單機自證」而非真正的網路 Mental Poker。
2. **P2P 連線下「悔棋」會失敗或雙方不同步（`app.js` `performUndo` / `handleP2PMessage`）**
   - **宣稱**：真人同意制悔棋。
   - **實作**：`pushUndo()` 僅在房主端執行，非房主客端的 `undoStack` 永遠是空的；當客端發出 `undo_request` 並收到 `undo_response(accept: true)` 時，客端執行 `performUndo()` 會直接跳出「沒有可悔的步」。反過來房主端執行 `performUndo()` 後，程式碼漏了呼叫 `broadcastP2PState()`，導致其他玩家的牌桌停在舊狀態。
3. **HTML 標籤錯誤與 Mode 彈窗覆寫座位設定（`index.html` L346、`app.js` L1296）**
   - `index.html` 第 346 行 `<button type="button" class="seg-btn active" data-preset="classic" data-text="presetClassic">Classic (24)</option>` 誤將 `</button>` 寫成 `</option>`。
   - 在 `#modeDialog` 勾選 P2P 並於 `#seatConfigBox` 調整人類／AI 座位後，只要按下「建立房間（`#createRoomBtn`）」，`onStatus('ready')` 會直接將 `seatKinds` 強制重設為 `['human','ai','ai','ai']`，且彈窗不會自動關閉。
4. **題庫模式按「↺ New」不會退出題庫身分（`app.js` `startNewRound`）**
   - 在題庫模式（`playMode === 'puzzle'`）下點擊工具列 `#newRoundBtn` / `#mqNewBtn`，`startNewRound()` 會清空 `activePuzzle = null` 並發全新隨機牌局，但 `playMode` 沒有切回 `'solo'`，導致 `#modeBadge` 仍顯示題庫模式。

### 2.3 操作方式、任務流程與介面配置合理且最佳化了嗎？
- **優點**：手牌採用「點一下預選上浮、再點一下直接出牌（或按底部 `Play`）」雙流暢模式，桌機雙欄 `1280×800` 無捲動溢位，4 顆叫牌／出牌即時亮綠框提示非法跟牌並彈出說明 Toast。
- **明顯痛點**：
  1. **手機版（`<=959px`）底部三層疊羅漢＋觸控熱區全面不及格**：
     `.hand-actions`（4 顆，高 34px）＋ `.mobile-quick-strip`（4 顆，高 30px）＋ `.mobile-tabs`（4 顆，高 38px）共 **12 顆按鈕**堆在底部，全都小於 `44×44px` 拇指安全區；頂欄 `#shareBtn` 與 `#help` 更縮到 `32×32px`。30px 高的 `#mqNewBtn` 緊貼 34px 高的 `#actionBtn`，單手操作極易誤觸洗牌。
  2. **高風險操作無防護且無法 Undo**：
     `#newRoundBtn`、`#mqNewBtn` 與記分板的 `#resetScoreBtn` 皆為「一點即發」且沒有二次確認；更嚴重的是 `startNewRound()` 一執行便清空 `undoStack = []`，誤觸當局直接歸零無法復原。
  3. **AI 建議入口三重重複，且叫牌時手牌按鈕佔位冗餘**：
     玩家要看 AI 建議，桌面上有 `#hintBtn`（點了會偷偷把 `evalEnabled` 全域打開）、`#evalToggleBtn` / `#mqEvalBtn` 與底部分頁 `#tabEval` 三個入口；叫牌階段（`bid1` / `bid2`）下方的 `Play` / `Clear` 整排失能灰顯，卻仍佔去一層垂直高度，把桌面壓得更扁。
  4. **題庫與存檔入口藏得太深**：
     10 題經典題庫（`#puzzleBtn`）與牌局紀錄匯入匯出（`#ioBtn`）被塞在側欄「Record」次分頁的標題列裡，手機端玩家要切到「Record」頁才會發現這裡竟然有教學題庫。

### 2.4 KISS 了嗎？最簡了嗎？
- **尚未做到 80/20 克制**：靜態 DOM 含 **68 顆按鈕、7 個 input、9 個 select**。頂欄同時放了 `ModeBadge`、`v001 by TaiOne`、AI 難度下拉、18 語系下拉、分享鈕、`?` 鈕共 6 個項目，這讓「難度」和「語言」這種低頻設定常駐搶佔極珍貴的手機頂部空間。
- **工程師腔與未本地化字串外露**：
  - 牌桌 Meta 條 `#ruleTag` 直接用 `24 · First to 10 · StD · CA` 這種簡寫黑話（新手根本看不懂 `StD` 與 `CA` 是什麼）。
  - `#centerMeta`、`#trackerSummary`、`#bidHistoryWrap`、`#moveLog` 硬編碼英文組字（`Trick 1/5`、`Kitty: 4`、`Played 4 · Unseen/Kitty 20`、`R1:`、`T1:`）。
  - `euchre-ai.js` `evaluatePosition()` 直接回傳英文 `Pick Up`、`Order Up`、`Call`、`Pass` 與 camelCase 工程標籤（`canadianForced`、`createVoid`、`trumpIn`、`keepBower`），`renderEvalPanel()` 原封不動用 `innerHTML` 印給使用者，切換成繁體中文時呈現中英夾雜。

### 2.5 有更好的做法嗎？
- **合併 AI 提示與評估**：砍掉獨立的 `#hintBtn`，統一保留「`◎ 建議 / 評估`」單一開關（桌面直接點開右側評估面板，手機於牌桌顯示單行精簡建議列，需要明細再點該列跳轉 `Eval` 頁），瞬間騰出底部控制空間。
- **依遊戲階段動態切換底部動作列**：叫牌階段（`bid1`/`bid2`）直接將 `#bid1Panel`／`#bid2Panel` 置換到底部動作區位置，隱藏無用的 `Play`/`Clear` 按鈕，讓出牌中央區呼吸感提升 30% 以上。
- **題庫獨立成輕量入口與過關進度**：把「經典 10 題」拉出到「Mode / 選單」或記分板旁並記錄本地已通關題數，答對後直接提供「下一題」按鈕，把單局練功變成連續闖關體驗。

---

## 3. 六大評審犀利點評

- **🎨 美學與視覺總監**：無印暖紙底配松綠牌桌與純 SVG 牌面非常對味，尤其 `RB`/`LB` 小徽章讓副傑克變花色一目了然；但「◎ 評估」面板裡滿屏的 `canadianForced`、`trumpIn` 與 `Best: Order Up ♥ (EV +1.42)` 就像沒穿衣服的除錯日誌，徹底破壞了日系工具的完成度。
- **🖐️ 互動／流程與介面合理性審查員**：手機版把三排共 12 顆按鈕擠在 390px 寬度的底部，最高才 38px、`mq-btn` 甚至只有 30px，還把會直接清空復原堆疊的「重開一局（`↺ New`）」塞在拇指最容易誤按的位置，這是明確的可用性瑕疵。
- **✂️ 80/20 減法極簡師**：68 顆按鈕太多了！頂欄的語系與「?」內的語系重複，工具列的 `Hint` 與 `◎ Eval` 功能重疊，`↺ New` 與 `Reset` 容易混淆；把低頻的語系、外觀與變體縮進「？」或「模式」，手機快捷列拿掉或併入選單，首屏才能真正呼吸。
- **🚀 病毒傳播與分享顧問**：有 QR Code 和 `#puzzle=` 深連結是很好的底子，但現在按分享只會丟出一個冷冰冰的規則參數網址（`#d=24&t=10&sd=1...`）；若能在局末「結果卡」一鍵生成帶勝負比數、L6 評級與該局牌譜的挑戰連結，傳播力才會起來。
- **😈 魔鬼代言人**：你對玩家宣稱這是「Zero-trust Mental Poker (SRA) 零信任發牌」，結果 `startP2PShuffleAndSync` 竟然是房主自己生完 4 家金鑰、自己驗證完、再用 `private_hand` 明文派牌，甚至客端按悔棋還會因為沒有 `undoStack` 直接報「沒有可悔的步」——這個宣稱與實作落差在專家眼裡會直接扣信用分。
- **🎯 領域／目標族群專家**：尤克牌老手最在乎的 `effectiveSuit`（副傑克計入王牌花色的跟牌與斷門判定）和 `Canadian Loner`／`Stick the Dealer` 規則寫得滴水不漏，L6 單打 3p vs 4p 雙明手驗證也很地道；只可惜 `StD`/`CA` 縮寫與純英文評估標籤讓想學規則的新手看得很吃力。

> **評審團觀點衝突處**：**領域專家**極力主張保留桌機右側的「4×6 記牌矩陣＋斷門追蹤表＋即時 EV」完整戰術資訊以維持練功差異化；**極簡師**則認為首屏同時展示記分板、工具列、3 個分頁與 12 顆手機底部按鈕已超出負荷，主張將手機快捷列精簡並合併 `Hint` 與 `◎ Eval`，在不減損雙欄專業度的前提下搶救首屏純淨度。

---

## 4. 🏆 Top 3 最該改的高槓桿升級建議

1. **【投入小 × 爽度極高】重整手機底部控制區，刪除重複入口並拉齊 `44px` 拇指熱區**
   - **位置**：`index.html`（`.hand-actions`、`.mobile-quick-strip`、`.mobile-tabs`）與 `style.css` `@media (max-width: 959px)`。
   - **怎麼改**：
     - 合併 `#hintBtn` 與 `#evalToggleBtn`／`#mqEvalBtn`，保留單一「`◎ 評估`」開關。
     - 叫牌階段（`bid1`／`bid2`）自動隱藏無作用的 `.hand-actions`（`Play`、`Clear`），改將叫牌按鈕放至大拇指區且 `.call-btn`、`.act-btn`、`.tab-btn` 高度統一調升至 `>= 44px`。
     - 將 `#newRoundBtn` / `#mqNewBtn` 加上「局中點擊需二次確認（或雙擊確認）」保護，防止誤觸清空整局與 `undoStack`。
2. **【投入小 × 爽度高】消除全介面未本地化的工程標籤與規則黑話**
   - **位置**：`euchre-ai.js` `evaluatePosition()`、`app.js`（`renderMetaBar`、`renderCenter`、`renderTracker`、`renderEvalPanel`、`renderMoveLog`）與 `locales.js`。
   - **怎麼改**：
     - 將 `evaluatePosition()` 的 `tag`（`canadianForced`、`createVoid`、`trumpIn`、`keepBower`、`rightBower`、`leftBower` 等）與 `label` 前綴改回傳語意化 i18n key 與結構資料，由 `app.js` 依目前語系渲染。
     - 將 `Played / Unseen / Kitty / Trick / Best / R1 / R2 / T1` 全部納入語系字典；`#ruleTag` 的 `StD`、`CA` 在懸停／點擊或資訊條改以可讀標籤呈現。
3. **【投入中 × 信任與穩定度大增】誠實對齊 P2P 加密說明並修補 P2P 悔棋與離線狀態同步**
   - **位置**：`app.js`（`startP2PShuffleAndSync`、`performUndo`、`handleP2PMessage`、`applyModeSettings`）與 `index.html`（L346 `</option>` 修正、`#p2pLobbyBox` 文案）。
   - **怎麼改**：
     - 修正 `index.html` L346 閉合標籤錯字；`createRoomBtn` 成功建房時保留 `#seatConfigBox` 選擇的人類／AI 配置並自動收合對話框或切換為房間等待狀態。
     - `performUndo()` 在 `playMode === 'p2p' && p2pIsHost` 時補呼叫 `broadcastP2PState()`，客端點擊悔棋則統一由房主廣播回復狀態（無須客端自帶 `undoStack`）。
     - 若短期不改寫成多輪網路互動 SRA 交換，`#p2pLobbyBox` 與 `README.md` 應誠實標註為「房主發牌附 SRA 密碼學洗牌驗證證明」並於局末將 `proof` 送交客端實質執行 `MP.verifyProofBundle(proof)`，或實作真正的客端密鑰交換。

---

## 5. 💎 最值得保留、千萬別改壞的原亮點

1. **全鏈路一致的 `effectiveSuit`（副傑克變花色）規則引擎**：從手牌排序、合法跟花驗證、贏墩判定、斷門推論到 4×6 記牌矩陣的 `RB`/`LB` 徽章毫無死角，這是 Euchre 最容易寫錯、也最值錢的基本功。
2. **嚴格視野隔離＋17.61ms 5 墩雙明手 AI（含 L6 單打 EV 驗證）**：AI 絕對不偷窺暗牌與莊家棄牌，且在叫王與關鍵殘墩展現出極具壓迫感的高手直覺。
3. **無印暖色調紙感與 4×6（變體 4×8）記牌／斷門雙矩陣**：資訊密度與視覺克制在桌機雙欄下取得極佳平衡，對進階學習者的心智輔助價值極高。

---

## 6. 📋 給開發窗口的討論起手式（精準改版指令）

> 我們剛完成 `euchre` (`v001`) 的多觀點深度審查，核心規則（`effectiveSuit`）、L1–L6 雙明手 AI 與 4×6 記牌矩陣評價極高（護城河 84 分），但介面人機工學與宣稱落差把總分拉在 77 分。請依以下順序討論並排定 `v002` 打磨項目（暫不更動核心計分與 AI 搜尋演算法）：
> 1. **手機熱區與減法整併（P0）**：修正 `index.html` L346 `</option>` 誤植；將 `#hintBtn` 併入單一「`◎ 評估`」開關；叫牌階段隱藏無用的 `.hand-actions`；將手機端 `.call-btn` / `.act-btn` / `.tab-btn` / `.icon-btn` 全部提升至 `>= 44px` 並移除過窄的 30px 快捷條（或收斂為 2 顆安全鈕）；為 `#newRoundBtn` 與 `#resetScoreBtn` 加上局中誤觸確認；在題庫模式按新局時正確重設 `playMode = 'solo'`。
> 2. **全面去工程師腔與 i18n 補完（P1）**：把 `euchre-ai.js` `evaluatePosition()` 回傳的英文標籤與 camelCase `tag`，以及 `app.js` 內的 `Played / Unseen / Kitty / Trick / Best / R1 / R2 / T1` 全部改走 `locales.js` 多語系渲染，杜絕中文介面混雜英文除錯字樣。
> 3. **P2P 悔棋同步與密碼學證明誠實對齊（P1）**：修正 `performUndo()` 在房主執行後未 `broadcastP2PState()` 導致客端卡死的問題（讓客端由房主統一同步回復狀態）；將 `proto.buildProofBundle()` 於局末實際傳給客端驗證 `verifyProofBundle`，或對齊文案真實描述「房主端 SRA 證明」邊界，並修正建房時覆蓋 `#seatConfigBox` 的問題。
