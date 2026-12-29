---
hosts: [registry.npmjs.org, pypi.org, files.pythonhosted.org]
env: {}
size: standard-2
credentials: gateway
sandbox: container
---

A container for a row whose repository has both a Node and a Python side, such as this one: the
lab's tests install from npm and the runner's from PyPI. Its commands reach GitHub for the row's
repository, the npm registry and PyPI, and nothing else. Paid by the API credit through the AI
Gateway, so it runs only when a plan or a manifest names it.
