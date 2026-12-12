import { docTitle, fileBytes, launch, test, utf8 } from './helpers';
import { expect } from '@playwright/test';

const ROOT = '/docs';
const files = {
  '/docs/ai/research.md': utf8('# 調査ノート\n\n現場では検索語の表記ゆれを確認。\n\n[[未作成の論点]]'),
  '/docs/notes/archive.md': utf8('# 過去ログ\n\n別のフォルダにある [[未作成の論点]]。'),
  '/docs/notes/example.md': utf8('# コード例\n\n```md\n[[未作成の論点]]\n```'),
};

test('finds heading and body across folders and opens the matching line', async ({ page }) => {
  await launch(page, { files, session: { lastFolder: ROOT, lastPath: null } });
  await page.getByRole('button', { name: '記事を検索' }).click();
  const search = page.getByRole('searchbox');
  await expect(search).toBeFocused();
  await search.fill('調査 表記ゆれ');
  const result = page.getByRole('button', { name: /調査ノート.*表記ゆれ/ });
  await expect(result).toBeVisible();
  await expect(result).not.toContainText('ai/');
  await search.press('ArrowDown');
  await expect(result).toBeFocused();
  await result.press('Enter');
  await expect(docTitle(page)).toHaveText('research.md');
  await expect.poll(() => page.evaluate(() => window.__mdeE2E!.editor!.getSelection().head)).toBe('# 調査ノート\n\n'.length);
});

test('an uncreated link groups saved and unsaved text across formats without creating a file', async ({ page }) => {
  const path = '/docs/メモ.txt';
  await launch(page, { files: { ...files, [path]: utf8('下書き') }, session: { lastFolder: ROOT, lastPath: path }, preferences: { autoHideChrome: true } });
  await expect(docTitle(page)).toHaveText('メモ.txt');
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText(' [[未作成の論点]]');
  await page.locator('[data-wiki-target]').click({ modifiers: ['ControlOrMeta'] });
  const panel = page.getByRole('region', { name: '関連文書' });
  await expect(panel).toContainText('このリンクを含む文書（3件）');
  await expect(page.locator('.app')).toHaveAttribute('data-chrome', 'visible');
  await expect(panel).toContainText('メモ.txt（編集中）');
  await expect(panel).not.toContainText('example.md');
  await expect(panel.getByRole('button', { name: '「未作成の論点」を作成' })).toBeVisible();
  expect(await fileBytes(page, '/docs/未作成の論点.txt')).toBeNull();
  expect(await fileBytes(page, path)).toEqual(utf8('下書き'));
});

test('creating a text destination is explicit and preserves the original topic membership', async ({ page }) => {
  const path = '/docs/日誌.txt';
  await launch(page, { files: { [path]: utf8('[[調査]]'), '/docs/記事.md': utf8('[[調査]]') }, session: { lastFolder: ROOT, lastPath: path } });
  await page.locator('[data-wiki-target="調査"]').click({ modifiers: ['ControlOrMeta'] });
  await page.getByRole('button', { name: '「調査」を作成' }).click();
  await expect(docTitle(page)).toHaveText('調査.txt');
  await page.getByRole('button', { name: '関連文書' }).click();
  const panel = page.getByRole('region', { name: '関連文書' });
  await expect(panel).toContainText('日誌.txt');
  await expect(panel).toContainText('記事.md');
});

test('an existing destination stays distinct from the documents using its link', async ({ page }) => {
  const path = '/docs/記事.md';
  await launch(page, { files: { [path]: utf8('[[設計]]'), '/docs/設計.md': utf8('[[他の話題]]'), '/docs/日記.text': utf8('[[設計]] [[設計]]'), '/docs/別件.md': utf8('[[記事]]') }, session: { lastFolder: ROOT, lastPath: path }, preferences: { autoHideChrome: false } });
  await page.locator('[data-wiki-target="設計"]').click({ modifiers: ['ControlOrMeta'] });
  const panel = page.getByRole('region', { name: '関連文書' });
  await expect(panel).toContainText('このリンクを含む文書（2件）');
  await expect(panel).toContainText('日記.text');
  await expect(panel).not.toContainText('別件.md');
  await panel.getByRole('button', { name: '設計.md' }).click();
  await expect(docTitle(page)).toHaveText('設計.md');
});

test('searches exact shared links including uncreated links, but not examples inside code', async ({ page }) => {
  await launch(page, { files, session: { lastFolder: ROOT, lastPath: null } });
  await expect(page.getByTestId('folder-name')).toHaveText('docs');
  await page.keyboard.press('ControlOrMeta+Shift+O');
  const search = page.getByRole('searchbox');
  await search.fill('[[未作成の論点]]');
  await expect(page.locator('.article-search-result')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /過去ログ.*内部リンク/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /コード例/ })).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toBeHidden();
});
