# ライセンス監査（Phase 0 / P0-4）

MDE 本体と、npm・cargo の直接依存および推移依存（依存の依存）のライセンスを列挙し、MIT 以外、帰属表示が要るもの、同梱アセットを洗い出す。生データは `phase0/results/licenses.json`（全パッケージのライセンス・スコープ・分類を含む）。

これは自動集計と目視確認による技術的な棚卸しで、法的な判断ではない。配布前に法務の確認が要る項目は「未検証」に挙げる。

## 結論

- MDE 本体は MIT（`LICENSE`、"Copyright (c) 2026 MDE Contributors"）。MDE のコードを取り込む場合は、著作権表示と許諾文を残す必要がある。
- 依存は npm 585 件・cargo 559 件。強いコピーレフト（GPL・AGPL 系）で、選択の余地がないものは 0 件。ライセンス表記がないものも 0 件（`khroma` は `package.json` に欠けていたが、LICENSE ファイルが MIT だった）。
- MIT 以外で注意が要るのは MPL-2.0（ファイル単位のコピーレフト）、CC-BY-4.0（帰属表示）、同梱される KaTeX フォント（個別のライセンス未確認）の 3 点。
- 音声・動画は、監査した MDE（`phase0/vendor/MDE`）には含まれない。仕様 §4.3 の環境音は、素材とライセンスの確認を別途行う必要がある（環境音は ADR-002 で後回し）。このリポジトリ（`src/`）には、R9 で、CC0 の打鍵音 10 個が入り、R10 で、CC0 のタイプライターの録音 8 個（加工あり）が入った（下の「このリポジトリの同梱の音声」と「2 つ目の素材（R10）」）。
- MDE のロゴ画像（`src-tauri/icons/`）は MDE の識別そのもので、フォークしても再利用しない。

## 依存の集計

<!-- table:lic-summary:begin -->
| 区分 | 総数 | 内訳（上位） | 分類 |
| --- | --- | --- | --- |
| npm（推移依存含む, package-lock.json） | 585（本番 324 / 開発 260） | MIT:475, ISC:48, Apache-2.0 OR MIT:13, BSD-3-Clause:12, MPL-2.0:12, Apache-2.0:6 | permissive:572, notice-required-other:1, weak-copyleft:12 |
| cargo（推移依存含む, 全ターゲット, Cargo.lock） | 559（aarch64-apple-darwin で解決 324） | MIT OR Apache-2.0:254, MIT:135, Apache-2.0 OR MIT:50, MIT/Apache-2.0:26, Unicode-3.0:18, Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT:15 | permissive:551, weak-copyleft:7, unknown:1 |
<!-- table:lic-summary:end -->

- 「本番／開発」は `package-lock.json` の `dev` フラグによる。「aarch64-apple-darwin で解決」は `cargo metadata --filter-platform aarch64-apple-darwin` の結果で、ビルド専用の依存（`tauri-build` など）を含む。
- 分類（`permissive`・`weak-copyleft` など）は `scripts/audit-licenses.mjs` の簡易判定。SPDX 式の `OR` は選べる中で最も緩いもの、`AND` は最も厳しいものを採る。例: `MIT OR Apache-2.0 OR LGPL-2.1-or-later`（`r-efi`、別ターゲット用）は MIT を選べるので permissive。
- 直接依存は、npm がすべて MIT または Apache-2.0（Tauri 系は `MIT OR Apache-2.0`、`typescript` は Apache-2.0）。cargo の直接依存 11 個はすべて `MIT OR Apache-2.0`。

## MIT 以外で注意が要るもの

