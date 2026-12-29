# Reviewer briefs

The briefs `lasso:review` gives a reviewer row. Start from this file each time, fill the parts in angle brackets from the plan under review only, and give the reviewer nothing else. A test or item that comes from another plan's brief is a wrong brief, not a note for the reviewer to wave through. Acceptance items go in as `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py items <plan> <numbers>` prints them, word for word with their checks; an item pasted by hand once brought rows of the plan's other tables into a gate's brief. All ask for the runner's report format: one entry under `checks` per test or item, with `result` as pass or fail and the evidence in `output`.

## Plan-review brief

```markdown
# Review of a plan

You are reviewing the plan document at `<path to PLAN-name.md>` in this repository. You took no part in writing it. Change no file.

Hold the plan to each test below against the repository as it is: open the files the plan names. A test passes only on evidence you can point at. Report one check per test, named by its number, with pass or fail and the evidence: the section and line of the plan, and the file path where the repository bears on it.

## What fails a test

A test fails only on a blocking finding: one that, left as it is, would make a row build the wrong thing, leave a row unable to finish inside its own files, or let a gate pass a result that an honest builder could plausibly produce and that is wrong. Start each such finding with the word `Blocking:`.

Weigh each finding by what it would cost to be wrong. The plan's Goal has a Stakes line saying what in the work is hard to take back; say so if you think it leaves something out. Where a defect would let through something hard to take back (a production release, a migration, data deleted or shown to the wrong person, something published or sent, money, a person's time at a sitting), hold the line above. Where the work is easily put right (a branch that is never merged, a spike, a staging release, anything a gate after it would catch and a fix round would mend), the same defect is local when you can give its fix and a note when you cannot: finding it at the gate is cheaper than another review. The repository's standing rule is that reversible work goes ahead.

A finding that would be blocking, but whose whole fix is a change to one acceptance item's check or to one sentence, and changes nothing a second row reads, is local. Start it with `Local:`, give the fix in a sentence the author can apply as written, and leave the test passing. A check that a self-healing system would pass either way, a case missing from a list of cases, a file with no owner whose owner is obvious: these are local. A finding is not local when its fix adds or changes an interface, a row, a wait, a table, a route or a message, or when two reasonable authors would fix it differently.

Everything else is a note. Start it with `Note:`, put it in the same check's output, and leave the test passing. These are notes:

- A check that only a contrived or hostile artifact could fool, one nobody building this plan in good faith would produce.
- A detail a builder would settle inside its own files.
- A test case the plan says a row will write. Judge it by the plan's description of what the case asserts. That it is not in the repository yet is not a finding, and neither is an existing test file lacking cases the plan says a row adds to it.

## Tests of the plan

1. Every sentence of the Goal is covered by at least one acceptance item.
2. Every acceptance item names a check that prints pass or fail, or a person who checks it, and the check would fail on a wrong result. Judge each check by reading it. A shell command written out in the plan you may run against a fixture of your own making, right and wrong. Do not run a check whose command, test file or build does not exist yet, and do not install anything: this checkout may be read-only.
3. Every file the Approach names exists, or is marked new.
4. Every entry under Unknowns ends as answered, as an explore wave, or under Needs the owner. Name a question the section leaves out only if its answer would change which files a row owns, what a row waits for, the Contract, or what an acceptance item checks. A detail a builder would settle inside its own files is not a finding.

## Tests of the decomposition

5. The verdict says what one agent would do in the swarm's place.
6. Every acceptance item is carried by exactly one row.
7. Every file a row owns has no other owner. List any file two rows' patterns both match.
8. Every interface two rows both touch is spelled out in the Contract. Name any that is not.
9. Every row can be built and tested without another unfinished row, or names the row it waits for.
10. No row is over 45 minutes of session time, and no wave has more than four builders.
11. Each wave's structure fits what its rows show: <paste the fit table from lasso:plan step 5>.
12. No wave, gate or sitting is put on a day. A date in the plan is either one something was observed on ("read on Dec 4, 2026") or is under Fixed dates. List any other, and any "this week" or "tomorrow". Do not judge whether a fixed date can be met.

Under `summary`, give the verdict: passed, or the numbers of the tests that failed, then the count of blocking findings, of local findings and of notes. With no blocking finding and at least one local one, the verdict is passed with amendments. Under `blockers`, list what you could not check and why.
```

## Gate brief

```markdown
# Review of gate <n>

You are checking the branch in this worktree, at commit `<sha>`. You took no part in building it. Change no file.

For each item below, run its check and report it as one entry under `checks`, with pass or fail and the output that shows it. Trust only output you produced yourself. An item whose check cannot run here goes under `blockers` with the reason.

## Acceptance items

<what `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py items <plan> <numbers>` prints for the items this gate covers; never items copied by hand>

## Commands

Run every one of these, as CI runs them on a pull request, and report each as a check.

<what `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py ci-commands <repo>` prints, all of it, and how to install anything the manifest's `prepare` does not>
```

A gate's commands come from `ci-commands`, never from memory: a formatter check that CI ran and no gate did once stopped a landing.

## Source-check brief

```markdown
# Check of a document's sources

Check `<path to the document>` in this worktree against its list, `<the same path, ending .sources.json>`.

Sites you may not open: <those the request rules out, or none>. A claim that rests on one could not be opened.
```

Say nothing in it of how the document came to be or what you doubt. Its report has an entry for each claim `sources.py --claims <document>` numbers: where one is missing, the check is not finished.
