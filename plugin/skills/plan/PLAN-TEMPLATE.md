# PLAN-<name>

<date> · written by <session> · for <repository>

Each section is written by one skill and only that skill changes it. A later stage that finds an earlier section wrong sends the plan back; it does not edit the section itself.

## Goal

<!-- lasso:plan, pass 1. One paragraph: what is true when the work is done. -->

**Stakes:** <!-- What here is hard to take back: a production release, a migration, data deleted, something published or sent, money, a sitting of the owner's. And what is not: a branch that is never merged, a spike, a staging release, anything a fix round or a revert puts right. -->

**Out of scope:**

**Skipped:** <!-- Each step of the full path left out, and why, one line each; or none. -->

## Acceptance

<!-- lasso:plan, pass 1. Numbered. Each item names its check, or the person who checks it. -->

| # | Item | Check |
|---|---|---|
| 1 | | |

## Approach

<!-- lasso:plan, pass 1. How, and which files change. Mark new files as new. -->

## Contract

<!-- lasso:plan, pass 1. The shared sources of truth and what changes in each. -->

## Unknowns

<!-- lasso:plan, pass 1. Each ends as: answered (say where), explore wave, or Needs the owner. -->

| Unknown | Ending |
|---|---|
| | |

## Needs the owner

<!-- lasso:plan, pass 1. Decisions, device checks, releases. Pass 2 adds the row each one holds up. -->

## Decomposition

<!-- lasso:plan, pass 2. -->

**Verdict:** <swarm or one agent>, because <reason>. One agent would <what it would do instead>.

### Waves

| Wave | Structure | Chosen because | Starts when |
|---|---|---|---|
| 0 | Contract, built by the orchestrator alone | | The plan is agreed |

### Rows

| Row | Wave | What it builds | Owns | Acceptance items | Waits for | Role | Hours | Cap |
|---|---|---|---|---|---|---|---|---|
| | | | | | | | | |

### Integration

<!-- The order the rows merge in, and the check run on the wave's branch before it lands. -->

### Gates

<!-- Which waves a reviewer checks before they land, against which acceptance items, and the reviewer's role. An item that can be checked only once the wave has landed, such as one on staging, is a gate of its own after the landing. -->

### Budget and stops

<!-- What pays for the rows' model calls: the owner's Claude plan, the default, or the lab's API credit for the rows that name a lab on it, and why. Hours per team, summed from the rows' hours. The row-count line: "Planned rows: N. Expected with reviews, gates and fix rows: about M", M being N times the ratio `swarm.py estimate` prints. Each wait (a sitting, a release, the lab's monthly cap) listed with no hours. The conditions that end the swarm early. -->

### Fixed dates

<!-- The days the work cannot move: a store's deadline, a freeze, a launch already announced, and any cutoff a stop needs. Steps and stops refer to them by name. No other section says on which day work will happen. Leave the section out when there are none. -->

## Plan review

<!-- lasso:review, one block per review. The reviewer and its role, a round or the clearing review, the date, each test as pass or fail with its evidence, and the verdict. -->

## Amendments

<!-- lasso:code. Dated. Contract changes granted during the build, rows split or moved, and plan corrections sent back by a review. -->

## Results

<!-- lasso:review, one block per gate. Each acceptance item as pass or fail, with the output that shows it. -->

## Record

<!-- lasso:review, at the close. -->

| Row | Structure | Role | Hours estimated | Hours taken | Fix rounds | What failed | Failure group |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

| Review | Role | Round or clearing | Findings that led to a change | Findings that were wrong |
|---|---|---|---|---|
| | | | | |
