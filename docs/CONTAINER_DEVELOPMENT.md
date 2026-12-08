# Isolated container checks on Windows and DGX Spark

Use the same checkout and Dockerfile on Windows with Docker Desktop/WSL2 and on
native Linux, including ARM64 DGX Spark. Docker builds for the local architecture
by default. Testing on Spark exercises native ARM64; an ARM64 build on an x86-64
PC uses emulation and is not a substitute for native hardware validation.

## Build with resource limits

From the repository root, create a separate build worker once:

```sh
docker buildx create --name nomad-dev --driver docker-container --driver-opt memory=6g,memory-swap=6g,cpu-period=100000,cpu-quota=200000
```

Build using that worker explicitly. This does not change your default builder,
replace an installed image tag, or restart containers:

```sh
docker buildx build --builder nomad-dev --build-arg VERSION=dev-check -t nomad-admin:dev-check --load .
```

The worker gets up to two CPUs and 6 GiB of RAM. Those limits work on both
platforms. Disk and network bandwidth remain shared, so builds can still slow
downloads. Windows also has Docker Desktop's overall WSL memory allocation.

## Run native and resource checks

This command uses a disposable container with no network, published ports, host
mounts, or production volumes. It writes its small ZIM/SQLite fixtures to its own
temporary directory and removes them:

```sh
docker run --rm --network none --cpus=2 --memory=512m --entrypoint node nomad-admin:dev-check --test tests/unit/native_dependencies.spec.js tests/unit/exec_timeout.spec.js tests/unit/wsl_disk.spec.js
```

When finished building, stop only this build worker to release its runtime
resources while retaining its cache:

```sh
docker buildx stop nomad-dev
```

## Full application smoke test

On Linux or inside the WSL terminal, `.github/scripts/smoke-compose.sh` tests
startup, migrations, and a queued download. It requires Bash, jq, Git and Docker
Compose, plus a local image named `nomad-admin:ci`. On x86-64 it also uses the
`v1.32.101` Git tag and published image to check upgrades from the older WSL release.
To use your development image and test an upgrade from another available release:

```sh
SMOKE_IMAGE=nomad-admin:dev-check SMOKE_PREVIOUS_VERSION=1.35.106 bash .github/scripts/smoke-compose.sh
```

The previous release's Git tag must be present locally. On ARM64 the script
currently tests a fresh installation; its historical WSL upgrade fixture is x86-64 only.

The script generates its own Compose project, database, cache and storage volumes,
publishes no application port and does not mount the Docker socket or live storage.
It caps the app at 2 GiB/two CPUs, MySQL at 1 GiB/one CPU, and Redis at 256 MiB/half
a CPU. Cleanup removes only that generated test project and its volumes.

For interactive development, use a separate development database, Redis instance,
storage directory and host port as well. Changing only the web port does not
isolate queued jobs or stored content. The production installer/Compose file is
not the command to run for these tests.
