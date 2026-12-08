"""Fail-closed backport of Kolibri's ContentUnavailablePage translation fix.

Upstream source fix: learningequality/kolibri@7ef6eac330fb726c70b3cf9ae09b285e8790a3f1.
The official wheel ships compiled assets. Reuse its existing learnString mixin;
do not replace the stable runtime with the unrelated 0.20 beta redesign.
"""

import gzip
import hashlib
import json
from pathlib import Path

import kolibri


EXPECTED_SHA256 = "d3f8371e09da810d59ec0f1e76e9d753d0ac1d4194a65dac112feeca452ef047"
ORIGINAL = 'name:"ContentUnavailablePage",components:'
PATCHED = 'name:"ContentUnavailablePage",mixins:[nH],components:'
MIXIN = 'let nH={methods:{learnString:function(e,t){return nQ.$tr(e,t)}}};'
OLD_NAME = "kolibri.plugins.learn.app-0.19.5.js"
NEW_NAME = "kolibri.plugins.learn.app-0.19.5-nomad1.js"


def patch_bundle(data):
    if hashlib.sha256(data).hexdigest() != EXPECTED_SHA256:
        raise ValueError("Unrecognized Kolibri bundle; review the new upstream build")
    source = data.decode("utf-8")
    if source.count(ORIGINAL) != 1 or source.count(MIXIN) != 1:
        raise ValueError("Expected component or translation mixin is missing")
    if source.index(MIXIN) > source.index(ORIGINAL):
        raise ValueError("Translation mixin must be initialized before the component")
    source = source.replace(ORIGINAL, PATCHED)
    source = source.replace(f"//# sourceMappingURL={OLD_NAME}.map", "")
    return source.encode("utf-8")


def main():
    plugin = Path(kolibri.__file__).parent / "plugins" / "learn"
    static = plugin / "static" / "kolibri.plugins.learn.app"
    data = patch_bundle(gzip.decompress((static / (OLD_NAME + ".gz")).read_bytes()))
    # A distinct filename prevents browsers from keeping a cached broken bundle.
    (static / NEW_NAME).write_bytes(data)
    (static / (NEW_NAME + ".gz")).write_bytes(gzip.compress(data, mtime=0))
    stats_path = plugin / "build" / "kolibri.plugins.learn.app_stats.json"
    stats = json.loads(stats_path.read_text())
    del stats["assets"][OLD_NAME + ".map"]
    stats_path.write_text(json.dumps(stats).replace(OLD_NAME, NEW_NAME) + "\n")
    print("Backported ContentUnavailablePage.learnString; cache-busted learn bundle")


if __name__ == "__main__":
    main()
