# 《審判庭棋局：滿潮判令》設計系統

原創呈現，只取「羅德島終端機」式資訊設計的風格靈感（分艙、編號、配給色），
不複製任何官方圖片、圖示、字體或原文。零依賴、離線可玩。

## 1. 第一性原理

- KPI：玩家在 3 秒內分辨「我方／敵方／可操作／警告」；手機單手可達主要操作；
  32 隻小人 + 海水/燈光動畫不掉幀（只動 transform/opacity）；離線與後台缺席都不崩。
- 未知的未知：後台 meta API 尚未定案 → 前端防禦式呼叫 + 本機紀錄兜底（見 §9）。

## 2. 色彩配給（CSS 變數，web/index.html :root）

| 變數 | 值 | 用途（配給，不混用） |
|---|---|---|
| --bg | #141414 | 終端機底 |
| --panel | #313131 | 主面板（半透明感以實色分層達成，不用毛玻璃） |
| --panel-2 | #1B1B1B | 錯位背板／凹槽 |
| --panel-3 | #262626 | 次層面板 |
| --ink | #F5F5F2 | 白字主文 |
| --muted / --faint | #B8B8B2 / #8A8A84 | 次文／編號 |
| --line | #4A4A46 | 細線分艙 |
| --cyan | #2FD4C4 | 青＝選取／可移動／我方操作 |
| --orange | #FF7A1A | 橘＝敵人／威脅／可吃子 |
| --warn | #FFD400 | 黃黑＝警告（配 --warn-ink #111111 斜紋） |
| --warm | #F2C14E | 暖光小面積點綴（提燈、徽記、星級） |
| --sea / --sea-deep | #1E6E7E / #0E323C | 海水地板 |
| --light-terrain | #E8C87A | 燈光地板 |

主題（商店外觀，data-theme 切換，只覆寫變數）：terminal（炭灰，預設）、
lantern（燈塔暖光）、deepsea（深海夜航）、hazard（黃黑警戒）。

## 3. 字體與編號

- 內文：system-ui / PingFang TC / Microsoft JhengHei（無外部字體，離線可用）。
- 大寫英文標籤：--font-label，letter-spacing .18em–.28em，字級 10–12px。
- 數字／編號／座標：--font-mono（ui-monospace 等寬感），tabular 對齊。
- 每個面板有檔案碼（如 HOME-01、FILE TRB-QN-001、CH-03）與英文艙名並行。

## 4. 形狀與分層

- 銳角硬網格：--radius:2px；面板/按鈕以 clip-path 切右上＋左下角（切角 10px）。
- 扁平分層：錯位背板（::before 偏移 6px 的 #1B1B1B 實色板）＋ 1px 細線，
  陰影只有 --shadow-plate: 4px 4px 0 rgba(0,0,0,.45) 的硬偏移，不用重模糊陰影。
- 分艙格標頭：標題列底 1px 細線，右側短資料塊（編號/狀態/數值）。
- 圖示：原創線條幾何 SVG，單色 currentColor，線寬一致，不用 emoji。

## 5. 動效

- 克制機械：滑入（translate 8px + opacity）、掃描線（面板標頭 1px 線掃過）、
  數字跳動（資源變化時 scale 1.15→1 的短促提示，transform only）。
- 曲線：--ease-mech: cubic-bezier(.2,.9,.25,1)；--ease-out: cubic-bezier(.16,1,.3,1)。
- 禁彈跳/果凍：不使用 overshoot 曲線（控制點 y 不得 >1）。
- prefers-reduced-motion 或設定關閉動畫時，全部動畫停止（小人靜止、海水靜止）。

## 6. 禁用清單（check-web.mjs 逐項自查）

1. 紫藍漸層：CSS 不得出現 purple/violet/indigo 或藍紫 linear-gradient。
2. 毛玻璃：不得出現 backdrop-filter。
3. 大圓角：border-radius 不得 >6px（圓形 50% 與橢圓影除外）。
4. emoji 圖示：index.html 不得含 emoji 字元（圖示一律 SVG/幾何字形）。
5. 過度發光：box-shadow 模糊半徑不得 >18px；text-shadow 不得使用。
6. 漂浮卡片：面板不得用大模糊陰影＋大圓角的漂浮感（以錯位背板取代）。
7. 彈跳果凍：cubic-bezier 控制點 y 不得 >1；不得用 bounce 關鍵字。
8. 官方素材：不得引用外部圖片/字體 URL（http/https 資源連結為零，離線可玩）。

## 7. 2.5D 棋盤與小人

- 棋盤：perspective + rotateX(34deg) 斜俯視；地板厚度以棋盤下緣實色邊條與
  錯位背板表現；領地交界以細亮縫（frontier）標示。2D/2.5D 可切換，預設 2.5D；
  低效能（硬體並行 ≤2、reduced-motion、關閉動畫）自動降級 2D + 停粒子。
- 點擊映射：棋格本身是 button，瀏覽器 hit-testing 隨 transform 命中，不需反算座標；
  鍵盤 roving tabindex 與方向鍵保留。
- 小人：原創 Q 版幾何 SVG（審判庭制服剪影＋提燈/細劍/手炮；海嗣觸手/鰭/甲殼；
  艾麗妮黑白金＋提燈細劍）。狀態：idle/move/attack/hit/skill/trapped/down/victory，
  只動 transform/opacity，相位以 --phase 錯開；敵我朝向相反（scaleX 鏡射）；
  橢圓影為 figure 底的 ellipse，隨跳動縮放。
- 色盲輔助：陣營不只靠顏色——審判庭＝切角方座＋實線條紋＋菱形徽記；
  海嗣＝波浪圓座＋虛線＋觸手剪影；可移動＝青色圓點，可吃子＝橘色叉號＋外框，
  威脅＝黃黑三角「!」，潮汐＝波浪「~」徽章；每隻小人有中文名牌字。

## 8. 生命感與開關

- 背景：輕量 Canvas（提燈微粒上升、海霧橫移、底部海浪線），約 40 粒，
  分頁隱藏即停；設定「氛圍」可關。海水格波紋水流＋泡沫邊緣呼吸；
  燈光格光暈呼吸＋微閃（steps）；普通石板安靜不動。
- 漲潮氛圍：回合接近滿潮決戰時 body.tide-high 光線轉暗、海水加速；
  決戰前 2 回合出黃黑預告橫幅，決戰開始出橫幅並播語音。
- 全部可關：設定頁 動畫／氛圍／語音／字幕／音效／音樂／視角 各自開關＋音量。

## 9. 後台 meta API 假設（前端防禦式呼叫，缺席顯示本機紀錄）

見 web/app.ts 的 metaApi() 與回報清單。原則：任何 /api/meta/* 失敗（404/離線）
都不崩、不假裝同步，改顯示本機 localStorage 紀錄並標示「本機紀錄」。

## 10. 版面斷點

- 桌面 ≥1024px：左側導覽軌 + 內容多欄；對局棋盤＋側欄並排。
- 平板 641–1023px：導覽軌收窄、內容單欄、對局上下排。
- 手機直向 ≤640px：底部導覽列、棋盤滿寬、模式入口兩欄。
- 手機橫向（max-height 500px 且 landscape）：導覽改左窄軌、棋盤以高度為準。
