---
name: solo
description: The light cycle for a small change that is easy to undo. One agent builds it from a written brief, and one fresh agent reviews it, with no plan document. Use when the owner says "solo", "light version" or "just fix this", or when a bug fix or small feature fits one builder and a revert would put it right. Not for anything that touches money, sign-in, permissions, stored data, a migration, something sent or published, or an interface others rely on, which gets the full cycle (lasso:lasso).
---

# Solo

One builder, one written brief, one fresh review. It is the cycle in [lasso:lasso](../lasso/SKILL.md) without the plan document, the plan review and the owner's agreement to a plan. What stays is what catches faults: acceptance written before the code, and a reviewer who took no part.

The full cycle is the default. A change earns this one by passing the test below.

**Solo the cycle and Solo the structure are two things.** In a plan's Waves table, Solo says that one agent does a wave's work ([STRUCTURES.md](../lasso/STRUCTURES.md)). A plan with one builder still runs the full cycle when its work is hard to take back.

Run `python3 "<this skill's base directory>/../../scripts/lasso_settings.py" <repository folder>` first and follow the owner's preferences and their rules for the repository. A rule of theirs that is stricter than this skill wins.

## 1. Test the change

Read the code before choosing: the files the change touches, what calls them, and the tests that cover them. Then all three of these must hold:

1. **One builder fits.** The work fits one context, at 45 minutes of session time or less.
2. **It is easy to undo.** Reverting the pull request puts everything right, with nothing left behind in data, in another system or with a person.
3. **It is settled.** The request can be read only one way, and no choice about the design is left for the owner. One question that they answer in the chat settles it; a list of them is a plan.

Use the full cycle, however small the change, when it touches any of these:

- money: prices, billing, plans, or what someone is charged or given free
- sign-in, sessions, permissions, secrets, or who can see what
- stored data: its shape, a migration, a deletion, or a job that rewrites it
- anything sent or published to people: an email, a notification, a post, not the text on a screen
- an interface that other repositories, or people outside, already rely on

The number of lines is not the test: one line can change a price. When you are unsure, use the full cycle.

A step that takes a handful of tool calls, ends in no pull request and touches nothing on that list needs neither cycle. Do it. A step that does touch it, such as deleting records or changing a live price, waits for the owner's yes, however few calls it takes.

## 2. Write the brief

Write it before any code. It is the pull request's description later, so it has one home and nothing to copy into a document.

```markdown
## Goal
<what is true when this is done, in a sentence or two>

## Why solo
<one line for each of the three tests, with what you read that shows it>

## Acceptance
1. <what must be true>. Check: <the command or test that prints pass or fail>

## Files
<the files it changes, and the tests that cover them>

## Out of scope
<what you noticed and leave alone>
```

With a Lasso, find the change's plan or put one with `put_plan` at stage `building`: the goal as its `summary`, and a `now`. The owner's request is the go-ahead to build, so file no ask to agree to the brief.

## 3. Build it

This session builds it, or one session or subagent that is given the brief and nothing else. Work on a branch of its own, in its own worktree. For a bug, write the test first and see it fail. Run the tests for the files you change as you work.

Open the pull request with the brief as its description. Merge nothing yet.

**Move up when the change stops passing the test.** If the work reaches something on the list above, needs a choice about the design, or outgrows one builder, stop. Tell the owner in one line, put the Lasso plan, if there is one, back to the stage that is true, and start `lasso:plan` with what you learned. The branch is input to that plan, not a reason to skip it.

## 4. Have it reviewed

One reviewer, in the role [`verifier-outside`](../code/roles/verifier-outside.md): a fresh session or subagent that saw none of the work. A fork of this session is not fresh. If you can start neither, stop and report that the change waits for a reviewer; never review it yourself. The reviewer gets the gate brief in [BRIEFS.md](../review/BRIEFS.md) and nothing about how the change came to be:

- the exact commit
- the Acceptance list, word for word from the brief, since there is no plan for `swarm.py items` to print it from
- the commands `${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py ci-commands <repo>` prints
- two items more, since no plan review has tested the brief:
  - "The diff against `<base>` touches none of these", with the list from step 1
  - "The acceptance list misses nothing that matters. Read the whole diff and what calls it, and name each fault or forgotten case with the file, the line and what goes wrong"

If the first of those two fails, move up to the full cycle. If another item fails, fix it and have a **new** fresh reviewer check the whole list at the new commit, never the one who found the fault. A second failed review means the change was not small: move up.

## 5. Land and record

A commit pushed after the review is not reviewed. Once the review has passed and CI is green on that same commit, land it as Landing in [lasso:coordinate](../coordinate/SKILL.md) says: under a standing rule that covers it, or on the owner's yes to a land ask. File that ask only now, so they are never asked about work that may still change. With no Lasso, ask in the chat.

The record is the pull request. Add to its description:

```markdown
## Review
Solo. <passed>, at `<commit>`, by a fresh `verifier-outside`. <Any earlier review: what failed and what fixed it.>
Skipped: <any step of this skill you left out, and why; or nothing>
```

With a Lasso, move the plan to `done` with its `landing` and a last `now`. Tell the owner of any step you skipped: a light cycle made lighter without a word is how reviews stop happening.
