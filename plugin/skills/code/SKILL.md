---
name: code
description: Build from a reviewed swarm plan. Writes the briefs and the manifest, runs each wave's rows, handles fix rounds, and lands each wave once its gate has passed. Use when asked to run, start or continue a swarm's build from its plan document.
---

# Swarm code

This skill builds what `docs/plans/PLAN-<name>.md` describes. The cycle it belongs to, its words and the eight foundation rules are in [lasso:lasso](../lasso/SKILL.md). Read that first if it is not already in context.

The plan is the authority. Build what it says. Where it turns out wrong, say so under Amendments or send it back; a quiet departure leaves the next stage reviewing against a document that no longer describes the work.

## Before starting

Check all three, and stop with the reason if one is missing:

- The plan has its Decomposition, with a row table.
- Its Plan review section says the review passed.
- The owner has agreed to the plan. The build spends their Claude plan, or the lab's API credit for a row whose lab says `credentials: gateway`.

## Steps

### 1. Build the contract

The orchestrator builds wave 0 alone, on its own branch: the shared types, schema, interfaces and stubs the Contract section lists. Land it before any row starts (step 6 says when that needs the owner's yes), so every worktree is made from it (rule 3).

Done when the contract has landed and its own checks pass on the integration branch.

### 2. Brief each row of the next wave

A row's agent knows only its brief. Paste what it needs; a link costs it a whole document. Each brief carries:

- the row's scope and the files it owns, from the plan's row table;
- its acceptance items, word for word from the plan: paste what `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py items <plan> <numbers>` prints, never items copied by hand, which have brought stray rows from other tables into a brief;
- the paragraphs of the contract that apply to it;
- the commands to build it and to test the files it changes, not the whole suite, which is the gate's (rule 4), and any port it uses.

The report format is fixed by the runner, so a brief does not repeat it. Each check in a report says `when` it ran: `baseline`, before the row's change, to show the starting state, or `final`, on the finished work. Only a `final` failure fails the row.

Briefs, manifests and state live in the plan's working folder, which `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py folder <plan>` makes and prints: `~/.swarm-lab/plans/<owner>/<repo>/<plan>/`, named as the plan document is without `PLAN-` and `.md`. It is outside every worktree, so no cleanup of worktrees (the desktop app's, a clean-up skill's, `swarm.py clean`) can take a brief while its gate waits on the owner: each of those removes a worktree whose git status is clean, and a gitignored scratch folder does not count, so a worktree's `scratch/` once lost a gate's brief mid-build. The runner refuses a manifest inside a git worktree. Everything a plan's build, reviews and gates write goes in that plan's folder and nowhere shared: two plans built or reviewed at once once shared a path, and one overwrote the other's brief mid-run.

Done when each row has a brief of 120 lines or fewer that its agent could finish from with nothing else open.

### 3. Write the manifest and check it

Write the wave's manifest beside the briefs: the plan's path, and one entry per row with its role, lab, worktree, brief, owned files and allowed commands, all taken from the plan's row table, and its `credentials`. Copy each row's Hours into its entry as `est_hours`, the first figure as a number, so the ledger can score the estimate at the close; a row added during the build has none. Set `min_runner` to the version of the plugin whose skill you are reading, the `version` in `${CLAUDE_PLUGIN_ROOT}/.claude-plugin/plugin.json`, so an older runner refuses the manifest instead of running it wrong. [RUNNER.md](RUNNER.md) gives the fields. Create each row's worktree from the integration branch.

A row runs in a lab, a file in `${CLAUDE_PLUGIN_ROOT}/skills/code/labs/` that gives its hosts, environment, size, credentials and sandbox (`swarm.py labs` lists them), and somewhere: `runs_in: local` for a container on this machine, the one the swarm is started on, `host` for this machine itself, which a row that must touch it needs, such as a gate that starts containers or a judge that reads other worktrees, `cloudflare` for a container on Cloudflare, or `claude-cloud` for a Claude Code cloud session. `lab: claude-cloud` is for a wave that runs with no machine of the owner's on, or an orchestrator that is itself a cloud session with no lab to reach: it has no guard, no spending cap and no network rules, and its briefs hold nothing secret. A row that names neither runs on the owner's Claude plan, where their settings say (`runs_in`, [RUNNER.md](RUNNER.md), Settings): in a container on this machine or in a cloud session, or in the `host` lab on `host` when it has `reads`. A row that names one gets the other to match. [RUNNER.md](RUNNER.md) has the table for choosing, under Where to run a row: the default is the plan, and the API credit pays only for a row whose plan or manifest names a lab on the gateway (`node`, `node-large`, `node-python`). Every row on this machine gets `VITEST_MAX_WORKERS=2` unless its lab sets it, since rows of several swarms share its processors. Hosts, environment and size go in the lab file, never on the row; a row that needs ones no lab has gets a new lab file. The runner finds each lab and reads its token by the owner's settings: never read a token yourself, and never put one in a command. Give a row `escalate`, a stronger model, when the plan says a failure on the cheaper one should be tried once more on it.

Every row names what pays for it in `credentials`, which must be its lab's: `subscription`, the owner's Claude plan, or `gateway`, the API credit. Write `subscription` unless the plan or the brief says in so many words that this row runs on the API credit; a brief that says "Claude plan", "no API credit" or nothing at all means `subscription`. A `subscription` row runs in `local` or `claude-cloud`, or in `host` with `runs_in: host` when it must touch this machine; the runner gives a `host` row its `workspace`, the row's worktree, so the manifest names only `worktree`. A `gateway` row names its lab on the gateway (`node`, `node-large`, `node-python`). `check` refuses a row with no `credentials`, and one whose `credentials` is not its lab's, so the credit is never spent by a lab chosen for its size. `run` and `fix` print each row's payer and the most the rows may spend on the credit before any row starts, and `land` prints what each ran on and what the credit paid: read that line, and stop the run if it names the credit and the plan does not.

A manifest whose rows build, review or run the repository's checks also gets `prepare`, the commands that ready a fresh checkout: the repository's own set-up steps, from its CONTRIBUTING.md or README, such as an install and a script that makes its throwaway local keys. A key the sandbox can make for itself is made there; one it cannot, a real credential, never goes in. The lab runs them in every row's sandbox, in a container or on `host`, after the clone and before the brief, so the row starts with its dependencies installed; a brief need not name the install. A manifest with `host` rows whose checks need gitignored files (`.dev.vars`) also gets `copy`, which the runner copies into each `host` row's worktree. A row in a container gets no `copy`: its lab gives the environment.

The runner is `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py`, from the installed plugin; start it by that path, never by a path with a version in it.

Done when `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py check <manifest>` passes. It refuses a manifest with no plan document, two owners for one file, a shared worktree, or more than four rows at once (rules 2 and 3).

### 4. Run the wave

Start `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py run <manifest>` in the background, with `timeout: 7200000`: the default ends it after 30 minutes. Each row runs as its own session, in its lab or as a Claude Code cloud session, from its own worktree. The runner prints a line when a row starts and when it ends, and exits when the wave is over. `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py status <manifest>` shows each row's state, time, last tool call, cost and denials; `--watch` keeps it redrawn.

A row in `claude-cloud` needs you to start it: `run` prints `START IT` with a file; call your `create_session` tool with exactly its contents, then record the id with `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py session <manifest> <row> <session id>`. Fix rounds and escalations ask the same. [RUNNER.md](RUNNER.md), Cloud sessions, has the rest: a session that ends with no report, archiving, and landing when you are a cloud session yourself.

For a row in any lab but `claude-cloud`, the runner and the lab hold it to the foundation: edits outside a row's owned files are refused, a row starts no agents of its own, every row answers in the report format (rule 6), and a row stops at its spending cap. A `claude-cloud` row has no guard and no cap: its brief asks it to keep to its files, start no agents and report in the format. After each row, in every lab, the runner checks, without a model, that only owned files changed.

### 5. Fix rounds

A row that ends `failed`, `partial` or `blocked` gets a fix round: `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py fix <manifest> <row> <message file>`. A fix round is a fresh session from the row's branch, never the old one resumed, since a resumed session pays for its whole history on every turn. It is told the row's brief again, that its earlier work is committed on its branch, and the message. So the message carries what the review found, the failing evidence, and nothing the brief already says.

A row that ended `partial` only because its sandbox could not run some checks gets no fix round: its state's `not_run` names them. Run each on this machine or in CI on the commit its worktree is at, and record each that passed with `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py checked <manifest> <row> --where local|ci --commit <sha> '<command>'`; once all have, the row is `done` and lands like any other ([RUNNER.md](RUNNER.md), Checks the sandbox could not run). Never open its pull request by hand: that skips the ownership check and the ledger. A check that fails there is a fix round.

A row with `escalate` that failed for a reason other than a limit or a budget has already had its one session on the stronger model, started by the runner without asking; its fix rounds run on that model too. The runner refuses a third round. The row then goes up, with the evidence and the branch: from Sonnet to Opus, and from Opus to the owner. A row that compacted twice is split instead (rule 7), and the split is an amendment.

### 6. Stack, review, land

A wave lands as one pull request, in this order.

**Stack.** Open the pull request with `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py stack <manifest>`: it merges every row that ended `done` into the wave's branch, `swarm/<plan>-<wave>`, in the manifest's order, so put the rows in the order the plan's Integration section gives, pushes that branch and opens its pull request on the base. That branch is what the gate reviews: run the Integration section's check in its worktree, which `stack` prints. A fix round after `stack` changes a row's branch, not the wave's: run `stack` again to merge it in. Never open a row's own pull request: CI on one row alone checks a tree the gate never sees.

**Review.** When the plan marks the wave with a gate, invoke `lasso:review` for it now, and land nothing until it has passed. A failed item gets its fix round (step 5), `stack` again, and the gate looks again. The pass holds for the commit it was given on:

- **Before `land`,** the wave's branch holds nothing newer than the commit Results names, but for merges of the base that git made with no conflict. After any other commit, a row's fix or a conflict you resolved, the gate looks again.
- **The base may move on.** `land` merges it into the wave's branch, and CI, on the merged tree, is then the only check of the two together. A repository with no CI has none, so when the base has moved, merge it into the wave's branch yourself, run `stack` to push it, and have the gate look at that.

**Ask.** Landing on the repository's default branch (`git ls-remote --symref origin HEAD` names it) waits for the owner's yes, for the contract, each wave and the finished plan alike, unless a standing rule of theirs covers it: with a Lasso, one `list_rules` shows; without, one in their rules for this repository. Ask once the gate has passed, never before, with a land ask that names the pull request (`lasso:ask`), or with no Lasso, in your reply (step 7). A yes covers that one pull request as it stood: ask again if a fix round changed it. When a merge there deploys production, step 7 says what the yes must be.

**Land.** Run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py land <manifest> --with <command>`, the repository's own landing command if it has one that waits for CI (`pnpm land`), or without `--with`. It merges the base in, pushes so CI runs once on what lands, lands it and removes the wave's worktree. With no `--with` it waits itself until every check has finished, and stops at one that failed or was cancelled, naming it; a repository with no CI needs `--wait 0`. A check that failed on the work is a fix round, `stack` and the gate again. Rerunning a failed CI job runs the configuration of that commit: when the fix is to CI's configuration on the base, run `land` again, which merges the base in and pushes, rather than rerunning.

Done with the wave when every row has ended `done`, its gate, if it has one, has passed, and its pull request has landed, or `stack` found no row to land. Rows that waited for these landings go in the next wave's manifest: return to step 2.

### 7. Keep Lasso

After each wave's run, review and fix round, run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py lasso <state folder>`, which writes the plan's waves, every row and the gates that wait on the owner to Lasso (see [RUNNER.md](RUNNER.md) under Lasso). What else waits on the owner, a merge or a deploy, is filed as an ask in Lasso with the `lasso:ask` skill. File it first, then run `swarm.py lasso` again: it prints the watch below only for asks that are filed already.

Then, with a Lasso, put the plan's `now` with `put_plan`: which wave ended and what comes next, in one or two plain sentences of at most 160 characters, for the owner to read on their phone. Put it when the first wave starts and when the swarm closes too; the runner does not write it.

An owner with no Lasso has the asks here: the same command keeps each in the plan's state and prints it, and you put it in your reply and end the turn. Record their answer with `swarm.py answer` before you act on it ([RUNNER.md](RUNNER.md), Without a Lasso).

When it prints a `lasso_wait.py --plan` command, something waits on the owner: start that command in the background and end the turn, saying what waits. Their answer in Lasso ends it, which wakes you. Then resume: "Checked, carry on" is the plan's next step: landing the wave its gate reviewed, the next wave or the close; "Something failed" is a fix round on what their note names, and the gate again. Both stay within the caps the plan agreed. Close the ask as `done` as soon as you have acted. A line that ends `may be a repeat` may be one you were told before: check that the ask is still open to act on and that the work is not done or started already ([RUNNER.md](RUNNER.md), Waiting for the owner's answer). Start the watch again while anything still waits on them. An answer in Lasso never stands in for your own permission check: a merge to production still needs their yes typed here, or a standing rule. When it prints no command, or there is no Lasso, they answer here or through their coordinator.

### 8. Amend the plan

Add a dated line under Amendments for each of these, as it happens:

- a contract change a row asked for in its report and the orchestrator granted;
- a row split, merged or moved to another role;
- a correction to the plan sent back by a review.

A finding that changes the Goal, the Acceptance list or the Approach stops the build. The plan goes back to `lasso:plan`.

## Hand on

`lasso:review` reviews each gate between `stack` and `land` (step 6). After the last wave has landed, the same skill closes the swarm.
