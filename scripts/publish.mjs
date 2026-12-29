// Builds the public repository's next snapshot from one commit of this one: its files, without its history or anything
// under private/. Publishing cannot be taken back, so whatever is in doubt stops it.
//
//   node scripts/publish.mjs [--ref <commit>] [--out <new folder>] [--checks] [--require-gitleaks] [--expect <tree>]
//   node scripts/publish.mjs [--ref <commit>] --bundle <file>
//
// The first runs the gates, and names each finding with its file and line. --out keeps the snapshot, to look at. --checks
// also installs a copy of it alone and runs its own checks there. --expect fails unless the snapshot is that git tree.
// The second makes the snapshot one commit on top of the public repository's main, in a git bundle, and pushes nothing. It
// runs no gate and no package: .github/workflows/publish.yml does, on another machine, before a third one pushes.
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const PUBLIC = 'gethandroll/lasso';

// Every file of the commit is in one of these two lists: a folder ends in "/". One that is in neither stops the snapshot,
// so a new file is neither published unseen nor left out unnoticed. The folders are those of code. Prose, workflows and
// what lies at the root are named one by one, since that is where something private would be written.
const PUBLISHED = [
  '.claude-plugin/',
  'lab/',
  'plugin/',
  'scripts/',
  'src/',
  'test/',
  'web/',
  'docs/images/',
  'docs/runbook.md',
  'docs/inbox.md',
  'docs/design/DESIGN.md',
  'docs/design/mockups.html',
  'docs/plans/README.md',
  '.gitignore',
  '.oxfmtrc.jsonc',
  '.oxlintrc.jsonc',
  'AGENTS.md',
  'LICENSE',
  'README.md',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'vite.config.ts',
  'vitest.config.ts',
  'wrangler.jsonc',
  '.github/workflows/rootfs.yml', // the lab's image is released there
];
// The other workflows are for changes, which are made here. CLAUDE.md brings in the owner's rules: public/ has another.
const LEFT_OUT = ['CLAUDE.md', 'private/', '.claude/', '.github/workflows/checks.yml', '.github/workflows/lab.yml', '.github/workflows/publish.yml'];
// Written for the public repository alone, and put at its root.
const FOR_PUBLIC = 'public/';
// The owner's own words, one a line: names, projects, addresses.
const WORDS = 'private/words';

const inList = (list, file) => list.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));
const git = (args, options) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30, ...options }).trim();
const filesIn = (folder) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();

