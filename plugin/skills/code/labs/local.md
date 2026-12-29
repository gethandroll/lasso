---
hosts: [registry.npmjs.org]
env: {}
size: standard-1
credentials: subscription
sandbox: container
---

A container on the machine the swarm is started on (`runs_in: local`), where a row that names no lab
runs when the owner's settings say so (`runs_in`), unless it has `reads`, which take it to `host`. Paid by
the owner's Claude plan. Its model calls go through Claude Code signed in on that machine, and no key
enters the container. Its commands reach GitHub for the row's repository and the npm registry,
and nothing else. Only that machine serves the plan, so a row on Cloudflare cannot use it.
