#!/usr/bin/env sh
set -eu

IMAGE="${IMAGE:-analog-video-lab:latest}"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPOSITORY_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
WEB_DIR="$REPOSITORY_ROOT/web"

printf 'Building %s from %s\n' "$IMAGE" "$REPOSITORY_ROOT"
# Context: the repository root (the web build also reads docs/, hardware/ and the encoder+decoder README, PROTOCOL.md and img/).
docker build --tag "$IMAGE" --file "$WEB_DIR/Dockerfile" "$REPOSITORY_ROOT"
