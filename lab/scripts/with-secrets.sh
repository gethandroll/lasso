#!/bin/sh
# with-secrets.sh <command>…: run a command with the local lab's settings and
# secrets in its environment, and in nothing else's. See lab/README.md, "Settings".
#
# They are the names in $LAB_LOCAL_HOME/settings.env, a file of mode 0600, which
# win over those in this repository's private/lab.env, where there is one, and those
# over the environment's; and LAB_LOCAL_TOKEN, the lab's own token, from
# $LAB_LOCAL_HOME/token. A CLOUDFLARE_API_KEY or GITHUB_TOKEN written as an op://
# item is read from 1Password by `op`, found on PATH or in $LAB_LOCAL_HOME/bin. It
# is signed in by a service account's token, from OP_SERVICE_ACCOUNT_TOKEN or, when
# that is not set, from the one line of $LAB_LOCAL_HOME/op-token, a file of mode
# 0600. The command is not given that token.
set -u

LAB_HOME=${LAB_LOCAL_HOME:-$HOME/.swarm-lab}
SETTINGS=$LAB_HOME/settings.env
OURS=$(dirname "$0")/../../private/lab.env
TOKEN_FILE=$LAB_HOME/op-token

fail() {
	echo "swarm-lab: $*" >&2
	exit 1
}

private() {
	[ -n "$(find -L "$1" -prune -perm 600)" ] || fail "$1 must be readable by you alone: chmod 600 $1"
}

# Put in $value the secret $2, or what 1Password holds at it. $1 is its name.
read_secret() {
	value=$2
	case $value in op://*) ;; *) return ;; esac
	op=$(command -v op) || op=$LAB_HOME/bin/op
	[ -x "$op" ] || fail "$1 is an op:// item, and 1Password's \`op\` is neither on PATH nor at $op"
	if [ -z "${OP_SERVICE_ACCOUNT_TOKEN:-}" ]; then
		[ -s "$TOKEN_FILE" ] || fail "nothing to sign in to 1Password with: set OP_SERVICE_ACCOUNT_TOKEN, or put the service account's token in $TOKEN_FILE"
		private "$TOKEN_FILE"
		OP_SERVICE_ACCOUNT_TOKEN=$(cat "$TOKEN_FILE") || fail "cannot read $TOKEN_FILE"
	fi
	export OP_SERVICE_ACCOUNT_TOKEN
	value=$("$op" read "$value") || fail "cannot read $1 from 1Password"
}

[ $# -gt 0 ] || fail "usage: with-secrets.sh <command>…"

[ -f "$SETTINGS" ] || [ -f "$OURS" ] || fail "there are no settings at $SETTINGS: write GITHUB_TOKEN and what else you use there, as lab/README.md says under \"Settings\""
set -a
[ ! -f "$OURS" ] || . "$OURS"
if [ -f "$SETTINGS" ]; then
	private "$SETTINGS"
	. "$SETTINGS"
fi
set +a

[ -n "${GITHUB_TOKEN:-}" ] || fail "GITHUB_TOKEN is not set in $SETTINGS"
read_secret GITHUB_TOKEN "$GITHUB_TOKEN"
GITHUB_TOKEN=$value
# Without it the lab serves `subscription` rows and refuses `gateway` ones.
if [ -n "${CLOUDFLARE_API_KEY:-}" ]; then
	read_secret CLOUDFLARE_API_KEY "$CLOUDFLARE_API_KEY"
	export CLOUDFLARE_API_KEY="$value"
fi
LAB_LOCAL_TOKEN=$(cat "$LAB_HOME/token") || fail "cannot read $LAB_HOME/token"

unset OP_SERVICE_ACCOUNT_TOKEN
export GITHUB_TOKEN LAB_LOCAL_TOKEN
exec "$@"
