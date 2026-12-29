---
name: setup
description: Set the lasso plugin up for the person using it, and prove it with a swarm of one small row. Says what is missing and how to get it, and writes their settings file. Use when they say "set up lasso", "set up swarms" or "/lasso:setup", when a session starts with "there are no settings", or when a swarm stops because a setting is missing.
---

# Set up

You need the folder of a repository of theirs on GitHub, private or not, that they can push to. A swarm works in one, and the proof reads it. If this folder is not one, ask which to use.

## 1. Ask two things

- What to call them.
- Where a swarm's rows run. **Cloud sessions** (`claude-cloud`), which need no more than their Claude plan and GitHub, are the usual answer. **Their own computer** (`local`) also needs the lab and several more programs. The lab is not in this plugin but in `lab/` of gethandroll/lasso; the next step says how to get and start it. It gives each row a container, a guard on what it edits and a spending cap, which a cloud session has none of.

Ask nothing if there is a settings file already: `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/lasso_settings.py" <repository folder>` prints it.

## 2. See what is missing

```
"${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py" setup <repository folder> --name "<name>" --runs-in <claude-cloud or local>
```

It writes the settings once, then lists everything missing, each with how to get it. Tell them the whole list in plain words. Do a step yourself only when they say so, and never sign in for them or ask for a password or a token. Run the command again, without `--name` and `--runs-in`, until it says that nothing is missing. It then prints the path of a manifest.

Rows in cloud sessions need one thing no program can check: this session must have a `create_session` tool, from the `claude-code-remote` server. If it does not, say that the set-up is right so far, and that swarms with cloud rows are run from a cloud session (claude.ai/code), as the plugin's README says under "Run it from a cloud session". End the set-up there. `lasso:solo` and `lasso:rehearse` need no such rows, so a request for either can go on.

## 3. Prove it

Run the one row, which only reads. In a cloud session it cost about $0.26 at list price on 2026-12-25, out of their plan's allowance.

1. Start `"${CLAUDE_PLUGIN_ROOT}/skills/code/scripts/swarm.py" run <manifest>` in the background.
2. For a cloud row it prints `START IT` and a file. Call `create_session` with exactly what the file holds, then run `swarm.py session <manifest> check <session id>`. A refusal here usually means that Claude cannot reach the repository: they connect it at claude.ai/code, or install the Claude GitHub App on it.
3. When `run` ends, read the `summary` in `state/rows/check.report.json`, beside the manifest. Archive the cloud session and record its cost with `swarm.py session <manifest> check <session id> --cost <usd>`.
4. Remove what the proof made: `git -C <repository folder> worktree remove <the folder "tree" beside the manifest>`. A cloud row also leaves a branch on GitHub whose name begins `swarm/setup-`: say so, and delete it only if they ask.

Done when `run` says the row is `done`. Tell them what the row said of their repository, what it cost, and that `/lasso:lasso` is where to start: it asks what they want done and picks how. If they came here with a request, go on with it now, by `lasso:lasso`. If it failed, give the reason `run` printed and what to do about it.
