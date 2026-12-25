# 審判庭棋局：滿潮判令（Chessforark）v0.5.0

艾麗妮主題趣味戰棋。審判庭怕海水，海嗣怕燈光；踏進敵對地板受困一回合。
設計文件見 [docs/審判庭棋局-遊戲架構-v0.2.md](docs/審判庭棋局-遊戲架構-v0.2.md)。

目前進度：v0.5.0 階段E（AI Alpha-Beta 深度搜尋＋靜止搜尋＋性格分級、成長閉環結算回饋/商店預覽/同模式再來一局）；此前為美術精緻度提升版（頭像風格 Q 版精緻小人＋程序化地板質感＋立繪/艾麗妮待機與勝利影片＋整體 2.5D 視差＋終端機設計系統＋完整外殼＋原創日文語音＋後台日常系統）。部署延後，待免費雲端機器與網域；語音 mp3 與 web/art 立繪/影片二進位另行交付（不進 git snapshot），缺圖/缺語音時自動 fallback 小人/瀏覽器日語朗讀/字幕。

## 架構

一份確定性 TypeScript 規則引擎走天下，前端、測試、AI 模擬器共用；之後後台驗證也用同一份。

| 檔案 | 職責 |
|---|---|
| `src/engine.ts` | 純函數規則引擎：移動、技能、地板、受困、領地、勝負、事件溯源重建。無 DOM／網路／隨機 |
| `src/ai.ts` | 階段E AI：negamax Alpha-Beta＋PVS 根節點＋迭代加深、吃子/破盾 MVV-LVA 著法排序、靜止搜尋（吃子/破盾/升變）、核心壓力/領地/資源/受困/技能冷卻評估；難度＝深度（入門1/普通2/困難3/挑戰4）＋寬度＋性格（侵略/領地/技能型）＋有界軟失誤（不送子），節點預算＋硬時間上限（≤150ms） |
| `src/content.ts` | 單人內容資料：教學、10 殘局、8 關遠征、每日挑戰、15 成就、原創台詞 |
| `src/preview.ts` | 零猜測戰術預覽核心（階段D）：引擎純函數試算＋before/after diff，受困/免疫歸因/最終落點/反吃威脅，零 DOM、不改真狀態 |
| `src/simulate.ts` | AI 對 AI 平衡模擬 CLI |
| `web/modules/*.ts` + `web/app.ts` + `web/index.html` + `web/styles*.css` | 前端（階段A解耦）：state/sequencer/audio/online/board/game/backend/shell/figures/preview/tactical-hud/hud/growth 模組串接成 bundle，app.ts 為薄入口，樣式分三檔 |
| `scripts/build-web.mjs` | 零依賴打包：去型別後依序串接 engine+content+ai+preview+web/modules+app 成單一 `web/bundle.js`（file:// 可開） |
| `scripts/check-web.mjs` | 無頭 DOM 煙霧檢查：載入、點棋、移動、結束回合、AI 回應 |
| `test/engine.test.ts` | 核心規則測試＋隨機對局 fuzz 不變量＋事件重建一致性 |
| `src/server.ts` + `src/server/*.ts` | 後台（階段A解耦）：server.ts 薄入口，db/auth/games/daily/rooms/http/routes 領域模組經 ctx 註冊（context.ts）；HTTP API＋WebSocket＋SQLite |
| `src/ws.ts` | 自寫最小 RFC 6455 WebSocket（文字訊息、碎片、ping/pong），零依賴 |
| `test/server.test.ts` | 後台整合測試：API、WS 雙人對局、非法步拒絕、逾時、重連、重啟恢復、綁定、權限隔離、fuzz |
| `Dockerfile` / `docker-compose.yml` | 免費雲端部署（ARM／x86 雙架構），資料卷保存 SQLite |

棋局以事件溯源保存：`createGame(difficulty)` + 事件串即可 `replay()` 重建完整狀態，
之後雲端存檔、棋譜回放、斷線重連、作弊稽核都由同一份事件串推導。

## 執行

需要 Node.js >= 22.6（使用內建 TypeScript 型別剝離，無第三方依賴、不用 `npm install`）。

```bash
npm test                 # 引擎測試 + 後台整合測試
npm run build:web        # 打包前端到 web/bundle.js
node scripts/check-web.mjs
node src/simulate.ts 50 hard     # AI 對 AI 模擬：場數、難度
npm run check            # 全部測試 + 打包 + 前端煙霧檢查 + 模擬 20 場
npm start                # 啟動後台（預設 http://localhost:3000，含前端靜態檔）
```

玩遊戲兩種方式：

- 離線單人：`npm run build:web` 後直接開 `web/index.html`（不連後台、不假裝同步）。
- 完整版：`npm start` 後開 `http://localhost:3000`，自動建立訪客身分，可雲端存檔續局、開房間連線對戰。

環境變數：`PORT`（預設 3000）、`DB_PATH`（預設 `data/chessforark.db`）、
`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI`（綁定用，見下）。

## 已實作規則

