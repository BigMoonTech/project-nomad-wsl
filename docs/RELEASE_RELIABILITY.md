# Release reliability review

Prepared on `codex/release-reliability` for the proposed **1.35.300** release.
This is a review checklist, not a record of a deployment. The running 1.35.106
installation and its active downloads have not been restarted or modified.

## Walkthrough: regional maps

The country picker asks `MapsController.extractPreflight` for an estimate before
queuing an extract. The old one-minute subprocess limit could terminate a valid
estimate for a large country and surface an HTTP 500.

The two upstream fixes from [NOMAD PR #1423](https://github.com/Crosstalk-Solutions/project-nomad/pull/1423)
allow ten minutes, report an understandable HTTP 504 when that limit is exceeded,
and connect cancellation all the way from the picker to the child process.
Changing selection or closing the picker cancels an abandoned estimate. It does
not cancel already queued map downloads or change global-map downloading.

The smoke test checks success, genuine failures, timeout reporting, completed
responses, disconnected clients, and a real child receiving SIGTERM on cancellation.
The large public planet download is deliberately not used as a test fixture.

## Walkthrough: Kolibri Gen 2

The observed blank route was `/en/learn/#/resources-unavailable`. Kolibri 0.19.4
and 0.19.5 call a missing `learnString` method on that page. The stable backport
uses upstream's existing translation mixin and verifies the original asset hash
before patching. A new asset filename avoids retaining a broken browser cache.
See [the image notes](../install/nomad-kolibri/README.md) and
[upstream's source fix](https://github.com/learningequality/kolibri/commit/7ef6eac330fb726c70b3cf9ae09b285e8790a3f1).

The image is based on official 0.19.5, not the 0.20 beta. Fresh Gen 2 installations
select the fork image; existing unmodified Gen 2 installations are offered the
backport through the normal service update flow. A catalog sync does not pretend
that a running old image has already been updated. Custom/user-modified images
and newer upstream versions are preserved. Legacy 0.12.8 remains separate.

The Gen 2 data bind, web port, zip-content port and environment survive updates
and rollback. The patched unavailable-resource page renders without JavaScript
exceptions in a headless browser. Both web and zip-content listeners were checked
on amd64 and emulated arm64. Missing channels still need to be imported into Gen 2;
this patch does not recover or copy lesson content automatically.

## Resource display and editor setup

The earlier work is present in commit `1649ed5` ("show real WSL2 storage disk in
System > Storage panel"). It taught `system_service.ts` to measure the filesystem
holding NOMAD data via `wsl_disk.ts`. It did not query physical Windows RAM or
replace WSL's virtual disk capacity with the size/free space of its backing drive.
This release keeps that measurement and clarifies its labels; it does not raise
the WSL memory allocation or change what resources the app can actually use.

- The Windows host reporter is excluded. Memory continues to represent resources
  visible to NOMAD's Linux environment; storage continues to use the filesystem
  holding NOMAD data. The WSL labels explain the difference from physical Windows
  RAM and disk. Native Linux labels remain appropriate to native Linux.
- The Windows README advertises this clarity. The main README advertises native
  Linux ARM64/DGX Spark support. Spark GPU hardware validation is separate from
  testing an ARM64 Command Center image under emulation.
- Node 26.14.0, `@openzim/libzim` 4.7.0, native libzim 9.8.2-1 and SQLite 12.11.1
  are coordinated in the lockfile, image and CI. Linux archives are checksum-pinned
  per architecture. Old ZIM compatibility, new ZIM write/read, Sharp and SQLite
  transaction/reopen checks passed on both architectures.
- [Windows editor instructions](WINDOWS_EDITOR.md) use `admin/package.json` and
  `npm ci --ignore-scripts --include=dev`. The editor checks do not start the app.
- ESLint now includes React `.tsx` pages. Formatting changes have separate commits;
  the behavior changes fix missing notification/icon references, obsolete upload
  options and query error handling. Server/client typechecks and ESLint pass.
  PyCharm's additional inspections, such as optional JSDoc suggestions, are separate.
- [Isolated development checks](CONTAINER_DEVELOPMENT.md) work with Docker Desktop
  on Windows and native Docker on Spark, using separate storage/DB/cache and limits.

## Notifications

The email form remains the upstream Crosstalk/Project NOMAD newsletter and says so.
A separate GitHub link explains how to watch this fork's releases. Early Access
is a local preference for eligible fork prereleases; it is not an email signup.

## Local validation completed

The final candidate was checked on 2026-12-08 UTC with isolated test storage,
databases and cache. The live installation and its download storage were not used
as test fixtures.

| Check | Result |
| --- | --- |
| Windows Node 26 editor install, server/client TypeScript and ESLint | Passed; zero ESLint errors or warnings |
| Compiled unit suite | 650 passed on amd64 and 650 passed on emulated arm64 |
| Booted application service unit suite | 51 passed on each architecture |
| Source-based UI contrast checks | 2 passed |
| Application upgrade/worker smoke test | Passed on both architectures; database sentinel retained and queued fixture download completed |
| Map estimate cancellation and Kolibri install/update/rollback checks | Passed on both architectures |
| Kolibri web/zip-content listeners and patched assets | Passed on both architectures |
| Kolibri unavailable-resource page in a browser | Rendered without JavaScript exceptions on amd64 |
| Disk collector without a host mount | Reported the isolated storage filesystem without the missing-mount error |

The application and Kolibri images built successfully for both architectures.
Temporary test containers and volumes were removed; the dedicated build worker
was stopped with its cache retained. Local ARM64 checks used emulation on this
Windows machine. Native ARM64 CI and DGX Spark hardware checks remain pending,
as does checking real imported lessons after a separately approved deployment.

## Dependency audit

The production audit decreased from **57 to 51 flagged package entries** after the
native dependency upgrade: 6 low, 25 moderate, 17 high and 3 critical remain.
No newly flagged package names were introduced. These are package entries,
including inherited parent alerts, not a count of demonstrated NOMAD exploits.

The three critical entries were then fixed: MapLibre 4.7.1 to 5.24.1
(attribution sanitizer, GHSA-jrc7-96c5-q579), cross-spawn 7.0.6 to 7.1.2 (Windows
cmd.exe injection, GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f)
and proxy-addr 2.0.7 to 2.0.8 (IPv4-mapped IPv6 trust bypass, GHSA-jqcg-44mw-7w3h).
The production audit now reports **48 flagged package entries**: 6 low, 25 moderate,
17 high and 0 critical, with no newly flagged package names. MapLibre 5 is a major
upgrade; react-map-gl 8.1 already supports it, and the client build and type checks
pass, but the map page should still be checked by hand with real region files.

`tests/unit/security_dependencies.spec.ts` fails if any installed copy of the three
packages drops below its patched version, and checks the proxy-addr and cross-spawn
fixes directly. `tests/unit/map_attribution_sanitizer.spec.ts` renders a map in
Chromium with hostile attribution markup; it runs where Playwright is available and
is skipped in the production image. Both failed against the old versions.
Adonis, Sharp, tar and stream-json still need coordinated review. No alerts have
been dismissed, and the successful build is not security clearance.

## Release steps to review together

1. Review the branch and its CI results, including native Ubuntu amd64/arm64 builds
   and the Windows editor job. Local ARM execution used emulation, not a Spark.
2. Review the dependency-audit findings and decide the security follow-up scope.
3. Use **1.35.300** for the first stable release of the Kolibri backport. Its initial
   catalog tag is pinned to that version. If choosing a different first version,
   update `FIRST_NOMAD_KOLIBRI_RELEASE` and its tests before building. The first
   backport tag must exist before an RC or stable Command Center can install it.
4. After merging the reviewed change, run the primary image workflow. It publishes
   Ollama, translation and Kolibri images first, then anonymously checks both
   architectures before publishing Command Center. A newly created GHCR Kolibri
   package may need to be made public before this verification can pass.
5. Build/publish the disk collector as well, so existing users receive its guarded
   mount lookup. Keep release metadata, image versions and the fork's GitHub
   release aligned; update checks read this fork's releases.
6. Wait for local downloads to finish before installing the release. Apply the
   Kolibri Gen 2 service update separately through Supply Depot, then verify a real
   imported lesson/video and an interactive exercise on the target installation.
   Never select wipe/reinstall to apply this fix.

There is no release publication, automatic update, live resource reconfiguration,
or live content migration as part of preparing this branch.
