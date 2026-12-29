---
name: lasso
description: The way in to Lasso. Takes what somebody wants done, picks how agents should do it (a small change, a swarm's build, research from the web, a rehearsal, a broad question) and starts it. Use for "/lasso:lasso", "swarm this", "swarm mode" or "get agents to…", when somebody describes work for agents without saying how, and when another lasso skill or a brief sends you here for the shared rules.
argument-hint: "[what you want done]"
---

# Lasso

**Sent here by another lasso skill, or by a brief?** Skip to [For every stage](#for-every-stage). The part before it is for a person who comes with a request, or with none.

## The way in

**1. Read their settings.** Run `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/lasso_settings.py" <repository folder>` and follow the preferences and rules it prints. If it says there is no settings file, start `lasso:setup`, keep their request, and come back to it afterwards. If it names a fault in the file, tell them which and stop. They have an **inbox** when the settings have a `lasso.url`. In a thread of a Claude project, its instructions stand in for the file, and Lasso's tools for `lasso.url`.

**2. Find the request:** what they typed with the command, or else work they described in this conversation that is not done yet. Setting Lasso up is not such work. If there is neither, ask this, in their language, and end the turn:

> What would you like done? For example: "add comments to the tasks, with an email when somebody replies", "fix the typo on the sign-up page", "find out how other tools price their team plans", or "try this as a new user would before we release it".

Never answer with a list of skills, stages or structures. If the request could be read as two rows of the table below, ask the one question that settles it.

**3. Choose.** A cycle they name is their choice: "swarm this: …" is the full cycle, or Research and check when it is a question for the web, also where `lasso:solo` would do, which you then offer in the line of step 4. Otherwise judge by the work, and take the first row that fits.

| What they want | What you start |
|---|---|
| Something a few steps settle, with no pull request: a look, a quick answer | Do it now, with no cycle |
| To carry on with a plan already in `docs/plans/` | The stage it is at, by [The cycle](#the-cycle) |
| Several separate pieces of work run or followed, or a coordinator. The parts of one feature are one piece | With an inbox, `lasso:coordinate`. Without one, [one piece at a time](#without-an-inbox) |
| Their product tried as people would meet it | `lasso:rehearse` |
| A broad question about their own product, with several sides, such as "what is missing before launch?" | `lasso:fan-out`, which also says what to do without an inbox |
| A question that public web pages answer | `lasso:plan`, for one wave of Research and check ([STRUCTURES.md](STRUCTURES.md)): one agent writes the document, another checks each source |
| A small change that is easy to undo | `lasso:solo`, whose first step tests that it is one |
| Anything else to build or change | The full cycle, from [The cycle](#the-cycle) |

**4. Say it in one line, then start.** Give what you chose and why, in plain words, so that they can correct you: "I'll have several agents build this from a plan you agree first, since its three parts don't share files." Do not wait for an answer: each cycle asks where it needs one.

Where one agent would do as well, say in that line what it would do instead, and recommend it (rule 1): "One agent can do these in turn, for about a third of the cost, since each step needs the one before." For a question that a few pages settle, that is you, reading them now and answering here with links. For a build, it is a plan with one row.

Agents that run as cloud sessions, the only ones that read the web, are started with a `create_session` tool. If the choice needs them and this session has no such tool, say so before planning: they can go on in a session at claude.ai/code, or have one agent do it here.

### Without an inbox

Only following several sessions at once needs one, so never refuse the work. Say in one line that you take one piece at a time, and that the list is kept in this chat alone. Put the pieces in the order they depend on each other, choose for the first as above, and carry it to its end. Then say what is next, and go on with it. If they named no work, ask the question in step 2.

## For every stage

A swarm is an orchestrator, builders, and reviewers who took no part in what they review. The orchestrator is the session reading this: Fable at medium effort. It plans, briefs, starts rows and lands their work, and writes no feature code. A row runs as a Claude Code cloud session or in a lab, by the owner's settings unless its manifest says.

**The owner** is the person the swarm works for. Before the first stage, run `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/lasso_settings.py" <repository folder>`. It prints their settings: their name, where rows run by default, their caps, how they work (`preferences`), and their rules for this repository. Follow the last two as you follow this skill. When a stage stops for a setting that is missing, tell them which.

### The cycle

A swarm is run from one plan document, `docs/plans/PLAN-<name>.md` in the repository being changed. The document circulates: each stage reads it, does its work, and writes its own sections back. Nothing a later stage needs lives only in a conversation.

| Stage | Skill | Reads | Writes to the plan |
|---|---|---|---|
| Question the request (recommended) | The owner's own skill for it, if their preferences name one | The request, with the owner | Nothing. Its answers are what pass 1 is written from |
| Plan the work, then decompose it | `lasso:plan` | The request and the code | Goal, Acceptance, Approach, Contract, Unknowns, Needs the owner, then Decomposition |
| Review the plan | `lasso:review` | The plan and the code | Plan review |
| Build | `lasso:code` | The reviewed plan | Amendments |
| Review each gate, land what passed, then close | `lasso:review` | Acceptance and the wave's branch | Results, Record |

Four things move the document from one stage to the next:

- **Planning to building:** the plan review has passed and the owner has agreed to the plan.
- **Building to review:** every row of the wave has ended `done`, and `swarm.py stack` has merged them into the wave's branch and opened its one pull request.
- **Review to landing:** the gate has passed on that branch. Then the wave lands on the base, and not before. A wave the plan marks with no gate lands without one.
- **Review back to planning:** a finding that the plan itself is wrong. The plan is corrected in its own sections, and the correction is listed under Amendments.

A request that names a stage goes straight to that skill. A bare "swarm this" starts with the questions when the owner is in the conversation, and at `lasso:plan` when they are not.

**A small change takes the light cycle, [lasso:solo](../solo/SKILL.md):** a brief and one fresh review, with no plan document. It is only for work that fits one builder, is easy to undo and leaves no design choice open. Anything that touches money, sign-in, permissions, stored data, a migration, something sent or published, or an interface others rely on runs the cycle above, even with one builder.

**Departures from the full cycle:** the plan, or the brief a coordinator writes, names each step that is skipped, and why, in one line each: "Skipped: the gate after wave 2, since that wave changes only text." The ask they agree to repeats those lines. A step dropped later is told to them when it is dropped.

### Words

- **Plan:** the document above.
- **Contract:** the shared sources of truth every builder reads and none edits, such as the schema, the types, the interfaces between rows and the table of who owns which files.
- **Row:** one agent's share of the plan, with its own files.
- **Wave:** rows that run together and land together.
- **Wave's branch:** the wave's rows merged into one, on top of the base: what its one pull request lands.
- **Brief:** what one row's agent is given. It is everything that agent knows.
- **Gate:** a reviewer's check of a wave's branch, before the wave lands.

### Foundation

These eight rules are the baseline for every stage. Each stage's skill says which of them it carries and how. Each rule rests on published measurements, which are in [EVIDENCE.md](EVIDENCE.md) with their sources, their limits and the points where sources disagree. Read that file before changing a rule or when the owner questions one.

1. **One agent is the default.** A swarm has to earn its cost: fan out only work that is hard, long and cleanly divisible, and state what one agent would do in its place.
2. **Small teams.** At most four builders at once.
3. **One owner per file.** Every file a row may write belongs to that row alone, each builder works in its own worktree, and integration has a named owner.
4. **Verify the integrated result.** A reviewer checks the wave's branch, its rows merged, against the acceptance list before it lands. A row that passes alone has proved nothing about the whole, so any branch that collects several changes, reviewed or not, gets one fresh review as a whole before it is handed on; a swarm's last gate is that review. Tests run once, at the stage that owns them: a builder runs those for the files it changed, the final review runs everything, and nobody repeats a suite that passed on the same commit.
5. **Strong models lead and build; cheap models scout.** Planning research and exploration go to the cheap model. Implementation stays with a strong one.
6. **Rows report to the orchestrator, in a fixed format.** Builders learn about each other's work from the contract and from what has landed.
7. **Fresh context beats a long one.** A row that needs its context compacted twice is too big: stop it and split it.
8. **A reviewer took no part, and the one that clears starts fresh.** Every reviewer is a fresh session that took no part in the work and is given only what it reviews. Whoever found a fault may check its fix, but that check clears nothing. The review that clears a plan for building, and the review of the last gate, go to `verifier-outside`: Opus at medium effort, in a session that saw none of the work, given only the branch and the acceptance list. For a plan, `plan-reviewer` runs the rounds and `verifier-outside` clears. A reviewer of the author's family shares the author's blind spots, and that is accepted for reliability: the other family's reviewer failed 36 of 41 rows on usage limits and on a sandbox that could not run a browser, and a review that does not run clears nothing (decided on Dec 7, 2026).

[STRUCTURES.md](STRUCTURES.md) describes the four team structures a wave can take and which roles staff each.
