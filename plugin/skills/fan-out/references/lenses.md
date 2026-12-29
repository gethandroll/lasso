# Lens briefs

Adapt these. Replace every `<…>`. Each brief also takes the coordinate skill's step 0 (its own worktree, read `AGENTS.md`, bind its Lasso plan) when it touches a repo.

## Wedge research

> Research whether `<product>`'s wedge can be defended and sold, where it is vulnerable, and what would strengthen it. Then file proposals.
>
> **The wedge, in the owner's words:** "<quote>"
>
> **Sources:**
> - The owner's marketing and positioning notes: `<feature matrix, positioning, pricing, launch notes>`.
> - The repo: the architecture doc, README, the landing page, and any parked comparison work (`<branch>`).
> - Primary sources on the web: competitors' own pages, docs, pricing, changelogs and launch posts from the last 6 months. Cover `<competitors>`. Use `last30days` for recent chatter and Product Hunt's search for similar launches.
>
> **Answer, with evidence and dated sources:**
> 1. Who exactly is the buyer? Which segment feels the pain enough to pay, and which says the alternative is good enough?
> 2. Is the promise a reason to switch or a nice-to-have? What do people say when they leave the alternatives?
> 3. Where is the product strong and hard to copy? Which of those strengths could `<the big players>` ship in a quarter?
> 4. Where is it vulnerable: platform risk, distribution, trust and security, cost, setup effort?
> 5. 3–5 concrete moves that would strengthen the wedge, each with cost and risk, ranked. A sharper one-line positioning if the research supports one.
>
> **Output:** a dated research note among the owner's notes, or a private page without any, with every claim sourced; a short private artifact page with the verdict; an issue per proposal (deduped, P1–P3, `phase:`); the Lasso idea plan `<repo>/wedge-research` with one decision: which moves to pursue.
>
> Don't change code, the landing page or existing notes. Report in under 12 lines: the verdict, the top 3 moves, the issue numbers.

## Product gaps and roadmap

> Find what's missing from `<product>`, and propose a roadmap through `<launch date>` and the first 90 days after.
>
> **Sources:** every plan doc and the architecture doc on `<integration branch>`, read-only; all open issues and those closed in the last 30 days; the Lasso plans for `<repo>`; the owner's product and roadmap notes; the product itself on staging, used end to end as a new person would, with a test account.
>
> **Answer:**
> 1. Gaps for launch: what a launch visitor or beta tester will hit that has no issue or plan. Group them: missing capability, rough edges, reliability, support and docs.
> 2. Gaps in the core loop (`<ask → app → daily use → change>`): what makes people stop after a week, and what brings them back.
> 3. A roadmap: what to finish before launch and in the 90 days after, as 3–4 themes with the existing issues and plans under each. What to cut or defer. Where `<named open plan>` fits.
> 4. The cost of each new proposal in agent-hours and the owner's minutes.
>
> **Output:** `docs/roadmap.md` in a docs-only PR (link issues and plans, don't repeat them); an issue per real gap (deduped, P1–P3, `phase:`); the Lasso idea plan `<repo>/roadmap` with one decision: agree the roadmap's priorities.
>
> Sister sessions cover `<other lenses>`: leave those topics to them and note the overlaps. Report in under 12 lines: the top 5 gaps, the themes, the issue numbers.

## Landing and onboarding funnel

> Audit whether the landing page and onboarding sell the wedge and get a new person to `<the product working on their phone>`. File fixes as issues.
>
> **The wedge, in the owner's words:** "<quote>"
>
> **Walk the funnel on staging as a stranger,** on a phone and a desktop viewport, with Playwright, screenshotting each step: the landing page as it is now; joining with a test account you create and remove after; `<auth setup>`; `<connecting an agent or client>`, following one quickstart fully; the first `<thing>`, and installing it; the first change, and coming back the next day. Time each step, and count the screens, decisions and words a person must read. Note every place someone would drop off, get confused, or not see why this beats `<the default alternative>`.
>
> **Also read:** the owner's onboarding and positioning notes, the quickstarts, the first part of the guide, any onboarding plan.
>
> **Answer:**
> 1. Does the landing page make the wedge clear in 5 seconds? Score the hero, the showcase and the FAQ.
> 2. The 5 worst drop-off points, ranked, each with its screenshot, step and time.
> 3. A target funnel: the fewest steps from landing to success, and what each removed step needs built.
>
> **Output:** a private artifact page with the annotated screenshots and findings (no real personal data); an issue per fix with its screenshot (deduped, P1–P3, `phase:`); the Lasso idea plan `<repo>/onboarding-audit` with one decision: which fixes to make before launch.
>
> Change no code. `<Landing session, local_id>` owns the landing PRs: message it with findings it should act on now. Report in under 12 lines.

## Security audit

> Run a pre-launch security audit of `<repo>` and file what you find.
>
> **Scope:** the code on `<integration branch>` and the staging deployment, tested with test accounts you create there. Production is out of scope except ordinary signed-out reads: no writes, no credential guessing, no load. Read the architecture doc (including its accepted risks) and every security-related plan.
>
> **Cover at least:**
> 1. Isolation between people: every route and tool that takes an id. Can one person read or write another's data? Start from `<isolation test>` and extend its list of surfaces.
> 2. Auth: `<passkeys, sessions, OAuth for agent clients, review accounts, sign-up and its bot check, invites, admin switches>`.
> 3. The runtime: headers and CSP, sandboxes, egress, what user code can reach, the approval gates.
> 4. The agent surface: tool annotations, prompt-injection paths that steer the owner's agent into destructive tools, undo.
> 5. Infrastructure: secrets in config and CI, dependency and supply-chain risk, file storage access, rate limits and abuse caps.
> 6. Known items: `<issues another session owns — don't duplicate>`, and each accepted risk: still acceptable for a public launch?
>
> **Rules:**
> - Coordinate before any active test that could disturb staging for other sessions (`<who uses it>`).
> - Each finding has a severity (critical, high, medium, low), a reproduction, an impact and a fix.
> - Critical or high: stop and file a Lasso decision for the owner at once, and an issue labelled `security` and P0/P1, short on exploit steps. Don't wait for the end.
> - Medium and low: issues labelled `security`, P1–P3 and `phase:`, deduped.
> - The full report as `docs/security/audit-<yyyy-mm>.md` in a docs-only PR, with no secrets, tokens or real user data.
> - Fix nothing here; fixes get plans once the owner has triaged them.
>
> Create the Lasso idea plan `<repo>/security-audit` linking the report and issues. Remove your test accounts. Report in under 12 lines: counts by severity, the top 3, the issue numbers.

## Launch readiness (often inline)

When the owner asks "what else does launch need that hasn't started or been built?", answer it yourself if Lasso and the issues can settle it:

1. `list_plans` for the repo, and every open issue with a launch `phase:` label.
2. Sort into: built and landed; building; planned but not started; issue with no plan; nothing at all.
3. For each "issue with no plan" and "nothing at all" that launch needs, recommend a planning session or a fan-out lens, with its cost.
4. Make sure each open plan's status is written in its GitHub issue, linked from the Lasso plan, so the next person asking finds it there.
