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
