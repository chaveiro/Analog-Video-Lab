#!/usr/bin/env sh
# Build the Analog Video Lab image for several platforms and push it to the GitHub Container Registry.
#
#   GITHUB_TOKEN=<token with write:packages> ./docker-push.sh          # pushes :latest
#   TAG=1.0 ./docker-push.sh                                           # pushes :1.0 and :latest
#
# Afterwards, on any computer:
#   docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest
set -eu

REGISTRY="${REGISTRY:-ghcr.io/chaveiro}"
NAME="${NAME:-analog-video-lab}"
TAG="${TAG:-latest}"
# Also move :latest when pushing a version tag (set ALSO_LATEST=0 to skip).
ALSO_LATEST="${ALSO_LATEST:-1}"
#PLATFORMS="${PLATFORMS:-linux/amd64,linux/arm64}"
PLATFORMS="${PLATFORMS:-linux/amd64}"
GHCR_USER="${GHCR_USER:-chaveiro}"
# Links the package to its repository on GitHub.
SOURCE_URL="${SOURCE_URL:-https://github.com/chaveiro/Analog-Video-Lab}"
BUILDER="${BUILDER:-analog-video-lab-builder}"

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPOSITORY_ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)
WEB_DIR="$REPOSITORY_ROOT/web"
IMAGE="$REGISTRY/$NAME"

if [ -n "${GITHUB_TOKEN:-}" ]; then
  printf '%s' "$GITHUB_TOKEN" | docker login ghcr.io --username "$GHCR_USER" --password-stdin
else
  DOCKER_CONFIG_FILE="${DOCKER_CONFIG:-$HOME/.docker}/config.json"
  if ! grep -qs -e '"ghcr.io"' -e '"credsStore"' "$DOCKER_CONFIG_FILE"; then
    echo "ERROR: GITHUB_TOKEN not set and no docker login for ghcr.io found in $DOCKER_CONFIG_FILE." >&2
    echo "Run: GITHUB_TOKEN=<PAT with write:packages> $0   (or: docker login ghcr.io -u $GHCR_USER)" >&2
    exit 1
  fi
  echo "GITHUB_TOKEN not set: using the existing docker login for ghcr.io"
fi

# Multi-platform builds need a buildx builder with the docker-container driver.
if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  docker buildx create --name "$BUILDER" --driver docker-container >/dev/null
fi

set -- --tag "$IMAGE:$TAG"
if [ "$TAG" != "latest" ] && [ "$ALSO_LATEST" = "1" ]; then
  set -- "$@" --tag "$IMAGE:latest"
fi

printf 'Building %s (%s) from %s and pushing to %s\n' "$IMAGE:$TAG" "$PLATFORMS" "$REPOSITORY_ROOT" "$REGISTRY"
# Context: the repository root (the web build also reads docs/, hardware/ and the encoder+decoder README, PROTOCOL.md and img/).
docker buildx build \
  --builder "$BUILDER" \
  --platform "$PLATFORMS" \
  --label "org.opencontainers.image.source=$SOURCE_URL" \
  --label "org.opencontainers.image.title=Analog Video Lab + Encoder/Decoder" \
  "$@" \
  --file "$WEB_DIR/Dockerfile" \
  --push \
  "$REPOSITORY_ROOT"

printf '\nPushed. Run it anywhere with:\n  docker run -d --name %s -p 8080:8080 --restart unless-stopped %s:%s\n' "$NAME" "$IMAGE" "$TAG"
