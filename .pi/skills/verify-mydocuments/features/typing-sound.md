# タイピング音

## Sub-features

- SND-1: 同梱の部品「タイピング音」（ADR-005 の段 3、R9）。キーを押すたびに、CC0 の打鍵音（既定の音色キーボード: Unicae Games の Keyboard Soundpack #1 の単発 10 個）を鳴らす。鳴らすのは、Tauri の窓ではアプリの本体（Rust）のネイティブの音だけ（ADR-008。R23 で、Web Audio の控えをやめた）。ネイティブの音がない環境（ブラウザの Web のビルド、偽のネイティブを持たせない e2e のメモリ bridge）では、設定がオンでも鳴らさない（SND-4）。既定はオフ。設定画面の「外観」の「執筆の補助」にチェック「タイピング音」、新しい「音」の節に音色（キーボード・タイプライター。既定はキーボード）と、その下に音量（小・中・大。既定は中）。設定の画面は、ネイティブがなくても、そのまま出る（隠さない）。コマンド「タイピング音の切り替え」はあるが、ショートカットはない。
- SND-2: 鳴らすキーは、文字の入力になるキー（日本語入力の変換中の keydown、key が Process または keyCode が 229 のものを含む）、Space、Enter、Backspace、Delete、Tab。鳴らさないのは、修飾キーだけ、Cmd または Ctrl を伴うキー、矢印などの移動、Escape、ファンクションキー。画面の側（src/features/typing-sound/keys.ts）が判定するのは、鳴らすキーかどうかだけ。押し続けた繰り返しの間引き（30 ms に 1 回）、同時に鳴る音の上限（8 個）は、本体（Rust）が決める。
- SND-3: 素材の選び方（直前と同じものは続かない）、高さ（再生速度）の ±4%、音量の ±10% の揺れ、Enter の再生速度 0.8、音量の段階（小 0.25、中 0.5、大 1.0）、音色の gain（キーボード 1、タイプライター 1.15）、頭の無音を飛ばす位置は、本体（src-tauri/src/typing_sound.rs）だけが持つ。画面の側は、種類（key、enter）と音量（low、medium、high）と音色（keyboard、typewriter）の名前を頼む。数値の確かめは src-tauri の cargo test。
- SND-4: ネイティブの音（ADR-008）。本体が段 3 の部品に貸す機能（HostServices.nativeSound。load、play、release）。オフの間は、素材の fetch も本体への呼び出しもない。オンになると、選んでいる音色の素材を画面が 1 度だけ fetch して本体へ渡し（typing_sound_load）、鳴らすキーのたびに、種類と音量と音色だけを頼む（typing_sound_key。待たない）。オフで本体に出力を閉じて素材を捨てるよう頼み（typing_sound_release）、オンに戻すと素材を渡し直す（fetch は取り直さない）。ネイティブがない環境では、設定がオンでも、素材を取らず、鳴らさず、ログに native.unavailable を 1 度だけ書く。keydown は観察だけ（preventDefault しない）。失敗は例外として外へ出ず、鳴らないだけ。
- SND-5: 音色（R10）。「音」の節のラジオ「音色」。キーボードは R9 の音（10 個）、タイプライターは CC0 のタイプライターの録音（Cassie-OrbitGames）を柔らかく加工した 8 個。保存値は typingSoundTimbre（知らない値はキーボード）。オンのときは選んでいる音色の素材だけを fetch して本体へ渡し、切り替えたときに新しい音色の素材を読む（読んだものは保持するので、戻しても読み直さない）。
- SND-6: 失敗したとき（R23、ADR-008）。Web Audio には切り替えない。本体は、出力を開けない、出力が壊れた、音のスレッドが止まった、のどれでも、ログに失敗の始まりを 1 度だけ書き（native.open-failed、native.output-error、native.thread-stopped）、間をあけて（1 秒から始めて、続けて失敗したら倍にし、上限 30 秒）、そのあとのキーで開き直す。開き直せたらそのキーが鳴り、native.recovered（what、attempts）を書く。パニックで止まったスレッドは、開き直すときに作り直す。画面の側は、素材を渡せなかったとき（native.load-failed）と、鳴らす要求の呼び出しが失敗し続けるとき（native.play-failed）の始まりを 1 度だけ書き、戻ったら native.recovered を書く。設定のオフとオンで待ちを消して、すぐ試し直す。
- SND-7: アプリのログ（ADR-007、R14）への記録。設定「診断」の「ログを記録する」（既定はオフ。appearance-canvas.md の APP-11）がオンの間だけ、source typing-sound で記録する。画面が書くのは、素材の読み込みの失敗（fetch.failed: timbre、status、error）、native.unavailable、native.load-failed、native.play-failed、native.recovered（what が load か play）。成功した間は何も書かず、鳴らすキーごとには書かない。本体（Rust）が書く行（native.*）は、src-tauri の cargo test が見る。R14 から R16 までの Web Audio の記録（context.created、context.statechange、resume.*、decode.result、clock.*、devicechange、output.latency）は、R23 でなくなった。
- SND-8: 性能の計測（ADR-007 の R16）。ログがオンの間だけ、鳴らすキーを受け取ってから本体へ要求を出すまでを区間 sound.start-delay、要求を出してから返事までの往復を sound.native.roundtrip として、1 分ごとにまとめる（perf の行）。本体の側は sound.native.handoff、sound.native.mix-start、sound.native.os-latency（Rust）。出力の遅れの見積もり（output.latency）と AudioContext の作り直しは、R23 でなくなった。
- SND-9: 性能の確かめ（perf/）。`npm run perf -- --only web --browsers chromium --typing-sound` は、設定「タイピング音」をオンにし、偽のネイティブの音（記録するだけ）を持たせて、画面の側の負荷（鳴らすキーの判定と、本体へ頼む呼び出し）を測る。実際の音（本体の Rust と出力）は含まない。結果は perf/out/ だけ。窓の中の受け渡しの遅れは、検証用のビルドで測る（下の handoff-probe.mjs）。

