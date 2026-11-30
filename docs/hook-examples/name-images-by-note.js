// Register this file for beforeImageDrop in Settings → フック・イベント.
({ target, documentName }) => {
  if (!documentName) return null;
  const name = documentName.replace(/\.[^.]+$/, '')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '-')
    .replace(/^[. ]+|[. ]+$/g, '');
  const stem = Array.from(name).slice(0, 48).join('').replace(/[. ]+$/g, '') || 'image';
  return target === 'folder' ? { stem, insert: true } : { subfolder: 'images', stem, insert: true };
}
