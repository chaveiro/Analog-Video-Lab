# Analog Video Lab – Docker deployment

These scripts are for deployment. They do not build or start the image when created.

## Build

```sh
cd deployment/docker
./docker-build.sh
```

Override defaults:

```sh
IMAGE=my-registry/analog-video-lab:1.0 ./docker-build.sh
```

## Run

```sh
cd deployment/docker
./docker-run.sh
```

The lab will be available at `http://localhost:8080`.

Override defaults:

```sh
IMAGE=my-registry/analog-video-lab:1.0 HOST_PORT=8090 CONTAINER_NAME=video-lab ./docker-run.sh
```

## Docker Compose

```sh
cd deployment/docker
docker compose up -d
```

The compose file builds the image if it is not already available.

Override values with environment variables:

```sh
IMAGE=analog-video-lab:1.0 HOST_PORT=8090 CONTAINER_NAME=video-lab docker compose up -d
```

## Stop/remove

```sh
cd deployment/docker
docker compose down
```

## Run the published image

No build needed, on any computer with Docker (amd64 or arm64):

```sh
docker run -d --name analog-video-lab -p 8080:8080 --restart unless-stopped ghcr.io/chaveiro/analog-video-lab:latest
```

Use your own presets by mounting a `sources.json`:

```sh
docker run -d --name analog-video-lab -p 8080:8080 \
  -v "$PWD/sources.json:/app/dist/config/sources.json:ro" ghcr.io/chaveiro/analog-video-lab:latest
```

## Publish to GitHub Container Registry

`docker-push.sh` builds the image for `linux/amd64` and `linux/arm64` with `docker buildx` and pushes it to
`ghcr.io/chaveiro/analog-video-lab`:

```sh
cd deployment/docker
GITHUB_TOKEN=<token with write:packages> ./docker-push.sh        # :latest
GITHUB_TOKEN=<token> TAG=1.0 ./docker-push.sh                    # :1.0 and :latest
```

- Without `GITHUB_TOKEN` it uses an existing `docker login ghcr.io`.
- Other overrides: `REGISTRY`, `NAME`, `PLATFORMS` (e.g. `PLATFORMS=linux/amd64` for a quick single-platform push),
  `ALSO_LATEST=0`, `GHCR_USER`, `SOURCE_URL`.
- Building `arm64` on an x86 machine needs QEMU emulation; if the build reports an unsupported platform, install it
  once with `docker run --privileged --rm tonistiigi/binfmt --install arm64`.
- A new package on GHCR is private: make it public in the package settings on GitHub so others can pull it
  without logging in.
