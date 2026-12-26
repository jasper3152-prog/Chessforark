# 棋子序列幀 Sprite 圖集

把透明背景的橫向序列幀圖集（sprite sheet）放進這個目錄，遊戲會自動
優先使用它，取代內建 Q 版 SVG 小人。缺檔、載入失敗或沒有
`manifest.json` 都不會報錯，該兵種直接使用內建 SVG。

## 命名

每個兵種一個 `unitId`，待機圖集必備、攻擊圖集選配：

```
<unitId>-idle.webp     待機（必備才會啟用 sprite）
<unitId>-attack.webp   攻擊／技能（選配；缺檔時攻擊也用 idle）
```

12 個 unitId：

| 審判庭 | 海嗣 |
| --- | --- |
| `tribunal-pawn` 守夜人 | `seaborn-pawn` 幼體 |
| `tribunal-knight` 巡海騎士 | `seaborn-knight` 獵手 |
| `tribunal-bishop` 審判官 | `seaborn-bishop` 溺亡祭司 |
| `tribunal-rook` 燈塔守衛 | `seaborn-rook` 礁岩 |
| `tribunal-queen` 艾麗妮 | `seaborn-queen` 潮母 |
| `tribunal-king` 大審判官 | `seaborn-king` 深海之心 |

例：`tribunal-queen-idle.webp`、`tribunal-queen-attack.webp`。

## 圖集規格

- 橫向一列等寬幀，透明背景，WebP（或在 manifest 指定其他檔名）。
- 建議單幀 256×302（約 100:118，與棋子佔格比例一致），腳底接觸點
  位於單幀寬 50%、高 92% 處，頭頂留白給技能徽章。
- 播放速度預設 12fps，待機循環、攻擊播一次。

## manifest.json（控制幀數／尺寸／縮放）

沒有 manifest 時，遊戲會以命名慣例探測 `-idle.webp`，以單幀靜態圖
顯示。要播放序列幀或微調縮放與錨點，請在此目錄放 `manifest.json`：

```json
{
  "version": 1,
  "units": {
    "tribunal-queen": {
      "idle": {
        "file": "tribunal-queen-idle.webp",
        "frames": 8,
        "frameWidth": 256,
        "frameHeight": 302,
        "fps": 12,
        "scale": 1.0,
        "anchorX": 0.5,
        "anchorY": 0.92
      },
      "attack": {
        "file": "tribunal-queen-attack.webp",
        "frames": 6,
        "frameWidth": 256,
        "frameHeight": 302,
        "fps": 12,
        "scale": 1.0,
        "anchorX": 0.5,
        "anchorY": 0.92
      }
    }
  }
}
```

欄位（全部選填，缺省值如上例）：

- `file`：圖集檔名，預設 `<unitId>-idle.webp` / `<unitId>-attack.webp`。
- `frames`：橫向幀數，預設 1。
- `frameWidth` / `frameHeight`：單幀像素尺寸（供工具與後續校準）。
- `fps`：播放幀率，預設 12。
- `scale`：相對棋子框的縮放，預設 1。
- `anchorX` / `anchorY`：錨點（0–1），預設 0.5 / 0.92（腳底）。

只列出有圖集的兵種即可；未列出的兵種仍會以命名慣例探測，
探測不到就用內建 SVG。設定頁「角色預覽」可檢視 12 兵種在斜視格上
的比例、陰影與待機／移動／攻擊／受擊動畫，並顯示目前偵測結果。

注意：以 `file://` 直接開啟遊戲時瀏覽器會擋 `manifest.json` 讀取，
此時自動退回命名探測（單幀）或內建 SVG；經本機伺服器或後台開啟
則完整支援序列幀。