<!-- table:lic-flagged:begin -->
| エコシステム | ライセンス | スコープ | 分類 | 件数 | 該当（先頭） |
| --- | --- | --- | --- | --- | --- |
| npm | CC-BY-4.0 | dev | notice-required-other | 1 | caniuse-lite |
| npm | MPL-2.0 | dev | weak-copyleft | 12 | lightningcss, lightningcss-android-arm64, lightningcss-darwin-arm64, lightningcss-darwin-x64 ほか8 |
| cargo | MPL-2.0 | macos-arm64-resolved | weak-copyleft | 5 | cssparser, cssparser-macros, dtoa-short, option-ext ほか1 |
| cargo | MPL-2.0 | other-target-or-dev | weak-copyleft | 2 | cssparser, selectors |
| cargo | CDLA-Permissive-2.0 | other-target-or-dev | unknown | 1 | webpki-root-certs |
<!-- table:lic-flagged:end -->

### MPL-2.0（Mozilla Public License 2.0）

ファイル単位のコピーレフト。MPL のファイルを改変して配布する場合は、そのファイルのソースを公開する必要がある。改変せずに依存として使うだけなら、ライセンス文と入手先の表示が主な義務になる（解釈は未検証）。

- npm: `lightningcss` と各 OS 向けのバイナリ（12 件）。すべて開発スコープ。`@tailwindcss/vite` 経由のビルドツールで、配布物に含まれるかは未確認。
- cargo: `cssparser`（0.29.6、0.36.0）、`cssparser-macros`、`selectors`（0.24.0、0.36.1）、`dtoa-short`、`option-ext`。
  - `cssparser`・`cssparser-macros`・`dtoa-short` は `tauri-macros`（proc macro、コンパイル時にだけ動く）の先にある（`cargo tree -e normal -i` で確認）。`strings` でデバッグバイナリを見ると `cssparser` の文字列は 0 件で、最終バイナリに含まれていない可能性が高いが、確証はない（間接証拠）。
  - `option-ext` は `dirs` 経由で `tauri` 本体の実行時依存。最終バイナリに入る。
  - `0.36.0` と `0.36.1` は別ターゲット側の解決。macOS では使われない。
- npm の本番スコープに MPL-2.0 はない。`dompurify` は `MPL-2.0 OR Apache-2.0` で、Apache-2.0 を選べる。

### CC-BY-4.0（帰属表示が必要）

`caniuse-lite`（開発スコープ、ブラウザ互換データ）。ビルド時にだけ使われ、配布物に含まれるかは未確認。含める場合は帰属表示が必要。

### 帰属表示が必要な寛容系

MIT、BSD-2/3-Clause、ISC、Apache-2.0、Unicode-3.0（`icu_*` など）は、著作権表示とライセンス文を配布物に同梱する義務がある。`licenses.json` の `attributionRequired` が true のもの（帰属表示不要は `0BSD`・`Unlicense`・`CC0-1.0`・`MIT-0` のみ）。リリース前（Phase 3）に、配布物へ入る依存だけを対象に THIRD-PARTY-NOTICES を生成する必要がある。生成ツールは未選定。

### そのほか

- `webpki-root-certs`（cargo、`CDLA-Permissive-2.0`、別ターゲット側）。データのライセンスで、条件は寛容だがこの分類器では判定できなかった（`unknown`）。macOS では使われない。
- `BlueOak-1.0.0`、`MIT-0`、`0BSD`、`Unlicense`、`CC0-1.0`、`Zlib` は寛容系。

## 同梱アセット

