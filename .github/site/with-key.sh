#!/usr/bin/env bash
# Runs copy.mjs with the key that reads the private copy, and removes the key afterwards.
set -euo pipefail
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
umask 077
printf '%s\n' "$COPY_KEY" > "$home/key"
unset COPY_KEY
# GitHub's own public host key, from https://api.github.com/meta
echo 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' > "$home/known"
export GIT_SSH_COMMAND="ssh -i $home/key -o IdentitiesOnly=yes -o UserKnownHostsFile=$home/known -o StrictHostKeyChecking=yes"
node "$(dirname "$0")/copy.mjs" "$@"
