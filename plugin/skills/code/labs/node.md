---
hosts: [registry.npmjs.org]
env: {}
size: standard-1
credentials: gateway
sandbox: container
---

`local`'s container on the API credit, for a row whose plan says the credit pays: it runs only when
a plan or a manifest names it, on Cloudflare unless the row says `runs_in: local`. Its commands
reach GitHub for the row's repository and the npm registry, and nothing else. Its model calls are
paid by the API credit through the AI Gateway. A row whose whole test suite runs in it may want a lab of its
own with `size: standard-2`.
