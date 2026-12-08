# Windows editor setup

The Command Center uses TypeScript and Node 26. Its production runtime is Linux:
Docker Desktop with WSL2 on Windows, or Docker Engine on native amd64/arm64 Linux.
Windows can edit and check the source without starting the application.

## PyCharm

1. Open Settings and search for **JavaScript Runtime** (called **Node.js** in some
   versions). Set the project Node interpreter to the Node 26 `node.exe` downloaded
   by JetBrains. A path under `%APPDATA%\JetBrains\PyCharm…\node\versions\…` is normal.
   Match the version in `admin/.node-version`; there is no need for a second Node
   installation under `Program Files`.
2. Open **Run → Edit Configurations → + → npm**. Name it **Install editor dependencies**.
3. Choose **`admin/package.json`**, not the package at the repository root. Select
   command **ci** and arguments **`--ignore-scripts --include=dev`**. Select the project
   Node interpreter and its matching npm installation. Run this configuration.
4. Add another npm configuration called **Typecheck**, using the same package and
   interpreter, command **run**, and script **typecheck**. It checks server source code;
   it does not start a server, run migrations, or connect to the running app.

The React frontend has a separate TypeScript configuration. Check it with:

```sh
npm run typecheck:client
```

Add npm configurations for **typecheck:client** and **lint** in the same way.
All three checks run in CI. Lint now includes the React `.tsx` pages as well as
the server `.ts` source, using the project's shared formatting rules. The production
Vite build transpiles frontend code; the separate check validates its types.

`npm ci` installs the exact lockfile versions and replaces an incomplete
`admin/node_modules`. `--ignore-scripts` skips native installation hooks, so this
is an editor setup, not a full Windows application runtime. Vite and TypeScript
packages are available to the editor after installation. Do not use **dev** or
**work:all** against a live installation's database/cache.

If Windows reports `EPERM` while removing directories, close the affected terminal
and stop IDE indexing processes holding those files before retrying. Keep the npm
debug log; do not delete the lockfile or clear all caches to work around the error.

## Native compatibility checks

`@openzim/libzim` is the Node binding for the C++ library that reads ZIM offline
archives. NOMAD uses it for library metadata, illustrations and AI article
extraction. The container build pairs binding 4.7.0 with native libzim 9.8.2-1 and
verifies each architecture's downloaded archive. This upgrade supports Node 26;
it does not add a native Windows build of the Node binding.

The PR workflow builds and tests Linux images on both native x86-64 and ARM64
runners, including a real ZIM write/read check and a SQLite transaction/reopen
check. A separate Windows job verifies the editor install and map/WSL utilities.
Run full application integration tests with disposable databases, cache and
storage. Updating this checkout or its editor dependencies does not update the
installed app; that requires a separately scheduled deployment.
