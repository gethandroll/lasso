---
name: ask
description: Silently file what waits on the owner, or what an agent still owes, in Lasso, the one store of their work in motion. Use when a reply ends with a question for them, lists things left open or not done, sets something aside as out of scope or a follow-up, promises to do something later, or admits something was not checked; when they answer in the chat something that was filed, so it is closed there; and whenever the lasso Stop check holds a session.
---

# File it in Lasso

Lasso holds plans, their units and the asks that wait on the owner. They answer from their phone with buttons. A loop that lives only in a chat is lost when the session closes, so every loop goes here before the turn ends.

Lasso's tools (`file_ask`, `put_plan` and the rest) are its MCP server's. The owner's settings say if they are reached another way: `python3 "<this skill's base directory>/../../scripts/lasso_settings.py" <repository folder>` prints them, with the owner's preferences and their rules for the repository, which you follow. Read a tool's signature before the first call. If this session cannot reach Lasso's tools, leave the loop in your reply as it is.

**The owner may have no Lasso:** their settings then have no `lasso`. File nothing. Say each open loop in your reply, a decision with its options and the one you recommend, and end the turn with it. For a swarm, keep it in the plan's state as well, with `swarm.py ask` ([RUNNER.md](../code/RUNNER.md), Without a Lasso). Nothing below applies.

## Work silently

Lasso is kept in the background. Filing, editing and closing never appear in your reply: no line saying what you filed, closed, skipped or found nothing to do, and no mention of Lasso or of the Stop check. Your reply reads exactly as it would without Lasso.

Two exceptions:

- **They mention Lasso first** in their message (or their inbox, an ask, a plan there). Then answer them about it plainly.
- **They defer something** ("later", "not now", "remind me", "park that"). File it, and confirm in one short line that it is in Lasso, so they know it will not be lost.

When the Stop check holds your turn, do what it asks, then end the turn by repeating your last message unchanged.

## What goes where

| In your reply | File it as |
| --- | --- |
| A closing question (`Next: …?`), or a decision listed for them | `file_ask`, type `decision` |
| A step that needs their hands, a device or their sign-in | `file_ask`, type `sitting` |
| Something noticed and set aside ("separately", "out of scope", "worth a follow-up") | `put_plan` with stage `idea`: it lands in their backlog |
| A promise ("I'll … once …") or an admission ("I did not confirm …") | `put_unit` with `owes`: what is owed and what it waits for. The Stop check passes a promise that names the same numbers as its `owes`, or shares at least three words with it |

## Steps

