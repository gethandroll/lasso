# lab — a sandbox for one swarm row

A lab runs one row of a swarm (see the skills in
[`plugin/`](../plugin/README.md)):
it clones the repository, lets an agent build in it, pushes the row's branch and
returns the row's report. It is adapted from Cloudflare's
[Pi harness example](https://github.com/cloudflare/agents/tree/main/examples/next/harnesses/pi),
whose MIT notice is in [`licenses/cloudflare-agents.txt`](licenses/cloudflare-agents.txt).

## How it is put together

The lab is a core and adapters. The core holds what every row needs, wherever it
runs; an adapter supplies only where the row's commands run and how its model,
store, record and credentials are held.

```
core/                  What every row needs, whichever adapter runs it:
                       the row contract (row.ts), the HTTP routes (routes.ts),
                       the rules at a row's start (start.ts), Pi's loop, the
                       budget gate, the report tool, the push and how a row ends
                       (run.ts), the guard (guard.ts), the record's and sessions'
                       SQL (rows.ts, sessions.ts) over a small interface
                       (sql.ts), the AI Gateway model and its labels
                       (gateway.ts), what git may ask of GitHub (git.ts), what a
                       row may read of the web (web.ts), and the two interfaces an adapter implements: Sandbox (sandbox.ts)
                       and Host (host.ts)
adapters/cloudflare/   The Worker: the `Lab` Durable Object, PiHarness, D1, the
                       container and its outbound intercepts. wrangler.jsonc's
                       `main`
adapters/local/        The lab on a machine of your own: a Node process with the
                       same routes, its store in SQLite, the `host` sandbox, and
                       the `container` sandbox (container.ts): a container with
                       no network, and its proxy and git gateway on the host
                       (egress.ts). See "On a machine of your own"
adapters/local/mac/    What runs those containers on a Mac, Apple's `container`:
                       the `Engine` of container.ts
adapters/local/linux/  The same on Linux, gVisor's `runsc`: with no root, no KVM
                       and nothing installed
relay/                 What runs inside such a container: the HTTP proxy its
                       commands name, carried out over a socket the host publishes
```

A `Sandbox` boots from the lab's image, runs a command to its end, carries Pi's
`pi-env` daemon over a pipe, names its workspace and the origin to clone from,
pushes with the token held outside it, and stops. A `Host` gives the row a
key-value store, the model its calls go to, its record, a way to keep working
after the request that started the row has answered, the GET its `web` tool reads
pages with, and Pi.

An adapter takes each request in and hands it to the core's routes with what it
serves them with (`Served`: its token, SQL, month's cap, which rows it can serve
and each row's run). `POST /rows/<id>` goes through `startRow` before the row's
run is touched: a row the record knows is answered from it, and nothing is
written or begun; otherwise the rules are applied, the row is opened in the
record, and its run begun (`RowRun.start`). On Cloudflare the run is the row's
`Lab` object; if beginning it throws, the call that opened the record closes it
as failed. The tests run the core against stand-ins for both interfaces, and the
Worker's routes against D1 in memory and a stand-in object (`test/core.test.ts`).

On Cloudflare:

| Part | Where it runs | What it holds |
|---|---|---|
| Pi's agent loop (`PiHarness`, Pi Durable) | The `Lab` Durable Object, one per row | The gateway's key, the transcript, the row |
| The model call | Your Cloudflare AI Gateway, on its way to Anthropic | Anthropic's key, and a spending limit of its own |
| The row's tools: `read`, `write`, `edit` and `bash`, and `search` and `find` (ripgrep), as its `tools` name them | A Linux container attached to that object, through Pi's `pi-env` daemon | The clone. No credential |
| The `helper` tool's child conversation, on `anthropic/claude-haiku-5-5` | The same `Lab` object; its `read`, `search` and `find` in the same container | Nothing of its own: its spending is the row's |
| The `web` tool's requests, for a row whose `tools` name it | The `Lab` object, not the container | Nothing: no credential, no cookie |
| The row's `prepare` commands | The same container, after the clone and before the brief | The clone. No credential |
| `GitGateway` | The Worker | The GitHub token, added to git's requests after they leave the container |

The container has no internet, with the `web` tool or without it. It reaches `github.com` through `GitGateway`,
which passes only git's fetch requests for the row's repository, plus any hosts
the row names in `hosts` (a package registry, say), which pass through unchanged.
A row may not name `github.com` under `hosts`; it is refused 400 (`error_row`) at
its start, on either adapter. A push is allowed only while the Lab itself pushes the row's branch after the run,
never while the model is running, and that window lets through one push only: a
single update setting the row's branch to the commit the Lab read as `head`, read
from the request's body outside the container (`core/git.ts`), so neither a hook
the row left nor anything else in the container can push another commit or ref.

A row's instructions are its role's prompt, the row's limits, and the
repository's own `AGENTS.md` and `CLAUDE.md` (up to 40,000 characters), with the
brief and the limits winning any conflict. The image carries Node with pnpm,
Python with uv and PyYAML, a C toolchain, `ps`, `zip`, and Chromium with Playwright. In it every
`*.localhost` name resolves to loopback (`libnss-myhostname`), and what a row's
commands leave behind is reaped by PID 1: `tini` on Cloudflare, and in the local
lab the shell that keeps the relay running.

A row may also be given `env`, names and values for the environment of its
commands. `env` is for values that are safe to print, such as a local-only setup
secret a test suite insists on: the row's commands can read it, so it can appear
in the transcript. A real credential there is a design change. The names the
sandbox sets itself (`env` of its `Sandbox`; on Cloudflare `TOOL_ENV` in
`adapters/cloudflare/container.ts`), `PATH` and `HOME` cannot be set, a name must be
letters, digits and `_`, not starting with a digit, and a row that breaks this is
refused with 400 `error_env: …`.

Each `bash` result tells the model the command's exit code and how long it took
(`exit 0, 1.2 s`). Commands run with `pipefail`, so a pipeline fails when any
command in it does: `pnpm test | tail -5` reports the tests' failure.

When Pi settles, the Lab pushes the row's branch and destroys the container,
whether or not the caller is still polling. A row whose push failed loses its
container too on Cloudflare, where nobody could reach it; in the local lab the
container stays, with the row's commits ("Its two sandboxes"). The Lab pushes the commit it read as the
row's `head`, not whatever `HEAD` is by then, so the branch is what `head` says.
Nothing the container prints or exits with says the push worked: the lab then
confirms the branch with GitHub, asking its REST API outside the container with
the token the adapter holds, and the row has a `head` only when GitHub's branch
is that commit. A `head` that is not 40 hex characters is refused before any
push.

Every model call goes through the AI Gateway, so a row's model is always
`anthropic/<model>`. Each call carries the row's wave, id, role and repository
as the gateway's metadata, which is what its log and spending can be filtered
by, and skips the gateway's cache.

Before each tool call the core checks it against the row's `guard`, reading every
path against the sandbox's workspace (`/workspace` in a container): `write` and
`edit` only to files the row owns, `bash` only for commands the row allows (a pipe
may also end in `tail`, `head`, `grep` or `wc`, and output redirected into a file
counts as a write). A `write` or `edit` path is read as Pi's tools will read it:
a leading `@` is dropped, and `~`, `~/…` and `file://…` are refused, since only
the sandbox knows where they lead. A command may also `cd`
into a folder of the workspace, alone or before an allowed command; each `bash`
call starts at the workspace's root, and later redirects are read from the folder
reached. The
swarm runner builds the guard from the manifest row's `owns` and `allow`. The
guard is a check against a row straying; the container is the sandbox. Once the
row has spent its `budgetUsd`, every call but `report` is refused.

A row is offered only the tools its `tools` name, and `report`. They are
`read`, `write`, `edit`, `bash`, `search`, `find`, `helper` and `web`; a row that names
another is refused at its start. `search {pattern, path?, glob?, limit?}` returns
matching lines as `path:line:text`, at most `limit` (100 by default, never over
1000), each cut at 300 columns, and `find {glob, path?, limit?}` lists files by
glob (200 by default, never over 1000); both run `rg` in the sandbox as an
argument list, and say when they cut. `helper {task}` hands a question to a
cheaper, read-only helper inside the row: one child conversation on
`anthropic/claude-haiku-5-5` (`HELPER_MODEL` in `core/helper.ts`, mapped by the
adapter as the row's model is), with its own instructions, low effort, at most 20
turns, and `read`, `search` and `find` and nothing else. It answers with the
child's last text. The child's calls pass the row's guard and budget gate, and
its spending counts as the row's: `costUsd` includes it, and once the row is over
its cap the child's calls are refused too. An adapter that cannot serve the
helper's model refuses a row that names `helper` at its start.

`web {address}` returns the text of one public web page; see "Reading the web".

A row's `prepare` commands run with `sh -c` in its workspace, in order, after
the clone and before the brief is submitted, with the environment the model's
commands get (the row's `env` under the sandbox's), on every kind of sandbox,
`host` too. `POST /rows/<id>` answers once the sandbox is up and cloned; while
the commands run the row reads `running` with `last` `prepare: <command>`. One
that exits non-zero, cannot run, or has not ended after 30 minutes ends the row
`failed`, `error_prepare: …`, with no model call. A lab restarted while a row
prepares runs its commands again from the first, and a sandbox lost mid-row runs
them again after its clone.

## Reading the web

A row whose `tools` name `web` may read public web pages: `web {address}` takes a
full `https://` address and returns the page's text. No row has it otherwise, and a
`helper` never does. The lab makes the request, outside the sandbox, as the git
gateway does, so the sandbox's own network is as closed as without it. The rules are
in `core/web.ts`, once for both labs; each adapter supplies only the GET (`web.ts`).

**What is sent.** A GET with no body, no cookie and no credential, under the name
`web-reader/1.0`. The row chooses the address and nothing else. The site also sees
where the request comes from: your own machine's internet address in the local lab,
and on Cloudflare a `CF-Worker` header, which Cloudflare adds to every Worker's
requests and which names the lab's zone.

**What is refused**, each with a plain message and nothing sent: any scheme but
https, any port but 443, a user name or password in the address, and an address that
is or leads to a private, loopback, link-local, metadata or otherwise reserved one.
Every redirect is held to the same rules, at most 5 are followed, and a page's own
`<meta>` refresh is not followed. How a name is held to them differs:

- *A machine of your own* (`adapters/local/web.ts`): the check is in the lookup the
  connection itself makes, and it connects to what was checked, so a name cannot
  answer otherwise in between. Addresses on a network the machine is on are refused
  too, since a home network's IPv6 addresses are public by number. Another network
  behind the same router, with public IPv6 addresses of its own, is not recognised.
- *Cloudflare* (`adapters/cloudflare/web.ts`): a Worker cannot choose the address
  `fetch` connects to. The lab looks the name up first, before every request, and
  refuses a private answer. A name that changes its answer after that is left to the
  platform: by Cloudflare's
  [security model](https://developers.cloudflare.com/workers/reference/security-model/),
  a Worker's requests leave through a proxy that passes only those to a public
  internet service or to its own zone's origin, and the flag
  `global_fetch_strictly_public` in `wrangler.jsonc` is there to close the second. We rely on
  that and have not tested it. No private network is attached to the Worker.

**A site's refusal is obeyed.** Its `robots.txt` is read first, once per run, and a
page it closes to `web-reader` or to every robot is not asked for; if it cannot be
read, neither is the site. A 401, 403, 429 or 451 is passed on as a refusal and not
tried again. The tool never poses as a browser.

**What comes back** is the text of HTML, with its links but no list bullets or numbers, or of plain text; a PDF or
anything else is refused, as nothing here reads PDF. It stands between two marks made
for that call, which the page cannot know, and is called a stranger's words, data
and not instructions. That is a label and not a barrier: a page can still persuade a
model. What holds a persuaded row is what holds any row, its guard and its sandbox.

**Limits**, constants in `core/web.ts`: 50 calls a row, those refused included; 2 MiB
a page and 20 MiB a row, after decompression; 60,000 elements and comments in a page,
nested at most 500 deep, since a parsed page takes many times its bytes in memory and a
Worker has 128 MB; 20 seconds a call; 50,000 characters of a page's text. A call the
lab died in is not made again: the row is told it was interrupted.

**What an address can carry out.** An address is a message to whoever runs the site,
and its host name to whoever answers for that name, even when no page comes back. So
a row that a page has misled, or that is careless, can send out what it has read: its
brief, or the repository's code. What limits it is 500 characters an address, 50
addresses a row, so 25,000 characters in all, besides what the choice and timing of
addresses say. Nothing inspects an address for secrets, and any public site may be
asked. What remains is that much, to anyone. So give `web` only to a row whose brief
and repository may be seen by strangers to that extent, and leave it off a row that
handles anything that may not.

**The log.** Every address is kept before it is asked, redirects and `robots.txt`
files too, with when and what came of it: `no answer yet`, `200, read 577 bytes`,
`302, redirected`, `refused: …`. It is the last entry of the row's transcript. A call
past the row's 50 sends nothing and is only in the transcript itself.

**Which goes first.** The lab, then the plugin: a lab without this answers a row that
names `web` with 400 `error_row`. So this is merged and released, and each local lab
restarted, before the plugin's roles that name `web` are released.

A `host` row may name `web` as well. Its commands can reach the network anyway, so
there the rules hold the tool and not the row.

## API

Every request carries `Authorization: Bearer $LAB_TOKEN`.

- `POST /rows/<id>` with a `Row` (see `core/row.ts`) starts the row and answers 202 `{"status": "running"}`. Sending it again changes nothing and answers 202 with the row's status. A row that may not start is answered with `{"status": "failed", "reason": …}`: 402 for a cap (below), and 400 for `error_env: …`, `error_row: …` (its `credentials`, `sandbox`, `workspace` and `reads` do not fit together, its `tools` name a tool the lab does not have, or its `prepare` is not a list of commands), `error_model: …` (not an `anthropic/` model) and `error_adapter: …`. A start the lab has no room for yet answers 429 `{"status": "waiting", "reason": …}`, which says how many rows are ahead and which hold the slots, and records nothing; the runner sends it again. The local lab runs at most as many container rows at once, across every swarm, as its engine has `slots` (6 on a Mac, `adapters/local/mac/index.ts`; on Linux by the machine's memory, `slotsFor` in `adapters/local/linux/memory.ts`), and 12 host rows besides (`HOST_SLOTS`, `adapters/local/turns.ts`), and gives a free slot to the row that asked first; Cloudflare's lab has no such limit. A start that failed answers 500 with its error.
- `GET /rows/<id>` returns a `RowResult`: `running`, or `done` or `failed` with the report, cost, refusals and the pushed commit. A running row's `last` is its last tool call's name and first argument, at most 200 characters, such as `bash pnpm test test/core/cron.test.ts`; while its `prepare` commands run, `prepare: <command>`, and its cost is 0. In the local lab, heavy commands of every row take turns: 3 run at once, one that has run for 5 minutes no longer keeps the next waiting, and at most 6 run in all. A command is heavy unless its programs are all known to be light, as `git`, `gh` and those that read, list or move files are (`heavy`, `core/guard.ts`). While a row waits for a turn its `last` says so, for how many and behind which commands; `waitedSeconds` is how long it has only waited so far, with no command of its own running, which its `minutes` leave out.
- `GET /rows/<id>/transcript` returns what the row has said and done. For a row that called `web` its last entry is `{"web": [{"at", "address", "result"}, …]}` ("Reading the web").
- `POST /rows/<id>/stop` with `{"reason": …}` ends a row that has not ended, `failed` with `error_stopped: <reason>`, and answers as `GET` does. The runner sends it when it stops waiting, so no row runs on, and spends, unwatched. Pi's run is aborted and the row finishes as any row does: what it committed is pushed and its cost recorded. A row stopped while its `prepare` commands run ends at once; one that has ended is left as it is.
- `GET /rows?wave=<name>` or `?month=2026-12` lists rows from the record, newest first, each with its `credentials`.
- `GET /spend` returns the month's spending against the cap, of `gateway` rows only.
- `POST /records` with one ledger line as JSON keeps it. Its fields are `session`, `repo`, `swarm`, `row`, `role`, `model`, `harness`, `runs_in`, `est_hours`, `seconds`, `turns`, `cost_usd`, `denials`, `status` and `started`, all of them and no other; `model`, `est_hours`, `turns`, `cost_usd` and `denials` may be null. A new `session` gets 201 `{"kept": true}`, one already kept changes nothing and gets 200 `{"kept": false}`, and a line not in this form gets 400 with the reason.
- `GET /sessions?swarm=<name>` lists that swarm's ledger lines, newest `started` first, at most 500.

A `Row` names its `tools`, which of `read`, `write`, `edit`, `bash`, `search`,
`find`, `helper` and `web` it is offered besides `report`, and may carry `prepare`, the
shell commands run in its workspace after the clone and before the brief (above).

A `Row` says what pays for it, with no default:

- `credentials`, required: `subscription`, a Claude plan through Claude Code on a machine of your own, or `gateway`, the API credit through the AI Gateway. A row without it is answered 400 `error_row: credentials is required …`, so the credit pays only for a row that names it. The runner sends its lab file's `credentials`, and `swarm.py check` refuses a manifest row that does not name the same.

It may say where it runs, optionally:

- `sandbox`: `container` (the default), a sandbox holding a clone, or `host`, the local lab's machine itself with no isolation.
- `workspace`, required for a `host` row and refused on any other: the absolute path of the worktree it works in. The lab neither clones nor pushes for it; the runner made the worktree, and the row's `head` is its last commit there.
- `reads`, for a `host` row only: absolute paths of folders it may read besides.

Cloudflare serves only `gateway` rows in a `container`. It answers 400
`error_adapter: …` to `subscription` and to `host`, saying that a Worker cannot
serve them, so neither is ever run on the API credit or in a container instead.

A row that spends past its `budgetUsd` is refused every tool but `report`. If it
then reports and its commits are where they belong, it ends `done` with `reason`
`over_budget`, so its work is landed rather than thrown away; its `cost_usd` and
`budget_usd` in the record say by how much.

A row has `minutes` from its start, without its waits for a turn (`waitedSeconds`). At that limit the lab ends the command it is
running, by closing the pi-env daemon that runs it, and refuses every tool but
`report`. A row that then reports and keeps its commits ends `done` with
`reason` `out_of_time`; one that does not ends `failed`, `error_max_minutes`.

A `failed` row says why in `reason`. Match on how it starts:

| `reason` | The row ended because |
|---|---|
| `error_max_budget_usd` | it spent its `budgetUsd` and did not finish: it gave no report, or Pi ended its run unanswered |
| `error_gateway_budget: …` | the AI Gateway's spending limit refused the model call |
| `error_rate_limit: …` | the gateway or Anthropic rate-limited the model call (429), or Anthropic was overloaded (529) |
| `error_credit: …` | Anthropic's credit is used up, or its error names billing |
| `model_error: …` | the model call failed some other way |
| `no report in the required form` | the model finished without calling `report` |
| `git push failed: …`, `git push did not reach GitHub: …`, `could not push the row's branch: …` | its branch did not reach GitHub after three tries, or GitHub refused it for good (`GitHub refused the lab's token: … lacks the \`workflow\` scope …` names the scope); the first two say what GitHub's branch is |
| any reason followed by one of the three above | as the first says, and its push failed too |
| any reason ending `. The row's work was left in …` | its push failed, and its commits are there: in the container it names on a Mac, in the folder it names on Linux ("Its two sandboxes") |
| `the row's head is not a commit: …` | what the container printed as `HEAD` is not a commit, so nothing was pushed |
| another of Pi's words, such as `interrupted` or `restart_limit` | Pi ended the run without an answer |
| ``error_prepare: prepare command `<command>` exited <n>: …`` | one of its `prepare` commands failed, with the last 2000 characters of its output; or `failed: …` when it could not run, or `had not ended after 30 minutes` |
| the start's own error, such as `Error: git clone failed: …` | it never started |
| `error_start_interrupted: …` | the Lab was reset while starting it, and the record held no error |
| `error_max_minutes` | it ran past its `minutes` and did not report |
| `error_stopped: …` | its runner stopped it (`POST /rows/<id>/stop`), for the reason it gave, such as the row still running 5 minutes past its `minutes` |

The `…` after a model call's code is the first 200 characters of the last error the
call gave, which for a refused compaction call begins `Compaction failed:`. A
start's error is cut to 500 characters; the `POST` that hit it answers 500 with
it, and the record and later `GET`s keep it.

## The record and the caps

Every row is recorded in the D1 database `lab` (`migrations/`): its wave, role,
model, `credentials`, state, budget, cost, refusals, pushed commit and report.
The model is named by what paid: as the row sent it (`anthropic/<model>`) for a
`gateway` row, and `claude-bridge/<model>` for a `subscription` one. This is the
store of record for rows; code still moves as git branches. If writing how a row
ended fails, the record says `running` until a `GET /rows/<id>` writes it.

Both adapters apply the same `migrations/`: the local lab when it opens its store,
and Cloudflare's D1 through `wrangler d1 migrations apply lab --remote`, which
`pnpm run release` runs before it deploys, so the Worker never writes a column D1
lacks.

The swarm runner's ledger line for each row session, from every harness, is kept
here too, in the table `sessions`; sessions do not count toward the caps.

Before a row starts, the core adds its budget to what the month has spent or
holds for running rows, and refuses it with 402 `error_month_budget` when that
passes `MONTHLY_CAP_USD` ($180 unless your settings say otherwise). A row that names `waveBudgetUsd` is held to that cap across its
wave the same way (`error_wave_budget`). A running row counts for its whole
budget, so a row that never finishes holds its budget until its record is
corrected by hand.

The caps, and `GET /spend`, count `gateway` rows only: they keep the API credit.
A `subscription` row is paid by a Claude plan (see "A Claude plan"): it is
neither held against a cap nor refused at one, and its `budgetUsd` only stops it.

## Settings

What is your own, such as your Cloudflare account, is in no file of this
repository. It is in one file, `~/.swarm-lab/settings.env` (`$LAB_LOCAL_HOME/settings.env`
when that is set), which a release and the local lab's start script both read:

```sh
CLOUDFLARE_ACCOUNT_ID=<32 letters and digits>
CLOUDFLARE_GATEWAY_ID=<the AI Gateway's name>
LAB_D1_DATABASE_ID=<the id of the D1 database `lab`>
CLOUDFLARE_API_KEY="op://vault/item/field"
GITHUB_TOKEN="op://vault/item/field"
LASSO_REPO="$HOME/lasso"
```

| Name | A release | The start script | |
|---|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_GATEWAY_ID` | required | for `gateway` rows | the account, and the AI Gateway in it |
| `LAB_D1_DATABASE_ID` | required | | the database that is the record |
| `GITHUB_TOKEN` | | required | clones and pushes the rows' repositories, and reads this one |
| `CLOUDFLARE_API_KEY` | | for `gateway` rows | a Cloudflare token that may run AI Gateway and nothing else |
| `LASSO_REPO` | | default `~/lasso` | the clone the lab is started from |
| `MONTHLY_CAP_USD` | default 180 | default 180 | the month's cap, which each lab counts for itself |

Make it readable by you alone (`chmod 600`); the start script refuses it otherwise.
A name in the file wins over the same name in the environment, and a name the file
does not have is taken from the environment. A repository of your own can keep the
same names, but no secret, in `private/lab.env`, which comes between the two. The file
is read as shell, so quote a
value with spaces. `GITHUB_TOKEN` and `CLOUDFLARE_API_KEY` are each the secret
itself or where 1Password keeps it (`op://…`). A deployed Worker holds its own
copies of the secrets ("Deploy your own").

## Run it

```sh
pnpm install --ignore-workspace
pnpm exec wrangler d1 migrations apply lab --local
pnpm run typecheck && pnpm test
# .dev.vars (gitignored) holds CLOUDFLARE_API_KEY, GITHUB_TOKEN, LAB_TOKEN,
# CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_GATEWAY_ID
pnpm run dev            # needs a Docker engine; with Colima set DOCKER_HOST to its socket
```

## On a machine of your own

From nothing to a first row, with Node 24, `pnpm`, `gh` and Claude Code signed in,
and on a Mac Apple's `container` started (`container system start`):

```sh
git clone https://github.com/gethandroll/lasso ~/lasso && cd ~/lasso/lab
pnpm install --ignore-workspace --frozen-lockfile
(umask 077; mkdir -p ~/.swarm-lab; openssl rand -hex 32 > ~/.swarm-lab/token)
GITHUB_TOKEN="$(gh auth token)" LAB_LOCAL_TOKEN="$(cat ~/.swarm-lab/token)" node adapters/local/main.ts
```

Leave it running. `/lasso:setup` of the [plugin](../plugin/README.md) then writes the
plugin's settings and runs a first row on it, on your Claude plan.

One program runs rows on your own machine, `host` rows on the machine itself and
`container` rows in containers of its engine: Apple's `container` on a Mac, and
gVisor's `runsc` on Linux on x86_64. It refuses to start on any other system.

To keep a lab, run it from `origin/main` through `scripts/local-lab.sh`, with your
[settings](#settings) written first:

```sh
install -m 700 lab/scripts/local-lab.sh ~/.swarm-lab/start.sh   # again whenever it changes on main
nohup ~/.swarm-lab/start.sh >/dev/null 2>&1 &                    # start it
kill "$(cat ~/.swarm-lab/start.lock)"                            # stop it
```

On Linux there is more to set up first, and `setsid` before `nohup`: see "A Linux
machine".

Each start fetches `origin` in the clone at `LASSO_REPO` (default
`~/lasso`) and adds a detached, locked worktree of
`origin/main` at `$LAB_LOCAL_HOME/run`, which no other session uses, then installs
its dependencies and runs the host there with its secrets (below) in its
environment only. It stays in the foreground. When the host ends, or the script is
stopped (`TERM`, `INT` or `HUP`, at any step, passed on to what it is running), the
worktree is removed; a worktree a killed start left is removed by the next start.
A second start is refused and changes nothing, so a start is safe to repeat: when
`lock` names a host that is running, or `start.lock` a start still under way. The host asks its
engine whether it can run containers before it serves, since every `container`
row would fail otherwise, and ends with the engine's reason when it cannot: on a
Mac, when `container list` fails (`container system start` starts its service); on
Linux, when gVisor or the image cannot be downloaded or gVisor cannot run here.
The script's own steps and the host's output, that reason too, go to
`$LAB_LOCAL_HOME/host.log`.

`scripts/with-secrets.sh <command>…` runs a command with your settings and
`LAB_LOCAL_TOKEN` in its environment, and gives them to nothing else. The start
script runs the host through it. `LAB_LOCAL_TOKEN` is the content of
`$LAB_LOCAL_HOME/token`. For a secret that is an `op://` item it runs `op`, from `PATH`
or `$LAB_LOCAL_HOME/bin`, signed in with a service account's token:
`OP_SERVICE_ACCOUNT_TOKEN` or, when that is not set, the one line of
`$LAB_LOCAL_HOME/op-token`, which it refuses unless its mode is 0600. The command
never gets the service account's token. A `host` row can read these files, as it can
read whatever you can. `scripts/with-secrets.sh true` says whether all of them can be
read, and starts nothing.

One process serves the routes of "API" on `127.0.0.1` only, and every request
carries `Authorization: Bearer $LAB_LOCAL_TOKEN`. It is set up by its environment:

| Name | For | |
|---|---|---|
| `LAB_LOCAL_TOKEN` | every request | required |
| `CLOUDFLARE_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_GATEWAY_ID` | `gateway` rows' model: the same AI Gateway as on Cloudflare, each call marked the same way | optional |
| `GITHUB_TOKEN` | `container` rows, and on Linux the image | |
| `LAB_LOCAL_HOME` | the folder of its store | default `~/.swarm-lab` |
| `LAB_LOCAL_PORT` | its port | default 8788 |
| `MONTHLY_CAP_USD` | the month's cap on this lab's own rows | default 180 |
| `CLAUDE_BRIDGE_RECORD_STREAM` | a file Claude Code's own stream is kept in, for `subscription` rows; see "A Claude plan" | optional |

A row sent without what it needs is answered 400 `error_adapter: …`: a host
started without the gateway's key serves `subscription` rows and refuses
`gateway` ones. The record, the sessions and the caps
are this lab's own: its rows do not count toward Cloudflare's month, nor
Cloudflare's toward its own. The gateway's own spending limit counts both.

The store is one SQLite file, `lab.sqlite`: the rows and sessions (`migrations/`),
each row's values and Pi's storage. One host holds it at a time (`lock` names its
process); a second refuses to start, and a dead one holds nothing. When a host
starts, it takes up what the last one left, and runs each unfinished row on. First
it ends what the dead host started for them: a `host` row's processes, which its
store names, and every process in a container row's container but its init, which
then starts the relay again. The container and its workspace stay, and one that
has stopped is started again. A host
that cannot end them does not start; if one container cannot be asked, stop it by
hand, which keeps its files, and start the lab again: `container stop` on a Mac, and
on Linux `runsc delete --force` with the flags under "A Linux machine". It also removes every `swarm-lab-<id>`
container that no unfinished row holds, but for one kept because its row's push
failed. So run one lab on a Mac: a second one,
with a store of its own, would remove the first's containers. On Linux a lab sees
only the containers of its own `LAB_LOCAL_HOME`, but two would share the machine's
memory without knowing of each other. One case is not
covered: when a host and a `host` row's pi-env daemon are both killed outright, a
command that row had running is not ended, because Pi's daemon does not report a
command's process. A `host` row has no isolation, and this is one of the things
that means.

### A Linux machine

The lab runs as an ordinary user, with no root, no `/dev/kvm`, no Docker and no
systemd. The machine needs unprivileged user namespaces (`unshare --user true`),
Node 24, `pnpm`, `git`, `gh`, `ps`, `curl`, `tar`, `setsid` and `taskset`, and a clone of this
repository whose `origin` git can fetch without asking. Everything the lab keeps is in
its home: the store, the secrets' files, gVisor, the image and the containers.
Outside it are only its sockets' folder, `/tmp/swarm-lab-<uid>`, pnpm's own store,
and Claude Code's login and sessions in `~/.claude`.

On a machine where one disk outlasts the others, put the home there and make
`~/.swarm-lab` a link to it, so the lab and the swarm runner find it with no
setting. These are the steps for one where `/workspace` is that disk and the clone
is `/workspace/lasso`. Do them in this order, before any lab is started: a lab
started first makes a real folder where the link goes. On any other machine leave
out step 1, and make `~/.swarm-lab` with `mkdir -m 700`.

```sh
# 1. The home, and the link to it.
mkdir -m 700 /workspace/.swarm-lab
ln -s /workspace/.swarm-lab ~/.swarm-lab
# 2. The lab's own token, which every request must present. The runner reads this file.
(umask 077; openssl rand -hex 32 > ~/.swarm-lab/token)
# 3. The settings ("Settings"): paste them, then Enter and Ctrl-D.
#    Here LASSO_REPO is /workspace/lasso.
(umask 077; cat > ~/.swarm-lab/settings.env)
# 4. Only if a secret there is an op:// item: `op`, unless it is on PATH, from
#    https://developer.1password.com/docs/cli/get-started/ at ~/.swarm-lab/bin/op,
#    and the token of a service account that reads those items and no others.
mkdir -p ~/.swarm-lab/bin
(umask 077; cat > ~/.swarm-lab/op-token)
# 5. The Claude plan that pays for `subscription` rows, and when its login ends.
claude auth login
claude auth status
# 6. The start script; again whenever it changes on main.
install -m 700 /workspace/lasso/lab/scripts/local-lab.sh ~/.swarm-lab/start.sh
```

Start it and see that it answers:

```sh
setsid nohup ~/.swarm-lab/start.sh >/dev/null 2>&1 </dev/null &
tail -f ~/.swarm-lab/host.log     # until it says `lab on http://127.0.0.1:8788`
```

Then check it. With only a Claude plan, `/lasso:setup` in Claude Code runs a first row on
it, if you answer that rows run on your own computer. It asks that only when there is no
settings file yet. In one you have, set `runs_in` to `local` and the four settings of
`local_lab` first ([`RUNNER.md`](../plugin/skills/code/RUNNER.md)). With the gateway's key as well, `pnpm run check` runs one that spends nothing ("Check
it").

`setsid` gives the lab a session of its own, so that it outlives the shell and the
terminal it was started from; `nohup` alone does not, since Node takes `HUP` again.
The first start downloads gVisor and the image, about 2 GB unpacked. The image is the
release `rootfs-<hash>` of the repository that `local_lab.releases` names in the plugin's
settings, or of gethandroll/lasso, made by the workflow `rootfs`; a start after
`Dockerfile` or `relay/relay.mjs` changed on `main` downloads the new one, and the old
one stays in `~/.swarm-lab/images` until you delete it.

**How many rows at once.** The machine's memory alone sets it (`slotsFor`,
`adapters/local/linux/memory.ts`): 2 GiB are left to the lab, and each row counts for
4 GiB, the size of the default lab. That is 3 container rows on 14.1 GiB and 15 on
64 GiB, by the machine's memory or its cgroup's cap, whichever is smaller.

**After the machine restarts** nothing starts the lab by itself. Start it again with
the same command, by hand or from the session that wants it: it takes up the rows
that were running.

**After the machine is replaced** and only `/workspace` is left, `~/.swarm-lab` and
the logins are gone, and the lab's home is not:

1. Install what the machine needs (above), and sign `gh` in, so that the clone can fetch.
2. `ln -s /workspace/.swarm-lab ~/.swarm-lab`
3. `claude auth login`
4. Start the lab with the same command. Rows that were running go on from the
   commits in their containers' workspaces.

**With systemd** the same script is a unit's `ExecStart`, since it stays in the
foreground and passes signals on. Not tried yet:

```ini
[Service]
User=you
ExecStart=/home/you/.swarm-lab/start.sh
# Stops the script alone, which stops the host. The containers stay, and the next start takes them up.
KillMode=process
# A host stopped by TERM ends so.
SuccessExitStatus=143
```

**To look at the containers** by hand, use the lab's own `runsc` with the lab's own state:

```sh
~/.swarm-lab/gvisor/*/runsc --root ~/.swarm-lab/runsc --rootless list
```

### Its two sandboxes

`sandbox: container`, the default, is a container holding a clone
(`adapters/local/container.ts`), from the same image as on Cloudflare. What runs
it is the machine's `Engine`, an interface in that file: it makes, starts, lists,
stops and removes containers and runs commands in them. Every rule of the
boundary below is in `container.ts` and `egress.ts`, once, for any engine.

On a Mac the engine is Apple's `container` with its service running
(`adapters/local/mac/`), each container a VM of its own. The first row builds the
image `swarm-lab` if there is none, which takes several minutes. The image is
tagged by what it is built from (`imageOf`), so the first row after `Dockerfile` or
`relay/relay.mjs` changes builds a new one, and the old one stays until
`container image delete`.

On Linux the engine is gVisor's `runsc`, run directly (`adapters/local/linux/`): each
container has a kernel of its own in user space. A container's files are in
`$LAB_LOCAL_HOME/containers/<row id in hex>/`, its `/workspace` in the folder
`workspace` there. With no cgroup to rely on, the lab reads each container's memory
twice a second, and past the row's size it ends every process in it but its init: the
command fails, the row goes on, and `host.log` says so.

**A container that dies** in the middle of a row, or is stopped, is started again by
the row's next command, over the same `/workspace`. So the row's commits, and its files
there, survive on either machine. What it wrote anywhere else, such as in `/root`,
`/tmp` or a tool it installed, does not survive on Linux: it starts again from the
image. On a Mac it does, since the container itself is kept.

The container has no
network (`--network none`). Its one way out is a socket the host reaches it by:
the relay inside (`relay/relay.mjs`) is the HTTP proxy its commands name, and the
proxy itself runs in the lab's process (`adapters/local/egress.ts`). Apple's
socket sometimes loses a connection written to the moment it opens, so the relay
leaves each alone for its first 200 ms, and gives a client another when the host
has not answered in 2 seconds, then 4, then 8. The proxy
tunnels only to port 443 of the hosts the row names, once the client's TLS server
name is that host, and is the git gateway for `github.com`: git's own requests for
the row's repository only, fetch only but for the lab's own push of the row's
branch, with `GITHUB_TOKEN` added on the host. No credential enters the container.
Before that push the sandbox ends every process in the container but its init, and
during it the proxy passes, as on Cloudflare, only the update of the row's branch to
the commit the lab read as `head`. When the processes cannot be ended after three
tries, nothing is pushed, and the exit code and output of each try are in `host.log`.

A row whose push failed keeps its container, since the commits in it are nowhere
else: its reason says where they are, and the lab stops it and never removes it.
Take the commits out, then delete it. On a Mac:

```sh
container start swarm-lab-<id>
container exec swarm-lab-<id> git -C /workspace bundle create - HEAD > row.bundle   # then, in a clone: git fetch row.bundle HEAD
container delete --force swarm-lab-<id>
```

On Linux, fetch from the folder the reason names, in a clone of the repository. Do not
run git in that folder: the row could write its `.git/config`, which can name programs
for git to run on this machine, outside any sandbox.

```sh
git fetch <the folder> HEAD && git branch row FETCH_HEAD
rm -rf "$(dirname <the folder>)"
```

`sandbox: host` is no sandbox, and only a row whose lab asks for `host` runs so.
Its commands run on the machine itself, in `workspace`, which must be the top of a git
worktree. Nothing is cloned or pushed. Know what that means before sending one:

- A model's commands run as the lab's own user, so they can read whatever you
  can. That includes the lab process's own key and token, with `ps -E` (`/proc` on Linux) or from
  wherever they are kept, and whatever logins your tools keep in `HOME`.
- The environment its commands get is stripped to `PATH`, `HOME`, `LANG`, `TMPDIR`
  and the row's `env`. That keeps secrets out of a command's way. It is not a
  barrier.
- The guard holds its `write` and `edit` to the files it owns in its worktree, and
  its `read` to the worktree and the `reads` it was given. A `read` of a name that
  does not open as written fails with its error, so Pi never tries another
  spelling of it (`’` for `'`), which could be a link out. The lab gives the
  model the worktree's `AGENTS.md` and `CLAUDE.md` only when their real paths
  are inside the worktree. Its `search` and `find` are held as its `read` is,
  with no `path` meaning the worktree. Its search commands, its `prepare`
  commands and any other command it is allowed can read any file you can. A command that
  runs code, such as a test suite, can do anything you can.

So allow a `host` row only the commands you would run for it yourself.

### A Claude plan

A row whose `credentials` is `subscription` runs on the Claude plan of Claude
Code signed in on the lab's machine, in either sandbox. Its model is
[`pi-claude-bridge`](https://github.com/elidickinson/pi-claude-bridge)
(`adapters/local/subscription.ts`), loaded as a plain Pi provider: Claude
Code, through the Claude Agent SDK, only talks to the model. Its own tools are
off (`tools: []`); Pi's tools are offered to it over the bridge's one MCP server,
`custom-tools`, and Pi runs every call behind the guard and the budget gate, in
the row's sandbox. Each model turn in the transcript is named
`claude-bridge/<model>`, the record names the row's model so beside its
`credentials`, and the runner names the row's session so. Pi's own
sign-in is not used, and the gateway is not called.

Claude Code itself runs on the machine, outside any sandbox, as the lab's own user. So the
host adds:

- **Hooks off, mentions off.** Claude Code's environment sets
  `CLAUDE_CODE_SAFE_MODE=1`, which turns off the user's hooks, installed
  plugins, skills, MCP servers, custom commands and agents and `CLAUDE.md`, and
  `CLAUDE_CODE_DISABLE_ATTACHMENTS=1`, so a file named only by `@path` in a brief
  is not read into it. Without them it ran its user's session hooks and read a
  mentioned file.
- **No slash command.** A brief that starts with `/` (after white space) is
  refused before any model call with 400 `error_adapter: …`: Claude Code would
  run it as a command on the machine.
- **No key, and no setting of yours.** Claude Code is given a short list of the
  host's environment and nothing else of it: `PATH`, `USER`, `LOGNAME`, `SHELL`,
  `HOME`, `TMPDIR`, `LANG`, `TERM` and the `LC_…` names, with what the bridge
  sets itself and the two switches above. So no key, token, provider switch,
  base URL, proxy or other settings folder in the host's environment reaches it,
  whatever name a later version reads, and neither do the lab's own secrets. It
  is started with no setting source, so nothing in `~/.claude/settings.json`
  applies: not its `env`, its `apiKeyHelper`, its hooks or its plugins. Its
  sign-in, in the keychain on a Mac and in `~/.claude` on Linux, is found from
  `HOME`.
- **Stopped unless the plan pays.** Each Claude Code a row starts is asked for
  its account before it is given its prompt, so before any model call, and each
  session's `init` is read as it arrives. Unless the account is a plan's sign-in
  on Anthropic's own API with no API key, and the `init` says `apiKeySource`
  `none`, the row ends `failed` with `error_adapter: …` naming what Claude Code
  said, or, when it is signed out or its login has run out, saying to run
  `claude auth login`. A plan may have any name but `Claude API`, which is what
  Claude Code calls a login whose plan it does not know. The bridge is told to use its own Claude Code by path
  (`$LAB_LOCAL_HOME/claude-bridge/claude-bridge.json`), which makes it give every
  turn's prompt on stdin: left to resume a turn from the transcript, Claude Code
  2.1.321 called the model before the bridge's tools had connected, and the row
  ended with no report.
- **One Claude Code for the row.** The bridge keeps Claude Code waiting at each tool
  call for the turn that brings the result. Pi aborts a request's signal once the
  request has ended, which the bridge would take as the row stopping; the host
  passes on only an abort that comes while a turn is live, and stops Claude Code
  itself when the row ends. A new Claude Code for every turn writes the whole
  conversation to the cache again, so a row's cost grows with the square of its
  length: `try/subscription.ts` checks that each turn reads more than it writes.
- **A folder of its own.** Claude Code works in an empty folder of the lab's
  for each row, `$LAB_LOCAL_HOME/claude-code/<row id in hex>`, so no project's
  settings, MCP servers or instructions are there. The bridge's settings are read
  from `$LAB_LOCAL_HOME/claude-bridge`, not `~/.pi/agent`. Claude Code still keeps
  its session files under `~/.claude/projects`, as it does for any session.
- **A cost.** The bridge prices every model at zero; the host puts the API's
  list price back on each (pi-ai's Anthropic catalog), so the budget gate sees
  a cost and a row stops at its `budgetUsd`. A model with no list price is
  refused with `error_model: …`.

A subscription row's cost is therefore a list-price equivalent: what its tokens
would have cost on the API credit, not anything paid. It is recorded on the row
(`costUsd`, the record's `cost_usd`) and in the runner's session line, for the
estimates, and stops the row at its `budgetUsd`. It does not count toward
`MONTHLY_CAP_USD`, a wave's `waveBudgetUsd` or `GET /spend`, which keep the API
credit: the record says `credentials: subscription` and the model
`claude-bridge/<model>`, so it says what paid. Such a row starts when the
month's credit is spent.

With `CLAUDE_BRIDGE_RECORD_STREAM` naming a file in the host's environment, the
bridge appends every message Claude Code sends to it, and a row's transcript
ends with an entry `{"claudeCode": [...]}` holding that row's: those of the
sessions Claude Code began in the row's folder. Its `system` `init` message
lists Claude Code's tools, MCP servers, plugins and `apiKeySource`. With no
setting source that `init` lists none of the plugins installed for the machine's
user, only the ones built into Claude Code; the trial below checks that no
plugin supplied a command, skill, agent, hook or MCP server, and that the only
tools are Pi's through the bridge.

`node adapters/local/try/subscription.ts` runs one small `host` row on Haiku
this way for real, and checks it. Its own environment holds a made-up
`ANTHROPIC_API_KEY`, a switch to Bedrock, a proxy that leads nowhere and a
variable nobody has heard of, no gateway key, and the stream is recorded. On
2026-12-08 it ended `done` three times running, for $0.00076 at list price,
recorded as `claude-bridge/claude-haiku-5-5` on `subscription`, with
`GET /spend` still at zero. Claude Code 2.1.321 was given 16 variables and no
setting source; its account said `firstParty` on a plan and its `init`
`apiKeySource` none; none of the made-up variables, nor the names in the user's
settings' `env`, was in its environment or its effective settings; its tools
were only the row's own, then `read`, `write`, `edit` and `bash`, through `custom-tools`, its one MCP server; no hook ran; the
row never saw the line of a canary its brief named by `@path`. Its `init` listed
three plugins built into Claude Code and none of the user's. On 2026-12-23 it passed
every check on Linux too, for $0.0009 at list price.

To check that Cloudflare and a local lab run a row alike, from a clone of the row's
repository, with `LAB_URL`, `LAB_TOKEN`, `LAB_LOCAL_URL` and `LAB_LOCAL_TOKEN` set:

```sh
node lab/scripts/compare-adapters.mjs row.json
```

It posts the row to both, each on a branch of its own (`<branch>-cloudflare`,
`<branch>-local`) from the row's `base`, and exits 0 only if both end `done` with a
`head`, a report, a cost, a count of refusals and a transcript, and both branches
change the same one file in the same way.

`test/local-host.test.ts` runs this lab with a fake model and a stand-in for the
containers, and subscription rows with a stand-in for Claude Code
(`adapters/local/try/fake-claude-code.ts`, the Agent SDK's `query` swapped
through the bridge's test hook); `test/subscription.test.ts` checks Claude
Code's environment and the plan's refusals and prices; `test/egress.test.ts` runs
the relay and the proxy without a container; and `test/container.test.ts` runs the
container sandbox over a stand-in for Apple's program. By hand,
`adapters/local/try/fake-host.ts` is the same lab with a fake model, for trying
`host` rows; `node adapters/local/try/take-up.ts` kills a host under a row in a real
container and checks that the next one takes it up, then stops the container between
two of the row's commands and checks that its commit is still there, on a Mac or on
Linux; and `node adapters/local/mac/try.ts`, or on Linux
`scripts/with-secrets.sh node adapters/local/linux/try.ts`, shows what a real
container may and may not reach.

## Deploy your own

The lab on Cloudflare runs `gateway` rows only, on API credit, and its containers
need the Workers Paid plan. From nothing to a first row, in `lab/`, with a Docker
engine running. Work from a fork, or a copy, of this repository: the check row at
the end pushes a branch to `origin` and deletes it. Nobody has yet followed these
steps from first to last as they are written here.

1. Sign in, make the record's database, and note its id:

   ```sh
   pnpm install --ignore-workspace --frozen-lockfile
   pnpm exec wrangler login
   pnpm exec wrangler d1 create lab
   ```

2. In the Cloudflare dashboard make an AI Gateway, store your Anthropic key on it as
   the provider key for Anthropic, and give it a spending limit of its own: it is the
   one cap that holds whatever the lab does.
3. Write `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_GATEWAY_ID` and `LAB_D1_DATABASE_ID` in
   your [settings](#settings), and `MONTHLY_CAP_USD` if $180 is not your cap.
4. Give the Worker its three secrets. The first makes the Worker `lab`, when wrangler
   asks. With more than one account, set `CLOUDFLARE_ACCOUNT_ID` for these commands too.

   ```sh
   pnpm exec wrangler secret put CLOUDFLARE_API_KEY   # a Cloudflare token with AI Gateway Run and nothing else
   pnpm exec wrangler secret put GITHUB_TOKEN         # a fine-grained token: Contents, read and write, on the rows' repositories and your fork
   pnpm exec wrangler secret put LAB_TOKEN            # one you make, such as with `openssl rand -hex 32`
   ```

5. Deploy it, and run a first row, which spends nothing ("Check it"):

   ```sh
   pnpm run release --first
   export LAB_URL=<the address it printed> LAB_TOKEN=<the third secret>
   pnpm run check
   ```

6. Put the address and where the token is read from in the plugin's settings, as
   `lab.url` and `lab.token`. A row whose manifest says `runs_in: cloudflare` then
   runs there ([`RUNNER.md`](../plugin/skills/code/RUNNER.md)).

## Release it

```sh
pnpm run release        # reads LAB_URL and LAB_TOKEN; needs a Docker engine and a wrangler login
```

It changes the live Worker that swarms use. It stops without touching anything
if one of the three [settings](#settings) it needs is missing, or if a row of this
month is `running`. Otherwise it applies new files in `migrations/` to the live
database, deploys `wrangler.jsonc` with your settings in it, and runs the check row
below. The last lines are how that row went and the deployed version; the command
exits 1 when the row did not pass. The row does not say which version ran it: if the
version before still answers just after a deploy, the row runs in its image.

Never run `wrangler deploy` instead: it would not look for a running row or apply
the migrations. `wrangler.jsonc` names no real database, so that Cloudflare
refuses such a deploy.

## Check it

```sh
pnpm run check          # reads LAB_URL and LAB_TOKEN
```

It needs a lab that serves `gateway` rows, and a clone whose `origin` on GitHub you can
push to, such as your fork: it pushes a branch there and deletes it. A lab with only a
Claude plan refuses the row; `/lasso:setup` checks that one, as
above.

Run it after each start of the local lab, with `LAB_URL=http://127.0.0.1:8788` and
the token in `~/.swarm-lab/token`; a release runs the same row
(`scripts/check-row.mjs`). The row starts from the `main` of your clone's `origin` in a
real container, uses `ps`, `zip` and PyYAML, and commits. Its model does not exist, so
the row ends `failed`, `no_model`, before any model call, and it spends nothing. As
any row's, its commit is then pushed. The check passes when GitHub has that commit,
and then deletes the branch. The record shows the row as `failed`, in the wave
`check` or `release`. It does not show that the gateway answers a model call.

## What was checked, and what was not

Checked on 2026-12-05 under `wrangler dev`, with a row on `anthropic/claude-haiku-5-5`:
a row wrote a file it owned, was refused one it did not own and commands it was
not allowed, committed, reported, and its branch arrived on GitHub; the
container's environment held no key or token; from inside it only `github.com`
resolved; and the row's own `git push` got 403.

The same day a row driven by the swarm runner ran against the deployed Worker:
it installed from `registry.npmjs.org` through `hosts`, ran its tests, and its
commit came back to the runner's worktree. A fix round ran against the local one.

Also on 2026-12-05, under `wrangler dev` with the fuller image: a row quoted the
repository's `AGENTS.md` from its instructions without opening it; `pnpm`, `uv`
and a Playwright Chromium screenshot ran in the container; `uv` installed a
package from PyPI through `hosts`; and a row that nobody polled pushed its
branch and removed its container on its own.

The cap refusals were checked under `wrangler dev`, and a row run from the swarm
runner against the deployed Worker appeared in `/rows` and `/spend` with its cost.

On 2026-12-06, under `wrangler dev`, a row on `anthropic/claude-haiku-5-5` ran
through the gateway with no Anthropic key in the Worker: it wrote, was refused,
committed and reported, and its branch arrived on GitHub. The gateway's log
showed each call with the row's metadata, uncached, and its costs added up to
the cost the Lab recorded.

On 2026-12-07 the same row ran on the deployed Worker with the lab token read
through the service account, after `ANTHROPIC_API_KEY` was removed from the
Worker. The gateway had a limit of its own, the same as the month's cap.

Also on 2026-12-07, with the gateway's spending rule set near zero, a deployed
row's model calls were refused with `429 Spend limit exceeded: rule ...`; Pi
tried again a few times and the row ended `failed` with the reason `model_error`.
The Lab now maps that message to `error_gateway_budget`. The tests cover the
mapping; the mapped reason has not yet been seen live.

On 2026-12-11, in a container built from this image under Docker on a Mac: a
checkout of a large web app ran its own `prepare` with the network, and was then
moved to a network with no way out, as on Cloudflare. Its two Playwright suites
passed 20 of 20 and 231 of 233: one of the two fails in that app's own CI too, and
the other passed on each of six reruns. A second run in the same container started
its server again. With no network at all, as a Mac's container has, Chromium reports
`navigator.onLine` false, and three specs of online behaviour fail.

On 2026-12-25, in a gVisor container on Linux with a fake model, a row with `web`
read `https://example.com/` while the same address, and `1.1.1.1`, stayed out of
reach of its own commands; a row without it was told the tool is not available. The
Worker's GET read the same page under `wrangler dev`, and refused a public name that
resolves to loopback. Neither the deployed Worker nor a Mac has run it.

Not yet run: a row stopped by a rate limit or by used-up credit, a row cut off by
its budget, a container lost mid-run, a long build, and Chromium loading a page
through an allowed host.

Known limit of the guard: it reads quotes, comments and redirections but is not a
shell. A redirect target is checked as written, with no `$VAR` or `~` expanded, and
`$(`, `<(`, `>(` and backticks are refused even inside quotes. A `cd` to a path
with `$`, `*`, `?`, `[` or `{`, or one starting with `~` or `-`, is refused. A `cd`
may fail, so a redirect past a following `;`, `||`, `&` or new line must be a file
the row owns from either folder: join with `&&`.

Pi Durable is experimental and each `agents` release supports one Pi minor
version, so the `agents`, `@earendil-works/*` and `PI_ENV_VERSION` (Dockerfile)
versions move together.