## How to get to it (user POV)

- 設定画面（上部バー右の歯車 settings-button、または Mod+,）の「外観」の「執筆の補助」のチェック「タイピング音」と、「音」の節（settings-sound）のラジオ「キーボード」「タイプライター」（音色）と、「小」「中」「大」（音量）。
- 本文でのキー入力。日本語入力の変換中のキーも数える。
- 起動時の自動処理: 設定がオンで保存されていれば、起動時に、保存されている音色の素材の fetch を始め、本体へ渡す（ネイティブがあるとき）。

## Driving it with Playwright（メモリ bridge）

Preconditions: Launch 済みで Doctor が全 PASS。ネイティブの音は、seed の nativeSound を書いたときだけ、メモリ bridge が記録するだけの代わり（window.__mdeE2E.nativeSound。loads は素材を渡した音色とバイト数、plays は鳴らす要求（kind、volume、set、sentAt）、releases、failLoad、failPlay）を持つ。書かないと、ネイティブがない環境（ブラウザの Web のビルド）と同じになる。画面の側の動きの数え方 window.__mdeE2ETypingSound（fetches、fetchedTimbres、unavailable）は、e2e のビルドだけにある。本番の dist には入らない（check-probe-absent.mjs が印 `__mdeE2ETypingSound` を見る）。数えるのは「本体へ頼んだ」ところまでで、実際の音は確かめない。

