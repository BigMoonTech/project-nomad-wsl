# Kolibri stable frontend backport

Based on the official Kolibri **0.19.5** multi-platform image, pinned by digest.
Windows/WSL uses its Linux amd64 image; DGX Spark uses native Linux arm64.

The stable `ContentUnavailablePage` calls `learnString` without defining it,
causing `TypeError: this.learnString is not a function` and a blank page when
content is unavailable. [Upstream fixed the component](https://github.com/learningequality/kolibri/commit/7ef6eac330fb726c70b3cf9ae09b285e8790a3f1)
in the 0.20 development line. This image applies the equivalent fix to the stable
bundle using its existing translation mixin, without adopting the beta redesign.

The patch verifies the complete uncompressed SHA-256 and both expected symbols
before modifying anything. Its new asset filename invalidates old browser caches.
An upstream image or bundle change fails the build and requires review; do not
update the checksum just to bypass that failure. Remove the patch once a stable
upstream release includes the fix.

The official entrypoint, unprivileged user, `/kolibri` data, and separate content
server remain intact. NOMAD Gen 2 uses web port 8310 and zip-content port 8311;
`KOLIBRI_ZIP_CONTENT_PORT=8311` must agree with the published port. Legacy Kolibri
on 8300 is a separate installation and is not migrated by this change.

This fixes the crash displaying unavailable content. It does not install missing
channels or transfer the legacy installation's lessons. Import content through
Gen 2's Device → Channels interface before expecting offline playback.
