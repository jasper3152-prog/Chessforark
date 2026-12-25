# 語音包生成說明（原創日文台詞）

前端播放優先序：`web/voice/<file>.mp3` → speechSynthesis 日語 → 繁中字幕。
mp3 由主代理另行生成，不進 repo snapshot；本文件是台詞與檔名對照表，
與 `web/app.ts` 的 `VOICE_LINES` 一一對應（check-web 驗證數量與觸發覆蓋）。

## 生成規格

- 聲線：原創或已授權的成年女性日語合成聲線，不使用未授權真人複製聲線。
- 格式：mp3，單聲道即可，音量正規化約 -16 LUFS，首尾各留 80ms 靜音。
- 內容：只念日文台詞本身，不加中文、標點說明或音效。
- 放置：`web/voice/<file>`，檔名全小寫連字號，與下表完全一致。
- 缺檔行為：前端自動改用 speechSynthesis（ja-JP）並顯示繁中字幕，不報錯。

## 台詞清單（26 句）

| ID | 檔名 | 觸發 | 日文台詞 | 繁中字幕 |
|---|---|---|---|---|
| login-01 | voice/login-01.mp3 | login | ドクター、提灯は点っています。海岸線を守りましょう。 | Doctor，提燈已點上。守住海岸線。 |
| login-02 | voice/login-02.mp3 | login | 潮が満ちてきます。判決の準備を。 | 海潮正在漲。準備判決。 |
| start-01 | voice/start-01.mp3 | start | 一歩目から、退きません。 | 從第一步起，不退。 |
| start-02 | voice/start-02.mp3 | start | 深海へ帰る道は、私が照らします。 | 退回深海的路，由我照亮。 |
| select-01 | voice/select-01.mp3 | select | はい、ここにいます。 | 是，我在這裡。 |
| select-02 | voice/select-02.mp3 | select | 指示を、ドクター。 | 請指示，Doctor。 |
| move-01 | voice/move-01.mp3 | move | 進みます。灯りは絶やしません。 | 前進。燈火不會熄。 |
| move-02 | voice/move-02.mp3 | move | 足元に気をつけて。海水が近い。 | 小心腳下，海水很近。 |
| skill-01 | voice/skill-01.mp3 | skill | 灯火の届く場所は、審判庭の領地です。 | 燈火所至，皆為審判庭的領地。 |
| skill-02 | voice/skill-02.mp3 | skill | 細剣と手炮、どちらも判決のため。 | 細劍與手炮，都是為了判決。 |
| trapped-01 | voice/trapped-01.mp3 | trapped | 海水に足を取られました……次で取り返します。 | 海水纏住了腳步……下一回合討回來。 |
| trapped-02 | voice/trapped-02.mp3 | trapped | 動けなくても、提灯は掲げ続けます。 | 即使動不了，也會繼續舉著提燈。 |
| capture-01 | voice/capture-01.mp3 | capture | 判決、執行。 | 判決，執行。 |
| capture-02 | voice/capture-02.mp3 | capture | 一格、押し戻しました。 | 又退回去一格。 |
| shield-01 | voice/shield-01.mp3 | breakShield | 護盾が砕けました。今です、ドクター。 | 護盾碎了。就是現在，Doctor。 |
| shield-02 | voice/shield-02.mp3 | breakShield | 核心が見えました。あと一押し。 | 看見核心了。再推一步。 |
| win-01 | voice/win-01.mp3 | win | 満潮は退きました。海岸線は守られました。 | 滿潮已退。海岸線，守住了。 |
| win-02 | voice/win-02.mp3 | win | 提灯は、消えていません。 | 提燈，沒有熄。 |
| lose-01 | voice/lose-01.mp3 | lose | 今回は潮に負けました。次は、もっと堅く。 | 這次輸給了海潮。下一次，我們會更堅定。 |
| lose-02 | voice/lose-02.mp3 | lose | 退くのは今日だけです。必ず戻ります。 | 退卻只有今天。一定會回來。 |
| idle-01 | voice/idle-01.mp3 | idle | ドクター、潮の音が聞こえますか。 | Doctor，聽得見潮聲嗎？ |
| idle-02 | voice/idle-02.mp3 | idle | 古いレコードの音を、思い出していました。 | 想起了舊唱片的聲音。 |
| card-01 | voice/card-01.mp3 | card | 判令は下りました。 | 判令已下。 |
| tide-01 | voice/tide-01.mp3 | tide | 満潮決戦が近づいています。護盾は消えます。 | 滿潮決戰將至，護盾將消散。 |
| down-01 | voice/down-01.mp3 | ireneDown | まだ立てます……提灯を託します、前へ。 | 我還站得起來……提燈交給你們，繼續前進。 |
| threat-01 | voice/threat-01.mp3 | threat | 警告です、ドクター。核心が狙われています。 | 警告，Doctor。核心正在被盯上。 |

觸發說明：login 登入/開啟語音、start 開局、select 選棋、move 移動、
skill 技能、trapped 受困、capture 吃子、breakShield 破盾、win 勝利、
lose 敗北、idle 閒置、card 判令卡、tide 滿潮預告、ireneDown 艾麗妮倒下、threat 威脅警告。
前端有全域 2.6 秒與單觸發 5–9 秒冷卻防洗版；檔案頁試聽與設定試聽不受冷卻限制。