| シナリオ | user action | 観測できる結果 |
|---|---|---|
| typing-sound.json | seed に nativeSound を書く。既定（オフ）のまま入力し、設定画面でタイピング音をオンにして音量を大にし、本文でキーを押す。再読み込みして設定画面を開く | オフの間は、fetches と unavailable が 0（fetchedTimbres は空）で、loads、plays、releases も 0。オンにすると fetches が 1（fetchedTimbres は keyboard）、loads が 1 件（素材 10 個）。最初のキーから plays が 1 件増える（デコードを待たない）。修飾キーだけ、移動、Escape、Mod+A は plays を増やさない。Enter は kind が enter、volume は high、set は keyboard。本文は `- 一つ目a\n- xb\n- `（オフの間に押した a と Enter、オンのあとの x と b と Enter。リストの継続が変わらない）。再読み込み後も、チェックと音量（大）が残る |
| typing-sound-timbre.json | seed に nativeSound を書き、オンで起動し（音色は既定のキーボード）、設定画面の「音」の節を開く。キーを押してから、ラジオ「タイプライター」、続けて「キーボード」を選び、そのつどキーを押す。再読み込みして設定画面を開く | 「音」の節の見出しの並びは音色、音量。ラジオは keyboard（選択済み）、typewriter、low、medium（選択済み）、high。起動時の fetchedTimbres は keyboard だけで、loads は keyboard の 10 個。最初のキーで plays の set が keyboard。タイプライターを選ぶと typingSoundTimbre が typewriter で保存され、fetchedTimbres が keyboard、typewriter になり（fetches は 2）、loads に typewriter の 8 個が足される。次のキーの set は typewriter。キーボードに戻すと fetches と loads は増えず、次のキーの set は keyboard。再読み込み後の音色はキーボード |
| typing-sound-native.json | seed に nativeSound を書き、オンと音量「大」で起動する。本文で a、Enter、ArrowLeft、Mod+A を押す。設定画面でオフにし、本文で b を押し、再びオンにする | 起動後、nativeSound.loads が 1 件（set は keyboard、素材 10 個）。fetch は 1 度で、AudioContext もデコードの数え方もない。plays は a と Enter の 2 件だけ（kind は key と enter、volume は high、set は keyboard）。素材は渡し直さない。オフにすると releases が 1。オフの間の b は plays を増やさない。オンに戻すと loads が 2 |
| typing-sound-unavailable.json | seed に nativeSound を書かず、appLog とタイピング音をオンで起動する。本文で a、b、Enter を押し、設定画面でオフとオン、音色の選び直しをする | window.__mdeE2E.nativeSound が null。unavailable が 1 で、fetches は 0（素材を取らない）。キーを押しても、設定のオフとオンと音色の選び直しをしても、数は増えない。本文は `- 一つ目ab\n- `（入力とリストの継続は変わらない）。設定画面のラジオは操作できる（隠さない）。ログ（window.__mdeE2E.logging.entries の source が typing-sound）の行は native.unavailable の 1 行だけ |

```
node .pi/skills/verify-mydocuments/scripts/drive.mjs --run-id <run-id> --scenario .pi/skills/verify-mydocuments/features/scenarios/typing-sound.json
node .pi/skills/verify-mydocuments/scripts/drive.mjs --run-id <run-id> --scenario .pi/skills/verify-mydocuments/features/scenarios/typing-sound-timbre.json
node .pi/skills/verify-mydocuments/scripts/drive.mjs --run-id <run-id> --scenario .pi/skills/verify-mydocuments/features/scenarios/typing-sound-native.json
node .pi/skills/verify-mydocuments/scripts/drive.mjs --run-id <run-id> --scenario .pi/skills/verify-mydocuments/features/scenarios/typing-sound-unavailable.json
```

- ネイティブの音の失敗（鳴らす要求の失敗が続く、素材を渡せない。Web Audio に切り替えないこと、始まりと戻りだけをログに書くこと、設定のオフとオンで素材を渡し直すこと）は、tests/e2e/typing-sound-native.spec.ts と tests/e2e/app-log.spec.ts（chromium と chromium-windows）が、seed の nativeSound と、テストが途中で書き換える failPlay、failLoad で確かめる。Rust の鳴らし方（間引き、同時 8 個、大きさ、高さ、頭の無音）と失敗のあとの扱い（待ちが 1 秒から倍になり 30 秒で止まること、開き直せたとき、そのきっかけのキーが鳴ること、止まったスレッドの作り直し、ログが始まりと戻りだけであること）、素材の WAV と鳴り始めの位置の表の一致は、src-tauri の cargo test（出力はメモリに書き出す偽物で、本物の出力機器は開かない）。
- 日本語入力の変換中のキーの数え方と、設定画面、入力が変わらないことは、単体テスト（src/features/typing-sound/）と tests/e2e/typing-sound.spec.ts が確かめる（この Skill のシナリオには含めない。実 IME は未確認）。
- 本番の dist には、WAV がちょうど 18 個（キーボード 10、加工後のタイプライター 8）あり、元の録音（sounds/typewriter/original/）は入らない。src の WAV は 26 個（18 個と、元の録音 8 個）。確かめは check-probe-absent.mjs（dist/assets の WAV の数と名前を見る）、`ls dist/assets/*.wav | wc -l` と、リポジトリ直下の scripts フォルダの make-typewriter-sounds.mjs を `--check` 付きで node に渡す実行（加工後の 8 個が元から作り直せること）。
- 保存・読み込みの実体は Rust 側（crates/docio）。メモリ bridge は、同じタブでの再読み込みで設定を読み直す。
- ログ（SND-7）の確かめ方: seed の preferences に appLog: true と typingSound: true を入れて起動し、window.__mdeE2E.logging.entries の source が typing-sound の行を読む（渡されるまで 1 秒ほど。expect の timeout で待つ）。nativeSound を書かなければ native.unavailable が 1 行（typing-sound-unavailable.json）。書いて成功する間は、行は増えない。素材の失敗、素材を渡せない、鳴らす要求の失敗は、route で素材の応答を差し替えたり、テストが failLoad、failPlay を書き換えたりするので、tests/e2e/app-log.spec.ts が確かめ、シナリオには含めない。appLog がオフ（既定）なら、window.__mdeE2E.logging.appendLogCalls は 0 件のまま。