- 8×8、標準十六顆、普通／燈光／海水地板；起始領地上下各兩列
- 受困一回合（不能移動、完全不能放技能），依觸發方式計時，兩邊對稱：
  - 踏入型（自己移動、易位車、交換位置、被擊退／牽引進敵對地板）：當回合技能階段即受困
    （該棋子不能放技能），並完整受困下一個己方回合，之後解除；站在原地不重複觸發
  - 覆蓋型（技能／判令卡／潮汐把地板推成敵對、蓋住靜止棋子）：受困下一個尚未開始的
    己方回合。潮汐在回合交界結算，海水蓋住審判庭時困的是即將開始的該回合，不會連困兩回合；
    燈光推進蓋住海嗣同理
  - 免疫：勇敢、相鄰守護友軍、守夜人相鄰友軍結陣各抵消一次受困，對所有來源有效
    （含束縛判令）；被標記者受困加倍為兩個完整回合
- 先移動，再由任一友軍放一次主動技能（或結束回合）
- 燈火／潮力＋冷卻雙成本；吃子、標記擊殺、升變得資源
- 標記無到期：直到被吃（額外得 1 資源）或對局結束才消失；受困加倍不清除標記，之後再受困仍加倍
- 冷卻語意：施放時設為 N（迅捷 −1、最低 1），每個己方回合開始 −1；中間 N−1 個己方回合
  不能放該技能，第 N 個己方回合歸零可用（冷卻 1 即下回合可用）
- 判令卡（成本一律 2 資源）：燈油補給獲得 3 資源、淨 +1（資源上限 5，滿時收益被上限吃掉）；
  束縛判令限站在敵對地板的非核心敵人，走受困免疫流程（可能被勇敢／守護／結陣抵消）；
  增援令與潮母產卵都不召喚底線死兵（審判庭兵不召在 y=0、海嗣幼體不召在 y=7）
- 獵手嗜血連跳只在吃一般棋子後觸發；攻擊核心（破盾或擊破）不連跳、不需選落點
- 領地由技能、吃子、潮汐（與燈光交替）一格一格推進，改變前一回合預告
- 擊破核心獲勝，核心護盾擋第一次攻擊；破盾得 1 資源並把核心腳下地板推向攻擊方一格
- 滿潮決戰：第 14 回合起（入門第 18 回合，階段E提前以降低裁定比例）雙方核心護盾消散且無法恢復（技能／判令卡皆失效），終局以擊破核心分勝負
- 保留易位與升變（騎士／審判官／燈塔守衛），取消吃過路兵
- 讓子難度：入門（海嗣少獵手＋幼體、決戰較晚）、普通（少獵手）、困難（完整）、挑戰（完整＋潮力 3、AI 更積極）
- 核心技能（文件第 4 節候選）＋固定個人特性（勇敢／迅捷／敏銳／守護）
- 敵人意圖只預告主要威脅（核心或艾麗妮將被吃）
- 戰術 HUD：雙方資源槽（燈火/潮力圖示格＋數字）、領地拉鋸條（燈光/石板/海水比例＋交界標記）、回合與移動/技能階段指示、滿潮倒數警示、核心護盾狀態；關鍵字（燈火/受困/護盾/滿潮等）可點開規則氣泡
- 零猜測戰術預覽：懸停/聚焦/點選落點或技能目標，先以引擎純函數試算再下令——是否受困、被勇敢/守護/結陣抵消的原因、推/拉/交換後最終落點（幽靈棋子＋箭頭）、落點反吃威脅與攻擊來源，全部即時標在棋盤與預覽面板；觸控改為點選預覽→確認執行，預覽不改變真狀態
- 操作流加速（Phase 3）：Pointer Events 拖曳落子（浮起跟隨、合法格高亮、拖出彈回，與點擊無縫相容，依幽靈預覽設定確認）；快捷鍵 Space 確認／結束回合、Z／Ctrl+Z 悔棋、F 翻轉、1–4 預選技能／判令卡、Esc／右鍵取消；對手演出中長按畫面或按住 Space 2x 快轉；設定可開啟「無可用技能時自動結束回合」（預設關）；手機直屏底部拇指操作列（確認／技能／判令卡／結束，觸控 ≥48px）

## 已知簡化

- 升變選擇器（騎/審/燈）與獵手連跳介面已補齊
- 潮母召喚上限 10 兵；艾麗妮被擊敗損失 2 燈火但不立即敗北；48 回合拖局依領地＋子力裁定（滿潮決戰後多數對局以擊破核心結束，裁定僅為保底）
- 踏入敵對地板得 1 資源（風險收益），受困頻率由約 0.9 提升至約 2.8 次／場
- 判令卡模式已實作（獨立開關、預設關）

## 平衡調整紀錄

第一輪（每難度 50 場）：調整前入門 44%、普通 44%、困難 36%、挑戰 34%。
調整：審判庭開局燈火 2→3、入門海嗣潮力 2→1、潮母技能成本 2→3／冷卻 3→4、潮汐與燈光交替推進。
調整後：入門 50%、普通 46%、困難 34%、挑戰 38%。

第二輪基線（每難度 200 場，舊 1 層 AI）：入門 48.0%、普通 35.5%、困難 36.0%、挑戰 35.5%，
平均 20–25 回合、受困 0.6–1.0 次／場、技能 4.3–7.2 次／場。失衡來源：海嗣技能組
（召喚/牽引/護盾恢復/連跳/進化）強於審判庭、1 層 AI 送子、受困純懲罰導致 AI 全面避開敵對地板。

