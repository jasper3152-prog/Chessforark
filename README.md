# 審判庭棋局：滿潮判令（Chessforark）

艾麗妮主題趣味戰棋。審判庭怕海水，海嗣怕燈光；踏進敵對地板受困一回合。
設計文件見 [docs/審判庭棋局-遊戲架構-v0.2.md](docs/審判庭棋局-遊戲架構-v0.2.md)。

目前進度：完整版（平衡強化＋單人內容＋判令卡＋連線完整化＋成就統計＋體驗＋原創 UI）。部署延後，待免費雲端機器與網域。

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
- 踏入敵對地板受困一回合：不能移動、完全不能放技能；解除後站在原地不重複觸發
- 先移動，再由任一友軍放一次主動技能（或結束回合）
- 燈火／潮力＋冷卻雙成本；吃子、標記擊殺、升變得資源
- 領地由技能、吃子、潮汐（與燈光交替）一格一格推進，改變前一回合預告
- 擊破核心獲勝，核心護盾擋第一次攻擊
- 保留易位與升變（騎士／審判官／燈塔守衛），取消吃過路兵
- 讓子難度：入門（海嗣少獵手＋幼體、潮力 1）、普通（少獵手）、困難（完整）、挑戰（完整＋潮力 3、AI 更積極）
- 核心技能（文件第 4 節候選）＋固定個人特性（勇敢／迅捷／敏銳／守護）
- 敵人意圖只預告主要威脅（核心或艾麗妮將被吃）

## 已知簡化

- 升變選擇器（騎/審/燈）與獵手連跳介面已補齊
- 潮母召喚上限 10 兵；艾麗妮被擊敗損失 2 燈火但不立即敗北；36 回合拖局依領地＋子力裁定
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

誠實註記：AI 對 AI 與真人對局有差異（真人會犯不同錯誤、也會用連招）；裁定比例約三成偏高，
表示核心擊破仍偏難，真人試玩後可再校準護盾/裁定回合。

## 後台與連線（階段 3–5）

- **訪客先玩**：`POST /api/guest` 自動建立訪客身分，session token 只存 SHA-256 雜湊、90 天過期。
- **Google 綁定**：OAuth 授權碼流程（`/api/auth/google/start` → Google → `/api/auth/google/callback`）。
  綁定後存檔、戰績、設定完整保留；若該 Google 帳號已有帳號，訪客資料自動合併過去。
  未設定憑證時端點明確回 `503 google_not_configured`，訪客遊玩不受影響。
- **雲端存檔**：單人對 AI 每步存後台（事件溯源），多存檔槽、刪除、跨裝置同帳號續局；
  AI 在後台用同一引擎回應。步驟序號嚴格比對，重送／亂序／分叉一律 `409` 拒絕。
- **戰績與回放**：結束寫入勝負／難度／回合數／結束原因；`GET /api/games/:id/replay`
  由事件串重建，僅參與者可讀。
- **連線房間**：8 碼邀請碼（24 小時過期）、加入、雙方準備開局（房主執審判庭、完整陣容）、
  WebSocket 即時同步、每回合 90 秒逾時判負、斷線 120 秒寬限重連回原局、投降、求和需對方同意。
  每一步後台用同一引擎驗證，非法步驟拒絕且不改狀態；後台重啟後未結束棋局由 SQLite 恢復。
- **API 概要**：`POST /api/guest`、`GET /api/me`、`GET/PUT /api/settings`、
  `POST/GET /api/games`、`GET/DELETE /api/games/:id`、`POST /api/games/:id/events|resign`、
  `GET /api/games/:id/replay`、`GET /api/records`、`POST /api/rooms`、
  `POST /api/rooms/:code/join|ready|draw-offer|draw-accept|draw-decline`、`GET /healthz`、
  WebSocket `/ws?token=...`（訊息：`joinRoom` / `event` / `resign` / `ping`）。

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
- 每回合 90 秒為整回合時限（移動＋技能共用）；斷線寬限只在後台程序存活期間計時，
  後台重啟時已過期的回合時限會直接結算逾時。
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
- **API 新增**：`GET /api/content|progress|achievements|stats|leaderboard`、
  `POST/GET/DELETE /api/matchmaking`、`GET /api/rooms/:code/spectate`、
  `POST /api/games/:id/undo`；WebSocket 新增 `joinSpectate`/`chat`/`emote`；
  建局可帶 `content: "puzzle:p01|campaign:c1|daily:YYYY-MM-DD|tutorial:tutorial"` 或 `cards: true`。

## 下一階段

1. Doctor 試玩回饋後校準平衡（尤其裁定比例與受困頻率）
2. 選定免費雲端與網域，實際部署＋備份還原演練＋Google OAuth 真實驗證
