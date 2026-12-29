---
name: rehearse
description: Rehearse a product before people meet it. Made-up people, each played by an agent that sees only what a real person would, go through it end to end on a local copy, and what stops them becomes a short ordered list of fixes. Use before a release or a launch, when the owner says "rehearse the launch", "rehearse this before we release it", "would a new user get through this?" or "where will people get stuck?", and again once the fixes are in. Works for anything a person uses: a web app, a command line tool, an API, documentation, a plugin. Not for running tests, reviewing code or an audit against a checklist.
---

# Rehearse

Tests check what the builders thought of. A rehearsal finds what they did not: the word nobody knows, the "Done" after which nothing looks different, the step that needs another device. You direct it, and stay silent while they play.

Run `python3 "<this skill's base directory>/../../scripts/lasso_settings.py" <repository folder>` first and follow the owner's preferences and their rules for the repository.

## 1. Choose the size

| People | When |
|---|---|
| 1 or 2 | One fix or one screen, or to see that earlier fixes work |
| 3 to 5 | The ordinary size, before a release that changes what people see |
| 10 to 20 | Before strangers arrive in number. Wait for the owner's yes |

Tell the owner the cost before you start, at any size. One person alone on a small command line tool has cost about $0.05 and 21 seconds; one with an assistant beside them $1 to $2, or 150,000 to 300,000 new tokens and ten to twenty times that read again from the cache. Your own work was about $4. Skip it when nothing a person meets has changed, or no local copy can run.

## 2. Write the people and the walk

Write both from what the product tells the public, **before you read its source**. A walk written afterwards leads everyone to the faults you have already seen.

**The people** differ in what could stop them: what they came for, their device, what they know, how far they trust you, what they need to see or hear, their first language, their patience. Include one who has it harder: a free plan, only a phone, large text, a screen reader. Write each in three to six sentences, to "you", with an errand of their own in their own words: "you want to know who has borrowed which tools", not "create a list and share it".

**Their patience is a number of steps** that their command counts: each action is one, looking and writing in the diary are free, and at the number the answer ends with "your patience is spent". A player told to be impatient is still patient, and one given forty steps in his brief alone took seventy.

**The walk** is aims, not steps: get in, do the errand, use the result for something real, come back later, want one thing different and see it arrive, stop. Do not end it at the first success: trust has broken at the first change. What they want different comes from their own errand.

## 3. Build the copy and the hands

- **A local copy, at one commit, with nothing real behind it:** no real account, person, message, payment or deployed service, no credential in its environment, and no network but the stubs in which email, push, payment and outside sites end. Use the build people get, not the development server. A part that cannot run so is left out, and the report lists it.
- **One command for each player,** and nothing else. It shows what a person would see and does what a person can do: for a web app, a real browser behind `look`, `tap 3`, `type 2 "…"`, `back`, with a picture of the screen; for a command line tool or an API, a confined shell in an empty home folder with what a user installs and the public documentation; for documentation, the pages as published. It logs each step as one line of JSON: the time, who, the command, what came back.
- **The front door.** Start them where a real person starts: the invite, the README or the search result.
- **A separate player for any other party** the product needs, such as the person's AI assistant or a colleague, with only what that party has. You play none.

[references/players.md](references/players.md) has the briefs for both, how to start them blind, and how to close the network, a shell and the container daemon. Read it now. A repository that has been rehearsed before may keep its stand-ins: look for them first.

## 4. Test the stand-in with one person

Run one person to the end, then read the whole log for what the stand-in did and the product did not: text no person would see (hidden, folded away, meant for machines), things a person can do and the player could not (scroll, wait, close an app), a clock that did not move, old state kept alive, the copy's own addresses, a limit hit because everyone shares one machine. Fix these, discard that run, and run that person again from a clean copy.

Then run the rest, four at once at most. While they play, change nothing, answer nothing and help nobody. If the stand-in breaks, start that person again from the beginning. A fault that stops someone early hides the later ones: once they have left, start them again past it and say so in the report, or rehearse again after the fix.

## 5. Check before you report

Read the logs, not only the players' reports: a report smooths over what the log shows. See that no player reached the source, a hint or anything real, and leave out one that did. Then take each complaint in turn:

1. **Walk the same steps yourself** on a clean copy, without the stand-in where you can, or find the words in the source. What you could not check is marked "not checked".
2. **Drop what the role-play or the stand-in caused,** and count it. Say so when the stand-in made a real fault look worse, or when the walk led people to it: they are then one witness, not three.
3. **Compare with the known issues,** and mark each finding new or known, with its link.

"Nearly stopped me" and giving up are results as real as failing. Everyone finishing shows how patient the players are.

## 6. Report

One page, for the owner. Fix nothing yet.

- **In one line:** where people get stuck, and the commit.
- **What to fix, in order:** what stopped people, then what cost trust, then what annoyed. For each: the exact words on the screen, what went wrong, for whom, how you checked it, and the smallest fix, in words before code where that would do.
- **What worked,** so that nobody breaks it.
- **The people:** a line each, how far they got and where they stopped or nearly did.
- **Dropped:** how many complaints were the role-play's fault, and which.
- **What this cannot tell:** how many real people will give up, sign up, return or pay. Give no rate and no forecast. Then what was not tested.
- **The cost,** in tokens and minutes, your own work included or named as missing.

Keep the logs and screens outside the repository.

## 7. Turn it into work, then run it again

The owner picks from the list: ask with `lasso:ask`, with your recommendation. A fix that is easy to undo goes through `lasso:solo`; several together, or one that touches sign-in, money or stored data, through `lasso:plan`; the rest become issues, each with the words on the screen and the steps.

When the fixes are in, rehearse at the new commit with the people each fault stopped and one new person, and do not tell them what changed. A fix works when that person gets past the place without noticing it. When there will be a next time, keep the stand-ins in the repository with a short page on starting them, and never the logs.