第二輪調整：AI 升級 2 層搜尋＋難度分級；踏入敵對地板得 1 資源；艾麗妮技能成本 3→2；
海嗣祭司/礁岩/獵手技能附帶領地推進；地形技能冷卻 2→3；深海之心護盾冷卻 4→5；
潮汐間隔 4→3；讓子梯度重排（入門少獵手＋幼體、普通少獵手、困難完整、挑戰完整＋潮力 3）。

第二輪結果（每難度 200 場，審判庭勝率）：

| 難度 | 勝率 | 平均回合 | 受困/場 | 技能/場 | 裁定比例 | AI ms/回合 |
|---|---|---|---|---|---|---|
| 入門 | 63.5% | 16.7 | 1.58 | 10.6 | 12% | 5.6 |
| 普通 | 46.0% | 25.5 | 2.83 | 15.0 | 32% | 7.9 |
| 困難 | 36.0% | 24.9 | 2.75 | 15.0 | 27% | 9.2 |
| 挑戰 | 34.0% | 27.0 | 2.79 | 15.6 | 35% | 8.9 |
| 困難＋判令卡（100 場） | 47.0% | 28.2 | 4.00 | 10.4（卡 11.8） | 44% | 13.7 |

誠實註記：AI 對 AI 與真人對局有差異（真人會犯不同錯誤、也會用連招）；第二輪裁定比例約三成偏高，
表示核心擊破仍偏難，已由第三輪處理。

第三輪（降低裁定比例）：診斷發現裁定局中海嗣護盾多半完好（普通 28/35、挑戰 34/38，
每 100 場抽樣），護盾恢復約 0.65 次／場，終局子力少、核心能逃，AI 也不願花一回合破盾。
調整：滿潮決戰（第 20 回合起護盾消散且不可恢復，入門第 24 回合；`BALANCE.lateGameRound` /
`beginnerLateGameRound` 可回滾）；破盾得 1 資源並推進核心腳下領地一格；深海之心護盾恢復
成本 2→3／冷卻 5→6；AI 護盾估值 180→320、核心壓迫權重提高並隨決戰接近遞增、攻擊核心的
步不被候選剪枝丟棄；補償入門海嗣開局潮力 1→2、失誤率 0.38→0.30。
（試過「攻擊核心幾何獎勵」，裁定反而上升，已撤回。）

第三輪結果（每難度 200 場，審判庭勝率）：

| 難度 | 勝率 | 平均回合 | 受困/場 | 技能/場 | 裁定比例 |
|---|---|---|---|---|---|
| 入門 | 68.0% | 17.4 | 2.19 | 11.1 | 3.5% |
| 普通 | 54.5% | 21.1 | 2.88 | 14.6 | 11.5% |
| 困難 | 38.0% | 21.2 | 3.21 | 14.2 | 9.0% |
| 挑戰 | 38.5% | 20.3 | 2.17 | 11.5 | 9.5% |
| 挑戰＋判令卡（50 場） | 42.0% | 23.3 | 4.08 | 9.2（卡 11.0） | 8.0% |

裁定由 12–35% 降至 3.5–11.5%；對局變短（平均回合 16.7–27.0 → 17.4–21.2），
受困與技能「每回合」頻率維持（技能/場下降是因對局變短）。AI 耗時循序量測
困難 10.6 ms／回合、挑戰＋判令卡 16.1 ms／回合。普通 54.5% 略偏審判庭、
困難與挑戰勝率接近，真人試玩後可再校準。

第四輪（最高規格打磨後，每難度 300 場，審判庭勝率）：引擎修復（潮汐受困對稱、易位車受困、燈油補給淨+1、束縛免疫、增援不召底線、AI 剪枝基準）後 AI 不再被迫放淨負技能，普通難度 profile 放寬補償。

| 難度 | 勝率 | 平均回合 | 受困/場 | 技能/場 | 裁定比例 |
|---|---|---|---|---|---|
| 入門 | 69.3% | 17.3 | 2.19 | 7.3 | 4.3% |
| 普通 | 51.3% | 18.9 | 2.14 | 8.0 | 9.7% |
| 困難 | 35.7% | 18.0 | 1.89 | 7.8 | 6.3% |
| 挑戰 | 33.0% | 20.5 | 2.31 | 9.0 | 12.0% |

裁定全難度 <15%，勝率梯度單調。技能/場下降是 AI 拒絕淨負技能的正確行為；真人試玩後若技能存在感太低，調 AI 估值而非回復 bug。

第五輪（階段E AI 深度升級後，每難度 100 場，審判庭為 depth3 參考對手）：Alpha-Beta＋PVS＋
靜止搜尋＋性格權重取代隨機送子後， competent 防守使裁定一度升至 20–36%；以核心區協同評估、
落入敵方核心區的著法排序保留、重複局面懲罰、滿潮決戰提前至第 14 回合（入門 18）與
裁定上限延至 48 回合壓回。深度梯度入門 1／普通 3（窄寬度＋少量軟失誤）／困難 3（寬）／挑戰 4。