/** The entries of a changelog, newest first. */
const entriesOf = (text) =>
  text
    .split(/^## /m)
    .slice(1)
    .map((entry) => ({ title: entry.split('\n')[0].trim(), body: entry.split('\n').slice(1).join('\n').trim() }));

/** What is wrong with the changelog, whose new entries are the message of each public commit. */
function changelogProblems(text) {
  const problems = text.startsWith('# Changelog\n\n## ') ? [] : ['1: it starts with "# Changelog", a blank line and an entry, "## <title>"'];
  const lines = text.split('\n');
  const titles = lines.flatMap((line, i) => (line.startsWith('## ') ? [[line.slice(3).trim(), i + 1]] : []));
  entriesOf(text).forEach(({ title, body }, i) => {
    const line = titles[i][1];
    if (!title || title.length > 72 || /[.:;,]$/.test(title)) problems.push(`${line}: a title has 1 to 72 characters and no full stop`);
    if (titles.findIndex(([other]) => other === title) !== i) problems.push(`${line}: another entry has this title`);
    if (!body) problems.push(`${line}: the entry says nothing`);
  });
  return problems;
}

/** The files of the commit in `source` put into `out`, as the public repository has them. Returns what stops that. */
function build(source, out, commit) {
  const findings = [];
  // Read from git: some tars unpack a link that leads outside as a plain file.
  const links = git(['ls-tree', '-r', '-z', commit])
    .split('\0')
    .filter((entry) => entry.startsWith('120000'))
    .map((entry) => entry.split('\t')[1]);
  for (const file of filesIn(source)) {
    if (inList(LEFT_OUT, file)) continue;
    const target = file.startsWith(FOR_PUBLIC) ? file.slice(FOR_PUBLIC.length) : inList(PUBLISHED, file) ? file : null;
    if (target === null) findings.push(`undecided: ${file}:0: in neither PUBLISHED nor LEFT_OUT of scripts/publish.mjs`);
    else if (links.includes(file)) findings.push(`undecided: ${file}:0: a symbolic link is not published`);
    else if (existsSync(join(out, target))) findings.push(`undecided: ${file}:0: ${target} is there already`);
    else {
      mkdirSync(dirname(join(out, target)), { recursive: true });
      cpSync(join(source, file), join(out, target));
      chmodSync(join(out, target), lstatSync(join(source, file)).mode & 0o111 ? 0o755 : 0o644);
    }
  }
  return findings;
}

// A form that is somebody's own wherever it stands: a long hexadecimal id, a UUID, a long mixed token, a 1Password item.
const IDS =
  /\b[0-9a-f]{16,}\b|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|(?<![\w/+-])(?=[\w-]*\d)(?=[\w-]*[a-z])(?=[\w-]*[A-Z])[\w-]{24,}(?![\w/+-])|op:\/\/[^\s"',]+/g;
// In configuration, also an address, an email and a repository.
const ADDRESSES = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?<![\w./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?![\w/-]*\.\w)\b/gi;
const REPOSITORIES = /"([\w-]+\/[\w.-]+)"/g;
const NOT_AN_ADDRESS =
  /\.(ts|tsx|js|mjs|json|jsonc|toml|ya?ml|md|sql|css|html|sh|py|txt|env|png|class|main)$|(^|\.)(github|cloudflare|anthropic|claude|npmjs|example)\.(com|org|ai)$/i;

/** Every identifier the files of private/ hold. */
function identifiersIn(folder) {
  const found = new Set();
  for (const file of existsSync(folder) ? filesIn(folder) : []) {
    const text = readFileSync(join(folder, file), 'utf8');
    for (const [id] of text.matchAll(IDS)) found.add(id);
    if (/\.(md|txt)$/.test(file)) continue;
    const settings = text.replace(/^\s*(\/\/|#).*$/gm, '');
    for (const [address] of settings.matchAll(ADDRESSES)) if (!NOT_AN_ADDRESS.test(address)) found.add(address);
    for (const [, repository] of settings.matchAll(REPOSITORIES))
      if (repository !== PUBLIC && !/^(\.|src|web|lab|application|text)/.test(repository)) found.add(repository);
  }
  return [...found];
}

// A link into the issues, pull requests or commits of any repository but the public one is taken for a private one's.
const REFERENCES = [
  /github\.com\/([\w-]+\/[\w.-]+)\/(?:issues|pull|pulls|commit|commits|compare|actions|releases\/tag|discussions)\b/g,
  /(?<![\w./-]|uses: )([\w-]+\/[\w.-]+)(?:#\d+|@[0-9a-f]{7,40})\b/g,
];
// And of the made-up ones in examples and tests.
const isOpen = (repository) => repository === PUBLIC || /^(acme|example|owner|other|a|o)\//i.test(repository);

/** Everything in the snapshot `out` that must not be published, `<gate>: <file>:<line>: <what>`. */
async function findingsIn(out, source, commit, requireGitleaks) {
  const files = filesIn(out);
  const findings = [];
  const { problemsIn } = await import(pathToFileURL(join(source, 'scripts/check-names.mjs')).href);
  const secret = join(source, 'private');
  const words = existsSync(join(source, WORDS))
    ? readFileSync(join(source, WORDS), 'utf8')
        .toLowerCase()
        .split('\n')
        .map((word) => word.trim())
        .filter(Boolean)
    : [];
  const identifiers = identifiersIn(secret);
  // With nothing to look for, a gate would pass anything.
  if (!words.length) findings.push(`words: ${WORDS}:0: no words to look for`);
  else if (!problemsIn('a', words[0], words).length) findings.push('words: scripts/check-names.mjs:0: it does not look for the words it is given');
  if (!identifiers.length) findings.push('identifier: private/:0: no configuration file there holds an identifier to look for');
  if (git(['rev-parse', '--is-shallow-repository']) === 'true') findings.push('reference: .git:0: a shallow clone does not know every commit: fetch them all');
  const commits = git(['rev-list', '--all', commit]).split('\n').sort();
  const privateFiles = existsSync(secret) ? filesIn(secret).map((file) => [file, readFileSync(join(secret, file))]) : [];

  for (const file of files) {
    const bytes = readFileSync(join(out, file));
    if (/(^|\/)private\//.test(file)) findings.push(`private: ${file}:0: a folder of this name is never published`);
    for (const [name, copy] of privateFiles) if (copy.length && copy.equals(bytes)) findings.push(`private: ${file}:0: the same as private/${name}`);

    // A picture is read for the words and identifiers too: its metadata can hold them.
    const binary = bytes.includes(0);
    const lock = basename(file) === 'pnpm-lock.yaml'; // other people's packages
    const text = `${file}\n${bytes.toString(binary ? 'latin1' : 'utf8')}`;
    text.split('\n').forEach((whole, line) => {
      const at = `${file}:${line}`;
      const rest = whole.replaceAll(PUBLIC, '').replace(/\bsha\d+-[\w+/]+=*/g, '');
      if (binary || lock) for (const word of words) if (word.length > 4 && rest.toLowerCase().includes(word)) findings.push(`words: ${at}: ${word}`);
      for (const id of identifiers) if (rest.toLowerCase().includes(id.toLowerCase())) findings.push(`identifier: ${at}: ${id}`);
      if (binary) return;
      for (const form of REFERENCES) for (const [link, repository] of whole.matchAll(form)) if (!isOpen(repository)) findings.push(`reference: ${at}: ${link}`);
      for (const [short] of rest.matchAll(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g))
        if (commits.some((id) => id.startsWith(short))) findings.push(`reference: ${at}: ${short}, a commit of this repository`);
    });
    if (binary) continue;
    if (!lock) findings.push(...problemsIn(file, text.slice(file.length + 1), words).map((problem) => `names: ${problem}`));
    if (file.endsWith('.md')) findings.push(...deadLinks(out, file, text).map((problem) => `link: ${problem}`));
  }
  const changelog = join(out, 'CHANGELOG.md');
  const problems = existsSync(changelog) ? changelogProblems(readFileSync(changelog, 'utf8')) : ['0: there is none'];
  findings.push(...problems.map((problem) => `changelog: CHANGELOG.md:${problem}`), ...gitleaks(out, requireGitleaks));
  return findings;
}

/** The relative links and pictures of a document that lead to no file of the snapshot. `text` has the file's path as line 0. */
function deadLinks(out, file, text) {
  const dead = [];
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return;
    const shown = line.replace(/`[^`]*`/g, '');
    const targets = [/\]\(\s*<?([^)\s>]+)/g, /^\s*\[[^\]]+\]:\s*<?([^\s>]+)/g, /\b(?:src|href|srcset)="([^"\s]+)/g, /^@(\S+\.md)$/g].flatMap((form) => [
      ...shown.matchAll(form),
    ]);
    for (const [, target] of targets) {
      const path = decodeURIComponent(target.split(/[#?]/)[0]);
      if (!path || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) continue;
      const to = normalize(join(dirname(file), path));
      if (to.startsWith('..') || !existsSync(join(out, to))) dead.push(`${file}:${i}: ${target}`);
    }
  });
  return dead;
}

// Made-up plan keys in tests, whose field is called "key".
const NOT_SECRETS = ['acme/lab/coordinator', 'lasso/mvp/coordinator', 'lasso/mvp/other'];

/** What gitleaks finds by its default rules alone: no setting, allowed line or ignore file of this repository counts. */
function gitleaks(out, required) {
  const work = mkdtempSync(join(tmpdir(), 'lasso-gitleaks-'));
  writeFileSync(join(work, 'rules.toml'), '[extend]\nuseDefault = true\n');
  const report = join(work, 'report.json');
  const options = ['--no-banner', '--exit-code', '0', '--ignore-gitleaks-allow', '--config', 'rules.toml', '--report-path', report];
  try {
    execFileSync('gitleaks', ['dir', out, ...options], { cwd: work, stdio: 'pipe' });
    return JSON.parse(readFileSync(report, 'utf8'))
      .filter((leak) => !NOT_SECRETS.includes(leak.Secret))
      .map((leak) => `gitleaks: ${leak.File.slice(out.length + 1)}:${leak.StartLine}: ${leak.RuleID}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (required) return ['gitleaks: .:0: gitleaks is not installed, and it is required'];
    console.warn('gitleaks is not installed, so it did not run.');
    return [];
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const AUTHOR = {
  GIT_AUTHOR_NAME: 'Lasso',
  GIT_AUTHOR_EMAIL: 'noreply@lasso.invalid',
  GIT_COMMITTER_NAME: 'Lasso',
  GIT_COMMITTER_EMAIL: 'noreply@lasso.invalid',
};

/** Commits all files of `repository`, dated as `commit` is, in UTC. */
function commitAll(repository, commit, message) {
  const date = `${git(['show', '-s', '--format=%ct', commit])} +0000`;
  git(['add', '--all', '--force'], { cwd: repository }); // whatever .gitignore says
  const options = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '--cleanup=verbatim', '-F', '-'];
  git(options, { cwd: repository, input: message, env: { ...process.env, ...AUTHOR, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
}

/** A new repository of the snapshot's files, with one commit. Returns its tree, which names the files' content, names and modes. */
function asRepository(out, folder, commit) {
  cpSync(out, folder, { recursive: true });
  git(['init', '--quiet', '-b', 'main', folder]);
  commitAll(folder, commit, 'Snapshot\n');
  return git(['rev-parse', 'HEAD^{tree}'], { cwd: folder });
}

/** The snapshot as one commit on the public main, in a git bundle. None when the public repository has these files already. */
function bundle(out, work, commit, file) {
  const tell = (line) => {
    console.log(line);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  };
  const repository = join(work, 'public');
  const inPublic = (args) => git(args, { cwd: repository });
  // PUBLIC_REMOTE is for trying this against a repository on this machine.
  const remote = process.env.PUBLIC_REMOTE ?? `https://github.com/${PUBLIC}.git`;
  // No housekeeping: git would do it in the background, in a folder that is about to go.
  git(['clone', '--quiet', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', remote, repository], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  inPublic(['symbolic-ref', 'HEAD', 'refs/heads/main']); // an empty repository has none yet
  const changelog = join(repository, 'CHANGELOG.md');
  const known = existsSync(changelog) ? entriesOf(readFileSync(changelog, 'utf8')).map(({ title }) => title) : [];
  for (const entry of readdirSync(repository)) if (entry !== '.git') rmSync(join(repository, entry), { recursive: true });
  cpSync(out, repository, { recursive: true });
  inPublic(['add', '--all', '--force']);
  if (!inPublic(['status', '--porcelain'])) return console.log('The public repository has these files already: nothing to push.');
  const added = entriesOf(readFileSync(changelog, 'utf8')).filter(({ title }) => !known.includes(title));
  if (!added.length) throw new Error('files changed and public/CHANGELOG.md has no new entry: say at its top what a reader gets');
  commitAll(repository, commit, `${added.map(({ title, body }) => `${title}\n\n${body}`).join('\n\n')}\n`);
  inPublic(['bundle', 'create', '--quiet', file, 'main']);
  tell(`tree=${inPublic(['rev-parse', 'HEAD^{tree}'])}`);
  tell(`sha256=${execFileSync('sha256sum', [file], { encoding: 'utf8' }).slice(0, 64)}`);
  console.log(inPublic(['show', '--stat=100', '--format=%B', 'HEAD']));
}

/** The snapshot's own checks, in a copy with nothing else beside it. They run at once, and each prints when it ends. */
async function runChecks(alone) {
  const checks = {
    app: 'pnpm install --frozen-lockfile && pnpm check',
    plugin: 'uv run --with pyyaml python -m unittest discover -s plugin/tests',
    lab: 'cd lab && pnpm install --ignore-workspace --frozen-lockfile && pnpm run types && pnpm run typecheck',
    'plugin validate': 'claude plugin validate . && claude plugin validate plugin',
  };
  const run = promisify(execFile);
  const ended = await Promise.all(
    Object.entries(checks).map(async ([name, command]) => {
      const options = { cwd: alone, maxBuffer: 1 << 28, env: { ...process.env, CI: '1' } };
      const { code, stdout, stderr } = await run('bash', ['-c', `( ${command} ) 2>&1`], options).then(
        (done) => ({ code: 0, ...done }),
        (error) => error,
      );
      console.log(`\n$ ${command}\n${stdout}${stderr}${name}: ${code === 0 ? 'passed' : 'FAILED'}`);
      return code === 0 ? [] : [name];
    }),
  );
  const failed = ended.flat();
  if (failed.length) throw new Error(`the snapshot fails its own checks: ${failed.join(', ')}`);
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      ref: { type: 'string', default: 'HEAD' },
      out: { type: 'string' },
      expect: { type: 'string' },
      bundle: { type: 'string' },
      checks: { type: 'boolean' },
      'require-gitleaks': { type: 'boolean' },
    },
  });
  if (options.out && existsSync(options.out)) throw new Error(`${options.out} is there already: name a new folder`);
  const commit = git(['rev-parse', '--verify', `${options.ref}^{commit}`]);
  const work = mkdtempSync(join(tmpdir(), 'lasso-publish-'));
  try {
    const [source, out] = [join(work, 'source'), join(work, 'snapshot')];
    mkdirSync(source);
    mkdirSync(out);
    // From the commit, never from the working tree, so that the same commit always gives the same snapshot.
    execFileSync('tar', ['-x', '-C', source], { input: execFileSync('git', ['archive', '--format=tar', commit], { maxBuffer: 1 << 30 }) });
    const findings = build(source, out, commit);
    if (options.out) cpSync(out, resolve(options.out), { recursive: true });
    if (!options.bundle) findings.push(...(await findingsIn(out, source, commit, options['require-gitleaks'])));
    if (findings.length) throw new Error(`nothing may be published from ${commit.slice(0, 7)}:\n${findings.join('\n')}\n${findings.length} findings`);
    if (options.bundle) return bundle(out, work, commit, resolve(options.bundle));
    const tree = asRepository(out, join(work, 'alone'), commit);
    if (options.expect !== undefined && options.expect !== tree) throw new Error(`the snapshot is the tree ${tree}, not ${options.expect}`);
    console.log(`The gates passed: ${filesIn(out).length} files, the tree ${tree}.`);
    if (options.checks) await runChecks(join(work, 'alone'));
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((error) => {
  console.error(`publish: ${error.message}`);
  process.exit(1);
});
