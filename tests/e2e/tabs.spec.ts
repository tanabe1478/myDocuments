import { expect } from '@playwright/test';
import { editorText, launch, test, utf8 } from './helpers';

const A = '/work/notes/a.md';
const B = '/work/notes/b.md';

async function openFromTree(page: Parameters<typeof launch>[0], name: string) {
  await page.locator(`[data-testid=file-tree] [role=treeitem][aria-label='${name}'] > .tree-row`).click();
}

test('エクスプローラーで開いた文書をタブで切り替え、未保存の本文を保つ', async ({ page }) => {
  await launch(page, {
    files: { [A]: utf8('# A\n\n本文A'), [B]: utf8('# B\n\n本文B') },
    folderPath: '/work/notes',
    preferences: { sidebarOpen: true, autoHideChrome: false },
  });
  await page.getByTestId('open-folder').click();
  await openFromTree(page, 'a.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('追記');

  await openFromTree(page, 'b.md');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(page.getByTestId('doc-title')).toHaveText('b.md');
  await expect(page.getByRole('tab', { name: /a\.md、未保存の変更あり/ })).toBeVisible();

  await page.getByRole('tab', { name: /a\.md/ }).click();
  expect(await editorText(page)).toBe('# A\n\n本文A追記');

  await page.getByRole('tab', { name: /^a\.md/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('doc-title')).toHaveText('b.md');
  await expect(page.getByRole('tab', { name: /^b\.md/ })).toBeFocused();

  await page.getByRole('button', { name: 'b.md を閉じる' }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.getByTestId('doc-title')).toHaveText('a.md');
  expect(await editorText(page)).toBe('# A\n\n本文A追記');
});
