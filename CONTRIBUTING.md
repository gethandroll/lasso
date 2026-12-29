# Contributing

Lasso is developed in a private repository. It arrives here as snapshots, one commit each. So changes come as [issues](https://github.com/gethandroll/lasso/issues), not pull requests, which are turned off. A maintainer makes the change, and it arrives with a later snapshot. The [changelog](CHANGELOG.md) says what each one brought.

Found a security problem? Don't open an issue. Follow [SECURITY.md](SECURITY.md).

## A fault

Search the open issues first. An issue is easy to act on when it has:

- what you did, what you expected and what happened;
- the exact text of any error;
- the plugin's version, from `claude plugin list`, and your system;
- where the agents ran: a cloud session, your own computer or Cloudflare;
- the smallest plan or command that shows the fault.

Issues are public. Take out tokens, addresses and anything of yours that you would not want read.

## An idea

Say what you were trying to do and what got in the way, before the feature you have in mind. Lasso is kept small, so some good ideas get a no.

## Code

You can put a diff in an issue, or link to a branch of your own copy. It is read as a proposal. It is easy to take when it is the simplest thing that works, has a test that fails without it, and keeps to the decisions in [AGENTS.md](AGENTS.md).

[AGENTS.md](AGENTS.md) also has a map of the source and the commands that check each part. You are welcome to use an agent. Read what it wrote before you send it.

What you send is under the [MIT license](LICENSE), like the rest. There is nothing to sign.
