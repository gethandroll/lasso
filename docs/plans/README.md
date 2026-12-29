# The records of three swarms

Lasso's first three pieces of work were each planned, built and reviewed by a swarm, on Dec 9, 2026. This is what was decided and why, what each agent took, and what the reviews found. The plans themselves are not here: their acceptance items became the tests, and their contracts the code.

| Swarm | Agent runs | Cost at list price | Building | Reviews and gates | Gates that sent the work back |
|---|---|---|---|---|---|
| [The first Lasso](#the-first-lasso) | 14 | $8.16 | $5.77 | $2.39 | 1 of 2 |
| [Units that keep themselves](#units-that-keep-themselves) | 16 | $8.52 | $3.92 | $4.60 | 1 of 2 |
| [Comfortable on a phone](#comfortable-on-a-phone) | 16 | $9.15 | $2.96 | $6.19 | 1 of 1 |
| **Together** | **46** | **$25.83** | **$12.65** | **$13.18** | **3 of 5** |

The session that led each swarm is not counted. A row is one agent's work, and a gate is a check of the joined work by an agent that took no part in it.

## The first Lasso

### Goal

Lasso is live behind Cloudflare Access, as an app its owner can install on a phone. It keeps plans, units and asks in one store. Agents fill it through an MCP server and an HTTPS route. The owner sees the plans, the inbox and a plan's detail, drawn to the agreed look, and answers a decision with a button.

**Hard to take back:** the Durable Object's class name and its first migration, the hostname with its Access apps, and the record shapes once agents write to them. So gate 2 read the class `Lasso` and migration `v1` in `wrangler.jsonc` before `main` was connected to production.

### Why it is built so

- **Vite and Preact,** since the app will never be a native one.
- **One Durable Object with SQLite, not D1,** for the live WebSocket. Three tables, each a key, the fields the server filters and sorts on as columns, and the whole record as JSON. Schema changes are numbered steps in `src/worker/store/migrate.ts`.
- **The Worker checks the Access token itself.** A token with an `email` is a person, one with a `common_name` and no `email` an agent. Chosen over a second bearer token because Access already tells the two apart and no secret then lives in the Worker.
- **Agents may write, and only a person answers.** A store that agents fill cannot be read-only to service tokens.
- **The MCP endpoint is written by hand** over the same Access check, not with the SDK and an OAuth provider: Access is the sign-in and the tool list is small.
- **GitHub Actions checks and never deploys.** Workers Builds deploys `main`.
- **No preview URLs,** so `ACCESS_AUD_PREVIEW` stays empty.
- **A contract first.** One agent landed the schemas, the caller, a fake store with a suite that the real store must pass too, every route and a stub of every file a row would own. Each row then replaced the bodies of its own files, and nothing was left to mount afterwards.

### What ran

Wave 0 was the orchestrator's own: the contract. Wave 1 was four rows side by side: the store (S1), the routes (A1), the MCP endpoint (M1) and the first screen (W1). Wave 2 was four more: the live socket and files (L1), the inbox (W2), a plan's detail (W3) and the installable app (P1). Wave 3, the first deploy, was the orchestrator's.

**Plan reviews.** The first failed the plan with 5 blocking findings, mostly interfaces two rows touched and the contract did not name. The second and third passed it with 5 local findings each.

**Gate 1** failed once: no test covered an unknown unit state or ask status. It passed after one pull request.

**Gate 2** passed at once. The reviewer found no way past the Access check, and none for an agent to answer, snooze, add an idea or move a stage.

### Record

Estimates ran 4.9 times over: 4.70 hours estimated and 0.96 taken by the 14 rows. The estimates were the figures for a role with no record. A row with a full contract and stubs takes about 0.1 hours.

| Row | Role | Hours estimated | Hours taken | Fix rounds | What failed | Failure group |
|---|---|---|---|---|---|---|
| review1 | plan-reviewer | 0.1 | 0.06 | 0 | | |
| review2 | plan-reviewer | 0.1 | 0.05 | 0 | | |
| review3 | verifier-outside | 0.1 | 0.05 | 0 | | |
| A1 | builder | 0.5 | 0.06 | 0 | | |
| M1 | builder | 0.5 | 0.06 | 0 | | |
| W1 | builder | 0.5 | 0.09 | 0 | | |
| S1 | builder-strong | 0.6 | 0.13 | 0 | | |
| gate1 | verifier | 0.1 | 0.03 | 0 | Item 1's tests missed an unknown unit state and ask status | verification |
| gate1b | verifier | 0.1 | 0.03 | 0 | | |
| L1 | builder | 0.5 | 0.05 | 0 | | |
| P1 | builder | 0.5 | 0.07 | 0 | | |
| W2 | builder | 0.5 | 0.16 | 0 | The container service of the machine timed out when the row pushed; the runner started it once more on the stronger model | none: the lab, not the plan |
| W3 | builder | 0.5 | 0.08 | 0 | | |
| gate2 | verifier-outside | 0.1 | 0.05 | 0 | | |

Building $5.77, reviews $0.71, gates $1.68: $8.16 in all, at list price.

## Units that keep themselves

### Goal

A Claude Code session shows up in Lasso as a unit with its last line, without the agent writing it: live while it works, idle when it stops, failed when its turn ends in an error. A session is handed the asks open against its unit and the answers given since it last stopped. A plan or a question put to the owner in the terminal lands in the inbox with its buttons. The swarm runner writes a swarm's waves, rows and gates. An ask reaches the owner's phone as a push.

**Hard to take back:** a migration step, which is never edited once shipped and takes the store down if it throws as the object starts, so it was first run against a copy of the schema in `test/store.test.ts`; the push keys, since replacing them silences every device until it subscribes again; and hooks, which run in every session of the machine, so one that hangs costs every session until the plugin is updated.

### Why it is built so

- **The plugin posts and the Worker hardly changes.** Units keep themselves once something truthful writes them.
- **Hooks of type `command`, not `http`:** `SessionStart` does not take `http`, every call needs the two Access headers from a credential store, and one script is one place to be silent on failure.
- **Every hook exits 0 and prints nothing when Lasso cannot be reached,** and shares one budget of 5 seconds for all its calls. `stop.py` alone can hold a turn.
- **Web Push with `@block65/webcrypto-web-push`.** It, `web-push` and a sender written by hand on Web Crypto each passed the same test in workerd. The library was taken because it is small and does what the standard asks, and its keys are the same base64url strings as the others', so the choice can be changed without new keys.
- **No previews of a branch:** a preview version binds the same Durable Object as production and would write to the live store.

### What was found out

Read from events logged on Claude Code 2.1.340:

- Every event has `session_id`, `cwd` and `hook_event_name`. `Stop` has `last_assistant_message`, `stop_hook_active` and `background_tasks`, which is empty when nothing runs. `StopFailure` has the kind in `error`. `SessionStart` has `session_title` only when the session was named.
- `UserPromptSubmit` also fires when a background task finishes, with a `prompt` that starts `<task-notification>`.
- `ExitPlanMode` has the plan's text in `tool_input.plan`, and `AskUserQuestion` has `tool_input.questions`, each `{question, header, options: [{label, description}], multiSelect}`. Neither is offered to a headless session.
- `SessionEnd` fires about a second after a terminal is closed mid-turn, with no `Stop`. Only a kill the process cannot catch leaves nothing.
- Two `Stop` hooks in one plugin both run, side by side, also when one holds the stop, and neither can know that its sibling did.

### What ran

Wave 0 was the orchestrator's contract. Wave 1: the session route (S1), `lasso.py` (L1), the hooks that keep a unit (H1), and one row that explored how to send a push (E1). Wave 2: plans and questions filed as they are asked (H2), the runner (R1), push in the Worker (P1) and in the app (P2).

**Plan reviews.** The first failed the plan with 2 blocking findings: an ask filed through MCP would have sent no push, and nothing said how the page learns the public key. The second and third passed it with amendments.

**Gate 1** passed. **Gate 2** failed once: no test showed that the page reads the key from `GET /api/health`. It passed on the second review.

After the gates the owner answered a push on a phone, and saw a session keep its own unit. That trial also found that nothing marked an ended session done, which became the first point of the third swarm.

### Record

Estimates ran 4.3 times over: 4.6 hours estimated and 1.06 taken by the 16 rows, for the same reason as in the first swarm.

| Row | Role | Hours estimated | Hours taken | Fix rounds | What failed | Failure group |
|---|---|---|---|---|---|---|
| review1 | plan-reviewer | 0.1 | 0.07 | 0 | | |
| review2 | plan-reviewer | 0.1 | 0.06 | 0 | | |
| review3 | verifier-outside | 0.1 | 0.07 | 0 | | |
| S1 | builder | 0.5 | 0.05 | 0 | | |
| E1 | explorer | 0.1 | 0.08 | 0 | | |
| L1 | builder-strong | 0.6 | 0.06 | 0 | | |
| H1 | builder | 0.5 | 0.07 | 0 | | |
| gate1 | verifier | 0.1 | 0.05 | 0 | | |
| H2 | builder | 0.5 | 0.07 | 0 | | |
| R1 | builder | 0.5 | 0.09 | 0 | | |
| P1 | builder-strong | 0.6 | 0.13 | 1 | The lab lost the first session at its push, when the machine's container service timed out | verification |
| P2 | builder | 0.5 | 0.05 | 1 | The same loss; its commit arrived with no report and the orchestrator ran its checks | verification |
| gate2 | verifier-outside | 0.1 | 0.07 | 0 | Item 12 had no test that the key is read from health | specification |
| gate2 (the runner) | verifier-outside | 0.1 | 0.07 | 0 | Two manifests named a row `gate2`, and the second report was a copy of the first | verification |
| gate2b | verifier-outside | 0.1 | 0.06 | 0 | | |
| gate2-runner | verifier-outside | 0.1 | 0.02 | 0 | | |

Building $3.92, reviews $0.96, gates $3.64: $8.52 in all, at list price. Failures: 1 of specification, 3 of verification. The plan's reviews led to 22 changes and gate 2 to one, and no finding was wrong.

## Comfortable on a phone

### Goal

After a first day of use: the inbox shows one kind of thing at a time, decisions or tasks. A decision can be made from its card, because the card says what it is about and the store refuses one filed without that. What is set aside goes somewhere visible and comes back at a chosen time. A row is acted on with a swipe. A session that has ended reads done, and so does the plan it made for itself, until it works again.

### Why it is built so

- **A session ends by two rules,** because archiving a session in the Claude app may fire no hook. `SessionEnd` marks the unit done, and the object's alarm marks a unit done after 24 quiet hours. Neither is final: the session's next prompt marks it working again.
- **Lasso moves only a plan that a session made for itself** (`session_made`), between `building` and `done`. A quiet session does not mean that a plan is dead: a plan may span many sessions.
- **A snooze always has a time.** An ask set aside with no return was the thing that could not be found again.
- **A decision needs a summary of 80 characters.** That floor stops an empty one, not a poor one; what a summary holds is the skill's to say. `why`, `risk` and `undo` are optional in the schema, since the hook that files a question from the terminal cannot know them.
- **Priority is a word in the schema itself,** and a stored number is read as one, so no screen or agent maps between them.
- **A colour of its own for the stage `planned`** (`--plum`): yellow, green and clay already mean a state.
- **The idea sheet has buttons, not a `datalist`,** which failed on iOS with the keyboard open.
- **Swipe is one small component,** `web/src/ui/swipe.tsx`, and every action it has is also a button on the ask's screen.
- **Initiatives were removed:** nothing set one.

The plans' screens it changed were later replaced by Now ([DESIGN](../design/DESIGN.md#now)).

### What ran

Two contract pull requests, the second for a change the owner made while wave 1 ran. Wave 1: the store's alarm (W1), the plugin (G1), the shared parts of the screens (U1) and the runner's summary of a plan (R1). Wave 2: the inbox (I1), the plans' screens (P1), the store's rule for a session's plan (W2) and the hook that marks one (G2).

**Plan reviews.** Four, of which one failed the plan: the 80-character floor would have landed before the plugin that meets it, so the plugin was landed first.

**The gate** took four looks. The first found 2 items with clauses that no test covered, 11 tests were added, and one item failed twice more: three clauses still untested, then one assertion that a deleted sentence would not have failed. No behaviour was wrong at any look.

### Record

1.36 hours estimated and 1.08 taken by the 15 rows below, a ratio of 1.3: these estimates came from this repository's own record. A sixteenth row, R1, cost $0.14 and ended partial because its sandbox had no PyYAML; the orchestrator ran its tests.

| Row | Role | Hours estimated | Hours taken | Fix rounds | What failed | Failure group |
|---|---|---|---|---|---|---|
| fu-review1 | plan-reviewer | 0.1 | 0.09 | 0 | | |
| fu-round2 | plan-reviewer | 0.1 | 0.10 | 0 | | |
| fu-review2 | verifier-outside | 0.1 | 0.09 | 0 | | |
| G1 | builder | 0.08 | 0.06 | 0 | | |
| U1 | builder | 0.08 | 0.07 | 0 | | |
| W1 | builder | 0.08 | 0.11 | 0 | | |
| fu-round3 | plan-reviewer | 0.1 | 0.09 | 0 | | |
| I1 | builder | 0.08 | 0.08 | 0 | First start refused: the wave's cap was reserved | specification |
| P1 | builder | 0.08 | 0.06 | 0 | | |
| W2 | builder | 0.08 | 0.04 | 0 | | |
| G2 | builder | 0.08 | 0.09 | 0 | | |
| gate1 | verifier-outside | 0.1 | 0.11 | 0 | Items 4 and 25: clauses with no test | verification |
| gate1b | verifier-outside | 0.1 | 0.03 | 0 | Item 4: three clauses still untested | verification |
| gate1c | verifier-outside | 0.1 | 0.03 | 0 | Item 4: one assertion too loose | verification |
| gate1d | verifier-outside | 0.1 | 0.03 | 0 | | |

Building $2.82 and $0.14 for R1, reviews $2.24, gates $3.95: $9.15 in all, at list price. Failures: 1 of specification (caps of $10 a row did not fit the wave's cap once the reviews were counted) and 3 of verification.
