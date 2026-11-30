// @vitest-environment jsdom
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageMarkdown, resolveDocumentImage } from '../../document/documentImagePaths';
import { documentImagePreview } from './documentImagePreview';

const doc = 'C:\\Workspace\\notes\\note.md';
const image = 'c:\\workspace\\images\\図 (1).PNG';

describe('document image links', () => {
  it('encodes spaces, parentheses and Japanese names in a relative link', () => {
    const markup = imageMarkdown(image, doc);
    expect(markup).toBe('![図 (1)](../images/%E5%9B%B3%20%281%29.PNG)');
    expect(resolveDocumentImage('../images/%E5%9B%B3%20%281%29.PNG', doc)).toBe('C:\\Workspace\\notes\\../images/図 (1).PNG');
    expect(imageMarkdown('D:\\image.png', doc)).toBeNull();
  });

  it('supports full paths and file URLs, but not remote URLs or SVG', () => {
    expect(resolveDocumentImage('<C:\\my photos\\pic.png>', null)).toBe('C:\\my photos\\pic.png');
    expect(resolveDocumentImage('file:///C:/my%20photos/pic.png', null)).toBe('C:/my photos/pic.png');
    expect(resolveDocumentImage('https://example.test/pic.png', doc)).toBeNull();
    expect(resolveDocumentImage('file://example.test/pic.png', doc)).toBeNull();
    expect(resolveDocumentImage('pic.svg', doc)).toBeNull();
  });
});

let view: EditorView | undefined;
afterEach(() => view?.destroy());

it('renders Markdown relative and full Windows paths as local images without altering the document', async () => {
  const body = '![relative](pic.png)\n\n![absolute](C:\\my photos\\pic.png)\n\n![remote](https://example.test/pic.png)';
  const load = vi.fn(async () => 'data:image/png;base64,AA==');
  view = new EditorView({ doc: body, extensions: [markdown(), documentImagePreview(() => doc, load)] });
  await vi.waitFor(() => expect(view?.dom.querySelectorAll('.cm-document-image img')).toHaveLength(2));
  expect(load.mock.calls).toEqual([['C:\\Workspace\\notes\\pic.png'], ['C:\\my photos\\pic.png']]);
  expect(view.dom.querySelector<HTMLImageElement>('.cm-document-image img')?.alt).toBe('relative');
  expect(view.state.doc.toString()).toBe(body);
});