| 難度 | 審判庭勝率 | 裁定比例 | 平均回合 | 受困/場 | 技能/場 | 平均 AI ms | 最大 AI ms |
|---|---|---|---|---|---|---|---|
| 入門 | 92.0% | 11.0% | 27.2 | 6.10 | 12.6 | 16.4 | 144 |
| 普通 | 59.0% | 10.0% | 25.6 | 3.55 | 11.8 | 20.2 | 140 |
| 困難 | 39.0% | 6.0% | 22.9 | 3.74 | 12.0 | 25.6 | 105 |
| 挑戰 | 27.0% | 8.0% | 24.3 | 4.49 | 13.3 | 45.0 | 167 |

勝率梯度單調、裁定全難度 <15%、平均 AI 每步 <100ms。最大單步偶超 profile 截止
（根節點生成與重複局面重播在截止檢查外），截止為軟上限＋節點預算雙保險，實機低階裝置需再驗。

第六輪（Phase 6 性格分化後，每難度 200 場）：命名性格預設（均衡／鋪地壓制／技能連招／
獵手斬殺）接上遠征 8 關，估值新增領地陷阱覆蓋、踏敵地換資源與關鍵地形排序。

| 難度 | 審判庭勝率 | 裁定比例 | 平均回合 | 受困/場 | 技能/場 | 平均 AI ms | 最大 AI ms |
|---|---|---|---|---|---|---|---|
| 入門 | 91.5% | 6.5% | 24.4 | 4.72 | 10.7 | 40.2 | 375 |
| 普通 | 50.5% | 6.5% | 22.9 | 3.59 | 11.5 | 50.4 | 633 |
| 困難 | 33.0% | 9.5% | 22.7 | 4.14 | 11.1 | 54.7 | 420 |
| 挑戰 | 24.0% | 13.5% | 25.7 | 4.91 | 13.2 | 67.4 | 292 |

勝率梯度單調遞減、裁定全難度 <15%。本輪四難度模擬並行執行，牆鐘耗時受 CPU 競爭
膨脹（平均值含審判庭參考對手），單獨執行 `npm run check` 內 20 場 hard 平均 29.2ms/步；
困難／挑戰 profile 時間上限 90/110ms＋節點預算雙保險，硬上限內必回傳。

## 後台與連線（階段 3–5＋修復與日常系統）

- **訪客先玩**：`POST /api/guest` 自動建立訪客身分（IP 限流 120/分鐘、displayName 清理控制字元），
  session token 只存 SHA-256 雜湊、90 天過期。設定 `GET/PUT /api/settings` 走白名單驗證
  （`hints/lines/anim/sound` 布林、`difficulty` 枚舉、`volume` 0–1），未知鍵或型別錯誤回 `400`。
- **Google 綁定**：OAuth 授權碼流程（`/api/auth/google/start` → Google → `/api/auth/google/callback`）。
  綁定後存檔、戰績、設定、錢包、庫存、星級完整保留；若該 Google 帳號已有帳號，訪客資料自動合併過去
  （唯一鍵表以 `UPDATE OR IGNORE`＋清殘留合併，不因同局戰績衝突失敗；兩帳號互為對手的進行中對局
  結算為和局 `merged-self-game`、不動 Elo、只留一筆戰績）。未設定憑證時端點明確回
  `503 google_not_configured`，訪客遊玩不受影響。
- **雲端存檔**：單人對 AI 每步存後台（事件溯源），多存檔槽、刪除（連帶清快取）、跨裝置同帳號續局；
  AI 在後台用同一引擎回應。步驟序號嚴格比對，重送／亂序／分叉一律 `409` 拒絕。
  殘局回合上限以「已用完回合」判定（無免費多一回合）；每日挑戰只接受今天 ±1 天（`daily:today` 為別名）。
- **結束判定**：投降／逾時／斷線／求和／殘局勝負由後台結算，`winnerSide/endReason` 注入回傳的
  view `state`（`phase: 'over'`），不寫入事件串；回放仍由原始事件串重建。
- **舊規則版本**：`rules_version` 與目前不相容的舊局回 `409 rules_version_incompatible` 拒絕走子／悔棋／求和，
  但 `GET /api/games/:id` 與 `/replay` 保留唯讀回放（事件串原樣回傳、無法重播時 `finalState: null`，不回 500）；
  投降可關閉舊局，後台重啟也不會結算舊局。
- **戰績與回放**：結束寫入勝負／難度／回合數／結束原因；`GET /api/games/:id/replay` 僅參與者可讀。
  成就統計分邊歸因（技能／受困只算該玩家造成的；艾麗妮存活／絕境判決只限審判庭勝局；
  殘局／每日／教學勝局不給初次判決與迅捷審判）。
- **連線房間**：8 碼邀請碼（rejection sampling 去模數偏差、等待房 24 小時過期，過期檢查統一套用
  join/ready/spectate/WS/draw）、加入、雙方準備開局（房主執審判庭、完整陣容）、WebSocket 即時同步、
  投降、求和需對方同意（任一方走子即失效）。觀戰僅限進行中房間，結束／過期即關閉，
  且限流比 join 嚴（預設每使用者 20/分鐘、每 IP 30/分鐘，join 為 120/IP/分鐘）。
  `POST /api/rooms/:code/leave`：等待中客人離開釋放座位、房主離開關閉房間、對局中離開視同投降。
