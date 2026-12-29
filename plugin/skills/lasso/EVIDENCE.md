# Evidence for the foundation

What each rule in [SKILL.md](SKILL.md) rests on. Compiled on 2026-12-03.

How far each source was read:

- **Read:** the page was fetched and read, at least in its first third, with the rest summarized by the fetching agent.
- **Abstract:** only the abstract or a search summary of it was read. Check the figure in the paper before quoting it.

## Sources

| Short name | Source | Read |
|---|---|---|
| Parallel sub-agents | [When Sub-Agents Work in Parallel](https://arxiv.org/abs/2610.10263), Li et al., Oct 2026. 2,124 runs in Codex, Claude Code and Kimi Code | Read |
| UIUC subagents | [When Are Parallel Subagents Effective for Coding?](https://arxiv.org/abs/2611.33893), Lyu, Yin and Zhang, Nov 2026 | Read |
| Cohere teams | [Scaling Inference-Time Compute with Teams of Coding Agents](https://arxiv.org/abs/2610.17471), Samway et al., Oct 2026 | Read |
| Cursor | [Scaling long-running autonomous coding](https://cursor.com/blog/scaling-agents), Wilson Lin, Jan 2026. An experience report with no controlled comparison | Read |
| AMS | [Agent Management Science](https://agent-sciences.org/blog/ams/), Lattimer, Chong, Nandi et al., Dec 2026. A blog post with preliminary experiments, mostly small models and small samples | Read |
| Agent teams docs | [Orchestrate teams of Claude Code sessions](https://code.claude.com/docs/en/agent-teams), Anthropic | Read |
| Scaling science | [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296), Kim, Liu et al., Dec 2025. 180 configurations | Abstract |
| MAST | [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657), Cemri, Pan, Yang et al., 2025 | Abstract |
| Diversity | [Understanding Agent Scaling via Diversity](https://arxiv.org/abs/2602.03794), Yang et al., Feb 2026 | Abstract |
| Anthropic research system | [How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system), 2025 | Abstract |

## Rule by rule

### 1. One agent is the default

- Parallel sub-agents: concurrency moved task success by between -11.9 and +2.3 points, at 1.41 to 3.31 times the tokens of a sequential run. Gains appeared on long tasks and not on bounded ones.
- UIUC subagents: about 1 to 5 points gained at 2.6 to 3.8 times the cost. At equal cost one agent matched or beat the subagents. The gain was larger on hard tasks and shrank with newer models.
- Scaling science: every multi-agent variant lowered results on sequential reasoning, by 39 to 70%. Central coordination raised results on parallelizable tasks by about 81%. Gains fade once one agent alone passes about 45%.
- Cohere teams is the counterweight: teams did beat solo agents, at 3 to 7 times the cost.

The "three times the tokens" figure in `lasso:plan`'s verdict step is the middle of these ranges.

### 2. Small teams

- Cohere teams: implementation and verification stopped improving beyond about four workers. Raising the cap from 5 to 20 added cost and no gain.
- Agent teams docs: start with 3 to 5 teammates.
- Cursor: under file locking, 20 agents had the throughput of 2 or 3.

### 3. One owner per file

- Parallel sub-agents: 804 failures in 650 concurrent runs, and the largest group, 33.2%, was conflicts over shared state and merges. Its recommendations: an explicit owner for every component and for final assembly, isolated workspaces, a cap on fan-out.
- Agent teams docs: give each teammate its own files.
- Cursor removed a dedicated integrator role because it became a bottleneck. That is why the rule asks for a named owner of integration and leaves open who it is.

### 4. Verify the integrated result

- Parallel sub-agents and UIUC subagents both recommend testing again after integration, against all requirements.
- Scaling science: independent agents with nothing checking them amplified errors about 17 times, against about 4 times under a coordinator.
- AMS: its prover's judge took no part in the proving, read the whole record and reran the decisive checks. The full system solved 78% of 23 problems, against 35% for an independent swarm on the same model.
- MAST: task verification is one of the three groups of failure.

### 5. Strong models lead and build; cheap models scout

- Cohere teams: a strong lead with 16 cheap planners came within 1.4 points of an all-strong team of five, at about 70% lower cost. Planning was the most efficient stage to delegate. Cheap implementers lowered the result.
- Cursor: pick models by role.

### 6. Builders report to the orchestrator

- Cohere teams: structured reports to the lead worked better than messages between peers.
- Anthropic research system: a subagent needs an objective, an output format, guidance on tools and clear boundaries. Short instructions led subagents to misread the task or repeat each other's work.
- AMS: agents that read a peer's work every turn agreed on the same wrong answer in 33% of pairs, against 11% when working alone. Agreement on the right answer also rose, from 28% to 44%.
- Cursor: workers should grind and push without coordinating with each other.

### 7. Fresh context beats a long one

- Cursor: restarting fresh each cycle countered drift.
- UIUC subagents: fresh-session restarts made faster early progress, and the paper recommends clearing context periodically.

### 8. Diversity before headcount

- Diversity: adding identical agents shows strong diminishing returns. Two diverse agents matched or beat 16 identical ones.
- Limit: no source here measures a same-family reviewer in a fresh session against an outside one. The rule first asked for an outside reviewer at every review. On 2026-12-03 the first swarm planned with these skills spent nine outside reviews on three rounds of three plans and ran out of the outside reviewer's allowance during the third round. The rule now asks for the outsider only at the review that clears a plan and at the last gate. That was changed on one swarm's record because it is a limit of allowance and not a finding about quality; the Record's reviewer counts are there to test it. The same swarm then ran five rounds on three plans without a pass: each fresh reviewer found one more unanswered question, and by the fourth round the questions were details of one row's own files. The plan review's fourth test now counts a missing question only when its answer would change a row's files, its waits, the contract or a check. On 2026-12-07 the plugin's author moved the clearing review and the last gate from the other family to `verifier-outside`, a fresh Opus session at medium effort, after Astra failed 36 of 41 rows on usage limits and on a sandbox that could not run a browser. That trades the sources' case for a different family, below, for a reviewer that runs. It is a decision about reliability, not a measurement: no source here says how much a same-family reviewer in a fresh session misses, and the Record's reviewer counts are again what will show it.
- AMS cites work showing that agents built on similar models make the same mistakes and tend to agree with what they are told.

## Where the sources disagree

- **Shared boards.** AMS found that one group of 10 with a shared message board beat two groups of 5 on 14 of 18 program-reconstruction tasks. That cuts against rule 6. The rule follows the coding studies, which used stronger models and larger samples. A shared board for a tightly coupled wave is untested here.
- **Is a swarm worth it at all.** Cohere teams says teams win at a price. UIUC subagents says one agent matches them at equal cost. Both can be true: the gain is real and is bought with tokens. Rule 1 asks the plan to say what the tokens buy.
- **Newer models.** UIUC subagents found the gain shrinking as models improved. The rules may be too generous to swarms within a year.

## What nothing here establishes

- Which measurable properties of a task predict the best structure. AMS lists this as an open question, and so the fit table in `lasso:plan` is mostly reasoning. See [STRUCTURES.md](STRUCTURES.md).
- How any of this holds on the owner's own rows. The Record section `lasso:review` writes into each plan is the only source for that.
- Dollar costs. The studies report tokens or cost ratios.

## Not yet read

- [Throwing Headcount at the Problem](https://frontier.replit.com/throwing-headcount-at-the-problem/), Replit, Nov 2026.
- [SwarmResearch](https://arxiv.org/abs/2607.02807), Jul 2026. Its abstract reports that the best number of parallel agents under a fixed budget varies with the task.
- The MAST list of 14 failure modes in full, for use as a checklist when writing the record.
