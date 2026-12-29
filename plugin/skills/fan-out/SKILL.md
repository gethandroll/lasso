---
name: fan-out
description: Fan a broad question about the owner's own product out to several parallel agent sessions, one per lens (market and positioning research, product gaps and roadmap, landing and onboarding funnel audit, security audit, launch readiness), each briefed to come back with evidence, filed GitHub issues and one Lasso decision, then triage what they find. Use when the owner asks "what's missing", "where are we vulnerable", "is this wedge defensible", "does the landing page sell it", "run a security audit", "propose a roadmap", "what else is needed for launch", "research and scope and file issues", or wants agents to do discovery, audits or proposals on a product, even when they name only one of those. Not for one question that public web pages answer, such as how other tools set their prices (lasso:lasso), or for having people try the product (lasso:rehearse).
---

# Fan out discovery, audits and roadmaps

A broad question ("what's missing, what strengthens our wedge, where are we vulnerable?") answered by one agent comes back shallow and in one voice. Split it into lenses that can each be answered with evidence by its own session, run them side by side, and bring back work the owner can act on: issues they can prioritise and one decision per lens.

One document that public web pages answer needs no lens: it is a `researcher` and a `checker` row ([Research and check](../lasso/STRUCTURES.md)).

Run `python3 "<this skill's base directory>/../../scripts/lasso_settings.py" <repository folder>` first and follow the owner's preferences and their rules for the repository. With no `lasso` there, do [Without a Lasso](#without-a-lasso) in place of the steps below. In a thread of a Claude project, Lasso's tools stand in for that setting.

Use `lasso:coordinate` for how to start, brief and follow sessions, and `lasso:ask` for filing.

## 1. Split the question into lenses

Pick the lenses the question needs. These four covered a pre-launch "research, roadmap, proposals and a security audit":

| Lens | Answers | Lasso plan |
|---|---|---|
| Wedge research | Who pays, is the promise a reason to switch, what is hard to copy, where are we exposed, which moves strengthen it | `<repo>/wedge-research` |
| Gaps and roadmap | What a launch visitor hits with no issue, why people stop after a week, themes for launch and the next 90 days, what to cut | `<repo>/roadmap` |
| Funnel audit | Does the landing page sell the wedge in 5 seconds, where does onboarding lose people, the shortest path to the product working on a phone | `<repo>/onboarding-audit` |
| Security audit | Isolation between people, auth, the runtime, the agent surface, infrastructure, known accepted risks | `<repo>/security-audit` |

Other lenses fit other questions: a launch readiness check (what launch needs that has no plan or isn't built), a cost audit, an accessibility audit, a competitor teardown. Keep the lenses from overlapping, and name the sister sessions in each brief so each leaves the others' topics alone and notes where they meet.

Answer quickly inline what a few reads can settle ("where does the per-person storage plan stand?"). Fan out only what needs hours of evidence.

## 2. Brief each lens

`references/lenses.md` has a full brief per lens. Every brief has:

1. **The question in the owner's own words**, quoted, so the session tests their framing instead of rewording it.
2. **Sources, named:** the owner's notes, where their settings say these are, the repo read-only on the integration branch, open and recently closed GitHub issues, the Lasso plans, the live product on staging with a test account, and primary sources on the web, dated, from the last six months (`last30days` for recent chatter, Product Hunt's search for similar launches).
3. **Numbered questions to answer with evidence.** Each claim carries its source; each finding its reproduction or screenshot.
4. **The output contract:**
   - the full write-up where it belongs: a dated research note among the owner's notes, a doc in the repo as a docs-only PR (the coordinator lands it), or a private artifact page for something visual;
   - one GitHub issue per concrete finding or proposal, deduped against open issues first (comment on an existing one rather than duplicate it), labelled with priority (P1–P3) and a `phase:` label, with cost in agent-hours and the owner's minutes;
   - one Lasso idea plan for the lens, linking the write-up and the issues, with **one** decision ask ("which moves to pursue", "which fixes before launch", "agree the roadmap's priorities").
5. **Rules:**
   - Read and report; change no code, no landing page, no existing notes. Fixes get their own plans once the owner has chosen.
   - Use test accounts made for the run and remove them after. No real personal data in any page, issue or note.
   - Coordinate before any active test on a shared environment (another session may be load-testing it).
   - For a security lens: critical and high findings go to the owner at once (a Lasso decision and a `security` issue at P0/P1, short on exploit steps); medium and low as issues. Each finding has a severity, a reproduction, an impact and a fix.
6. **Report in under 12 lines:** the verdict, the top three findings or moves, and the issue numbers.

Start them in one batch, each in a fresh context, with a short chapter title for the batch.

## 3. While they run

- Pass on what one lens finds that a running session should act on now (a landing fix to the landing session), as a message to that session.
- Land their docs-only PRs as they come.
- Keep their Lasso plans at stage `idea` until the owner decides. The decisions are the owner's.

## 4. Bring it back to the owner

When the lenses report, give them one view, not four reports:

1. The verdict in a line per lens.
2. Where they agree, since findings two lenses reach separately are the strongest.
3. What needs them: each lens's one decision, in the order they matter, with your recommendation.
4. What you did with the rest: issues filed, docs landed, findings passed to sessions.

## 5. After they decide

- Each chosen move or fix becomes a plan (`put_plan`, then a planning session) or joins an existing one. Link the issue to the plan.
- Close the lens's decision ask with their answer, and its plan once its issues have homes.
- Leave what they didn't choose as issues at their labels; don't keep asking.

## Without a Lasso

The sessions above are followed, and their decisions kept, in the owner's Lasso. Without one, say so in one line and answer the question this way:

1. **Split it** into at most four sides, as in step 1, and sort them. Name them to the owner in one message, with what each will cost them.
   - **Public web pages answer it** (the market, competitors, prices, what a launch usually needs): a `researcher` row and a `checker` row, [Research and check](../lasso/STRUCTURES.md). Two such rows cost $1.60 at list price once.
   - **Their own code or product answers it** (what is missing or broken, security): no web page knows. Read it yourself, change nothing, and give the file and line, or the steps, for each finding.
   - **Only a person trying it answers it** (where a new user gets stuck): offer `lasso:rehearse`, and leave it out until they say yes.
2. **Start with what you can read yourself.** Then write one plan with `lasso:plan` for the sides that need the web: one wave when there are several, at most four rows at a time, each checker after its researcher. The owner agrees to it before a row starts. If they would rather go slowly, take one side after another.
3. **Bring it back** as in step 4, in the chat: a line for each side, where they agree, what you did not look at, and then one decision at a time, with your recommendation. File GitHub issues only if they say so.