| 種別 | 場所 | 状況 |
| --- | --- | --- |
| アイコン・ロゴ | `src-tauri/icons/*`（`icon.png` を目視確認） | 「MDE」の独自ロゴ。リポジトリの `LICENSE`（MIT）以外に権利者の記載がなく、画像の生成元や第三者素材の有無は未確認。フォークでも製品アイコンとして再利用しない |
| 画像 | `public/vite.svg`、`public/tauri.svg` | Vite・Tauri のテンプレートのロゴ。`vite.svg` は `index.html:5` が favicon として参照、`tauri.svg` は参照されていない。削除する |
| フォント（MDE 自身） | なし | `@font-face` やフォントファイルはリポジトリにない。CSS は Inter・Cascadia Code などの名前を指定するだけ（`src/editor/milkdown-dark.css:14,51`）で、同梱していない。外部フォント CDN の URL も、ビルド後の CSS にない（`https://` を検索して 0 件） |
| フォント（依存由来） | `npm run build` の `dist/assets/*` | KaTeX フォント 59 ファイル（20 ファミリ）がビルド成果物に入る。由来は `@milkdown/crepe` と `mermaid` が依存する `katex@0.16.47`。`katex` パッケージは MIT だが、`node_modules/katex/dist/katex.js:6977` に「SIL Open Font License 1.1」と書かれた箇所があり、フォントファイル個別のライセンスは未確認 |
| 音声 | MDE: なし。このリポジトリ: 配布する WAV 18 個（打鍵音 10 個と、加工したタイプライターの音 8 個。`src/features/typing-sound/sounds/`）と、加工前の録音 8 個（配布物に入らない） | MDE は `git ls-files` に音声ファイルなし。このリポジトリの打鍵音は、下の「このリポジトリの同梱の音声」と「2 つ目の素材（R10）」 |
| 動画 | なし | 同上 |

### このリポジトリの同梱の音声（R9）

同梱の部品「タイピング音」（ADR-005 の段 3）が、キーを押すたびに鳴らす打鍵音の素材。上の表の「MDE」の監査とは別で、このリポジトリで足したもの。

| 項目 | 内容 |
| --- | --- |
| 出典 | Unicae Games「Keyboard Soundpack #1」（OpenGameArt、https://opengameart.org/content/keyboard-soundpack-1-typing-and-single-keystrokes 、node 122745） |
| 作者 | Unicae Games |
| ライセンス | CC0 1.0（出典のページの License 欄。配布物の readme.txt にも「Free to use however you like.」とある）。帰属表示は不要だが、出典と作者を記録する（仕様 §4.3、§10） |
| 使ったファイル | 単発の打鍵音（Single Keys）32 個のうち、keypress-001、003、007、008、010、011、013、015、019、028 の 10 個。形式の変換、音量の正規化、切り詰めはしていない（バイト列は元のまま） |
| 形式 | 1ch、44100 Hz、16bit の WAV、0.25 秒、1 個 25260 バイト（計 252600 バイト） |
| 元の配布ファイル | pack.zip の SHA-256 は `935eae2fa5c3742eacdd38c4ea0e9047f3887faa0701996498492c256db1b351`。10 個それぞれの SHA-256 は `src/features/typing-sound/sounds/README.md` |
| 場所 | `src/features/typing-sound/sounds/`。Vite が `dist/assets/` に出し、本体と同じオリジンから fetch する（CSP は変えていない） |

- 既存製品（OmmWriter など）の音源は使っていない（仕様の対象外の項目「既存製品の UI・音声・画像素材をそのまま再現すること」）。
- 作者の配布物には、使わなかった録音（人間のタイピング 10 個、生成音 7 個、単発の残り 22 個）も入っているが、このリポジトリには入れていない。
- CC0 の表示は出典のページと配布物の readme.txt に基づく。OpenGameArt のページの記載が後から変わっていないかは、取得した時点より後は未確認。

### 2 つ目の素材: タイプライターの音（R10）

タイピング音の音色「タイプライター」の素材。キーボードの素材（上）とは別の出典で、加工している。

