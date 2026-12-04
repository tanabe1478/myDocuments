// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { createTypingSoundE2EProbe } from './e2eProbe';

afterEach(() => {
  delete window.__mdeE2ETypingSound;
});

describe('the e2e probe (counting what the screen side did)', () => {
  it('publishes an empty probe at creation, so "zero" can be told from "no probe"', () => {
    createTypingSoundE2EProbe();
    expect(window.__mdeE2ETypingSound).toEqual({ fetches: 0, fetchedTimbres: [], unavailable: 0 });
  });

  it('counts the fetches (with their timbres) and the times nothing was done for lack of the native sound', () => {
    const observe = createTypingSoundE2EProbe();
    observe({ type: 'fetch', timbre: 'keyboard', urls: 10 });
    observe({ type: 'fetch', timbre: 'typewriter', urls: 8 });
    observe({ type: 'unavailable' });
    expect(window.__mdeE2ETypingSound).toEqual({ fetches: 2, fetchedTimbres: ['keyboard', 'typewriter'], unavailable: 1 });
  });
});
