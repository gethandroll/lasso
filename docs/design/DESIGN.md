# Lasso: one place for what agents need from their owner and what is in motion

Agreed on Dec 9, 2026, and changed on Dec 25, when Now took the place of the first Plans screen. This says why Lasso is as it is. How to run it is in the [runbook](../runbook.md), the exact fields are in [`src/shared/records.ts`](../../src/shared/records.ts), and the records of the swarms that built it are in [`docs/plans/`](../plans/README.md). "The owner" is the one person whose Lasso it is.

## The problem, measured

Four days of one person's sessions were read, Dec 5 to 8, 2026: 50 sessions they drove, and 109 rows and reviews of eleven swarms.

- The last messages of the 50 held more than 100 entries that waited on the owner, and about 80 that an agent had promised or admitted and nobody was watching.
- Three places to write them down existed, each filled by hand by an agent that remembered to. Together they held a handful.

Three things follow.

1. **A store that has to be remembered is not written to.** So hooks and the swarm runner write what they can, and one hook checks that an agent files the rest.
2. **One closing question carries one ask.** The other five to ten sit above it under "Not done" and "What you should know", and answering the headline drops them.
3. **Nothing shows what is in motion.** A plan that no agent and no ask is moving looks the same as one that is done.

### How loops are stated

What the reading found about the messages themselves, which is what the Stop check rests on:

- The headline is the last line, usually yes or no. The rest stand above it under a small set of labels, such as "Left for you", "Still open", "Not done" and "Decision for you".
- Promises are in the first person and conditional ("I'll … once CI passes"). They need the session to be opened again, and it usually is not. Admissions are negative ("I did not confirm", "not tested on a real phone").
- The same ask is repeated and not tracked: one was asked in five turns running. A list that is carried along loses items without closing them.
- Loops close in another session than the one that opened them, and a session's title and folder are poor keys. The stable keys are the repository with a pull request or issue, and the plan with an item or a gate.
- The last turn is often not the last message: it may answer a background task's notice, or be empty after a compaction.
- **A row's last message is not its report.** In 93 of 109 it was a line of work in progress. So rows are reported by the runner, and a hook that read them would post noise.

## The hierarchy

Three levels of work, and one thing that can hang off any of them.

| Level | What it is |
| --- | --- |
| **Plan** | One outcome, from first idea to done |
| **Wave** | A step of a plan. Waves run in order, and each ends at a gate. It is an entry in its plan's list, not a record of its own, and its state is worked out on read |
| **Unit** | One piece of work with one agent. Units in a wave run side by side. A swarm's row is a unit, and so is one session doing one task |
| **Ask** | A step only the owner can take. It hangs on exactly one plan, wave or unit |

Project and priority are labels on a plan, not levels.

