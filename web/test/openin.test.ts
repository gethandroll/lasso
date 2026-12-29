import { describe, expect, it } from 'vitest';
import { openLinks } from '../src/openin';

const prompt = 'Carry on the iOS app';

describe('openLinks', () => {
  it('gives each of the five entries, in order, with its exact string', () => {
    expect(openLinks({ prompt, repo: 'acme/kite', session: { id: '01abc', host: 'cloud' }, folder: '/srv/kite' })).toEqual([
      { label: 'Open session', href: 'https://claude.ai/code/session_01abc' },
      { label: 'New cloud session', href: 'https://claude.ai/code?prompt=Carry%20on%20the%20iOS%20app&repositories=acme%2Fkite' },
      { label: 'New desktop session', href: 'claude://code/new?q=Carry%20on%20the%20iOS%20app&folder=%2Fsrv%2Fkite' },
      { label: 'Copy prompt', copy: prompt },
    ]);
    expect(openLinks({ prompt, session: { id: '5c1d2e', host: 'local' } })).toEqual([
      { label: 'Copy resume command', copy: 'claude --resume 5c1d2e' },
      { label: 'Copy prompt', copy: prompt },
    ]);
  });

  it('encodes a prompt with spaces, &, # and a newline in both URLs', () => {
    const awkward = 'a b&c#d\ne';
    const links = openLinks({ prompt: awkward, repo: 'o/n', folder: '/a b' });
    expect(links[0].href).toBe('https://claude.ai/code?prompt=a%20b%26c%23d%0Ae&repositories=o%2Fn');
    expect(links[1].href).toBe('claude://code/new?q=a%20b%26c%23d%0Ae&folder=%2Fa%20b');
    expect(links[2]).toEqual({ label: 'Copy prompt', copy: awkward });
  });

  it('gives a local session a copy entry and no link holding its id', () => {
    const links = openLinks({ prompt, repo: 'o/n', session: { id: 'abc123', host: 'local' } });
    expect(links[0]).toEqual({ label: 'Copy resume command', copy: 'claude --resume abc123' });
    expect(links.filter((link) => link.href?.includes('abc123'))).toEqual([]);
  });

  it('gives a target with only a prompt only Copy prompt', () => {
    expect(openLinks({ prompt })).toEqual([{ label: 'Copy prompt', copy: prompt }]);
  });

  it('leaves the repository out for a project that has none', () => {
    expect(openLinks({ prompt, repo: 'Marketing' })[0]).toEqual({
      label: 'New cloud session',
      href: 'https://claude.ai/code?prompt=Carry%20on%20the%20iOS%20app',
    });
  });

  it('does not prefix a session id twice', () => {
    expect(openLinks({ prompt, session: { id: 'session_01abc', host: 'cloud' } })[0].href).toBe('https://claude.ai/code/session_01abc');
  });
});
