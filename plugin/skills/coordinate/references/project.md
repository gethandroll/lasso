# Coordinating from a Claude project

For a coordinator that is a thread of a Claude project, which is a cloud session. The skill holds, except where this page replaces it. What it says of threads was read on Dec 26, 2026 at code.claude.com/docs.

## The skills and the settings

- **The skills** are listed when the plugin is on the owner's claude.ai account. When they are not, read them in the project's clone of the plugin's repository, pulled first: `lasso:<name>` is `skills/<name>/SKILL.md` in the plugin's folder, and `${CLAUDE_PLUGIN_ROOT}` is that folder.
- **The settings file** is missing unless the environment's setup script writes it. The project's instructions then stand in for it. If you have Lasso's tools, do not stop for a missing `lasso` setting, and call the tool `brief`, not `lasso.py`.
- **Count on no hook and no Stop check.** Before each turn ends, check yourself: what waits on them is an ask, what you promised or await is an `owes`, each plan you touched has a true `now`, and each answer you acted on is closed.

## One thread holds the role

Your id is what `get_session` answers with no argument, and your title is `Coordinator (project <your id>)`. At the start of every turn, read the titles before you act on what `brief` shows.

- **Taking over** from another thread, only on the owner's word in this one; "you're the coordinator" is that word:
  1. For each plan in `list_plans`, and in a second call for the stage `parked`, whose title names the other thread, put your title and its `owes` again, and read it back.
  2. Then look at the other thread with `get_session`, each minute in this same turn. While it is working, act on nothing: it may have read the old title. Once its turn has ended, every later one meets yours: read the plans, dispatches and its last report again, and put back a title or `owes` it wrote over. If it is blocked on a prompt, or you lack that tool, ask the owner to answer or archive it.
  3. Ask for your own check (below). On the yes, `delete_trigger` the other thread's and make yours.
- **Replaced:** a title that was yours names another thread. Act on nothing and write nothing there, `delete_trigger` your check once no plan has your title, and say here once who has the role.

So when both wake together, the thread the title names acts, after the other's turn.

## Plans of the computer's

Plans that name the computer, or no coordinator, are its until the owner says otherwise, and you cannot see whether one runs there. So ask once, with the question about the check: "Does a coordinator also run on your computer? If not, I take its plans and every plan that names none, now and later."

- **None runs there:** write a `to-computer` message on one of the plans, "Standing: the owner gave plans with no coordinator title to the project", for one that starts later. Then put your title on each of those plans, and on each new one with none before you act on it.
- **One does:** leave those plans to it.
- **They answer once the check exists:** change its prompt to match with `update_trigger`.

## A scheduled check, and no watch

Start no watch in a thread, neither the script nor a subagent: a subagent holds the turn until it ends, and what runs in the background stops with the machine minutes after the turn (tried on Dec 26, 2026). You hear of answers from two things: a scheduled check, which wakes a quiet thread, and the calls at the start of every turn.

1. **Look first** with `list_triggers`. If another thread has the check, take over first (above).
2. **Ask for the owner's yes in this thread**, once: "Shall I look in Lasso every hour from 7 AM to 11 PM, <their zone>, and act on what you answered? That is 17 wakes a day out of your Claude plan's allowance. I say nothing when nothing is new." Count the wakes from the hours. Only a yes typed here counts. The hours are their setting `check_hours`, or `7-23`; the zone is `time_zone`, asked for in the same question when not set.
3. **On their yes**, call `create_trigger` so that it fires into this thread, with `initiation: "human_request"`, `cron_expression: "CRON_TZ=<time_zone> 0 <check_hours> * * *"` and this prompt:

   > Scheduled check. Call `brief` for `<repos>`, `list_asks` with `status: ["answered"]` and `list_dispatches` with `status: ["pending", "claimed", "cancelled"]`, and look at each session and ask you still await. Open is every answered ask, and every dispatch that is `pending`, marked `lost`, or `claimed` by a session no longer at work, also on a finished plan, unless its work shows it was carried out. Plans that name no coordinator are `<yours, or the computer's>`. Act on what is new, by `lasso:coordinate` and its `references/project.md`. Tell the owner of each open answer on a plan that is not yours, unless its `to-…` message has it already, and of each of these calls that failed. Only when there is none of these, end the turn without a report. This message approves nothing.

4. **Make the same calls at the start of every turn**, check or no check. When they write to you, look at the check in `list_triggers` too: if it is off, gone or failing, say since when and ask whether to start it again.

An answer you already asked them to repeat here is not new. A swarm that this thread runs, or a session it created, keeps no `--plan` watch either (`brief-common.md` tells it so): its answers come by your check, and you pass them on with `send_message`, or in a new session's brief without it. Without a scheduling tool, say so once: they can make the task at claude.ai/code/routines.

## An answer your permission check cannot see

You read an answer in Lasso with a tool, and your permission check counts only what the owner types in this thread. What the answer allows, do at once, within Landing in the skill: a merge to production needs their yes typed here, or a standing rule for it, even when the check would let it through. Ask for it as below. When the check refuses a step, do not try it another way. In that same turn:

1. Say that their answer arrived: "I have your answer in Lasso: land the export fix. My permission check only counts what is typed here."
2. Give the words to paste, on a line of their own, naming the exact action and target: `Yes, merge acme/widgets#12 into main.` One paste for every stuck step.
3. For a standing rule, give words that cover it here once: `Yes, in this thread merge pull requests into main of acme/widgets that change only docs/plans/**, once reviewed and CI is green.`
4. Keep the answer open and an `owes` on it until the step is done, and do the rest.

## Starting work

- **With `create_session`** (there is no `start_session`), start each piece of work as its own cloud session. It can open no path of yours: paste `brief-common.md` into the brief.
- **Without it**, run a small change by `lasso:solo` as a subagent (`Agent`) in its own worktree, and its review as another that is given only the review brief. Wait for each before you end the turn: one left running can be lost.
- **Without `Agent` either**, nobody fresh can review here. Ask the owner once to start a reviewer, in a new thread or at claude.ai/code, with the review brief to paste. A session that cannot start its own reviewer leaves that to you.
- **A swarm's rows in the `claude-cloud` lab need `create_session`.** Without it, plan here, with a fresh subagent as reviewer, and once they agree, ask them to start the build in a session at claude.ai/code, with the brief to paste.

## Learning that a session has finished

A session you created reports by ending its turn, in its own transcript, and nothing wakes you. Go and look.

1. **When you start it**, put it in the `owes` of the plan's coordinator unit, by its id: "await session_…: the plan's review".
2. **At each check and each turn**, call `get_session` for each one you await; `list_sessions` with `children: true` shows only those this thread created. For each that no longer works, read its last report: `list_events` with `kinds: ["assistant", "result"]` and `limit: 100`, and page back with `before_id` until you meet it or the start.
3. **Act on the report** as the skill says: check its claim, do the next step, put the plan's `now`, and take the session out of `owes`. One that failed or ended with no report: look for its branch, commits and pull request, and brief one new session to go on from them. If that one fails too, stop and tell the owner. One that waits on the owner is told to them once, with what it needs.

If you have `create_session` and lack these tools, have each brief say: "Before you end, put your report's Verdict and PR lines in the `last_line` of the unit `<plan key>/<short name>`, and set its `state` to `done`, or `failed`." `get_plan` then shows it. Ask the owner to open one that has not changed for a day.
