---
name: review
description: Review for a swarm by an agent that took no part in the work. Reviews a plan before it is built, checks a wave's branch at its gate before it lands, and writes the swarm's record at the close. Use when asked to review a swarm plan, verify a wave or gate, or close out a swarm.
---

# Swarm review

This skill reviews what the other stages made and writes the verdicts into `docs/plans/PLAN-<name>.md`. The cycle it belongs to, its words and the eight foundation rules are in [lasso:lasso](../lasso/SKILL.md). Read that first if it is not already in context.

Two rules shape every review here. The reviewer is a fresh session that took no part in what it reviews, and the review that clears a plan or the last gate goes to `verifier-outside` (rule 8). And the reviewer is given the least it needs, because whatever else it reads pulls it toward the author's view.

## Which reviewer

Reviews come in two kinds.

- **A round.** Any review before the one that clears: `plan-reviewer` for a plan, `verifier` for a gate. A round is the cheaper review, on Sonnet (`plan-reviewer` at high effort), because rounds are where the cost goes: in two swarms of 2026-12-07 a plan's reviews cost more than its building. A round finds what can be fixed; only the clearing review needs the stronger model.
- **The clearing review.** The one whose pass lets a plan be built, or closes the last gate. It goes to `verifier-outside`: Opus at medium effort, in a fresh session that took no part in the work or in any earlier round, given only the branch and the acceptance list (for a plan, the plan-review brief). Run it only after a round has passed. If it fails, fix, pass a round again, and run it again with a fresh session.

`verifier-outside` is Claude, like the authors, so it shares their blind spots: a mistake the author's model tends to make, a reviewer on the same model tends to pass. That is accepted for reliability, since a review that does not run clears nothing (rule 8). What stays is the rest of rule 8: a fresh session that saw none of the work, given the least it needs.

Every reviewer is a row like any other: it runs in a lab or as a Claude Code cloud session, and is paid as that says. A reviewer's role writes nothing: a lab gives it no edits and no git commands, and a cloud session that commits something fails its row.

A `researcher`'s document has a reviewer of its own, `checker`, briefed from the source-check brief in [BRIEFS.md](BRIEFS.md). It clears nothing else.

The orchestrator does not review. It briefs a reviewer row, runs it with [the runner](../code/RUNNER.md), and writes the reviewer's findings into the plan unchanged.

There are three branches. Pick by what the plan document shows.

## A. Review a plan

When the plan has a Decomposition and no Plan review.

1. Write the reviewer's brief from the plan-review brief in [BRIEFS.md](BRIEFS.md), fresh each time, into this plan's own folder (lasso:code, step 2, names it), never by editing a brief written for another plan. It carries the plan's path and the tests, and nothing about how the plan came to be. Its tests are the twelve in BRIEFS.md and any the plan under review asks for in its own text; a brief once carried six tests of another plan into a review.
2. Run it as one row, with the role "Which reviewer" gives: `plan-reviewer` for a round, `verifier-outside` for the clearing review. Its worktree is a checkout of the branch the plan is on.
3. Write the Plan review section: the reviewer and its role, whether it was a round or the clearing review, the date, each test as pass or fail with the evidence the reviewer gave, and the verdict.

The plan passes when every test passes in the clearing review. A test fails only on a blocking finding, as the brief defines one; the reviewer's notes are written into the plan with the rest and do not hold it up. A plan that passes with local findings passes with amendments: read the code each fix rests on, apply it, run any command it changes against a right and a wrong fixture, and list the changes under Amendments. A reviewer's fix is a first draft like the author's: one such fix named an environment that did not exist and waited for a request the page never made, and the next review failed on it. They need no further plan review, and the reviewer of the first gate that covers an amended item reads it as amended. Otherwise it goes back to `lasso:plan` with the failing tests. Review the corrected plan with a fresh reviewer session, so the second review is not anchored on the first.

### When a review fails

Sort each blocking finding before changing the plan.

- **A wrong check or a slip:** a command that passes on a wrong result, a file with no owner, an item in the wrong row. Fix it. Run a corrected shell command against a right and a wrong fixture before writing it down.
- **A choice about the design:** what an operation leaves behind when it fails, how two parts hand over, anything the fix for which adds a route, a type, a row or a way to sign in. Do not pick one to make the review pass. Put the options and a recommendation to the owner, and fix the rest meanwhile.

A fix adds text the next reviewer reads fresh, and most findings of a later review are about the fixes for an earlier one. So after fixing, hold every section the fix touched to lasso:plan's "Before the review" list again, and when a fix adds a row, an interface or an acceptance item, run a round before the next clearing review.

