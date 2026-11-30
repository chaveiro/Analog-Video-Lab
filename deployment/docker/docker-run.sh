#!/usr/bin/env sh
set -eu

IMAGE="${IMAGE:-analog-video-lab:latest}"
HOST_PORT="${HOST_PORT:-8080}"
CONTAINER_NAME="${CONTAINER_NAME:-analog-video-lab}"

printf 'Starting %s as %s on http://localhost:%s\n' "$IMAGE" "$CONTAINER_NAME" "$HOST_PORT"

docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
docker run --detach --name "$CONTAINER_NAME" --publish "$HOST_PORT:8080" --restart unless-stopped "$IMAGE"