- **時鐘優先序（明定）**：**斷線暫停步時**。每回合步時 90 秒；已知斷線時步時凍結
  （`turnPausedRemainingMs`，`turnDeadlineAt: null`），只跑 120 秒斷線寬限；
  輪到斷線玩家時其步時以暫停狀態開始。重連（WS `joinRoom` 或該玩家 HTTP 刷新棋局／房間／配對）
  取消寬限並以**剩餘時間**恢復步時，不給全新時鐘。後台重啟依儲存的 deadline 剩餘時間重掛計時，
  暫停中的時鐘以剩餘時間恢復（寬限不跨重啟），已過期 deadline 結算逾時。
- **快速配對**：佇列以心跳存活（`POST` 入列、`GET` 輪詢刷新，30 秒無心跳清除、不可被配對）；
  rating 視窗 ±200 起、等待每 10 秒放寬 100（上限 1000）；`fillAi: true` 先找真人、視窗內無人才立即 AI 補位並離列；
  `GET /api/matchmaking` 只回本次排隊配到的房間；已有進行中連線對局不可再排（`409 already_in_game`）。
- **WebSocket**：伺服器心跳 ping、逾時（預設 75 秒無 pong/訊息）踢除；單一連線訊息限流（預設 240/分鐘，超限關閉）；
  send 背壓上限 1 MiB（慢消費者直接斷線）；`joinRoom` 清除觀戰身分，切換房間會更新舊房 presence
  並為被棄對局啟動斷線寬限；廣播的 room/game view 每房只計算一次。訊息：`joinRoom` / `joinSpectate` /
  `leaveRoom` / `event` / `resign` / `chat` / `emote` / `ping`。
- **一致性**：append 事件、結束結算（含戰績／Elo／進度／獎勵）、悔棋、配對建房、領獎、購買皆包 SQLite transaction；
  狀態快取回填已知狀態並以 LRU 上限（預設 200）淘汰，刪局清快取，房間聊天與限流桶定期清理。

### 日常系統（後台驗證、雲端保存、防作弊）

貨幣（審判幣 `coins`）與材料（燈芯碎片 `shards`）**僅由後台驗證的遊玩取得**：對局結束獎勵
（連線勝 60/和 35/敗 20、單人依難度、殘局／每日首通、教學首通；即時投降等未實際遊玩的對局不發）、
任務與成就領獎、遠征新星獎勵。所有入帳帶冪等 `source_key` 寫入 `wallet_ledger`，重送／重複領獎不重複發；
沒有任何客戶端可呼叫的發幣端點。簽到只記連續天數與印記（不發貨幣，維持「僅遊玩取得」）。

| API | 說明 |
|---|---|
| `GET /api/wallet` | 餘額＋最近 50 筆帳本 |
| `GET /api/missions` | 每日／每週任務（Asia/Taipei 週期、進度由期間內結束對局事件分邊推導） |
| `POST /api/missions/:id/claim` | 領任務獎勵；未完成 `409 mission_incomplete`、重複 `409 already_claimed` |
| `GET /api/checkin` / `POST /api/checkin` | 簽到狀態／簽到（伺服器日期、同日重複冪等回 `alreadyCheckedIn`） |
| `GET /api/achievements` / `POST /api/achievements/:id/claim` | 成就（含獎勵與 `claimable`）／領獎防重複 |
| `GET /api/shop` | 商店：4 套外觀主題＋4 個台詞包（純外觀，不影響規則／數值／配對）與擁有狀態 |
| `POST /api/shop/:id/purchase` | 扣款購買（交易內扣款＋入庫存）；已擁有 `409`、餘額不足 `402` |
| `GET/PUT /api/appearance` | 外觀選擇雲端保存；只能裝備已擁有主題／台詞包（未擁有 `403`） |
| `GET /api/campaign` | 潮汐遠征 8 關星級（勝 1 星、18 回合內 +1、艾麗妮存活 +1）與總星數；新星每顆 40 幣＋2 碎片，只發一次 |
| `GET /api/codex` | 圖鑑收集進度：成就／殘局／遠征星級／主題／台詞包／棋子／簽到印記與總百分比 |

- **API 概要**：`POST /api/guest`、`GET /api/me`、`GET/PUT /api/settings`、
  `POST/GET /api/games`、`GET/DELETE /api/games/:id`、`POST /api/games/:id/events|resign|undo`、
  `GET /api/games/:id/replay`、`GET /api/records`、`GET /api/content|progress|achievements|stats|leaderboard`、
  `POST/GET/DELETE /api/matchmaking`、`POST /api/rooms`、
  `GET /api/rooms/:code`、`POST /api/rooms/:code/join|ready|leave|draw-offer|draw-accept|draw-decline`、
  `GET /api/rooms/:code/spectate`、上表日常系統 API、`GET /healthz`、WebSocket `/ws?token=...`。
  建局可帶 `content: "puzzle:p01|campaign:c1|daily:YYYY-MM-DD|tutorial:tutorial"` 或 `cards: true`。