1. **Find the plan.** `list_plans` and pick the plan this work belongs to. Keys are words joined by `/`: a plan is `<owner>/<repo>/<plan>`. When none fits, `put_plan` one first (matching the real human/session name, up to 100 chars, at the stage it is really at). If this session works on an existing plan of this checkout's repo, bind it with `lasso_bind` (or `lasso.py bind --plan <key>`) so its restarts stay on the same plan; in a worktree the session made after it started, pass `folder`, the worktree's absolute path. The binding is this session's own; a plan of another repo is refused.
2. **Look the key up before writing.** `get_plan` shows the plan's units and open asks. An ask's key is `<plan key>/<short-name>`. If the same ask is already there, file it again under the same key, which edits it; never file a second one.
3. **Write the ask so they can answer in seconds.**
   - `stated_name`: the agent you are, in a word or two ("Claude Code"), each time you file, an edit included. Agents share one key into Lasso, so their card shows this name as your own word, not as checked.
   - `question`: one sentence, their words, enough to answer with no other context.
   - A decision has 2 to 4 `options`, each a label of six words or fewer, and `recommended`: the index of the one you would pick. Put the reason in that option's `detail`.
   - A sitting has no options. Say exactly what they do, and set `surface` (e.g., `GitHub`, `Mac`, `Cloudflare`, `iPhone`) so related tasks batch together. Set `due` (YYYY-MM-DD) only when there is a real day it must be done by: they are told the day before, and of no other task.
   - `minutes`: their time, honestly. `where`: `phone`, `desk` or `device`.
   - `closes_when`: what proves it done, such as a pull request merging.
   - `on`: the plan, and a `wave` or a `unit` when it holds up only that.
   - `summary`: what they need to know to choose, in a few sentences. `prompt`: what a new session would need to go deeper.
   - A decision's `summary` is at least 80 characters, which Lasso enforces. It holds what is being decided, what each option leads to, and what you recommend and why, written so someone who has not seen the session can choose from it alone.
   - Every decision carries `why` (at most 500 characters: why it is asked now), `risk` and `undo`:
     - `risk` is how much is at stake if the choice is wrong: `low`, `med` or `high`.
     - `undo` is how the choice is taken back: `easy` (a revert or a setting), `hard` (work or a release to take back) or `never` (sent, published, deleted or paid).
   - **Something they must look at or watch goes on the ask.** When the choice is about how a thing looks or moves (a layout, a mockup, a before and after, a film of an animation), attach it: they answer from what is on the card, and a path or a link into your session is nothing to them. `python3 "<this skill's base directory>/../../scripts/lasso.py" attach --key <plan key>/<file name> <path>` sends a file on disk without reading it into your context and prints the attachment; put that in `attachments`, first the one to look at first. The card shows the first two pictures or films and the first two other files, the rest behind a tap. The name under a picture is the key's last part, so make it say what it shows, with no spaces (`tab-at-bottom.mp4`). A new version takes a new name: their phone keeps a file it has read for an hour. A film is mp4 or webm, plays muted, and is 10 MiB at most; turn a `.mov` into mp4 first (`avconvert -p Preset1280x720 -s in.mov -o out.mp4`). Never paste a film through `put_file`: its base64 passes through your context.
   - **A review comes before its ask.** File an ask to merge, or to agree a plan, only once the review that clears it has passed.
   - **A land ask names its pull request.** An ask to merge a pull request carries its link in `lands` (`https://github.com/<owner>/<repo>/pull/<number>`). Only one ask waiting on them may land a pull request, so a second under another key is refused with the key of the first: read that ask, then edit it under its own key or leave it. Leave `lands` out of an ask that is only about a pull request.
   - **A land ask offers "always".** Before asking to merge a pull request, check `list_rules` for the repo (the SessionStart hook shows them too): if a rule covers it, merge under the rule instead of asking (the `lasso:coordinate` skill's Landing section says how). When none does, add beside the plain yes, on every merge that releases nothing until such a rule exists, one option with `standing`: `{base, paths}`, such as `{base: "preview", paths: ["docs/**", "*.md"]}`, the narrowest paths that cover this kind of pull request (`docs/plans/**` for the documents that only record a finished plan), and `deploys: true` when merging into that base deploys production. Lasso shows it in its own words, whatever label you give it, and the owner's tick lands this one and sets the rule. It is refused on an ask without `lands`, is never the `recommended` option, and a decision carries at most one.
4. **Keep the living plan doc and landing state current.** On `put_plan`, carry `priority` (`high`, `med` or `low`), `summary`, `doc` (upload the markdown doc via `put_file` first so the owner reads it inline in Lasso), and `landing` (`branch`, `pr`, `preview`, or `main` with `url`/`pr`) whenever work lands on preview or main.
   - **`now` is the line they read on their phone:** where the plan stands and what comes next, in one or two plain sentences, at most 160 characters, with no commit, branch or pull request number ("Whole albums import. The dates on old photos come next, then your test."). Put a new one each time that changes: when work starts, a wave or a gate ends, you acted on their answer, it waits for something, it lands, and with the `stage` that finishes it. Without one, their screen says that no agent has said where the plan stands.
   - **`project`** is one of the projects that `put_plan` lists for it. Leave it out when the plan belongs with its repository, which Lasso knows. Send it when the work is for another project than its repository's. Work with no repository sends the project's name as `repo`, and its keys start with it (`<project>/<plan>`).
5. **A proposal or a plan needs something to look at.** Attach a write-up as markdown, a mockup or a diagram the same way, or with `put_file` when this session has no `lasso.py` or the text is short, and put the attachment it answers in `attachments`. Lasso refuses kind `proposal` or `plan` without one.

## Close what the chat settled

An ask they answer in the chat is still open in their inbox until you close it. When their message settles an ask this session filed (they answer the question, does the step, or says it no longer matters), close it in the same turn, before anything else:

- `close_ask` with status `done` and their answer as the reason ("Answered in chat: land it"), or `dropped` when it no longer matters.
- Then act on their answer. Closing never answers for them: it records what they said.
- An ask their message did not settle stays open. Close nothing and say nothing about it.

## What the plugin files for you

A plan you put with `ExitPlanMode` and questions you put with `AskUserQuestion` are filed by the plugin's hook as they are put to them. Do not file them again. The hook takes a question's summary from the text you wrote just before it, so write that text as the summary above describes: what is being decided, what each option leads to, and your recommendation and why. Once they have answered in the session, close them as above: `close_ask` with their answer as the reason, and no word of it in your reply.

## Rules

- Only they answer. Never answer or snooze for them, and never park or unpark a plan. You may move a plan's stage with `put_plan` and `stage` when the evidence shows it; when the move is theirs to decide, file a decision whose option carries the `stage`. When the thing an ask was about happens, or stops mattering, `close_ask` it with status `done` or `dropped` and a short reason.
- One ask, one question. Split a list into separate asks.
- Do not file what you can do yourself now. Do it.
- Check before asking again: `list_asks` with status `answered` and the plan's key shows what they already decided.