## Gotchas

- ネイティブの音の実際の音（Rust、cpal、OS の出力）は、この Skill では確かめない。Playwright のシナリオが見るのは、画面の側が本体へ頼んだ内容（記録するだけの代わり）まで。本物のスピーカーでの音、何日も使ったあとの遅れ、Windows、実機で出力を開けないときの振る舞いは未確認。本体の側の遅れの診断は、ログ（SND-7、SND-8）で、使い始めてから見る。
- ブラウザ（Web のビルド、開発用の画面）では、タイピング音は鳴らない（R23 の決定。ADR-008）。seed の nativeSound がないシナリオで、鳴らす要求が記録されないのは、故障ではない。typing-sound-unavailable.json が、そのことを確かめる。
- 窓の中（WKWebView）での、画面から本体への受け渡しの遅れは、検証用のビルドで測る。先に tauri.mjs build --probe、続けて handoff-probe.mjs（SKILL.md の「隔離した操作（段 2）の検証」の次の節「受け渡しの遅れの計測」）。本物の Tauri の窓を run 専用の HOME で起動し、音を出さない出力に差し替えて、往復を測る。OS へのキー入力・マウス操作は送らない。通常のビルドをし直してから check-probe-absent.mjs を実行する。
- 画面の側は、本体へ素材を渡し終えるまで、鳴らすキーの要求を出さない（渡す前のキーは、要求にならない）。要求を数えるシナリオは、先に loads が増えるのを待つ。固定の待ちは使わず、expect の timeout で待つ。
- 間引き（30 ms）と同時の上限は本体の側なので、偽のネイティブの記録は、鳴らすキーのたびに増える（間を空けなくてよい）。間引きの確かめは cargo test。
- 日本語の文字は、Playwright が keydown なしで入れるので、鳴らす要求にならない。keydown の出る文字（英数字、Space、Enter など）で打つ。
- Playwright の chromium は --mute-audio で起動する。R23 から鳴らす経路は本体だけで、この Skill の確認は音を出さない（AudioContext も作られない）。実際に聞こえるかは、Tauri の窓（WKWebView）を含め、この Skill では未確認。
- スピーカーから音を出す確認（afplay、実際の再生）はしない。
- 設定画面を開いたままでは、本文のキーは数えない（数えるのは本文の中の keydown だけ）。設定を変えたら Escape または閉じるボタン（settings-close）で閉じて、本文にフォーカスを戻してから押す。WebKit は、ラジオをクリックしてもフォーカスが移らず、Escape が設定画面に届かないので、閉じるボタンを使う。
- 「音」の節のラジオは、音色と音量の 2 組。checked の取得は name（typing-sound-timbre、typing-sound-volume）で絞る。`input[type=radio]:checked` だと最初の組（音色）になる。
- 音色を切り替えた直後のキーは、新しい音色の素材を本体へ渡し終えるまで、要求にならない。nativeSound.loads が増えるのを待ってから数える。
- 同じ文書を開き直す（setState）と、拡張の ViewPlugin が作り直されて prepare が呼ばれる。渡し済みの音色は渡し直さず、素材を渡せなかった音色は、そのとき渡し直す（始まりのログは増えない）。
