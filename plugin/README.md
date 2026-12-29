# lasso

A Claude Code plugin that runs a swarm: several coding agents that build one piece of work side by side.

One agent works through a large job in order, and tends to pass its own mistakes. A swarm divides the job into parts that own separate files, gives each to an agent in its own checkout, and has agents who took no part review the plan and the result. Your Claude Code session plans, starts and lands the work, and asks you before it builds and before it merges.

It needs a Claude plan with Claude Code, and GitHub. Everything under [Extras](#extras) is optional.

## Before you start

- **A Claude plan** that includes cloud sessions (Pro, Max, Ultra or Team, or Enterprise with a Claude Code seat), and [Claude Code](https://code.claude.com/docs) signed in on your computer.
- **A repository of your own on GitHub** to run a swarm on, that you can push to.
- **Programs:** `git`, `python3` (3.11 or later), [`uv`](https://docs.astral.sh/uv/) and [`gh`](https://cli.github.com). Sign in with `gh auth login`, then run `gh auth setup-git`.

## Install it

```sh
claude plugin marketplace add gethandroll/lasso
claude plugin install lasso@lasso
```

Start Claude Code in your repository's folder and type:

```
/lasso:setup
```

It asks what to call you and where a swarm's agents should run, writes your settings to `~/.config/lasso/settings.json`, and lists what is missing with how to get each. When nothing is, it runs a swarm of one small agent, which only reads your repository, to prove it.

Then start with:

```
/lasso:lasso
```

It asks what you would like done, or takes what you type after it: something to build, a small fix, a question to research, or your product to try out before a release. It says in one line how it will do it and why, and starts. Correct it if you meant something else.

A lab is the place an agent works in. Setup asks which of these two yours is; the third, on Cloudflare, is under [Extras](#extras):

| | Cloud sessions | Your own computer |
|---|---|---|
| Needs | Nothing more | The lab server, in `lab/` of gethandroll/lasso, which setup says how to get and start. Also Node 24, `pnpm`, and a Mac with Apple's `container` or Linux on x86_64 |
| Paid by | Your Claude plan's allowance | The same |
| Holds an agent to its own files | After it ends, by a check | As it works |
| Stops an agent at a spending cap | **No** | Yes |
| Can research public web pages | Yes | Not yet |

## Run it from a cloud session

Agents in cloud sessions are started by the session that runs the swarm, with a tool named `create_session`. A cloud session has it. If `/lasso:setup` says that yours does not, run your swarms from one:

1. At [claude.ai/code](https://claude.ai/code), connect GitHub and install the Claude GitHub App on your repository.
2. Zip what is in the plugin's folder, `plugin/` of gethandroll/lasso, `.claude-plugin/` included, and add it at [claude.ai/customize/plugins](https://claude.ai/customize/plugins) with **Add > Upload plugin**. A plugin installed on your computer is not in your cloud sessions, and a zip is not updated by itself.
3. A cloud session starts with an empty home folder, so your settings must be written each time. Put this in your cloud environment's setup script, with your own name:

   ```sh
   mkdir -p ~/.config/lasso
   echo '{"name": "Sam", "runs_in": "claude-cloud"}' > ~/.config/lasso/settings.json
   ```

4. Start a session on your repository and type `/lasso:setup`.

## Coordinate from a Claude project

With a Lasso, a [Claude project](https://code.claude.com/docs/en/claude-projects) can be your lasting coordinator. One thread holds the role. The project's own conversation also starts and follows threads, but it knows nothing of this skill or of who runs which plan: give work to the coordinator's thread, not to the conversation, or both may start it.

1. In the project's settings (the gear in its header), under **Environment**, add your repositories. Its cloud environment must reach your Lasso, whose connector you add at [claude.ai/customize/connectors](https://claude.ai/customize/connectors).
2. Add this plugin at [claude.ai/customize/plugins](https://claude.ai/customize/plugins). If you can't, add a repository that holds the plugin to the project's repositories: threads then read the skills from it.
3. Under **General > Project instructions**, put this, with your own values:

   > To coordinate work, use the `lasso:coordinate` skill and its `references/project.md`. If it is not in your skills list, read it in the clone of `<owner/name>`, at `<the plugin's folder>/skills/coordinate/SKILL.md`. Settings: name `Sam`, time_zone `Europe/Lisbon`, check_hours `7-23`. Repositories: `acme/widgets`.

4. Start a new thread, since running ones keep the old settings, and say "you're the coordinator". Answer there when it asks to look in your Lasso every hour, and whether a coordinator also runs on your computer.

A step it may not take on your answer in Lasso alone, such as a merge, it asks you to paste in the thread.

## Your first swarm

Say "swarm this" and what you want built, in your repository:

> swarm this: add a `--json` flag to the export command, and a page in the docs that describes it

1. **Plan.** It asks you what is unclear, then writes `docs/plans/PLAN-<name>.md`: the goal, a check for each thing that must be true, and the rows, one for each agent, with the files each one owns.
2. **Review.** A fresh agent reviews the plan. Then you are asked to agree to it. Nothing is built before you do.
3. **Build.** The rows run, at most four at once. A row that fails gets up to two fix rounds.
4. **Review and land.** The rows become one pull request. At each gate the plan sets, a fresh agent checks that pull request against the plan before it merges. You are asked before anything merges into your default branch, unless you gave a standing rule for it.

What waits on you is asked in the chat, and kept with the plan's state until you answer. A small job is better done by one agent, and the plan says so when it is: a swarm costs about three times as much.

**What it costs.** The dollars it prints are list prices. On a Claude plan they are not billed: they come out of your allowance, shared with everything else you do on it. The smallest cloud row costs about $0.26, a typical building row $0.50 to $1.50.

## Settings

Yours are in `~/.config/lasso/settings.json`. Nothing about you is in the plugin or your repository, and the file holds no password or token, only where each is read from.

```json
{
  "name": "Sam",
  "runs_in": "claude-cloud",
  "caps": { "row_usd": 10, "wave_usd": 40 },
  "preferences": ["Answer in one short paragraph."]
}
```

The caps stop agents on your own computer, never a cloud session at work, though what it cost counts toward `wave_usd` once recorded. Rules for one repository, such as how it lands work, go in `~/.config/lasso/projects/<owner>/<repo>.md`, in lowercase, as plain sentences. Every field is in [RUNNER.md](skills/code/RUNNER.md), under Settings.

## When something is wrong

- **"there are no settings"** at a session's start: run `/lasso:setup`.
- **A message names a setting**, such as `local_lab.url`: add it to the settings file, or run `/lasso:setup` to see what else is missing.
- **A cloud agent never starts:** Claude cannot reach the repository. Connect it at claude.ai/code.
- **See how a swarm is doing:** ask, or run the `swarm.py status` command your session shows.

## Extras

None of these is needed, and each is yours to set up and pay for:

- **A Lasso of your own**, a small web app that holds your plans and asks you for decisions on your phone. [The guide](https://github.com/gethandroll/lasso/blob/main/docs/inbox.md) sets it up in about an hour. With one in your settings the plugin's hooks keep it current, and `lasso:ask`, `lasso:coordinate` and `lasso:fan-out` use it. Without one the hooks do nothing, and `lasso:lasso` takes several pieces of work one at a time.
- **A lab on Cloudflare**, which runs agents in containers there on API credit.
- **1Password** or the macOS keychain, to read the token of either from.

## The skills

| Skill | What it does |
|---|---|
| `lasso:lasso` | The way in: takes what you want done, picks the cycle and starts it. It also holds the rules every stage shares, each with the study it rests on (`EVIDENCE.md`) |
| `lasso:setup` | Says what is missing, writes your settings and proves them with one small row |
| `lasso:plan` | Plans the work, then divides it into rows that own separate files |
| `lasso:code` | Builds from the plan: `scripts/swarm.py` runs the rows, and lands them. `RUNNER.md` is its reference |
| `lasso:review` | Has a fresh agent review the plan before it is built, a wave at its gate before it lands, and a researched document against its sources |
| `lasso:solo` | The light cycle for a small change that is easy to undo: one builder, a brief and one fresh review |
| `lasso:rehearse` | Has made-up people go through your product before a release, and lists what stops them |
| `lasso:ask` | Files what waits on you in your Lasso, or puts it to you in the chat |
| `lasso:coordinate` | With a Lasso: one session that briefs, follows and lands the work of others |
| `lasso:fan-out` | Divides a broad question about your product into its sides. With a Lasso, a session looks into each; without one, agents research what the web can answer and your session reads the rest |

Each role an agent can have is a file in `skills/code/roles/`, and each place it can run a file in `skills/code/labs/`.

## Working on the plugin

This runs its tests, from the folder that holds this one:

```sh
uv run --with pyyaml python -m unittest discover -s plugin/tests
```

PyYAML is the runner's only dependency. The hooks and `scripts/` use Python's standard library alone.

| Where | What |
|---|---|
| `hooks/` | Keep a session's unit current, and hold a turn once when it leaves something unfiled |
| `scripts/lasso.py` | The one place the plugin talks to Lasso |
| `scripts/lasso_wait.py` | The watch that wakes a session when an answer comes |
| `scripts/lasso_channel.py` | Its Claude Code channel |
| `skills/code/scripts/swarm.py` | The runner |

## License

[MIT](LICENSE).
