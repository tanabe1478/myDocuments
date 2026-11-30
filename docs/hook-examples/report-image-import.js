// Register this file for onDidImportImages in Settings → フック・イベント.
({ filenames, failed }) => ({ message: `画像: ${filenames.join('、') || '取り込みなし'}${failed ? `（失敗 ${failed} 件）` : ''}` })
