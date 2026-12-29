---
hosts: [registry.npmjs.org]
env: {}
size: standard-2
credentials: gateway
sandbox: container
---

The same container as `node` with more room, for a row whose repository's install and test
suite need it: one repository's install and whole suite ran in this size and not in `node`'s. On
Cloudflare or with `runs_in: local`, paid by the API credit through the AI Gateway, so it runs only when a
plan or a manifest names it.
