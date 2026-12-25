# 尤克牌 (`euchre`) 專案知識庫

> 專案專屬知識，跨撲克家族共通原則見 `../webapp-kit/docs/KNOWLEDGE-POKER.md`。

## 🎯 第一層：願景、憲法與真人原話（神聖不可動）
- 撲克牌類家族第 15 款作品：**尤克牌 (`euchre`)**，北美與大英國協國民 4 人 2v2 搭檔 24 張王牌吃墩撲克。
- 必守 `POKER-GAME-SPEC.md` 全部 10 項憲法核對清單（靈活混搭補位、悔棋電腦隨時同意／真人同意制、Mental Poker 257-bit SRA、人類天花板 AI＋「◎ 評估」、變體選項全鏈路同步、桌機雙欄＋手機 4 輕分頁、純休閒零賭博）。
- 冷卻策略：完成本機 Git 初始提交與 6 道驗收，**暫不執行 `gh repo create`**，留一鍵補發布指令於 `docs/HANDOFF.md`。

## 💡 第二層：給人看的技術真相與決策依據
1. **副傑克 (`Left Bower`) 變花色是全遊戲最容易寫錯的命脈**：同色系另一花色的 J（`sameColorSuit(s) = 3 - s`）強制歸屬王牌花色 `effectiveSuit(card, trump) === trump`，**連領出、跟花、斷門推論 `voidSuits` 與 4×6 記牌矩陣的排序都必須依 `effectiveSuit` 計算**。
2. **尤克牌 5 墩勝負 70% 在叫王，過度保守會被對手搶叫反打**：實戰校準發現若在 `bid1` 用雙明手理想防禦 (`solveDoubleDummy`) 直接當門檻，會因雙明手悲觀偏差與 `nodeLimit` 截斷而過度 Pass（反殺率僅 10.6%，EV 反而輸給積極叫王）。最終 **L5/L6 採精準校準的 Bower/void/upcard 門檻，並由 L6 專門針對單打候選 (`ev.recommendAlone`) 跑 12-world 3p vs 4p 雙明手 EV 驗證**，成功達成全 5 對單調正報酬且 L6 P95 僅 **17.61ms**。
3. **莊家換牌 (`dealerDiscardCard`) 的資訊隔離**：第一輪叫莊撿牌後，其他三家公開知道 `upcard` 曾進莊家手牌，但**不知道**莊家棄了哪一張；因此 `getVisibleState` 對非莊家強制回傳 `knownDiscard: null`，且若莊家打出或顯示該花色斷門即解除 `knownDealerUpcard` 假設，避免間接洩漏棄牌。

## ⭐ 第三層：核心決策與踩坑解法
- **`state_sync` 不可把 `state.kitty` 設為 `null` 後再直接傳給 `cloneState`**：Gate 6 雙分頁 P2P E2E 捕獲 `Cannot read properties of null (reading 'slice')`；已在 `handleP2PMessage` 與 `cloneState` 雙層防護 `Array.isArray(...) ? ... : []`。
- **`QrEncode` 呼叫契約**：須用 `window.QrEncode(link, 'M').toSvg({ pixelSize: 180, margin: 2 })` 而非傳入 `{ size }` 物件。
- **第 6 題題庫與 L6 的真實對弈**：初版 `euchre-trump-in` 讓南家同時有 ♥9 與 ♦J（副傑克），L6 精確選擇用較小的 ♥9 將吃省下副傑克 ♦J，因此將題目昇華為「小王牌將吃，保留副傑克」；`lead-trump-maker` 亦對齊最高 EV 首攻「先兌現旁門 ♣A」。
- **Mutation Testing 補邊界斷言**：`M07_StickDealerDisabled` 與 `M09_Round2AllowsTurnedDownSuit` 因 AI 本身只走合法叫牌不會踩到，需在 `test-properties.mjs` 直接以 `assert.throws` 驗證 `applyBid2` 拒絕違法叫牌，達到 12/12 100% KILLED。

## 📥 第四層：近期收件區
- 2026-12-25：完成 `v001` 首版開發、17/17 `verify.mjs`、0/0 `stability-lint`、6/6 品質驗收與本機 Git 初始提交（待冷卻後補建倉推送 GH）。
