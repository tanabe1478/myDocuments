// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RepositorySync } from './RepositorySync';

const root = 'C:/repos/test';
const remote = 'https://github.com/user/docs.git#main';
const key = `mydocuments.repositorySync.v1:${root}`;

let container: HTMLElement;
let view: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  view = createRoot(container);
});
afterEach(() => { act(() => view.unmount()); container.remove(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const render = (node: React.ReactNode) => act(() => view.render(node));
const button = (label: string) => {
  const element = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
};

it('does not sync until the target is approved, and remembers the approved target', async () => {
  vi.useFakeTimers();
  const run = vi.fn(async (expected?: string) => expected ? 'すでに同期されています。' : remote);
  render(<RepositorySync root={root} run={run} unsaved={false} />);
  expect(run).not.toHaveBeenCalled();
  await act(async () => { button('同期先を確認').click(); });
  expect(run.mock.calls).toEqual([[undefined]]);
  act(() => button('自動同期をオン').click());
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(run.mock.calls).toEqual([[undefined], [remote]]);
  expect(localStorage.getItem(key)).toBe(remote);
  expect(button('今すぐ同期')).toBeTruthy();
});

it('resumes after saving, pauses on failure, and does not retry until requested', async () => {
  vi.useFakeTimers();
  localStorage.setItem(key, remote);
  const run = vi.fn(async () => { throw new Error('両側に変更があります。'); });
  render(<RepositorySync root={root} run={run} unsaved />);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(run).not.toHaveBeenCalled();
  render(<RepositorySync root={root} run={run} unsaved={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(run).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role=status]')?.textContent).toContain('同期停止');
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
  expect(run).toHaveBeenCalledTimes(1);
  await act(async () => { button('今すぐ同期').click(); });
  expect(run).toHaveBeenCalledTimes(2);
});
