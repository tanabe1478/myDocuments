# フック・イベント：画像ドロップ

設定の「フック・イベント」で、イベントごとに UTF-8 の `.js` ファイル（32 KiB 以下）を選び、「登録」を押す。登録されるのは選んだ時点のソースのコピー。編集したら再登録する。登録解除後は新しいイベントでは実行しない。開いたフォルダからスクリプトを探索したり、以前の固定チェックを引き継いだりしない。

ファイルの中身は、JSONにできる入力を受け取る**同期JavaScript関数式**ひとつ。`export`、モジュールの読み込み、Node.js API は使えない。

| イベント | 入力 | 返り値 |
| --- | --- | --- |
| `beforeImageDrop` | `{ target, documentName }`。`target`: `folder` / `file` / `editor`、`documentName`: ファイル名または `null`。`documentFolder` と `destinationName` はフォルダ名のみ。`destinationInDocumentFolder` は移動先が文書と同じフォルダか、その直下かを示す。 | `{ subfolder?, stem?, numbering?, insert? }`。`subfolder` は保存先直下のフォルダ名1つ、`stem` は拡張子・連番を付ける前の名前、`numbering: 'dash'` なら `名前-1` 形式で、対象フォルダ内の最大の連番の次から始める（省略時は従来の `名前_001`）。`insert` はリンク挿入の有無。何も返さなければ既定動作（フォルダへの従来の移動だけ）。 |
| `onDidImportImages` | `{ target, filenames, failed }`。`filenames` は確定したファイル名の配列、`failed` は失敗件数 | 任意の `{ message }` を返すと、本体が短いテキスト通知を出す。通知はファイル操作の結果であり、本文編集の完了ではない。 |

本体だけがファイル移動・本文編集を行う。移動先と名前はネイティブ側でも再検証し、同名は上書きせず、移動に成功した画像だけリンクに含める。本文は自動保存しない。挿入先が変わるなどでリンクを入れられないときは、右クリックからコピーできる。

実行時はスクリプトごとに新しい QuickJS コンテキストを作り、時間・メモリ・出力を制限する。画像データ・文書本文・元ファイルのパスは渡さず、シェル・ネットワーク・ファイルアクセス・DOMも公開しない。これはOSの別プロセスに隔離する仕組みではないので、信頼できるスクリプトだけを登録する。

## サンプル（既定では未登録）

- [`name-images-by-note.js`](hook-examples/name-images-by-note.js) を `beforeImageDrop` に登録すると、文書名と連番で画像を命名し、相対リンクを挿入する。フォルダへのドロップはその場に、ファイル行や本文へのドロップは文書の隣の `images/` に取り込む。
- [`report-image-import.js`](hook-examples/report-image-import.js) を `onDidImportImages` に登録すると、確定した名前と失敗数を通知する。
