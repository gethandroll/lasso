import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { problemsIn, wordsIn } from './check-names.mjs';

test('each thing that names someone is refused, with its line', () => {
  for (const [line, what] of [
    ['see /Users/sam/x', "a home folder's path"],
    ['see /home/sam/x', "a home folder's path"],
    ['see /root/x', "a home folder's path"],
    ['"/root"', "a home folder's path"],
    ['coflounder/other-repo', 'an account of the publisher'],
    ['lasso@coflounder', 'an account of the publisher'],
    ['app.coflounder.example', 'an account of the publisher'],
    ['Made by Coflounder, LLC', 'an account of the publisher'],
    ['write to sam@firm.co.uk', 'an email address'],
    ['write to sam@mail.firm.io', 'an email address'],
    ['https://lab.firm.co.uk/x', 'a host'],
    ['http://lab.firm.dev', 'a host'],
    ['lab.some-one-1a2b.workers.dev', 'the address of an account'],
    ['0a1b2c3d4e5f60718293a4b5c6d7e8f9', 'an account id'],
    [`"ACCESS_AUD": "${'0123456789abcdef'.repeat(4)}"`, 'the audience of an Access app'],
    ['0a1b2c3d-0a1b-4c2d-8e3f-0a1b2c3d4e5f', 'the id of a resource'],
    ['http://93.184.216.34/x', 'a host'],
    [`"B${'x'.repeat(86)}"`, 'a push key'],
    ['op://private/Token/credential', 'a 1Password item'],
  ]) {
    const [found, ...more] = problemsIn('plugin/a.md', `fine\n${line}`);
    assert.ok(found?.startsWith(`plugin/a.md:2: ${what}`), `${line}: ${found}`);
    assert.ok(more.every((m) => m.startsWith('plugin/a.md:2: ')));
  }
});

test('a word of private/words is refused in any case, in a file’s name too, and is not printed', () => {
  const words = wordsIn('Sam Tester\n\n  widgetry \n');
  assert.deepEqual(problemsIn('docs/a.md', 'fine\nask SAM TESTER', words), ['docs/a.md:2: a word of private/words']);
  assert.deepEqual(problemsIn('docs/widgetry.md', 'fine', words), ['docs/widgetry.md:0: a word of private/words']);
  assert.deepEqual(problemsIn('scripts/check-names.mjs', 'widgetry, app.coflounder.example', words), ['scripts/check-names.mjs:1: a word of private/words']);
  assert.deepEqual(problemsIn('docs/a.md', 'ask Sam', words), []);
  // The published address is no name, and another one there is.
  assert.deepEqual(problemsIn('docs/a.md', 'see gethandroll/lasso', ['gethand']), []);
  assert.equal(problemsIn('docs/a.md', 'see gethandful/other', ['gethand']).length, 1);
  assert.deepEqual(wordsIn('\n'), []);
});

test('the lab’s container has a /root of its own, and the plugin’s reader does not', () => {
  assert.deepEqual(problemsIn('lab/Dockerfile', 'rm -rf /root/.npm'), []);
  assert.equal(problemsIn('plugin/a.md', 'rm -rf /root/.npm').length, 1);
});

test('what every reader needs, and what is no one’s, passes', () => {
  const text = [
    'gethandroll/lasso, gethandroll/lasso#53, https://github.com/gethandroll/lasso) and https://github.com/gethandroll/lasso.git',
    'plugin:lasso@lasso --verbose',
    'Copyright (c) 2026 Coflounder, LLC',
    'git@github.com:acme/app.git, t@example.com',
    'https://lasso.example, https://feat.acme.pages.dev, http://127.0.0.1:8788',
    `sha256sum ${'0123456789abcdef'.repeat(4)}, /home/you/x, http://192.168.1.1, row@lasso.invalid`,
    '{"1password": "op://vault/item/field"}, ~/.config/lasso, the_root/x, a/root/x',
  ].join('\n');
  assert.deepEqual(problemsIn('plugin/a.md', text), []);
});

test('the description is short enough for claude.ai, which refuses to upload one over 500 characters', () => {
  const { description } = JSON.parse(readFileSync(new URL('../plugin/.claude-plugin/plugin.json', import.meta.url), 'utf8'));
  assert.ok(description.length <= 500, `${description.length} characters`);
});
