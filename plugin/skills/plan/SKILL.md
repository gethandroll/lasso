---
name: plan
description: Write a swarm's plan document in docs/plans, in two passes. First plan the work, then decompose it into rows and fit a team structure to each wave. Use when asked to plan or decompose work for a swarm, or when a swarm's review sends its plan back.
---

# Swarm plan

This skill writes `docs/plans/PLAN-<name>.md`, the document a swarm is run from. The cycle it belongs to, its words and the eight foundation rules are in [lasso:lasso](../lasso/SKILL.md). Read that first if it is not already in context.

The two passes are separate on purpose. The first settles what is to be true and how; the second cuts that into rows. Finish the first before starting the second: a plan cut into rows too early gets its goal bent to fit the rows.

Start the document from [PLAN-TEMPLATE.md](PLAN-TEMPLATE.md). Where the repository has its own plan form, keep that form and make sure it carries every section of the template.

## Before pass 1: question the request

Recommended whenever the owner is in the conversation: question them on the request before any scout is sent, one question at a time, each with the answer you would give, until nothing in it could be read two ways. Use the skill their preferences name for it, if they name one. A swarm multiplies whatever the plan gets wrong, and the cheapest place to find a wrong assumption is in their answers, before it becomes an acceptance item.

Carry what the answers settle into the Goal and the Acceptance list. What it leaves open goes under Unknowns. When they are not there to answer, say so at the top of the plan and list the questions you would have asked under Needs the owner.

## Pass 1: plan the work

### 1. Scout

Send scouts before writing anything: cheap, read-only agents that map the files the work touches, the seams between them, and the tests that already cover them (rule 5). Give each scout one question and the paths to start from. The scouts report; the orchestrator writes.

Done when every area the request touches has a scout's report naming its files and its tests.

### 2. Write the plan sections

1. **Goal.** What is true when the work is done, in one paragraph. Then the stakes: what in this work is hard to take back, and what a revert or a fix round puts right. The review is as strict as the stakes are high. Then what is out of scope, and the steps skipped, each with its reason (lasso:lasso, Departures).
2. **Acceptance.** Numbered items. Each names the check that prints pass or fail. An item only a person can check names the person and what they look at.
3. **Approach.** How the work is done, with the files it changes, drawn from the scouts' reports. Where two approaches were possible, say which was chosen and the one reason.
4. **Contract.** The shared sources of truth, and what changes in each: schema, types, the interfaces between parts, URLs, configuration.
5. **Unknowns.** Every question the approach rests on that nobody has answered. Each one ends in one of three ways: answered by reading the code, given to an explore wave in the decomposition, or listed under Needs the owner.
6. **Needs the owner.** Every decision, device check and release that waits on them.

Pass 1 is done when all of these are true:

- Every sentence of the goal is covered by at least one acceptance item.
- Every acceptance item has a check, or a named person.
- Every file the approach changes is named, and exists or is marked new.
- Every unknown has one of its three endings.
- A reader with only this document and the repository could say what done means.

## Pass 2: decompose

### 3. Decide whether to swarm

Write the verdict first: swarm or one agent, and why (rule 1). Choose one agent when the work fits one context, when its steps depend on each other in order, or when its parts cannot be given separate files. A swarm costs about three times the tokens of one agent for the same work, so the verdict says what that buys.

One agent is a complete decomposition: one row, and the plan goes on to review as it is.

### 4. Cut the rows

Cut along the seams the scouts found, into the fewest rows that work. A considerate cut looks after four parties:

- **The builder.** A row fits one context, at 45 minutes of session time or less (rule 7): no row on record has taken longer with its fix rounds counted. It can be built and tested without another unfinished row, against stubs in the contract if need be. Its hours come from the record, in step 6.
- **The integrator.** Every file a row may write has that row as its one owner (rule 3). A file two rows both need belongs to the contract, which the orchestrator builds alone as the first wave. The plan names who lands each row and in what order.
- **The reviewer.** Every acceptance item is carried by exactly one row, so a failing item points at one place.
- **The owner.** Their steps are gathered into as few sittings as possible, and no row waits on them that could wait on a stub.

Put the row most likely to prove the approach wrong in the first wave after the contract.

Order the work by what each step waits for: the Waves table's "Starts when" and each row's "Waits for". Do not put a wave, a gate or a sitting of the owner's on a day. A calendar is an estimate, it is wrong the day a row slips, and an agent reading it later cannot tell whether the plan or the calendar is out of date. Two kinds of date belong in a plan:

- **A date something was observed**, as in "read on Dec 4, 2026". It says how old a claim about an outside system is.
- **A date the work cannot move**, such as a store's deadline, a freeze or a launch already announced. It goes under Fixed dates, and a step or a stop that depends on it refers to it by name ("before the freeze").

