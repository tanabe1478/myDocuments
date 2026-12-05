import { expect, it } from 'vitest';
import { relatedWikiDocuments, resolveWikiLink, wikiMentions } from './wikiLinks';

const first = { title: '章', key: 'a/章.md', path: '/repo/a/章.md' };
const second = { title: '章', key: 'b/章.md', path: '/repo/b/章.md' };
const entries = [first, second];

it('connects documents through the exact same missing link without creating a file', () => {
  const third = { title: '別', key: '別.md', path: '/repo/別.md' };
  const mentions = new Map([[second.path, wikiMentions('[[将来の話題]]\n`[[無視]]`')], [third.path, ['将来の話題に似ている']]]);
  expect(relatedWikiDocuments([...entries, third], mentions, first.path, ['将来の話題'])).toEqual([second]);
  expect(wikiMentions('```md\n[[例]]\n```\n[[対象]]')).toEqual(['対象']);
});

it('prefers a nearby document, preserves ambiguity, and accepts qualified targets', () => {
  expect(resolveWikiLink('章', '/repo/a/メモ.md', entries)).toEqual([first]);
  expect(resolveWikiLink('章', '/repo/メモ.md', entries)).toEqual(entries);
  expect(resolveWikiLink('b/章.md', '/repo/a/メモ.md', entries)).toEqual([second]);
  const atRoot = { title: '章', key: '章.md', path: '/repo/章.md' };
  expect(resolveWikiLink('./章.md', '/repo/a/メモ.md', [...entries, atRoot])).toEqual([atRoot]);
  expect(resolveWikiLink('../b/章', null, entries)).toEqual([]);
});
