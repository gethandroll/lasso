# Lasso

<img src="docs/images/cover.png" alt="Lasso: a swarm of coding agents, from plan to merge. Four coloured strands pass through one ring and leave it as a single rope, which loops round a framed letter L.">

**You agree the plan. A swarm builds it. An agent that wrote none of it checks the work.**

Built by the makers of [Handroll](https://handroll.app). Works with any GitHub repository.

Lasso is a [Claude Code](https://code.claude.com/docs) plugin for work that is too large for one agent. Your session writes one plan and divides it into parts that own separate files. Several agents build the parts side by side, and their work comes back to you as one reviewed pull request, or one for each stage of a larger plan.

Claude Code's own `/batch` also runs agents side by side, and each of them opens a pull request. Lasso joins the parts first, and has a fresh agent check the whole against the plan.

## How a swarm goes

| | What happens | Who checks it |
|---|---|---|
| **1. Plan** | Your session asks what is unclear, then writes the goal, a numbered check for everything that must be true, and who owns which files | A fresh agent, then **you** |
| **2. Swarm** | Up to four agents build at once, each in a checkout of its own. A part that fails gets up to two more tries | The runner: a part that touched another's files fails |
| **3. Review** | The parts become one pull request. What they share, such as types, went in before them in a small one of its own. An agent that took no part goes through the plan's checks, one by one | That agent |
| **4. Merge** | It lands, and the plan keeps a record of what each part took and what the review found | **You** say yes before it reaches your default branch, unless you set a standing rule |

The plan is a file in your repository, `docs/plans/PLAN-<name>.md`. You can read it, change it and come back to it.

## When to use it

One agent is the default. Use a swarm when the work is too much for one agent's context and can be divided so that no two parts need the same file. Don't use one when each step depends on the step before.

For a small change that is easy to undo, one agent builds it from a short brief and a fresh one reviews it, with no plan document. Say "solo" to ask for that by name.

Lasso was built with its own swarms. In three of them, on small, well-defined parts in containers, 46 agent runs cost $25.83 at list price, not counting the session that led them: about half for building, half for reviews and checks. At three of the five points where a stage was checked, the reviewer sent it back, each time for missing or loose tests. [The records of all three](docs/plans/README.md) say what each part took.

Expect a swarm to use about three times what one agent would, a figure from published studies and not from these runs. And the reviewer is still a model: it finds faults, not all of them.

## Other kinds of swarm

Building is one use. Type `/lasso:lasso` and say what you want in your own words. It picks one of these, and tells you which and why:

| You want | Say, for example | What runs |
|---|---|---|
| **Something built** | "add comments to the tasks, with an email when somebody replies" | The cycle above |
| **A small change** | "fix the typo on the sign-up page" | One builder and one fresh reviewer |
| **A researched document** | "research how other tools price their team plans" | A researcher writes it from public web pages. A checker that took no part opens every source and refuses what it does not support |
| **A rehearsal** | "rehearse this before we release it" | Made-up people, each played by an agent that sees only what a real person would, go through a local copy of your product. You get a short list of what stopped them |
| **A broad question answered** | "what's missing before launch?" | With [the inbox](#the-inbox), one session for each side of it, such as the market, the first-time user or security. Each brings evidence, issues and one decision. Without it, a researcher and a checker for each side that public web pages answer, and your own session reads your code for the rest |

## Install

You need a Claude plan that includes cloud sessions, Claude Code signed in, a GitHub repository you can push to and have connected to Claude, and `git`, `python3` (3.11 or later), [`uv`](https://docs.astral.sh/uv/) and [`gh`](https://cli.github.com), signed in with `gh auth login` and `gh auth setup-git`.

```sh
claude plugin marketplace add gethandroll/lasso
claude plugin install lasso@lasso
```

Then start `claude` in your own repository and type `/lasso:setup`. It asks two questions, says what is missing, and proves the set-up with one small agent that only reads.

From then on, start with one command:

```
/lasso:lasso
```

It asks what you would like done. Answer in your own words, or put the request after the command. It says in one line how it will do it and why, so you can correct it, and starts. If one agent would do as well, it says that too. "swarm this: …", "solo: …" and "rehearse this" work without the command.

## Your first swarm

Say "swarm this" and what you want built:

> swarm this: add a `--json` flag to the export command, and a page in the docs that describes it

It asks its questions, shows you the plan and waits. A swarm draws on your Claude plan's allowance, and on paid usage credits if you have turned them on. Start small.

[The plugin's guide](plugin/README.md) has the rest: settings, every skill, and what to do when something is wrong.

## Labs: where the agents run

A lab is the place an agent works in. There are three. Setup asks which of the first two is yours, and a plan can send some of its agents to another.

| | Claude Code cloud session | Your own computer | Cloudflare |
|---|---|---|---|
| **Set-up** | None | [The lab server](lab/README.md), on a Mac with Apple's `container` or Linux (x86_64) | The same server, deployed to your account, on the Workers Paid plan |
| **Paid by** | Your Claude plan | Your Claude plan | API credit |
| **An edit outside an agent's files** | Found when it ends, and refused | Refused as it happens | Refused as it happens |
| **Spending cap for each agent** | No | Yes | Yes |
| **An agent goes on with your computer off** | Yes | No | Yes |

Cloud sessions are the default. Only another Claude Code session can start one, and not every session can: if yours can't, `/lasso:setup` says so, and you run swarms [from a cloud session](plugin/README.md#run-it-from-a-cloud-session).

## The inbox

You need this for none of the above but the broad questions. It is a web app that installs on your phone. It lists what your agents are working on and puts their questions to you with buttons, and your answer goes back to the agent that asked. Without it you are asked in the chat.

You run it in your own Cloudflare account, on a domain you have there. The free plans are enough to start, and [the guide](docs/inbox.md) takes about an hour.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/now-dark.png">
  <img src="docs/images/now-light.png" width="280" alt="The inbox's first screen, Now. Two decisions wait, each with the answer the agent recommends. Below them are one plan that is moving and one that has finished.">
</picture>

*With made-up projects.*

## Working on Lasso

With Node 24 and [pnpm](https://pnpm.io/installation), `pnpm install` and `pnpm check` run the app's whole gate, with no account. [AGENTS.md](AGENTS.md) has the tests of the plugin and the lab, a map of the source, and the decisions to keep to. The [runbook](docs/runbook.md) covers running the app, and [DESIGN.md](docs/design/DESIGN.md) says why it is as it is.

To ask for a change or report a fault, [open an issue](https://github.com/gethandroll/lasso/issues). This repository takes no pull requests: it is published as snapshots of a private one, where the work is done.

## License

[MIT](LICENSE). The lab is adapted in part from an example by Cloudflare, whose notice is in [lab/licenses/](lab/licenses/cloudflare-agents.txt).
