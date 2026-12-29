---
hosts: []
env: {}
credentials: subscription
sandbox: session
web: true
---

A Claude Code cloud session (claude.ai/code) for each row, on Anthropic's machines and paid by
the owner's Claude plan, so a wave runs in parallel with no machine of theirs on. Only `runs_in:
claude-cloud`, and only for a manifest that names it. The runner cannot start a session: it writes
what to start, and the orchestrating session starts it with its `create_session` tool. It is the
least held of the labs: no guard refuses a command or an edit, nothing stops the row at a cost, and
its network is that of the orchestrator's environment, through which a `researcher` or a `checker` reads the web. What the runner checks, it checks afterwards.
