import { describe, expect, it } from 'vitest';
import css from '../src/inbox/inbox.css?raw';

/** happy-dom lays nothing out, so this holds the rule itself: Chromium at 390 px with doubled text showed it was needed. */
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, names]) =>
      names!
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split(',')
        .some((name) => name.trim() === selector),
    )
    .map(([, , body]) => body)
    .join('\n');

describe('a long unbroken title', () => {
  it.each(['.sitting h3', '.plan-group h3', '.lab', '.back-bar'])('breaks inside %s instead of widening the page', (selector) => {
    expect(rule(selector)).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(selector)).toMatch(/flex-wrap:\s*wrap/);
  });
});
