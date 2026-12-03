# Analog Video Lab – deployment

The lab is published two ways: as a static site on GitHub Pages and as a Docker image.

## GitHub Pages

Live at <https://chaveiro.github.io/Analog-Video-Lab/>.

The workflow [`.github/workflows/pages.yml`](../.github/workflows/pages.yml) builds `web/` (`npm ci && npm run build`)
and publishes `web/dist`. To update the site, push changes under `web/` (or the notes shown in the Documentation panel:
`docs/`, `hardware/`, `firmware/`) to `main`:

```sh
git add web
git commit -m "Update web app"
git push
```

The site is rebuilt automatically; follow the run in the repository's **Actions** tab (the new version is live a
minute or two after it turns green). To redeploy without changes, open **Actions → Deploy to GitHub Pages → Run
workflow**.

- One-time setup: **Settings → Pages → Source: GitHub Actions** (already done once the site is live).
- Presets (`web/public/config/sources.json`) and test cards under `web/public/` are published with the site, and
  the firmware images, manifests and documentation of `firmware/` and `hardware/` are bundled into it at build
  time, so editing them and pushing updates the site too.
- Keep links inside the app relative (`media/...`, not `/media/...`): the site is served from the
  `/Analog-Video-Lab/` subpath.
- Check a build locally before pushing with `cd web && npm run build && npx vite preview`.

## Docker

These scripts are for deployment. They do not build or start the image when created.

## Build

```sh
cd deployment
./docker-build.sh
```

Override defaults:

```sh
IMAGE=my-registry/analog-video-lab:1.0 ./docker-build.sh
```

## Run

```sh
cd deployment
./docker-run.sh
```

The lab will be available at `http://localhost:8080`.

Override defaults:

```sh
IMAGE=my-registry/analog-video-lab:1.0 HOST_PORT=8090 CONTAINER_NAME=video-lab ./docker-run.sh
```

## Docker Compose

```sh
cd deployment
docker compose up -d
```

The compose file builds the image if it is not already available.

Override values with environment variables:

```sh
IMAGE=analog-video-lab:1.0 HOST_PORT=8090 CONTAINER_NAME=video-lab docker compose up -d
```

## Stop/remove

```sh
cd deployment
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

`docker-push.sh` builds the image with `docker buildx` (default platform `linux/amd64`; set
`PLATFORMS=linux/amd64,linux/arm64` for both) and pushes it to
`ghcr.io/chaveiro/analog-video-lab`:

```sh
cd deployment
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