Where a stop needs a last day ("gate 2 has not passed in time for the release"), that day is a cutoff under Fixed dates. Do not write "this week" or "tomorrow": they go out of date without showing it.

The owner keeps the dates. A date never narrows the plan's scope or defers a part of it: plan the whole request in dependency order, and let them choose what a release carries.

### 5. Fit a structure to each wave

Read the wave's shape from its rows and pick the structure. One plan may use several: an explore wave to settle an unknown, then rows to build.

| What the wave shows | Structure |
|---|---|
| The work fits one context, or its steps depend on each other in order, or one design must stay coherent | Solo |
| Rows with their own files behind a contract that can be fixed first | Contract and rows |
| An unknown, and a check that can tell a right answer from a wrong one | Explore and judge |
| A question that public web pages answer, whose result is a document | Research and check |

[STRUCTURES.md](../lasso/STRUCTURES.md) describes each structure, what it costs, where it is weak, and which roles staff it. Read the section for the structure chosen. Where two fit, take the cheaper and say so.

### 6. Staff and budget

Give each row a role from the list `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py roles` prints. No wave has more than four builders (rule 2). A row where no existing test states the rule, or one design that must stay coherent, goes to `builder-strong`; a row whose tests say pass or fail goes to `builder` (rule 5). Scouting the code and trying tests around a `builder-strong` row are `scout` and `explorer` rows in an earlier wave. The last gate's reviewer is `verifier-outside`, a fresh session that took no part; an earlier gate's may be `verifier` (rule 8). A row's lab and where it runs decide what pays for it: the owner's Claude plan, the default, on the machine the swarm is started on or in cloud sessions, or the lab's API credit for a row that names a lab with `credentials: gateway` ([RUNNER.md](../code/RUNNER.md), Labs).

Estimate three things separately, each from the record. Rows planned from memory were overestimated about four times, and the rows a plan names were about a third of the rows its swarm ran.

- **Each row's hours.** Run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py estimate --repo <owner/name>` for the repository being changed (its path, for one not on GitHub). A row's Hours is the 80th percentile for its role, with the median beside it, as in "0.51 (median 0.38)". Until a role has ten rows on record there, use 0.5 hours for a `builder` row, 0.6 for `builder-strong`, and 0.1 for an explorer or a reviewer.
- **How many rows will run.** Plan reviews, gates, their reviewers and fix rows run beside the rows the plan names. Budget and stops carries the line "Planned rows: N. Expected with reviews, gates and fix rows: about M", where M is N times the rows run per planned row that `estimate` prints. While it prints no ratio, use 3.6, read on Dec 7, 2026 from five plans that named 14 rows and ran 51.
- **Waiting.** A sitting of the owner's, a release, the lab's monthly cap or the owner's Claude plan coming back: list each wait the swarm has under Budget and stops, and give it no hours. Waiting is not row time, and the elapsed time it adds is not an estimate anyone has been able to make.

The 80th percentile sets a row's spending cap and its stop. When you tell the owner how long the work takes, give the sum of the medians, in agent-hours, and the waits by name. Never turn agent-hours into days.

Say what pays: the owner's Claude plan, the default, or the lab's API credit for the rows that name a lab on it, and so where each row runs ([RUNNER.md](../code/RUNNER.md), Where to run a row). Write the budget: hours per team from the rows' hours, each row's spending cap, the row-count line, the waits, and the conditions that end the swarm early.

Pass 2 is done when all of these are true:

- The verdict is written, with what one agent would do in the swarm's place.
- Every acceptance item is carried by exactly one row.
- Every file a row may write has exactly one owner, and every file two rows both need is in the contract.
- Every interface two rows both touch is spelled out in the contract.
- Every row can be built and tested without another unfinished row, or names the row it waits for.
- Every row is 45 minutes of session time or less, and its hours come from `estimate` or the figures for a role with fewer than ten rows on record.
- Budget and stops has the row-count line and lists every wait with no hours on it.
- No wave has more than four builders, and each wave names its structure and the row of the table that chose it.
- No wave, gate or sitting is put on a day. Every date in the plan is one something was observed on, or is under Fixed dates.

A decomposition that cannot pass the file or interface test is not divisible. Change the verdict to one agent and say why.

## Before the review

A plan review costs a reviewer's session and a turn of the owner's, and the first swarm planned this way needed nine. Most of what its reviewers found, the author could have found first.

