# 審判庭棋局：滿潮判令（Chessforark）

艾麗妮主題趣味戰棋。審判庭怕海水，海嗣怕燈光；踏進敵對地板受困一回合。
設計文件見 [docs/審判庭棋局-遊戲架構-v0.2.md](docs/審判庭棋局-遊戲架構-v0.2.md)。

目前進度：最高規格打磨版（終端機設計系統＋完整外殼主畫面/幹員檔案/章節/日常商店外觀＋2.5D 動態小人＋海水/燈光動畫＋原創日文語音系統＋生命感環境＋後台日常系統與全面修復）。部署延後，待免費雲端機器與網域；語音 mp3 語音包另行生成（見 scripts/generate-voice-pack.md），未生成時走瀏覽器日語朗讀/字幕。

## 架構

一份確定性 TypeScript 規則引擎走天下，前端、測試、AI 模擬器共用；之後後台驗證也用同一份。

| 檔案 | 職責 |
|---|---|
| `src/engine.ts` | 純函數規則引擎：移動、技能、地板、受困、領地、勝負、事件溯源重建。無 DOM／網路／隨機 |
| `src/ai.ts` | 2 層搜尋 AI（自身回合＋對手最佳回應，候選剪枝＋時間上限），難度分級：搜尋寬度/失誤率/積極度 |
| `src/content.ts` | 單人內容資料：教學、10 殘局、8 關遠征、每日挑戰、15 成就、原創台詞 |
| `src/simulate.ts` | AI 對 AI 平衡模擬 CLI |
| `web/app.ts` + `web/index.html` | 極簡前端：選棋、合法步、移動、技能、結束回合、難度、重開 |
| `scripts/build-web.mjs` | 零依賴打包：去型別後串接 engine+ai+app 成 `web/bundle.js` |
| `scripts/check-web.mjs` | 無頭 DOM 煙霧檢查：載入、點棋、移動、結束回合、AI 回應 |
| `test/engine.test.ts` | 核心規則測試＋隨機對局 fuzz 不變量＋事件重建一致性 |
| `src/server.ts` | 後台：HTTP API＋WebSocket＋SQLite，訪客／Google 綁定、雲端存檔、戰績回放、連線房間、計時與重連 |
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
- 滿潮決戰：第 20 回合起（入門第 24 回合）雙方核心護盾消散且無法恢復（技能／判令卡皆失效），終局以擊破核心分勝負
- 保留易位與升變（騎士／審判官／燈塔守衛），取消吃過路兵
- 讓子難度：入門（海嗣少獵手＋幼體、決戰較晚）、普通（少獵手）、困難（完整）、挑戰（完整＋潮力 3、AI 更積極）
- 核心技能（文件第 4 節候選）＋固定個人特性（勇敢／迅捷／敏銳／守護）
- 敵人意圖只預告主要威脅（核心或艾麗妮將被吃）

## 已知簡化

- 升變選擇器（騎/審/燈）與獵手連跳介面已補齊
- 潮母召喚上限 10 兵；艾麗妮被擊敗損失 2 燈火但不立即敗北；36 回合拖局依領地＋子力裁定（滿潮決戰後多數對局以擊破核心結束，裁定僅為保底）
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
- 日常系統前端尚未接（後台 API 已完成並有測試）；簽到不發貨幣，貨幣／材料僅遊玩取得。
- 單一程序＋SQLite，適合免費機與小規模玩家；規模成長再換 PostgreSQL 與多程序。
- 快速配對為單機佇列（依排名分接近優先），玩家少時需 AI 補位選項。

## 完整版模組

- **單人內容**：教學關（互動引導地板/受困/技能）、10 殘局（勝負條件＋步數限制）、
  潮汐遠征 8 關（進度雲端保存）、每日挑戰（日期種子，成績記錄）。
- **判令卡模式**：開關預設關；每回合抽三選一、12 張卡資料化、成本 2 資源、AI 會用、後台驗證。
- **連線完整化**：快速配對（佇列＋AI 補位）、觀戰唯讀、房間聊天/快捷訊息（長度/頻率限制）、
  Elo 排名分（僅連線）與排行榜 API/前端。
- **成就與統計**：15 成就、個人統計（勝率/常用技能/平均回合）、回放播放器逐步瀏覽。
- **體驗**：悔棋、翻轉棋盤、吃子紀錄、原創台詞、設定同步雲端、PWA（manifest＋離線快取，不假裝同步）。
- **UI**：原創 CSS 幾何裝飾；配色靈感來自 PRTS 艾麗妮/伊比利亞條目氛圍
  （提燈暖光、審判庭黑白金、深海墨綠藍、羊皮紙），不複製官方圖片/立繪/原文台詞。
  分層介面、響應式、深色為主、動畫可關閉並尊重 prefers-reduced-motion、零依賴離線可玩。
- **日常系統**：錢包帳本、每日／每週任務、簽到、成就領獎、商店（主題＋台詞包，純外觀）、
  外觀雲端保存、遠征星級與圖鑑進度，皆後台驗證防作弊（見上「日常系統」表）。
- **API 新增**：`GET /api/content|progress|achievements|stats|leaderboard|wallet|missions|checkin|shop|appearance|campaign|codex`、
  `POST /api/missions/:id/claim`、`POST /api/achievements/:id/claim`、`POST /api/checkin`、
  `POST /api/shop/:id/purchase`、`PUT /api/appearance`、
  `POST/GET/DELETE /api/matchmaking`、`GET /api/rooms/:code/spectate`、`POST /api/rooms/:code/leave`、
  `POST /api/games/:id/undo`；WebSocket 新增 `joinSpectate`/`leaveRoom`/`chat`/`emote`；
  建局可帶 `content: "puzzle:p01|campaign:c1|daily:YYYY-MM-DD|tutorial:tutorial"` 或 `cards: true`。

## 下一階段

1. Doctor 試玩回饋後校準平衡（尤其裁定比例與受困頻率）
2. 選定免費雲端與網域，實際部署＋備份還原演練＋Google OAuth 真實驗證