## 部署（免費雲端）

```bash
cp .env.example .env   # 填 Google OAuth（可選）
docker compose up -d --build
curl http://localhost:3000/healthz
```

- 映像用 `node:24-alpine`，ARM64 與 x86_64 皆可；零第三方依賴，不用 `npm install`。
- SQLite 放在 Docker volume `chessforark-data`（`/app/data/chessforark.db`）。
- HTTPS/WSS：前面放平台提供的 HTTPS 入口或反向代理（Caddy/Nginx）終止 TLS，
  WebSocket 需轉發 `Upgrade` 標頭。
- Google 綁定設定：Google Cloud Console → 憑證 → 建立 OAuth 用戶端（Web 應用程式），
  授權重新導向 URI 填 `https://你的網域/api/auth/google/callback`，
  把 client id/secret 與該 URI 寫進 `.env`（絕不提交進 repo）。

### 備份與還原

```bash
# 備份（線上熱備份，WAL 模式安全）：把資料庫複製出容器再傳到伺服器外部
docker compose exec chessforark node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('/app/data/chessforark.db');db.exec("VACUUM INTO '/app/data/backup.db'");"
docker compose cp chessforark:/app/data/backup.db ./backup-$(date +%F).db
# 還原：停服務、把備份放回資料卷、再啟動
docker compose down
docker compose run --rm -v "$PWD/backup.db:/restore.db" chessforark sh -c "cp /restore.db /app/data/chessforark.db"
docker compose up -d
```

備份要定期複製到伺服器外部（物件儲存或另一台機器），並實際演練還原一次。

## 已知限制（後台）

- Google 綁定需部署時提供 OAuth 憑證與正式網域 redirect URI；本機以 mock 回應測試通過，
  尚未對真實 Google 驗證。
- 連線對局固定完整陣容（hard）、房主執審判庭；快速配對、Elo 排名、觀戰、聊天已實作。
- 每回合 90 秒為整回合時限（移動＋技能共用）；斷線暫停步時、只跑 120 秒寬限（見上「時鐘優先序」），
  寬限不跨後台重啟，重啟依 deadline／暫停剩餘時間恢復、已過期者結算逾時。
- 日常系統前端已接（階段E成長閉環）；簽到不發貨幣，貨幣／材料僅遊玩取得。
- 單一程序＋SQLite，適合免費機與小規模玩家；規模成長再換 PostgreSQL 與多程序。
- 快速配對為單機佇列（依排名分接近優先），玩家少時需 AI 補位選項。

## 完整版模組

- **單人內容**：教學關（互動引導地板/受困/技能）、10 殘局（勝負條件＋步數限制）、
  潮汐遠征 8 關（進度雲端保存）、每日挑戰（日期種子，成績記錄）。
- **判令卡模式**：開關預設關；每回合抽三選一、12 張卡資料化、成本 2 資源、AI 會用、後台驗證。
- **連線完整化**：快速配對（佇列＋AI 補位）、觀戰唯讀、房間聊天/快捷訊息（長度/頻率限制）、
  Elo 排名分（僅連線）與排行榜 API/前端。呈現層含連線大廳雙立繪對峙、房間等待
  名牌（名稱/Elo/準備/在線）、對戰名牌列＋步時倒數、斷線自動重連提示與立即重連、
  觀戰人數、雙方結算對照；後台 room/game view 提供公開 `players` 名牌（不含 user id）
  與 `spectatorCount`。
- **成就與統計**：15 成就、個人統計（勝率/常用技能/平均回合）、回放播放器逐步瀏覽。
- **體驗**：悔棋、翻轉棋盤、吃子紀錄、原創台詞、設定同步雲端、PWA（manifest＋離線快取，不假裝同步）。
- **UI／美術**：終端機設計系統（炭灰面板、色彩配給、寬字距標籤，見
  docs/design-system.md），不複製官方圖片/原文。12 種棋子統一頭像風格語言
  （Q 版大頭小身、粗描邊、柔和賽璐璐、黑白制服＋小提燈；艾麗妮銀髮長馬尾、
  黑羽飾、腰間提燈），臉部表情、服裝分層、武器/生物細節、特性徽記齊備，
  立體分層動畫（呼吸、髮/披風/觸手擺動、提燈光暈、影子縮放、跳躍 squash）。
  地板程序化質感（石板裂紋苔痕、海水礁石水草泡沫、燈光光池灰塵、領地對峙線）。
  立繪（web/art/ 12 種全齊：艾麗妮頭像去背、守夜人、巡海騎士、審判官、燈塔守衛、大審判官、幼體、獵手、溺亡祭司、礁岩、潮母、深海之心）整合主畫面、
  檔案頁、選棋側邊、結算；艾麗妮待機/勝利影片循環播放，缺圖 fallback 小人。
  整體 2.5D：主畫面三層視差、章節等角節點、檔案景深、面板微傾、結算景深；品質優先模式放大立繪舞台、加深背景景深（塔樓窗光/燈塔光束/海霧/礁岩/海面閃光）與小人眨眼/刃光/手炮/徽記細動，
  視差可關、reduced-motion/低效能降級。
