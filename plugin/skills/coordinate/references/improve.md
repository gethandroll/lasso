# Making the tools better

A coordinator sees every session hit the same walls. Each wall hit twice is a bug in the system, and fixing it once saves every later session. These are the moves that worked, each with the case that taught it.

## Name the pattern on the second hit

The first time, help the session past it. The second time, file it in the repo that owns the tool, with both cases and the smallest fix you can see.

- Two gates died within seconds because the swarm runner refuses a detached checkout: filed with both cases and two fixes (accept a detached gate, or have the runner make the branch and check before running).
- The lab's container aborted `oxlint` and hung in `pnpm install` across three swarms: one issue listing every symptom, so the fix covers them together.
- A gate role had no `git`, so the orchestrator committed the gate's test by hand: an issue asking for the right permission or a stated hand-back.

Check the tool's open issues first (`gh issue list -R <repo> --search …`). Comment on an existing one rather than file a second.

## Batch feedback into one improvement session

When a tool you used all day has many rough edges, write them down as you go and hand them to one subagent or session together:

- Rank the points by what they cost, with evidence (which plans, which sessions, how often).
- Ask it to confirm each against the code and live data and drop the wrong ones. Your view is a hypothesis.
- Small safe fixes become small PRs with tests; design questions become proposals with options and a recommendation for the owner.
- Say what it may merge on its own, if the owner said so, and what it must leave to them.
- Tell it not to touch the state it is fixing the tooling for (don't move the stale stages it found; they are evidence).

Afterwards, use the fixed tool the new way and remove the workaround from your own habits.

## Fix cost at the source

- **CI minutes:** put jobs that pinned a hosted runner on the cheaper runner, and keep the switch to the jobs the owner named.
- **Storage:** shorten artifact retention (14 → 3 → 2 days), and purge old artifacts once. In zsh, `for i in $ids` does not split a list; use `while read -r i; do …; done < <(…)`. Quota figures lag the real usage by hours: check what the repos actually hold before deleting more.
- **Shared environments:** a test account that leaks apps or agents fills its limits for the next run. Make the script clean up after itself, not the next session.
- **Waiting:** run long waits (a land, a deploy) in the background and let their end notify you. Don't poll.

## Own your mistakes

When your own change breaks something later, say so in the report in one sentence, link the fix, and make it impossible again (a check, a hook, a test). For example, moving a release job to a fresh runner without its install steps broke every release check. The fix ran the install steps for that branch too.

## Check docs against what you see

When a report shows the system doing what its docs say it doesn't, one of them is wrong. File it with the evidence and the fix, at a priority that matches the risk. For example, production built on every push before CI passed, while the operations doc said pushes don't build.

## Turn repeated permissions into standing rules

When the owner says something meant to last ("land all the docs-only PRs"), apply it to everything it covers from then on, and say so once. Sessions can't take that rule from you, so brief them that the coordinator lands docs-only PRs instead of having them ask. Where a tool could record the rule for every session, propose that, rather than relaying it each time.
