#!/usr/bin/env sh
set -eu

IMAGE="${IMAGE:-analog-video-lab:latest}"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPOSITORY_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
WEB_DIR="$REPOSITORY_ROOT/web"

printf 'Building %s from %s\n' "$IMAGE" "$WEB_DIR"
docker build --tag "$IMAGE" --file "$WEB_DIR/Dockerfile" "$WEB_DIR"