| 項目 | 内容 |
| --- | --- |
| 出典 | Cassie-OrbitGames「Typewriter Sounds」（OpenGameArt、https://opengameart.org/content/typewriter-sounds ）。ページの説明は「Recorded these on my phone for one of my games」 |
| 作者 | Cassie-OrbitGames |
| ライセンス | CC0 1.0（出典のページの License(s) 欄）。帰属表示は不要だが、出典と作者を記録する（仕様 §4.3、§10） |
| 使ったファイル | typewriter1.wav から typewriter8.wav の 8 個すべて。22050 Hz、16bit（typewriter1.wav だけ 1ch、ほかは 2ch） |
| 加工 | した。2ch は 1ch に平均、ローパス（3500 Hz）、打撃の尖りを縮める、最初の打撃の 8 ms 前から 0.22 秒を切り出して終わりをフェード、int16 に書き出す。`scripts/make-typewriter-sounds.mjs`（依存なし）が元の 8 個から作り、`--check` で同梱のファイルとバイト列が一致することを確かめる。加工の値は `src/features/typing-sound/sounds/typewriter/README.md` |
| 場所 | 元の録音（バイト列は配布されたまま）は `src/features/typing-sound/sounds/typewriter/original/`。アプリでは import しないので、dist に入らない。加工後の 8 個（1ch、22050 Hz、0.22 秒）は `src/features/typing-sound/sounds/typewriter/`。Vite が `dist/assets/` に出し、本体と同じオリジンから fetch する（CSP は変えていない） |
| SHA-256 | 元の 8 個と加工後の 8 個のそれぞれを、`src/features/typing-sound/sounds/typewriter/README.md` に記録 |

- 加工後のファイルは元の録音を変えたものだが、元が CC0 なので、同じく CC0 として扱える。
- OpenGameArt のページの License(s) 欄が CC0 であることは、取得した時点で確かめた。それより後に記載が変わっていないかは未確認。
- 既存製品（OmmWriter など）の音源は使っていない。

### このリポジトリで足した依存（Issue #4、ADR-004 追補（コードブロック））

コードブロックの色付けと言語名の補完のために、このリポジトリ（`package.json`、`package-lock.json`）へ足した npm の依存。上の棚卸し（Phase 0 の MDE の集計）とは別で、足した時点の `node_modules/<名前>/package.json` の `license` 欄と、`package-lock.json` の `license` 欄を読んで確かめた（2 つは一致した）。lockfile のパッケージ数は 178 件から 207 件（29 件増）で、ほかの版は変えていない。

| 区分 | パッケージ（版） | ライセンス |
| --- | --- | --- |
| 直接の依存（追加） | `@codemirror/language-data` 6.5.2 | MIT |
| 直接の依存（すでに lang-markdown 経由で入っていたものを、直接 import するので直接の依存にした。版は変えていない） | `@codemirror/autocomplete` 6.20.4 | MIT |
| language-data が引き込む `@codemirror/lang-*`（17 件） | `lang-angular` 0.1.4、`lang-cpp` 6.0.3、`lang-go` 6.0.1、`lang-java` 6.0.2、`lang-jinja` 6.0.1、`lang-json` 6.0.2、`lang-less` 6.0.2、`lang-liquid` 6.3.3、`lang-php` 6.0.2、`lang-python` 6.2.1、`lang-rust` 6.0.2、`lang-sass` 6.0.2、`lang-sql` 6.10.0、`lang-vue` 0.1.3、`lang-wast` 6.0.2、`lang-xml` 6.1.0、`lang-yaml` 6.1.3 | すべて MIT |
| 同、そのほかの `@codemirror` | `@codemirror/legacy-modes` 6.5.5（あまり使われない言語の字句解析） | MIT |
| 同、`@lezer/*`（10 件） | `cpp` 1.1.6、`go` 1.0.1、`java` 1.1.5、`json` 1.0.3、`php` 1.0.6、`python` 1.1.19、`rust` 1.0.3、`sass` 1.1.0、`xml` 1.0.6、`yaml` 1.0.4 | すべて MIT |