- **特效系統**：陣營分語言（審判庭暖金燈火/劍光/鐘聲波紋，海嗣深海水流/氣泡/
  螢光粒子/漩渦），12 技能專屬標誌、吃子碎片、破盾碎裂、核心震屏、滿潮全屏
  潮水、判令卡翻牌、升變光柱、易位殘影、勝利燈火雨/敗北淹沒、選棋光圈、
  落點波紋、威脅脈衝、回合掃描線、結算星星爆發；Canvas 粒子三波層次（上限高 560/低 180/關 0）、高 DPI 繪製與幀率保護，
  設定可調特效強度（關/低/高）。
- **日常系統**：錢包帳本、每日／每週任務、簽到、成就領獎、商店（主題＋台詞包，純外觀）、
  外觀雲端保存、遠征星級與圖鑑進度，皆後台驗證防作弊（見上「日常系統」表）。
- **成長閉環（階段E）**：結算畫面即時回饋——任務推進動畫（開局快照→結算進度條）、
  貨幣入帳數字跳動、遠征星級與新星獎勵、成就解鎖提示與直接領取；商店主題/台詞包
  先預覽（主題暫時套用整個介面、台詞包顯示範例）再套用/兌換，取消即恢復；「再來一局」
  同模式同難度同內容一鍵重開、遠征勝利直接挑戰下一節點。後台日常經濟 API 為準，
  同步失敗顯示本機紀錄、不假裝同步；離線獎勵鏡像後台數值表並標示本機紀錄。
- **API 新增**：`GET /api/content|progress|achievements|stats|leaderboard|wallet|missions|checkin|shop|appearance|campaign|codex`、
  `POST /api/missions/:id/claim`、`POST /api/achievements/:id/claim`、`POST /api/checkin`、
  `POST /api/shop/:id/purchase`、`PUT /api/appearance`、
  `POST/GET/DELETE /api/matchmaking`、`GET /api/rooms/:code/spectate`、`POST /api/rooms/:code/leave`、
  `POST /api/games/:id/undo`；WebSocket 新增 `joinSpectate`/`leaveRoom`/`chat`/`emote`；
  建局可帶 `content: "puzzle:p01|campaign:c1|daily:YYYY-MM-DD|tutorial:tutorial"` 或 `cards: true`。

## 音效與動態 BGM（階段C Audio Engine＋Phase5 補齊）

- **合成音效**：`web/modules/synth.ts` 以資料表註冊多層物理質感配方
  （石板 thump、滑行摩擦、劍刃金屬泛音、提燈玻璃與火焰、破盾玻璃碎裂、
  吃子衝擊、受困水泡/光牢、審判庭鐘聲燈火 vs 海嗣水壓氣泡、潮汐浪聲、
  滿潮低鳴、終端機機械 UI、勝利/敗北鐘聲結算），零音檔、零依賴。
  新增音效只需 `registerSfx` 加一列，不改播放核心（開閉原則）。
- **真實音檔自動替換**：把檔案放進 `web/sfx/`（命名見下表）即優先播放，
  `.mp3` 優先於 `.ogg`；缺檔自動用合成。探測在背景分批進行
  （開啟音效時預探、首次播放時補探），不阻塞、不報錯；首次播放若檔案
  尚未探測完成會先以合成出聲，之後改播檔案。`file://` 離線亦可。
- **四軌混音**：主音量／音效／音樂／語音（設定頁），WebAudio 軌經
  DynamicsCompressor 壓限防爆音；語音軌（`web/voice/*.mp3`，26 句）以
  主音量×語音音量套用，缺檔降級 speechSynthesis→字幕不變。
- **Voice ducking**（Phase5 規格化）：語音播放期間 BGM 降至 35%
  （`DUCK_FACTOR = 0.35`，約 -9dB），下降約 120ms 內到位、恢復約 400ms
  （`setTargetAtTime` tau 0.04/0.13），refcount 支援重疊語音；程序化 BGM
  與真實 BGM 音檔同係數。
- **真實 BGM 音檔自動優先**（Phase5）：把檔案放進 `web/bgm/`（命名見
  `web/bgm/README.md`：`home`/`scout`/`battle`/`fulltide`/
  `settlement-win`/`settlement-lose` 的 `.mp3` 優先於 `.ogg`）即循環
  播放該階段音樂，走音樂音量與 ducking；缺檔回落程序化分層 BGM，
  只放部分階段也可以。探測背景進行、不阻塞、不報錯，`file://` 亦可。
- **切換分頁自動靜音**（Phase5）：`visibilitychange` 隱藏時 BGM 淡出
  並暫停節奏脈衝（真實音檔淡化後 pause），回前景依設定淡入恢復；
  只影響聲音，不影響遊戲狀態，錯誤靜默容錯。
- **輕混響＋音高微隨機**（Phase5）：ConvolverNode 程序化 impulse
  response（~1.8s 衰減噪聲）send bus，提燈/破盾/鐘聲類關鍵音效少量
  send，建立失敗靜默降級無混響；tone/partials 層音高 ±1.5% 微隨機
  避免機械重複，勝負終曲等旋律音以 `fixedPitch` 排除不走音。
