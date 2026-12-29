---
hosts: []
env: {}
credentials: subscription
sandbox: host
---

No sandbox: the row's commands run on the machine the swarm is started on, in the row's worktree,
behind the same guard, with that machine's own network. For work that has to touch the machine,
such as a gate that starts containers or a judge that reads other worktrees (the row's `reads`).
Nothing isolates it, so a row has it only by naming it, with `runs_in: host`, or by having `reads`
and naming neither lab nor `runs_in`. Paid by the owner's Claude plan.
