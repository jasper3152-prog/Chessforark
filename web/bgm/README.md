# web/bgm — 真實 BGM 音檔替換目錄

把音檔放進本目錄即可自動優先於程序化分層 BGM 循環播放，命名為
`<stage>.mp3`（優先）或 `<stage>.ogg`，stage 與遊戲內 BGM 階段鍵相同：

| 檔案 | 階段 |
|---|---|
| `home.mp3` / `home.ogg` | 主畫面：稀疏提燈氛圍 |
| `scout.mp3` / `scout.ogg` | 開局偵察 |
| `battle.mp3` / `battle.ogg` | 中盤交火 |
| `fulltide.mp3` / `fulltide.ogg` | 滿潮決戰 |
| `settlement-win.mp3` / `settlement-win.ogg` | 結算勝利 |
| `settlement-lose.mp3` / `settlement-lose.ogg` | 結算敗北 |

音量走設定頁主音量×音樂音量（同程序化 BGM 的克制係數），語音播放時
同樣 voice ducking 降至 35%，切換分頁自動淡出暫停、回前景淡入恢復。
`file://` 離線亦可播放（HTMLAudio 循環）。

缺檔不需任何設定：該階段自動改用 Web Audio 程序化分層 BGM，探測在
背景進行、不阻塞也不報錯；只放部分階段的檔案也可以，其餘階段照常
程序化。本目錄可保持只有這份 README。
