import { docTitle, launch, test, utf8 } from './helpers';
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
