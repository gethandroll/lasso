#!/bin/sh
# Start the local lab from origin/main, in a worktree of its own. Installed as
# ~/.swarm-lab/start.sh; see lab/README.md, "On a machine of your own".
#
# Each start fetches origin, removes the worktree a last run left, adds a detached
# worktree of origin/main at $LAB_LOCAL_HOME/run, installs its dependencies, and
# runs the host from it. When the host ends, or this script is stopped, the
# worktree is removed. It stays in the foreground until then.
#
# Your settings and secrets are read into the host's environment only
# (with-secrets.sh).
set -u

LAB_HOME=${LAB_LOCAL_HOME:-$HOME/.swarm-lab}
# The clone, from the settings: in a shell of its own, so that no secret there reaches `pnpm install`.
REPO=$([ ! -f "$LAB_HOME/settings.env" ] || . "$LAB_HOME/settings.env"; printf %s "${LASSO_REPO:-$HOME/lasso}")
RUN=$LAB_HOME/run
LOG=$LAB_HOME/host.log
# Names this script's process from its first step: the host's own `lock` is there
# only once the host is up, after the install.
START=$LAB_HOME/start.lock

# Said in the log too, since a lab started with `nohup` has nobody reading this.
fail() {
	echo "swarm-lab: $*" >&2
	[ ! -d "$LAB_HOME" ] || echo "swarm-lab: $*" >>"$LOG"
	exit 1
}

# Remove the lab's worktree, wherever git or a last run left it.
remove_run() {
	git -C "$REPO" worktree remove --force --force "$RUN" >/dev/null 2>&1
	rm -rf "$RUN"
	git -C "$REPO" worktree prune
}

# Print the process a lock file names, if it is alive and its command matches $2.
# A process that was killed leaves its file, and its number may be another's by now.
holder() {
	pid=$(cat "$1" 2>/dev/null) && [ -n "$pid" ] && [ "$pid" != $$ ] &&
		ps -p "$pid" -o command= 2>/dev/null | grep -Eq "$2" && echo "$pid"
}

# Make $START, or fail if it is there. Linked into place with its content, so that
# of two starts at once one gets it, and neither ever reads it empty.
claim() {
	echo $$ >"$START.$$" && ln "$START.$$" "$START" 2>/dev/null
	claimed=$?
	rm -f "$START.$$"
	return "$claimed"
}

# Run a command to its end, as $status. It runs in the background, since a shell
# acts on a signal only once its foreground command has ended.
attend() {
	"$@" >>"$LOG" 2>&1 &
	child=$!
	# A signal that came before the shell knew the child.
	[ -z "$stopped" ] || kill -TERM "$child" 2>/dev/null
	status=0
	wait "$child" || status=$?
	# A signal ends the wait and not the child.
	while kill -0 "$child" 2>/dev/null; do
		status=0
		wait "$child" || status=$?
	done
	child=
}

mkdir -p "$LAB_HOME" || fail "cannot make $LAB_HOME"

# One lab per store: a running host's worktree is not ours to remove. The host
# writes its process to `lock` and removes it when it ends; a killed host leaves it.
if pid=$(holder "$LAB_HOME/lock" "adapters/local/main\.ts"); then
	fail "a lab is already running (process $pid) on $LAB_HOME; stop it first"
fi
if ! claim; then
	if pid=$(holder "$START" "(start|local-lab)\.sh"); then
		fail "a lab is already starting (process $pid) on $LAB_HOME; stop it first"
	fi
	rm -f "$START"
	claim || fail "cannot make $START"
fi

child= stopped=
trap 'remove_run; rm -f "$START"' EXIT
# Stopping this script stops what it runs; the worktree goes once that has ended.
trap 'stopped=1; [ -z "$child" ] || kill -TERM "$child" 2>/dev/null' INT TERM HUP

attend git -C "$REPO" fetch --quiet origin main
[ -z "$stopped" ] || exit 143
[ "$status" -eq 0 ] || fail "cannot fetch origin in $REPO, the clone LASSO_REPO names; see $LOG"
remove_run
# Locked, so a cleanup of worktrees passes it by while the lab runs.
git -C "$REPO" worktree add --quiet --detach --lock --reason "the running local lab" "$RUN" origin/main ||
	fail "cannot add a worktree of origin/main at $RUN"
echo "swarm-lab: starting the lab from origin/main at $(git -C "$RUN" rev-parse --short HEAD) in $RUN" >>"$LOG"

cd "$RUN/lab" || exit 1
attend pnpm install --ignore-workspace --frozen-lockfile
[ -z "$stopped" ] || exit 143
[ "$status" -eq 0 ] || fail "pnpm install failed in $RUN/lab; see $LOG"

export LAB_LOCAL_HOME="$LAB_HOME"
unset ANTHROPIC_API_KEY
attend scripts/with-secrets.sh node adapters/local/main.ts
[ "$status" -eq 0 ] || echo "swarm-lab: the lab ended with exit $status; see $LOG" >&2
exit "$status"
