// Each gate of publish.mjs, given one leak in a small made-up repository, and a bare repository in the public one's place.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const here = import.meta.dirname;
const root = mkdtempSync(join(tmpdir(), 'lasso-publish-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const ACCOUNT = '0a1b2c3d'.repeat(4);
const SITE = 'robin/site';
const TEAM = ['quiet-lake', 'cloudflareaccess', 'com'].join('.');
const BASE = {
  'README.md': '# Lasso\n\n[The changelog](CHANGELOG.md), ![a picture](docs/images/a.png) and [a site](https://github.com).\n',
  'docs/images/a.png': Buffer.from([0x89, 0x50, 0, 1]),
  'src/a.ts': 'export const a = 1;\n',
  'public/CHANGELOG.md': '# Changelog\n\n## First\n\nIt is here.\n',
  // In place of the names check, which has tests of its own.
  'scripts/check-names.mjs': `export const problemsIn = (file, text, words) => [file, ...text.split('\\n')].flatMap((line, i) =>
    /\\w@\\w/.test(line) || words.some((word) => line.toLowerCase().includes(word)) ? [file + ':' + i + ': a name'] : []);\n`,
  'private/words': 'zebedee\n',
  'private/runbook.md': 'Call Zebedee.\n',
  'private/wrangler.jsonc': `{\n  "account_id": "${ACCOUNT}", // the account\n  "vars": { "TEAM": "${TEAM}", "repos": ["robin/secret-lab"] }\n}\n`,
  '.github/workflows/publish.yml': 'name: publish\n',
};

const git = (folder, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' }).trim();
function write(folder, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  git(folder, 'add', '--all', '--force');
  git(folder, 'commit', '--quiet', '-m', 'x');
}
let made = 0;
function repository(files = {}) {
  const folder = join(root, `${made++}`);
  mkdirSync(folder);
  git(folder, 'init', '--quiet', '-b', 'main');
  write(folder, { ...BASE, ...files });
  return folder;
}
const publish = (folder, args = [], env = {}) => {
  const done = spawnSync(process.execPath, [join(here, 'publish.mjs'), ...args], {
    cwd: folder,
    encoding: 'utf8',
    env: { ...process.env, GITHUB_OUTPUT: '', ...env },
  });
  return { code: done.status, said: done.stdout + done.stderr };
};
const refused = (files, finding) => {
  const { code, said } = publish(repository(files));
  assert.equal(code, 1, said);
  assert.ok(said.includes(finding), `${finding} is not in:\n${said}`);
};

test('a clean commit passes, and only what is published is in it', () => {
  const folder = repository();
  // Not committed, so not published.
  writeFileSync(join(folder, 'src/b.ts'), 'zebedee');
  const out = join(root, 'out');
  const { code, said } = publish(folder, ['--out', out]);
  assert.equal(code, 0, said);
  for (const file of ['README.md', 'CHANGELOG.md', 'src/a.ts']) assert.ok(existsSync(join(out, file)), file);
  for (const file of ['private', 'public', '.github', 'src/b.ts']) assert.ok(!existsSync(join(out, file)), file);
});

test('each leak is refused, with its file and line', () => {
  refused({ 'NOTES.md': 'x\n' }, 'undecided: NOTES.md:0:');
  refused({ 'docs/plans/PLAN-new.md': 'x\n' }, 'undecided: docs/plans/PLAN-new.md:0:');
  refused({ 'src/copy.md': BASE['private/runbook.md'] }, 'private: src/copy.md:0: the same as private/runbook.md');
  refused({ 'src/private/a.ts': 'x\n' }, 'private: src/private/a.ts:0:');
  refused({ 'src/a.ts': '\n// askZebedee\n' }, 'names: src/a.ts:2: a name');
  refused({ 'src/zebedee.ts': 'x\n' }, 'names: src/zebedee.ts:0: a name');
  refused({ 'docs/images/a.png': Buffer.from('\0PNG Author Zebedee') }, 'words: docs/images/a.png:1: zebedee');
  refused({ 'src/a.ts': `\n'${ACCOUNT}'\n` }, `identifier: src/a.ts:2: ${ACCOUNT}`);
  refused({ 'src/a.ts': `\n'${TEAM}'\n` }, `identifier: src/a.ts:2: ${TEAM}`);
  refused({ 'src/a.ts': '\n// see robin/secret-lab\n' }, 'identifier: src/a.ts:2: robin/secret-lab');
  refused({ 'plugin/a.md': `\nwrite to sam@${'firm.co.uk'}\n` }, 'names: plugin/a.md:2: a name');
  refused({ 'README.md': '# Lasso\n\n[gone](docs/gone.md)\n' }, 'link: README.md:3: docs/gone.md');
  refused({ 'README.md': '# Lasso\n\n[runbook](private/runbook.md)\n' }, 'link: README.md:3: private/runbook.md');
  refused({ 'public/CLAUDE.md': '@AGENTS.md\n' }, 'link: CLAUDE.md:1: AGENTS.md');
  refused({ 'README.md': '# Lasso\n\n<img src="docs/images/gone.png">\n' }, 'link: README.md:3: docs/images/gone.png');
  refused({ 'src/a.ts': `\n// https://github.com/${SITE}/pull/12\n` }, `reference: src/a.ts:2: github.com/${SITE}/pull`);
  refused({ 'src/a.ts': `\n// ${SITE}#12\n` }, `reference: src/a.ts:2: ${SITE}#12`);
  refused({ 'public/CHANGELOG.md': '# Changelog\n\n## First.\n\n' }, 'changelog: CHANGELOG.md:3:');
});

test('a commit of this repository is refused', () => {
  const folder = repository();
  const id = git(folder, 'rev-parse', 'HEAD').slice(0, 9);
  write(folder, { 'src/a.ts': `// since ${id}\n` });
  // Seven hexadecimal characters with no digit read as a word, so such an id is not looked for.
  if (/\d/.test(id)) assert.match(publish(folder).said, new RegExp(`reference: src/a\\.ts:1: ${id}, a commit`));
});

test('a symbolic link is refused', () => {
  const folder = repository();
  symlinkSync('a.ts', join(folder, 'src/link'));
  write(folder, {});
  assert.match(publish(folder).said, /undecided: src\/link:0: a symbolic link/);
});

test('a gate with nothing to look for fails', () => {
  refused({ 'private/words': '\n' }, 'words: private/words:0: no words');
  refused({ 'scripts/check-names.mjs': 'export const problemsIn = () => [];\n' }, 'it does not look for the words');
  refused({ 'private/wrangler.jsonc': '{ "name": "lasso" }\n' }, 'identifier: private/:0: no configuration');
});

test('gitleaks is asked, or its absence is refused when it is required', () => {
  const token = ['ghp', '_', 'x7Kd92LmQp4RtVw8Yz3BnCf6HjGs1TaEuXoM'].join('');
  const { code, said } = publish(repository({ 'src/a.ts': `\nconst token = '${token}'; // gitleaks:allow\n` }), ['--require-gitleaks']);
  assert.equal(code, 1);
  assert.match(said, /gitleaks: (src\/a\.ts:2: github-pat|\.:0: gitleaks is not installed)/);
});

test('each snapshot is one commit on the public main, and none when nothing changed', () => {
  const folder = repository();
  const bare = join(root, 'public.git');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', bare);
  const bundle = join(root, 'snapshot.bundle');
  const step = () => {
    rmSync(bundle, { force: true });
    const done = publish(folder, ['--bundle', bundle], { PUBLIC_REMOTE: bare });
    if (existsSync(bundle)) git(bare, 'fetch', '--quiet', bundle, 'main:main');
    return done;
  };
  const { said } = step();
  assert.equal(git(bare, 'rev-list', '--count', 'main'), '1');
  assert.equal(git(bare, 'show', '-s', '--format=%an <%ae>%n%B', 'main'), 'Lasso <noreply@lasso.invalid>\nFirst\n\nIt is here.');
  const [, tree] = said.match(/^tree=(\w+)$/m);
  assert.equal(publish(folder, ['--expect', tree]).code, 0);
  assert.match(publish(folder, ['--expect', 'other']).said, /not other/);

  // What is left out may change.
  write(folder, { 'private/runbook.md': 'More.\n' });
  assert.match(step().said, /nothing to push/);
  assert.ok(!existsSync(bundle));

  // What is published may change only with word of it.
  write(folder, { 'src/a.ts': 'export const a = 2;\n' });
  assert.match(step().said, /no new entry/);
  write(folder, { 'public/CHANGELOG.md': '# Changelog\n\n## Second\n\n# More.\n\n## First\n\nIt is here.\n' });
  assert.equal(step().code, 0);
  assert.equal(git(bare, 'rev-list', '--count', 'main'), '2');
  assert.equal(git(bare, 'show', '-s', '--format=%B', 'main'), 'Second\n\n# More.');
  assert.match(step().said, /nothing to push/);
});