- **動態 BGM**（預設關、音量克制）：主畫面稀疏提燈氛圍 → 對戰開局偵察
  （海浪＋提燈＋稀疏鐘聲）→ 中盤交火（第 8 回合起，或損失 ≥6 子/任一
  核心破盾提前，節奏脈衝層加入）→ 滿潮決戰（第 14 回合，入門 18 回合，
  張力低鳴＋密集脈衝）→ 結算（勝/敗不同氛圍）；階段間約 2.7 秒交叉淡化。
- **演出對齊**：音效 cue 由 `web/modules/timeline.ts` 的 `SEQ_AUDIO_CUES`
  資料表推導，對齊 sequencer 相位（起手 anticipation／滑行 glide／
  命中頓幀 impact／波紋 settle），每步去重只播一次；跳過演出不補播；
  特效關閉時音效仍獨立可控（命中/波紋照播）。

| 音效名 | 真實音檔路徑 | 合成配方 |
|---|---|---|
| `select` | `web/sfx/select.mp3` 或 `.ogg` | 選棋：金屬輕觸＋提燈玻璃 |
| `ui-click` | `web/sfx/ui-click.mp3` 或 `.ogg` | UI 點擊：終端機機械鍵 |
| `ui-confirm` | `web/sfx/ui-confirm.mp3` 或 `.ogg` | UI 確認：機械鍵＋終端機雙音 |
| `error` | `web/sfx/error.mp3` 或 `.ogg` | 錯誤：終端機低鳴拒絕 |
| `end` | `web/sfx/end.mp3` 或 `.ogg` | 結束回合：機械開關落下 |
| `slide` | `web/sfx/slide.mp3` 或 `.ogg` | 棋子滑行：石面摩擦 |
| `land` | `web/sfx/land.mp3` 或 `.ogg` | 石板落子：低頻 thump＋石共鳴 |
| `move` | `web/sfx/move.mp3` 或 `.ogg` | 移動（直呼相容）：滑行＋落子 |
| `blade` | `web/sfx/blade.mp3` 或 `.ogg` | 劍刃揮擊：破風＋金屬共鳴 |
| `capture` | `web/sfx/capture.mp3` 或 `.ogg` | 吃子衝擊：重擊＋刃鳴＋碎屑 |
| `corehit` | `web/sfx/corehit.mp3` 或 `.ogg` | 核心擊破：巨震＋玻璃＋低鳴 |
| `shieldbreak` | `web/sfx/shieldbreak.mp3` 或 `.ogg` | 破盾：玻璃碎裂（噪聲＋高頻碎片） |
| `lantern` | `web/sfx/lantern.mp3` 或 `.ogg` | 提燈共鳴：玻璃輕響＋火焰氣息＋泛音共鳴 |
| `pressure` | `web/sfx/pressure.mp3` 或 `.ogg` | 海嗣起手：水壓湧動＋氣泡 |
| `skill-tribunal` | `web/sfx/skill-tribunal.mp3` 或 `.ogg` | 審判庭技能：鐘聲＋燈火 |
| `skill-seaborn` | `web/sfx/skill-seaborn.mp3` 或 `.ogg` | 海嗣技能：水壓＋氣泡湧升 |
| `card` | `web/sfx/card.mp3` 或 `.ogg` | 判令卡：紙聲翻動＋終端機確認 |
| `trapped-sea` | `web/sfx/trapped-sea.mp3` 或 `.ogg` | 受困（海水）：吞沒＋氣泡下沉 |
| `trapped-light` | `web/sfx/trapped-light.mp3` 或 `.ogg` | 受困（燈光）：光牢嗡鳴＋玻璃 |
| `chain` | `web/sfx/chain.mp3` 或 `.ogg` | 受困鎖鏈：金屬環扣收緊 |
| `tide` | `web/sfx/tide.mp3` 或 `.ogg` | 潮汐推進：浪聲湧上＋泡沫 |
| `fulltide` | `web/sfx/fulltide.mp3` 或 `.ogg` | 滿潮決戰：低鳴＋遠鐘＋浪湧 |
| `territory` | `web/sfx/territory.mp3` 或 `.ogg` | 領地波紋：水面漣漪/燈火擴散 |
| `promotion` | `web/sfx/promotion.mp3` 或 `.ogg` | 升變：鐘聲上揚＋火焰 |
| `summon` | `web/sfx/summon.mp3` 或 `.ogg` | 召喚：湧現＋泛音 |
| `rescue` | `web/sfx/rescue.mp3` 或 `.ogg` | 解除受困/護盾恢復：燈火重燃 |
| `win` | `web/sfx/win.mp3` 或 `.ogg` | 勝利終曲：鐘聲琶音＋提燈 |
| `lose` | `web/sfx/lose.mp3` 或 `.ogg` | 敗北終曲：沉鐘＋海潮吞沒 |

別名：`skill` 依陣營解析為 `skill-tribunal`/`skill-seaborn`，
`trapped` 依受困方解析為 `trapped-sea`（審判庭踏海水）/
`trapped-light`（海嗣踏燈光），故只需準備上表檔案。

## 下一階段

1. Doctor 試玩回饋後校準平衡（尤其裁定比例與受困頻率）
2. 選定免費雲端與網域，實際部署＋備份還原演練＋Google OAuth 真實驗證