- 29 件すべてが MIT（帰属表示が要る寛容系）。MPL-2.0、GPL 系、ライセンス表記のないものは 0 件。
- 29 件のうち、`@codemirror/language-data` と `@codemirror/autocomplete` 以外の 27 件は、`@codemirror` と `@lezer` の名前空間のもの（`deps-expected` の検査で、ほかの名前空間が増えていないことを確かめる）。
- 言語のパッケージは、使うときに別ファイルとして読み込まれる（`dist/assets/` に言語ごとのファイルが増える。量は ADR-004 追補（コードブロック））。配布物に入る依存になるので、リリース前の THIRD-PARTY-NOTICES（上の「帰属表示が必要な寛容系」）の対象に含める。
- この表は、この変更の時点の記録で、Phase 0 の自動集計（`phase0/results/licenses.json`、`scripts/audit-licenses.mjs`）には、まだ反映していない。

### このリポジトリで足した依存（R22、ADR-008）: タイピング音をアプリの本体から鳴らす

`src-tauri/Cargo.toml` へ足した直接の依存は 2 つ（`rodio` と `cpal`）。`src-tauri/Cargo.lock` は 30 件増え、減ったものはない。ライセンスは `cargo metadata` の `license` 欄（足した時点）。aarch64-apple-darwin で解決されるのは 22 件で、残りの 8 件は Linux・Android・iOS 向け（macOS のバイナリには入らない）。

| 区分 | crate（版） | ライセンス |
| --- | --- | --- |
| 直接の依存 | `rodio` 0.23.0（既定の機能を切り、`wav` だけ。WAV の読み込み） | MIT OR Apache-2.0 |
| 直接の依存 | `cpal` 0.18.2（出力。既定の機能は空） | Apache-2.0 |
| macOS で解決（WAV の読み込み） | `symphonia` 0.5.5、`symphonia-core`、`symphonia-codec-pcm`、`symphonia-format-riff`、`symphonia-metadata`（すべて 0.5.5） | すべて MPL-2.0 |
| macOS で解決（symphonia と rodio の依存） | `encoding_rs` 0.8.44、`simdutf8` 0.1.5、`lazy_static` 1.5.1、`arrayvec` 0.7.9、`extended` 0.1.0、`dasp_sample` 0.11.0、`num-rational` 0.4.2、`num-bigint` 0.4.8、`num-integer` 0.1.47 | encoding_rs は (Apache-2.0 OR MIT) AND BSD-3-Clause、extended は MIT、そのほかは MIT OR Apache-2.0 |
| macOS で解決（cpal の依存） | `coreaudio-rs` 0.14.2、`mach2` 0.6.0、`multiversion_no_op` 1.0.0、`objc2-core-audio` 0.3.2、`objc2-core-audio-types` 0.3.2、`objc2-audio-toolbox` 0.3.2 | coreaudio-rs は MIT/Apache-2.0、mach2 は BSD-2-Clause OR MIT OR Apache-2.0、multiversion_no_op は Apache-2.0 OR MIT、objc2 の 3 つは Zlib OR Apache-2.0 OR MIT |
| 別のターゲット（macOS では入らない） | `alsa` 0.11.0（Apache-2.0/MIT）、`alsa-sys` 0.4.0（MIT）、`core_detect` 1.0.0（MIT/Apache-2.0）、`jni` 0.22.4、`jni-macros` 0.22.4、`num-derive` 0.4.2（以上 MIT OR Apache-2.0）、`objc2-avf-audio` 0.3.2（Zlib OR Apache-2.0 OR MIT）、`simd_cesu8` 1.2.0（Apache-2.0 OR MIT） | 左の列のとおり |