First run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py lint-plan <plan>` and fix everything it prints, until it prints `sound`. It checks, without a model, that every acceptance item is carried by exactly one row, that no two rows of a wave own the same pattern, that no row is over 0.75 hours, and that no line puts work on a day; [RUNNER.md](../code/RUNNER.md) gives its rules. A reviewer's time then goes to judgement. An item that two rows carry on purpose, one for each side of a contract, says so in a sentence with the words "carried by two rows" and the item's number.

Then run `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py sweep-plan <plan> <repo>` against the base the swarm builds on, and carry what it prints into the plan before anyone reviews it ([RUNNER.md](../code/RUNNER.md) says what it reads). Three plans in a row failed their first review on facts it prints, each review costing a reviewer's whole session:

- **Names.** A name the Contract treats as existing that prints `new` or `near` is spelled as the code spells it, or marked new. A name it adds that prints `exists` is checked: it may already do what the plan would build.
- **Readers.** Each reader with `no owner` is either given to a row that owns it (it is in that row's Owns and its change in that row's work), or dismissed in a line of scratch with the reason the row's change cannot fail it. A test that reads a file a wave changes fails at that wave's gate if no row owns it.
- **Dependencies.** A package manifest and its lock file are owned by one row, in the first wave whose rows need a new dependency. A row of an earlier wave that needs one moves, or its dependency moves to the contract.

Then hold the plan to this list, and again to every section a later fix touches. Write one line per entry of the plan under each heading, in scratch, so that an entry skipped is an entry visibly missing; a list read through and nodded at finds nothing.

- **Each row's and gate's commands.** Take them from what `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py ci-commands <repo>` prints, the commands the repository's CI runs on a pull request. A row runs those its files touch; a gate runs all of them. A check CI runs that no row or gate ran stops the landing. A row has 60 minutes, after which the lab lets it only report, so a gate on a large plan puts its acceptance items and its full suites in separate verifier rows by default.
- **Each written-out command.** Run every shell command in an acceptance item against a result that is right and one that is wrong: an exit code, a `grep` or a `jq` test read backwards passes a plan review and fails nobody. Where the thing it checks is not built yet, run it on a fixture.
- **Each test a row will write.** Name the cases and what each one refuses. "Extended" is not a check.
- **Each operation of more than one write.** Say what is left when it stops between two of them, and what two of them racing leave. If the answer is not "nothing", make it one batch or say who cleans up and how the caller learns the id to clean.
- **Each thing kept on a device or against an account.** Say what happens to it when the person signs out, when a session ends without that, when another account signs in, and when the account is removed.
- **Each check a person makes by looking.** Say what they would see had it failed. Where the system recovers by itself (a session that signs in again with no touch, a failed callback that lands on the same screen), the screen looks the same either way, so name the log line or the saved state that tells them apart, and for a check that something does not happen, first show that it can.
- **Each thing the contract adds.** A new variable, route, table, message or field of an answer: find what in the repository lists every thing of its kind, and give each a line. A gate that wants a default for every variable, the router that mounts every route, the removal that empties every table, a test that compares a whole answer.
- **Each plan this one leans on.** A change another plan's orchestrator or row makes for this one is named in both plans, with the same wave in each, and the files it edits are free in that wave.
- **Each stub.** Every method that code already in the repository will call has a stub answer, so the contract lands green.
- **Each thing two rows use.** If rows in different waves both call it, it is the contract's, built before the first of them, however small.
- **Each existing test the change breaks.** Search the tests for the functions and screens the plan changes. Each one that must change has an owner.
- **Each wait.** A row that needs something done by a person, a release or another plan names it under Waits for, down to the step and not only the release that carries it.
- **Size.** A plan of more than about twenty acceptance items is cut into plans that are reviewed and built one after another. A reviewer's findings grow with the text, and every fix adds text. Cut by wave unless something better offers: each wave with its gate is a plan and a pull request of its own, and the next is reviewed while it builds, against what landed. An exploring wave is always a plan by itself, since what it finds rewrites the rest.

## Hand on

Put the plan on a branch and invoke `lasso:review` for the plan review. When it sends the plan back, a finding that is a choice about the design goes to the owner with a recommendation; do not settle it alone to get a pass.

Only when the clearing review has passed, open the plan as a documents-only pull request, in the way the repository lands plans, and ask the owner once, to agree to it and land it: one ask, with the pull request in its `lands` and the steps skipped in its summary. File that and each entry under Needs the owner with the `lasso:ask` skill, which says what to do when they have no Lasso. Building starts only after they agree.

When `lasso:code` writes a wave's manifest, it copies each row's Hours from the row table into the row's entry as `est_hours`, the 80th-percentile figure as a number. The ledger keeps it beside the hours the row took, and `lasso:review` scores the estimate at the close.
