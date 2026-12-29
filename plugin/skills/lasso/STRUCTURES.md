# Structures

The four structures `lasso:plan` chooses between when it fits a structure to each wave. Each section says what the structure is, what in a plan calls for it, what it costs and where it is weak. Costs are relative to one agent doing the same work and are estimates from the studies in [EVIDENCE.md](EVIDENCE.md), not measurements on the owner's rows.

**Support** says how well the fit is backed:

- **Measured:** a controlled study compared this structure with another on similar work.
- **Reported:** a team described using it, with no comparison.
- **Reasoned:** it follows from the foundation rules, and nobody has tested the fit.

## Solo

One agent does the work. This is who builds a wave, not how much review it gets: [lasso:solo](../solo/SKILL.md) is the light cycle, for small changes that are easy to undo and need no plan.

- **Staffed by:** this session, which needs no manifest, or one `builder` row. A design that must stay coherent, because one design runs through all its parts and they cannot be given separate files, is one `builder-strong` row. Scouting the code and trying tests from the acceptance list around it are rows of their own in an earlier wave, a `scout` and an `explorer`, and what they report goes into its brief.
- **Fits when:** the work fits one context, or each step needs the result of the one before it, or one design runs through all of it.
- **Cost:** 1, plus the earlier wave's cheap rows. **Time:** the sum of the steps.
- **Weak at:** work too long for one context, where it drifts or compacts. The one row is the bottleneck by design.
- **Support:** measured. One agent matched subagents at equal cost on repository building, and every multi-agent variant did worse on sequential reasoning. Handing planning and research to a cheap model was the most efficient delegation in the Cohere study.

## Contract and rows

The orchestrator builds the contract alone. Builders then take one row each, in their own worktrees, and a verifier checks the wave's branch at each gate before it lands, with `verifier-outside` in a fresh session at the last one.

- **Staffed by:** a `builder` or `builder-strong` row per row of the plan, then a `verifier` row at each gate and `verifier-outside` at the last. A gate whose checks must touch the machine, such as one that starts containers, runs with `runs_in: host`.
- **Fits when:** the plan passes its ownership tests: every file has one owner and every shared interface is in the contract.
- **Cost:** about 3, and up to 7 with a strong model on every row. **Time:** the contract, then the longest row, then the gates.
- **Weak at:** a contract that turns out wrong. Every row built against it is then wrong in the same way, so the contract is worth the orchestrator's best effort and a check of its own before the rows start.
- **Support:** measured for the parts. Central coordination helped parallelizable work, conflicts over shared files were the largest failure group, and gains stopped at about four builders. Reported as a whole by Cursor, as planners, workers and a judge.

## Explore and judge

Several explorers attack the same question separately and do not see each other's work. Each ends by naming the belief it is least sure of and a test for it. A judge that took no part reads every attempt, reruns the checks that decide it and picks an answer or sends the question back. The answer then becomes the input to a plan for one of the other structures.

- **Staffed by:** two to four `explorer` rows, each in its own throwaway worktree, and one `judge` row that waits for them and reads their worktrees.
- **Fits when:** nobody knows the approach yet, and a check exists that tells a right answer from a wrong one: a failing test, a benchmark, a reproduction of the bug.
- **Cost:** the number of explorers plus the judge, for each round. **Time:** one explorer's run plus the judge's.
- **Weak at:** questions with no check. With nothing to rerun, the judge is one more opinion from a similar model.
- **Support:** measured once, on math proofs and not on code. The AMS prover solved 78% of 23 problems against 35% for an independent swarm. Vary the explorers by model family or by starting brief, since identical ones tend to land on the same idea.

## Research and check

A researcher writes one document from public web pages, with a list of its sources. A checker that took no part opens every source and refuses each claim its page does not support.

- **Staffed by:** a `researcher` row for each document, and a `checker` row for each, with `after` naming the researcher and the same worktree. Both name a lab that reads the web ([RUNNER.md](../code/RUNNER.md), Rows that read the web). The checker's brief is in lasso:review's [BRIEFS.md](../review/BRIEFS.md).
- **Fits when:** public pages answer the question and the result is a document. A broad question about the owner's own product, answered with issues and a decision for them, is `lasso:fan-out`.
- **Cost:** about 2. **Time:** the researcher's run plus the checker's.
- **Weak at:** what the pages leave out. The checker shows that a claim follows from its source, not that the source is right or that a better one was missed.
- **Support:** reported. In three documents made this way for one project on 2026-12-25, nearly every quote held, and what the checkers refused was the writers' own summaries, counts and superlatives. Two of the three were corrected and never checked again. In a rehearsal the same day, one document of 21 claims from four pages, the checker refused both false claims planted in it and passed the rest; the two rows cost $1.60 at list price.

What the checker refuses goes to the researcher as a fix round, and a fresh checker then checks the whole document, since a corrected sentence is a new claim. A refused claim stays refused until its text or its source changes, or the owner clears that version of the document. A claim it could not open gets another source or is dropped, or the owner clears the version.

## Structures left out

- **Independent swarm, pick the best.** Several agents attempt the whole task and one result is chosen. With no check between them it amplified errors about 17 times in one study. Explore and judge is the same idea with the check added.
- **A large group on a shared board.** It won on 14 of 18 tasks in the AMS study, and it is also the setup in which agents converged on the same wrong answer. It is left out until a swarm here tries it on a tightly coupled wave. EVIDENCE.md records the disagreement.
- **Assembly line.** Design, build and test as separate stages for one stream of work. The stages are already in every structure above: the plan is the design, and the verifier is the test.

## What would improve the fit table

The fit table in `lasso:plan` chooses by three things read from the plan: whether the work fits one context, whether its files divide, and whether a check exists. No study says these are the right three. Each plan's Record section names its structure and how its rows went, and those records are the evidence for changing the table.