- macOS でのビルドに `libclang` も `bindgen` も要らない: `cargo tree -i bindgen`、`-i libclang`、`-i coreaudio-sys` は、どれも該当なし（`cpal` 0.18 は objc2 の bindings と `coreaudio-rs` 0.14 を使う）。
- 注意が要るのは `symphonia` の 5 つ（MPL-2.0。ファイル単位のコピーレフト）。改変せずに依存として使い、WAV を読むために最終バイナリへリンクされる（`cssparser` などと違い、コンパイル時だけの依存ではない）。配布時にライセンス文と入手先（github.com/pdeljanov/Symphonia）を表示する必要があると考えられる（解釈は未検証）。リリース前の THIRD-PARTY-NOTICES の対象に含める。
- `cpal` は Apache-2.0 だけ（MIT の選択肢がない）。帰属表示が要る寛容系。
- Windows 向けに解決される依存（`cpal` が WASAPI を使うための `windows` 系 crate など）は、この表に含めていない（`--filter-platform` は aarch64-apple-darwin のみ）。未確認。
- この表は、この変更の時点の記録で、Phase 0 の自動集計（`phase0/results/licenses.json`、`scripts/audit-licenses.mjs`）には、まだ反映していない。上の「依存の集計」の件数（cargo 559 件、解決 324 件）も、この変更の前の数字のまま。

## 取り込む場合の扱い

- MDE のコードを新しいリポジトリへ移す場合は、そのファイルの来歴（MDE の commit と MIT）を残し、MDE の `LICENSE` 全文をリポジトリに含める。
- 依存を継承する場合の方が、上記の棚卸しをそのまま使える。新規に作る場合も、取り込む依存の数だけ同じ監査が要る。
- KaTeX フォントを使う機能（LaTeX 数式、Mermaid）は仕様の MVP にないため、取り込まなければ KaTeX の確認は不要になる。

## 再現コマンド

```sh
# 前提: docs/architecture-review.md の再現コマンドで MDE を取得し npm ci 済み
node scripts/audit-licenses.mjs        # phase0/results/licenses.json を生成
node scripts/render-tables.mjs --write # このドキュメントの表を更新
```

`audit-licenses.mjs` は `cargo metadata --locked`（全ターゲットと `--filter-platform aarch64-apple-darwin`）を実行する。他 OS 向けの crate のメタデータを crates.io から取得するため、ネットワークが必要（取得したのは依存の取得のみ。ソースのビルドはしていない）。

追加の確認に使ったコマンド:

```sh
cd phase0/vendor/MDE
cargo tree --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin -e normal -i dtoa-short
cargo tree --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin -e normal -i option-ext
git ls-files | grep -v -E '^src/|\.tsx?$'     # ソース以外の追跡ファイル
```

## 計測環境

| 項目 | 値 |
| --- | --- |
| MDE | `506c1fd938a7ad4dafa0f51910e5c42ac5854369`（`package-lock.json`・`Cargo.lock` の版） |
| ツール | Node v24.19.0、npm 11.17.0、cargo 1.97.1 |
| OS | macOS 26.7.2（arm64）。cargo の「解決」は `aarch64-apple-darwin` 向け |
| 実行日 | 2026-10-31 |

npm の件数は `package-lock.json` の全エントリで、`node_modules` の `package.json` の `license` で補った。lock に記載がないとき（`khroma`）は LICENSE ファイル先頭の文言から判断した。

## 未検証

- 法的な解釈（MPL-2.0 の配布条件、CDLA-Permissive-2.0、CC-BY-4.0 の帰属方法）。
- Windows 11・Ubuntu 24.04 向けに解決される依存（`--filter-platform` は `aarch64-apple-darwin` のみ実行）。全ターゲットの一覧は `licenses.json` にあるが、各 OS のバイナリに実際に入る範囲は未確認。
- 最終バイナリ・インストーラーに入る依存の確定（debug ビルドしか作っておらず、release ビルドの依存リンクは未確認）。
- KaTeX フォントファイルの個別ライセンス。
- MDE のロゴ画像の権利（制作者・生成方法）。
- 打鍵音の素材（CC0）について、作者本人が CC0 で提供していることの、出典のページ以外での確認（作者の公式の配布先は未確認）。
- 開発スコープの npm パッケージ（`lightningcss`、`caniuse-lite`）が配布物に入るか。ブラウザ向け成果物 `dist` の中身は検査していない。
- 依存の脆弱性（`npm audit` の指摘 21 件）はこの監査の範囲外。
