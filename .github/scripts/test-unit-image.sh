#!/usr/bin/env bash
set -euo pipefail
image=${1:?Usage: test-unit-image.sh IMAGE}
docker run --rm --network none --memory=1g --cpus=2 --entrypoint node "$image" --input-type=module -e '
import fs from "node:fs";
import { spawnSync } from "node:child_process";
// Adonis-dependent suites run in smoke-compose with a booted app. The CSS/source
// assertion runs in windows-editor; production images contain compiled assets.
const separate = new Set(["app_auto_update", "content_auto_update", "content_auto_update_backoff", "custom_app_guard", "dark_mode_contrast"]);
const files = fs.readdirSync("tests/unit").filter(name => name.endsWith(".spec.js") && !separate.has(name.replace(".spec.js", "")) && fs.readFileSync(`tests/unit/${name}`, "utf8").includes("node:test")).map(name => `tests/unit/${name}`);
if (!files.some(name => name.endsWith("native_dependencies.spec.js"))) throw new Error("Native dependency checks missing");
const result = spawnSync(process.execPath, ["--test", "--test-concurrency=2", ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
'