1. **An ask holds up only what it hangs on.** On a unit it stops that unit. On a wave it is the gate, and stops the next wave. On the plan it moves the plan to its next stage.
2. **Only asks are the owner's.** A unit is always an agent's. A step that needs the owner's hands is an ask on the unit, never a unit of its own.
3. **State rolls up,** and is worked out on read. See [A plan in five seconds](#a-plan-in-five-seconds).
4. **Small work has the same shape.** One session fixing one thing is a plan with one unit.

The sessions and fix rounds that do a unit are attempts on it, kept as its fields. No screen lists them.

### How an idea becomes a plan

A plan is one record from first thought to done. It changes stage by a decision in the inbox, or when an agent puts it at another stage.

| Stage | What it holds | The decision that moves it on |
| --- | --- | --- |
| **Idea** | One line, from the owner or from an agent that noticed something out of scope | "Worth a write-up?" |
| **Proposal** | One page: the outcome, why now, rough size, the options | "Take it on?" |
| **Planned** | The plan document, reviewed by another agent before it reaches the owner | "Agree the plan?" |
| **Building** | Waves in order | Each wave's gate, then "Release?" |
| **Done** | Then archived, once it need not be seen | |

- An idea costs nothing to keep. One untouched for 30 days drops off.
- **Parked** is for a plan kept on purpose and not being moved. Its open asks are snoozed with it, and it may have a date on which it asks to come back. Only a person parks or unparks: an agent that thinks a parked plan should come back files an ask on it.
- A plan can be dropped at any stage, and small work skips stages.
- The words are held in the repository. Lasso holds the stage, the summary and a link to the document.

## An ask

An agent cannot file an ask as free text. It writes one question and two to four buttons, and marks the one it would press, which also makes it think the question through. "Say something else" is under every decision for when no button fits. The same key from a second session edits the first ask, and counts how often it was asked.

- **A decision** takes a button and can be made on a phone. **A sitting** is time with the owner's hands on something. Steps that share a place are gathered, across plans, so the owner sits down once.
- A decision needs a summary, and should say why it matters, its risk and how easily it is undone.
- `answered` means that the owner has spoken and no agent has acted yet. An agent closes the ask with a reason when it has.
- **An answer counts as the owner's word for that one step.** A yes to merging does not release.
- **A standing rule** is what the owner allows once for one repository so that agents stop asking: merging into one branch, for paths it names. An agent may offer it as an option, never the recommended one, and Lasso words that option itself, because the tick is the consent. Rules are read only from Lasso, never from another agent, and a landing made under one names it.

### Attachments

A review is done by looking, so a decision that can carry a picture does.

1. A proposal or a plan cannot be filed without an attachment.
2. A choice between things that can be seen shows them, each on its option.
3. A gate carries its evidence: the screenshots and results the reviewing agent looked at, not a sentence saying that it looked.

They belong to an ask or a plan, and a plan keeps everything ever attached to it.

## The screens

Two tabs, Now and Inbox, a plan's page, an ask's page and search.

### Now

The first version had a Plans screen with views, filters and sorting. After 16 days, on Dec 25, the store was read as counts:

- **It was 13 phone screens long, and 104 of its 140 rows were finished work.**
- **Its states were not true.** None of the 15 plans that read "working" had a unit that wrote in the last 19 hours.
- **Decisions worked:** 656, half closed within 15 minutes, and where an option was picked it was the agent's pick 9 times in 10.
- **Tasks waited:** half took over 6 hours, a quarter over 31.
- **Every ask that opened sent a notice:** 791, about 49 a day.

Three directions were drawn as clickable screens, and a fresh agent tried each from pictures alone. **A**, one screen that answers in order what is stuck, waits on you, is moving, has finished and comes next, needed the fewest taps. **B**, a room for each project with its coordinator's last word on the door, goes stale as soon as a project gets busy. **C**, the inbox alone, sent its tester the wrong way for "what is moving". A was built, and the Plans screen deleted with no way kept to it.

- Each list on Now is cut short with "more" under it, so ten times the work still takes a few screens.
- Ideas, parked and dropped plans, and work finished before yesterday are found only by search.

### A plan in five seconds

Its name, its project, its state as a word, one sentence on where it stands and one on what happens next (`now`, which agents write). Everything else folds away. The rules for the states are in the [runbook](../runbook.md#the-states-on-now). Why some are as they are:

- **An ask filed after a failure** makes the plan wait on the owner, not stuck: the agent has said what it needs.
- **A failed row sent again unchanged keeps its time,** since the runner sends every failed row each time. Otherwise an old failure would pass for the last thing that happened.
- **An answer nobody took** never lets its plan read as quiet or finished, even when its session ended.
- **Who tidies:** rules first, such as 24 hours of silence. Then agents: after two days Lasso sends one nudge, to carry on, close it or say why it waits. The owner last, and only for what is still silent a day later.

### Projects

A project is an area above the repository, and a plan is in one at most. The repository stays, because sessions, landings and standing rules are found by it. A project with no repository sends its own name as `repo`. The list is fixed in the var `PROJECTS` of `wrangler.jsonc`, and an unknown name is refused, so agents cannot invent one.

### Notices

One for each project, replaced in place. It sounds when a decision opens in a project that had none open; more decisions change its number silently. Replayed on the real asks, that was about 9 sounds a day in place of 49. Tasks are silent, except one with a real date, before that date. A permission request always sounds, since a session stands still for it.

### Open in

Every plan and ask carries a starter prompt, written by the agent that filed it and rewritten when the record changes. It points at the record and the plan document and does not repeat them, holds no secret, and stays under the documented limit of about 14,000 characters for a link.

- A session in the cloud has an address, and a new one can be opened with the prompt filled in (`https://claude.ai/code?prompt=…`).
- No link opens a local session by its id, so Lasso offers `claude --resume <id>` to copy. `claude://code/new?q=…&folder=…` opens a new one in the desktop app on the same computer.

### The look

Light, warm, ruled and compact. A dark, instrument-like first try was turned down for something light, human and optimistic, with strong lines and sharp corners. The first screens are in [mockups.html](mockups.html), whose colours `pnpm check:look` holds the app to.

- **Strong lines and sharp corners.** Everything is a ruled box: lists, buttons and tags have an ink line and square corners. No shadows, no rounding.
- **Paper and ink.** A warm off-white page, white lists, dark text. Titles are in a serif face, everything else in the system face. No capitals, no monospace.
- **Green is progress. Yellow is the owner's:** what waits on them, and the button the agent would press. It is a highlighter, not an alarm. **Clay is the only warning colour,** and it is rare.
- **State is always a word in a square tag,** never colour alone.
- **It speaks plainly,** and words are held down by the records, not by the screens: a title of four words, a question of one sentence, a summary of three lines.

**At night** the same look follows the device's own setting; there is no switch, since the app has no settings screen. It is a theme of its own, not the day turned over:

- **Warm brown paper, cream ink.** A page of `#1c1814` with lists a shade lighter, as by day the lists are lighter than the page. No pure black, which makes the lines and the cream glare, and no pure white.
- **The lines stay, quieter.** Cream lines at full strength would shout, so rules and edges have a softer colour of their own and keep their weight. The chosen tab and the main button are a dimmed cream block.
- **The state colours keep their meaning,** each brighter than by day with dark words on it, and each tint a deep shade of its colour.
- **What the app says after an act** is a raised brown bar with a cream edge, so it still stands out.
- **A picture lies on a light mat,** since a drawing may be black lines on nothing.
- **Every colour is a token** in `web/src/styles.css`, by day and at night. `pnpm check:look` refuses one written anywhere else, one with no night colour, and a night pair that cannot be read.

Pictures never bury the question. A decision shows its first two pictures or films in boxes of a set height and its first two other files as named rows, with the rest behind a button. A picture opens full screen on a tap; a film plays in place, muted, once it is in view.

### Why not a calendar

1. **Agent work has no reliable duration.** Swarms' plans have run four times off their estimate.
2. **The scarce thing is the owner's minutes, not the clock.**
3. **Almost nothing has a date.** What does shows it.

## The plugin

Hooks do the mechanical part, a skill (`lasso:ask`) carries the judgment, and one script, `lasso.py`, is the only thing that talks to Lasso. What each hook does is in the [runbook](../runbook.md#the-plugin-on-a-machine).

**The Stop check** reads a turn's final message for the forms above: a headline question, a buried list, something noticed, a promise, an admission. When it finds one and nothing was filed, it holds the stop and asks the agent to file it or to say why not. The filing is the agent's, because it knows what the ask hangs on; the hook only makes sure that it happened.

Three limits shape it:

- A plugin on a person's computer does not load in a cloud session. Those agents file through the MCP endpoint.
- `claude -p --bare` loads no hooks.
- A swarm's row loads none of the owner's plugins, and should not: the runner reports it, and knows what no row can say, the plan, the wave and the round.

## Getting answers back

An answer is delivered, not just recorded. It becomes a dispatch, which one session claims and carries out: the session that asked, at its next prompt or at once over a channel; the watch of a swarm's orchestrator; or the coordinator. The app shows that an agent took it up, not that the work succeeded. "Take back" cancels the dispatch, and says so when an agent had it already, since Lasso cannot stop that agent.

## Where it runs

One Cloudflare Worker with one Durable Object that holds the records in SQLite, because hooks and runners write to it many times an hour, a page must change as it happens, records refer to each other, and an answer has to reach its session within a minute. Cloudflare Access is the sign-in, attachments are in R2 and the page is an installable web app, live over a WebSocket.

## What Lasso is not

- **Not a way to drive a session.** It links to one and does not show its terminal.
- **Not a diff viewer.** A review ask links to the pull request.
- **Not a record of what happened and why.** It holds what is open.
- **Not a second issue tracker.** An issue becomes a plan when someone means to do it.
- **Not shared.** It is one person's.

## Still weak

- When many plans fail at once, the cause is only as good as the agent's sentence.
- Nothing ranks decisions between projects.
- Not built: panes at a desk, tasks ordered by where the owner is, and asks that close when their source proves them done.
