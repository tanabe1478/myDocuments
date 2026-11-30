const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
const WINDOWS_PATH = /^[a-z]:[/\\]|^\\\\/i;

export const isDocumentImage = (path: string): boolean => IMAGE_EXTENSION.test(path);

/** Resolve local Markdown destinations only. Never make requests for remote URLs. */
export function resolveDocumentImage(raw: string, documentPath: string | null): string | null {
  const value = raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw;
  // Raw Windows paths can contain literal percent signs. Decode URL-encoded Markdown paths, not those paths.
  if (WINDOWS_PATH.test(value)) return isDocumentImage(value) ? value : null;
  let path: string;
  try {
    if (/^file:/i.test(value)) {
      const url = new URL(value);
      if (url.protocol !== 'file:' || url.hostname || url.search || url.hash) return null;
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
    } else {
      if (/^[\w+.-]+:|^\/\//.test(value)) return null;
      path = decodeURIComponent(value);
    }
  } catch { return null; }
  if (!isDocumentImage(path) || path.includes('\0')) return null;
  if (WINDOWS_PATH.test(path) || path.startsWith('/')) return path;
  if (!documentPath) return null;
  const index = Math.max(documentPath.lastIndexOf('/'), documentPath.lastIndexOf('\\'));
  return index < 0 ? null : documentPath.slice(0, index + 1) + path;
}

export function imageMarkdown(imagePath: string, documentPath: string): string | null {
  const windows = WINDOWS_PATH.test(documentPath);
  const normalize = (value: string) => (windows ? value.replaceAll('\\', '/') : value).split('/');
  const image = normalize(imagePath);
  const base = normalize(documentPath);
  const same = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  const anchor = windows && documentPath.startsWith('\\\\') ? 4 : 1;
  if (image.length <= anchor || base.length <= anchor || !base.slice(0, anchor).every((part, i) => same(part, image[i]))) return null;
  base.pop();
  let common = anchor;
  while (common < base.length && common < image.length - 1 && same(base[common], image[common])) common++;
  const parts = [...base.slice(common).map(() => '..'), ...image.slice(common)];
  const encode = (part: string) => encodeURIComponent(part).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  const alt = image.at(-1)!.replace(IMAGE_EXTENSION, '').replace(/[\\[\]]/g, '\\$&');
  return `![${alt}](${parts.map(encode).join('/')})`;
}
