# Briefs

Adapt these. Replace every `<…>`. Keep the order the coordinate skill gives: goal, setup, skills, steps, constraints, landing, done-when, report.

Step 0 of every brief, where "Setup" appears below:

> 0. Setup and rules: read `<this skill's base directory>/references/brief-common.md` and follow it. Clone: `<clone path>`. Base: `origin/<base>`. Worktree: `<name>`, branch `<branch>`. Lasso plan: `<plan key>`.

`brief-common.md` holds the worktree setup, where the Lasso tools live, the rules every session keeps and the report shape. Don't repeat them in a brief, and don't ask for a report "in under N lines": sessions ignored that, and followed a fixed shape every time.

## Plan (write a swarm plan, don't build)

> Write the swarm plan for `<issue>` as `docs/plans/PLAN-<name>.md`, and get it through review. Do not build it.
>
> 0. Setup.
> 1. Read `lasso:lasso`, then `lasso:plan`. Follow its two passes.
> 2. Scope: `<what is in and out>`. Read the plans this touches: `<list>`. Check `<external rule>` with primary sources. Where one item deserves its own plan, say so and recommend a split.
> 3. The owner is not in this session, so skip the questions before pass 1. Put the questions you would have asked under Needs the owner, each with a recommendation.
> 4. Find where the problem comes from before you plan a fix. Measure; don't assume. `<What not to do, such as: don't run the load check against staging; file a Lasso decision if a measurement needs it.>`
> 5. Have an agent that took no part in writing it run `lasso:review`, as a fresh subagent. Apply what it finds; record the verdict in `## Plan review`.
> 6. Once the review has passed, open a docs-only PR into `<integration branch>` (the coordinator lands docs-only PRs), and file one agree-the-plan decision in Lasso, which lands that PR too (`lands`), with the estimate in agent-hours and dollars, and the steps skipped and why.
>
> Done when the PR is open with a passed review and the decision is filed.

## Review (bring a plan up to date and review it)

> Take the Lasso plan `<key>` ("<title>", issue `<n>`) through its review phase. The owner answered its `agree-plan` ask with "Review, then agree".
>
> 0. Setup, from the plan branch.
> 1. Bring the plan up to date first. Since it was written, `<integration branch>` has gained `<decisions and PRs>`. Merge it into the plan branch and fix what is now stale.
> 2. Run the review with a reviewer that took no part in writing the plan, as `lasso:review` describes. Fix what it finds, or record why not.
> 3. Open a docs-only PR.
> 4. File one Lasso decision for the owner to agree the reviewed plan and its recommended answers, which lands that PR too (`lands`), with the steps skipped and why. Complete the pending dispatch for their answer. Don't build anything yet.
>
> Findings: what changed, what the review found. Ask filed: what the owner has to decide.

## Build (run lasso:code on an agreed plan)

> You are the swarm orchestrator for `<plan doc>` (issue `<n>`). Build it.
>
> 0. Setup.
> 1. Read `lasso:lasso`, then `lasso:code`.
> 2. If the plan predates decisions made since (`<list>`), bring it up to date first and record the changes under Amendments. If that changes scope or cost materially, file a decision in Lasso before building. Reuse what other builds already made.
> 3. Run `lasso:code`: contract, briefs, manifest, waves, gates and fix rounds. Run every row in `<lab>`, on `<whose plan>`. Don't raise caps or spend `<credit>`.
> 4. Coordinate shared files with the builds running now; message them before a row touches a file they own: `<name> (<local_id>)`, …
> 5. Do yourself any setup an agent can do (`<e.g. a bot-check widget>`). Only what needs the owner's hands goes to them, as a Lasso sitting.
> 6. Work in dependency order and start whatever waits for nothing. The owner keeps the dates: don't cut or defer scope for one.
>
> In a fix round, take a reviewer's note only if it adds no new file or row; file any other as a follow-up issue. A note taken in one round once caused the next round's blocker.
>
> Landing: before each land into `<integration branch>`, file a Lasso decision asking the owner. The coordinator lands docs-only PRs. Never touch `<production branch>`.
>
> Done when every acceptance item passes and the plan's Results and Record are written, with the work landed or waiting on a land decision.

## Fix (a flaky test or one bug)

> Make `<spec:line>` ("<name>") stable. It failed on `<run link>` with `<error>`, on a branch that didn't touch it. That error usually means `<likely cause>`.
>
> 0. Setup.
> 1. Find the real cause. Fix the app if the app is at fault; otherwise fix the test, waiting on a real signal, never a fixed timeout.
> 2. Run the spec at least 40 times (`--repeat-each=40 --trace off`) before and after the fix, on a free port of its own (other sessions use the default). Put both counts in the PR.
> 3. Run the tests of the files you changed, open one PR into `<integration branch>`, and have a fresh session that took no part review it. Once that passes, file a land decision under `<plan>`. Don't merge it yourself.
>
> Findings: the cause, the fix, the before and after counts.

## Release (integration branch to production)

> Publish a production release: merge `<integration>` into `<production>`. The owner asked for this release on `<date>`; that approval covers this one release.
>
> 0. Setup, from `origin/<production>`. Read the release and operations docs.
> 1. Before merging, check: the integration branch's CI is green at its head; staging runs that head and is healthy; which migrations reach production, each add-only; nothing production holds would stop one (read-only); any setting, secret or binding the new code needs.
> 2. Open the release PR the way the docs say, with its changelog, and have a fresh session that took no part review the whole branch. Hold it until the coordinator confirms `<gates>`.
> 3. Merge on the owner's yes in this session. Watch the pipeline to the end. If it rolls back, report why and stop.
> 4. Check health, the commit served, and `<the release's own surfaces>`, read-only.
>
> Findings: what shipped, grouped by plan; the checks; anything that surprised you.

## Feedback on a tool (hand to a subagent)

> Improve `<tool>` and the workflow around it, using the feedback below from a coordinator session that used it all day.
>
> Where things are: `<repo, how agents reach it, what is already filed>`.
>
> Feedback, most costly first: `<numbered points, each with the evidence: which plans, which sessions, how often>`.
>
> 1. Confirm each point against the code and live data. Drop any that is wrong and say why.
> 2. Fix what is clearly a bug or a small safe change as small PRs, one concern each, with tests. Bump the plugin version when its behaviour changes. `<Merge rule the owner set.>`
> 3. For design-level points, write one proposal each as an issue with options and a recommendation.
> 4. File each PR and proposal under a Lasso plan, and one decision for the owner listing what to merge.
>
> Findings: each point's verdict (fixed in PR, proposed in issue, or dropped and why). Ask filed: the one decision the owner needs to make.
