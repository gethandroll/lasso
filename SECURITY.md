# Security

## Report a problem

Use [Report a vulnerability](https://github.com/gethandroll/lasso/security/advisories/new). Only the maintainers see it. Please don't open a public issue.

Say what an attacker can do, what they need for it, and the steps to show it. The plugin's version or the commit helps. A working exploit is not needed. Leave out real tokens.

You get an answer in the report. Please keep the problem private until a fix is out, or for 90 days, whichever comes first. There is no bounty.

## What is supported

The newest commit on `main`, and the newest version of the plugin. A fix arrives as a new snapshot. If you run your own lab or inbox, updating it is up to you.

## What counts

- **The plugin:** its hooks, its scripts and the swarm runner, such as an agent that gets past the files it was given.
- **The lab:** a way out of a row's container, a way to a host the row was not given, or a secret that reaches a row.
- **The inbox:** a way past its sign-in, or an agent that answers for a person.

These are known, and not problems by themselves:

- A row set to `host` has no container. It can read what the owner of the machine can.
- An agent reads what it is given, and text in it can mislead it. Read the pull request before you merge it.

Problems in Claude Code, GitHub or Cloudflare belong with them.

Try things on your own copy only. Never on someone else's inbox or lab.
