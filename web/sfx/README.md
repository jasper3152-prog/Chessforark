# web/sfx — 真實音檔替換目錄

把音檔放進本目錄即可自動優先於合成音效播放，命名為
`<音效名>.mp3`（優先）或 `<音效名>.ogg`，例如 `capture.mp3`、
`shieldbreak.ogg`、`skill-tribunal.mp3`。完整命名對照與合成配方見
專案根目錄 README「音效與動態 BGM（階段C Audio Engine）」一節。

缺檔不需任何設定：遊戲自動改用 Web Audio 多層合成，探測在背景進行、
不阻塞也不報錯。本目錄可保持只有這份 README。
