# 素材來源與授權紀錄

## 現行素材（全部程序化／原創，無外部下載素材）

- 小人、地板、背景、圖示、特效粒子：程式以 SVG/CSS/Canvas 程序化生成，
  原創造型與配色，不複製任何官方圖片、立繪、音樂或原文。
- 立繪與艾麗妮影片（web/art/*.webp、*.mp4）：主代理以原創風格生成交付，
  二進位不進 git snapshot，另行 zip 交付；缺圖時前端 fallback 精緻小人。
- 語音（web/voice/*.mp3）：原創日文台詞，以原創成年女性合成聲線生成，
  不使用未授權真人複製聲線；二進位不進 git snapshot。
- 特效素材（web/fx/）：目前無外部檔案，特效全程序化（Canvas 粒子＋CSS），
  缺素材不報錯、自動走程序化特效。

## 開源素材研究（2026-12-25，Keenable 搜尋查證）

- Kenney Particle Pack（Kenney.nl）：Creative Commons CC0，可個人與商用、
  可修改，署名非強制。來源：https://kenney.nl/assets/particle-pack
  與其 LICENSE.txt（CC0 1.0）。80 張 512×512 粒子貼圖（火花/光暈/煙霧等）。
- OpenGameArt 上的 Kenney Particle Pack 條目同為 CC0。
- 結論：授權明確可用；本輪未下載採用，原因是程序化粒子已能達成陣營材質感
  （燈火火星/海水氣泡）且檔案更小、風格更統一。日後若要加入，
  只取 CC0 素材、經調色符合陣營語言、放 web/fx/ 並在此登記檔名與來源；
  授權不明的 itch.io 等素材包不使用。