When several plans by one author wait for review, hold the others to what the first one's review found before spending a review on them: the same author made the same kinds of mistake in each.

A plan whose Stakes line names nothing hard to take back gets one clearing review. Fix what it found, and build with the owner's agreement: its gates are the second look.

Stop after three clearing reviews of one plan. If the third does not pass, the findings are no longer converging: give the owner the count of blocking findings per review, what is still open, and the choice between building with the gates as the check and cutting the plan smaller.

## B. Review a gate

When `stack` has opened the pull request of a wave the plan marks with a gate, before the wave lands (rule 4).

1. Make a worktree of the wave's branch as `stack` left it, detached, since the wave's own worktree holds the branch: `git -C <repo> worktree add --detach <path> swarm/<plan>-<wave>`. For a wave that `stack` found no row to land in, make it of the base. From a cloud session there is no such branch: use the orchestrator's own, which holds the wave's rows ([RUNNER.md](../code/RUNNER.md), Landing from a cloud orchestrator).
2. Write the reviewer's brief from the gate brief in [BRIEFS.md](BRIEFS.md), into this plan's own folder: the acceptance items this gate covers, each with its check, as `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py items <plan> <numbers>` prints them, never copied by hand. The reviewer gets those and the branch. It does not get the rows' reports, the briefs or the diffs. Leave out an item that can be checked only once the wave has landed, such as one on staging: it is a gate of its own after the landing, on the base, before the next wave or the close, and the block under Results says so.
3. Run it as one row. The last gate is a clearing review, by `verifier-outside`. An earlier gate may be checked by `verifier`. A gate whose checks must touch the machine, such as one that starts containers, runs with `runs_in: host` and the `host` lab, with `prepare` and `copy` in its manifest; otherwise it runs in a container, which holds no credential and has no browser signed in as the owner, so a check that needs either is listed for them. The runner fails the row if any check failed.
4. Write a block under Results: the gate, the commit reviewed, and each item as pass or fail with the output that shows it. An item only a person can check is listed for that person.

A failed item goes to the row that carries it, as a fix round in `lasso:code`, with the reviewer's output as the evidence. Once `stack` has merged the fix into the wave's branch, review the gate again with a fresh reviewer session, in the gate's worktree moved to the new commit (`git -C <path> checkout --detach swarm/<plan>-<wave>`). Once the gate has passed, go back to `lasso:code`, step 6, which lands the wave.

A finding that the acceptance item itself is wrong, or that the approach cannot meet it, is a finding about the plan. Send it back to `lasso:plan`.

## C. Close the swarm

When the last gate has passed and its wave has landed, or the plan's stop conditions have ended the swarm.

1. Fill the Record table from `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py record <manifest>`, run for each wave's manifest. It prints each row's role, hours estimated and taken (every session summed, fix rounds included) and fix rounds, and last the dollars spent on building, reviews and gates, which go under the table; add its structure, and what failed and why from the reports. Fill the reviewers table: for each review, its role, and how many of its findings led to a change and how many were wrong.
2. Above the Record table, write the ratio of hours estimated to hours taken that `record` prints on its last line, over the whole swarm: for several waves, sum the hours of each. When the swarm's rows ran outside 0.5 to 2 times their estimates, add one line saying why. That line is what the next plan's author reads.
3. Sort each failure into one group: **specification** (the plan or brief was wrong or missing something), **misalignment** (rows built against different understandings), or **verification** (a check passed something broken, or was missing).
4. State the outcome above the table: every acceptance item as passed, or listed for the owner with the reason it has not.
5. Run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py clean <manifest>` for each wave's manifest. It removes the worktrees and branches of rows that landed and prints each it kept, with the reason; tell the owner which were kept and why. It removes nothing while a row of the plan is running, failed or waiting, or a gate has not run.
6. Run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py lasso <state folder>` once more, so Lasso has the swarm as it ended; what still waits on the owner is filed as an ask in Lasso with the `lasso:ask` skill.
7. Land the finished plan as a documents-only pull request. It only records what was done, so it needs no review. On the default branch it needs the owner's yes, unless a standing rule covers it (`lasso:code`, step 6). When the owner's preferences name a place for swarm records, add one line there linking to it, with the structure used and the count of failures in each group.

The record is how these skills get corrected. Change a rule in lasso:lasso only when the same finding shows in more than one swarm's record, since a single run is mostly noise.
