# AGENTS.md

Do not preserve backward compatibility. Remove obsolete paths instead of adding
compatibility layers, fallbacks, or migrations.

Choose the simplest implementation that fully meets the current requirements.
Avoid speculative abstractions, configuration, and indirection.

## This repository

Lasso is the one store of work in motion: plans, units and asks. A Cloudflare Worker with one SQLite Durable Object, an MCP endpoint for agents, and an installable web app, behind Cloudflare Access. "The owner", here and in the code, is the person whose Lasso it is. The design is [`docs/design/DESIGN.md`](docs/design/DESIGN.md), running it is [`docs/runbook.md`](docs/runbook.md), and the records of past swarms are in [`docs/plans/`](docs/plans/). `private/`, where it exists, is its owner's own and is never published: nothing outside it may need it.

| Where | What |
|---|---|
| `src/shared/` | The record schemas and view types the Worker and the web app both read |
| `src/worker/` | The Worker: Access check, the object, routes, MCP, the store, attachments and the live socket |
| `web/` | The web app: Preact, one page, routed by the hash |
| `test/`, `web/test/` | Vitest: the Worker's tests run in workerd, the screens' in happy-dom |
| `plugin/` | The `lasso` Claude Code plugin: the skills for Lasso and for swarms, the hooks, `scripts/` and the swarm runner. `.claude-plugin/marketplace.json` lists it |
| `lab/` | The lab, which runs a swarm's rows: `core/`, and an adapter each for Cloudflare and for a machine of your own. A package and a Worker of its own, with its own lockfile, tests and release ([`lab/README.md`](lab/README.md)) |

`pnpm check` is the app's gate: types, lint, tests, the look, that no one is named, the build and a dry-run deploy. `pnpm t <file>` runs one test file. The plugin's tests are `uv run --with pyyaml python -m unittest discover -s plugin/tests`. The lab's are `cd lab && pnpm install --ignore-workspace --frozen-lockfile && pnpm run types && pnpm run typecheck && pnpm test`, on Node 24.

## Decisions

- **Only a person answers.** An answer counts as the owner's word for a step that needs their yes. An agent (an Access service token) may put plans and units, move a plan's stage by putting it with another `stage`, and file or close asks. Answering, snoozing, adding an idea, parking, unparking and the stage route need a person's token. Check: `test/api-write.test.ts`.
- **The class `Lasso` and migration `v1` in `wrangler.jsonc` are forever.** Deleting or renaming either deletes the store.
- **Never edit or remove a schema step that has shipped; add one at the end of `src/worker/store/migrate.ts`.** Each step runs once, so the live store would never see the edit.
- **Make no preview deploy of this Worker.** A preview binds the same Durable Object as production, so it would write to the live store.
- **Raise `version` in `plugin/.claude-plugin/plugin.json` when the plugin's behaviour changes, and never lower it.** It is the runner's version too: a manifest names the oldest runner it is for, and a runner below that refuses it.
- **The plugin's hooks and `scripts/` are Python's standard library only.** They run in every session, on whatever Python the machine has. Only the swarm runner, under `plugin/skills/code/scripts/`, has a dependency, PyYAML, which `uv` installs from its script header.
- **No file names anyone.** Anybody can read this repository and install the plugin. What is a person's own (a name, an account's id, an address, a preference) is in their settings, `plugin/scripts/lasso_settings.py` for the plugin and `lab/README.md` (Settings) for the lab, and examples use a made-up repository, `acme/…`. Check: `scripts/check-names.mjs`, by general rules, and by the list of words in `private/words` where there is one.
- **A change of the row contract ships in the lab first and in the runner second, in two merges.** The contract is `Row` and `RowResult` in `lab/core/row.ts`, and `run_lab` in the runner. Between the two, the lab is released and every local lab restarted, since a merge updates neither; so the lab serves the installed runner until the new one is out, the exception to not preserving backward compatibility. Check: `scripts/check_row_contract.py`, which holds each side to the other, here and on `main`. It cannot see whether the lab was released.
- **Release a lab only on its owner's word (`pnpm run release` in `lab/`), and never run `wrangler deploy` there instead.** It changes the live Worker that swarms use. The script refuses while a row runs, since a deploy restarts the Worker under it, and applies new migrations first.
- **The lab and the app never deploy each other.** The app's build leaves out `lab/*` by its watch paths in Cloudflare (`docs/runbook.md`), and the lab has no build there: do not connect one. One exception: Cloudflare ignores watch paths for a push of 20 commits or more, so that deploys the app too, unchanged.
- **Never edit a file in `lab/migrations/` that has shipped; add a new one.** A release applies only new files to the live database.
- **A row's container holds no credential.** The row's commands can read whatever is in it. Anything that would put a key or token inside is a design change, not a fix; a row's `env` is for values that are safe to print. The lab's own secrets are in the Worker's secrets or its owner's settings, never in config (`lab/README.md`, Settings).
- **A `host` row has no container, so none of that protects it.** Its commands run as the owner of the machine and can read whatever its owner can.
- **On Linux, never run git in a kept container's folder; fetch from it into another clone.** The row could write its `.git/config`, which can name programs for git to run on the machine, outside any sandbox.
- **The look is the agreed one: the mockups' colours, square corners, no shadows, state as a word.** A dark, instrument-like first try was turned down for it. At night it follows the device in warm brown and cream (`DESIGN.md`, "The look"); every colour is a token with a value for each. Check: `scripts/check-look.mjs`.

Also: the app's own inbox is never deployed from a machine: Workers Builds deploys `main`. One you set up for yourself is, as `docs/inbox.md` says. The app's and the plugin's dependencies are pinned exactly, the lab's by its lockfile. Commits are one sentence-case line.
