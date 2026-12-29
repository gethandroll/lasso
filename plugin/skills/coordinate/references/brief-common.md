# What every brief shares

Every brief cites this file by its absolute path in step 0 ("Setup and rules: read `<path>/brief-common.md`") instead of repeating it. A session on another machine, which cannot open the path, gets it pasted.

## Setup

1. Work in `<clone path>` named in your brief, in your own git worktree from `origin/<base>`: `git fetch origin && git worktree add .claude/worktrees/<name> -b <branch> origin/<base>`. Don't use the main checkout: other sessions hold it.
2. `cd` into the worktree and work there.
3. Read the repo's `AGENTS.md`/`CLAUDE.md`. Commit nothing in the home repo.
4. Bind your session in Lasso to the plan key your brief names with `lasso_bind`, passing `folder`: the worktree's absolute path.

## Lasso tools

The lasso plugin's own tools are `lasso_bind` and `lasso_complete_dispatch`. Everything else (`list_plans`, `get_plan`, `put_plan`, `put_unit`, `file_ask`, `close_ask`, `list_asks`, `list_dispatches`, `close_dispatches`) is Lasso's MCP server's, unless the owner's settings (`python3 <this plugin's folder>/scripts/lasso_settings.py`) say it is reached another way.

## Where the plan stands

Keep your plan's `now` true with `put_plan({key, now})`: one or two plain sentences, at most 160 characters, on where it stands and what comes next, with no commit, branch or pull request number. The owner reads it on their phone. Put it when you start, when a step, wave or gate ends, when you act on their answer, when you start to wait (say for what), and when you finish. Leave `project` out unless your brief names one.

## Rules

- In a cloud session, start no watch on Lasso, neither `lasso_wait.py` nor an agent, whatever a skill says. End your turn saying what waits on the owner; the coordinator brings you the answer.
- Spend no API credit unless your brief names it. Never print a secret.
- Merging to a default or production branch, a production deploy, and anything sent under the owner's name wait for their yes. File the ask in Lasso and stop at that step.
- The owner keeps the dates. Don't cut or defer scope for one.

## Reporting

Report only by ending your turn. Don't also message the coordinator: it would read every report twice.

End with this shape and nothing else:

```
Verdict: <done | blocked | failed>, in one line
PR: <link, or none>
Findings: <one line each, at most five>
Ask filed: <Lasso ask key and what it asks, or none>
```
