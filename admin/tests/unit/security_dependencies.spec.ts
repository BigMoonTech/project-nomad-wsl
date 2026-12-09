import * as assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

// Regression checks for the critical advisories fixed in December 2026:
// - maplibre-gl < 5.24.1: attribution sanitizer bypass (GHSA-jrc7-96c5-q579)
// - cross-spawn < 7.1.1: Windows cmd.exe command/argument injection
//   (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f)
// - proxy-addr < 2.0.8: IP spoofing through IPv4-mapped IPv6 trust subnets
//   (GHSA-jqcg-44mw-7w3h)
// Every installed copy is checked, so a nested or reintroduced old copy fails.

const require = createRequire(import.meta.url)

function findAppRoot() {
  let dir = dirname(new URL(import.meta.url).pathname)
  while (!existsSync(join(dir, 'node_modules'))) {
    const parent = dirname(dir)
    if (parent === dir) throw new Error('node_modules not found above the test file')
    dir = parent
  }
  return dir
}

const appRoot = findAppRoot()

function installedCopies(name: string) {
  const copies: { path: string; version: string }[] = []
  const visit = (modulesDir: string) => {
    const pkgJson = join(modulesDir, name, 'package.json')
    if (existsSync(pkgJson)) {
      copies.push({
        path: join(modulesDir, name),
        version: JSON.parse(readFileSync(pkgJson, 'utf8')).version,
      })
    }
    for (const entry of readdirSync(modulesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const scoped = entry.name.startsWith('@')
        ? readdirSync(join(modulesDir, entry.name)).map((child) => join(entry.name, child))
        : [entry.name]
      for (const pkg of scoped) {
        const nested = join(modulesDir, pkg, 'node_modules')
        if (existsSync(nested)) visit(nested)
      }
    }
  }
  visit(join(appRoot, 'node_modules'))
  return copies
}

function atLeast(version: string, minimum: string) {
  const parse = (v: string) => v.split(/[-+]/)[0].split('.').map(Number)
  const [a, b] = [parse(version), parse(minimum)]
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return true
}

for (const [name, minimum] of [
  ['maplibre-gl', '5.24.1'],
  ['cross-spawn', '7.1.1'],
  ['proxy-addr', '2.0.8'],
] as const) {
  test(`every installed ${name} copy is at least ${minimum}`, () => {
    const copies = installedCopies(name)
    assert.ok(copies.length > 0, `${name} is not installed`)
    for (const copy of copies) {
      assert.ok(
        atLeast(copy.version, minimum),
        `${copy.path} is ${copy.version}; the patched release is ${minimum}`
      )
    }
  })
}

// Direct dependencies the app itself loads, reviewed in December 2026:
// - sharp < 0.35.5: bundled libvips, libheif and librsvg advisories
//   (GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w)
// - tar < 8.0.2: symlink escapes, PAX header injection and memory exhaustion
//   during extraction (GHSA-gvrf-jx37-rjv5, GHSA-mpg7-vg3p-wc3m, GHSA-7c32-79xj-j3jp
//   and others)
// - stream-json < 3.6.0: Assembler prototype pollution and filter DoS
//   (GHSA-mjw6-4jj6-33hc, GHSA-528h-pc64-c93x, GHSA-hqr4-qq8f-hg3x)
// Only the copy the app resolves is checked: node-gyp, a build tool of
// @openzim/libzim, keeps its own tar 7 for downloading Node headers, which the
// image build skips by pointing it at the local headers.
for (const [name, minimum] of [
  ['sharp', '0.35.5'],
  ['tar', '8.0.2'],
  ['stream-json', '3.6.0'],
] as const) {
  test(`the app's own ${name} is at least ${minimum}`, () => {
    const pkgJson = join(appRoot, 'node_modules', name, 'package.json')
    assert.ok(existsSync(pkgJson), `${name} is not installed`)
    const { version } = JSON.parse(readFileSync(pkgJson, 'utf8'))
    assert.ok(atLeast(version, minimum), `${name} is ${version}; the patched release is ${minimum}`)
  })
}

test('trusted proxy subnets do not trust addresses from the other IP family', () => {
  // Resolve proxy-addr the way the Adonis HTTP server does.
  const httpServer = join(appRoot, 'node_modules', '@adonisjs', 'http-server', 'package.json')
  const proxyAddr = createRequire(httpServer)('proxy-addr')

  // A plain IPv6 subnet used to match every IPv4 address after mapping, so a
  // trust setting like "::/64" let any IPv4 peer spoof X-Forwarded-For.
  const ipv6Only = proxyAddr.compile(['::/64'])
  assert.equal(ipv6Only('10.0.0.1', 0), false)
  assert.equal(ipv6Only('203.0.113.9', 0), false)
  assert.equal(proxyAddr.compile(['::/1'])('::ffff:8.8.8.8', 0), false)

  // Legitimate behavior is preserved: IPv4 subnets still match their mapped
  // forms, and Adonis's loopback default still trusts local proxies.
  assert.equal(proxyAddr.compile(['10.0.0.0/8'])('::ffff:10.0.0.1', 0), true)
  const loopback = proxyAddr.compile('loopback')
  assert.equal(loopback('127.0.0.1', 0), true)
  assert.equal(loopback('::ffff:127.0.0.1', 0), true)
  assert.equal(loopback('::1', 0), true)
  assert.equal(loopback('192.0.2.10', 0), false)
})

test('cross-spawn cmd.exe escaping rejects line breaks and neutralizes %VAR% expansion', () => {
  // cmd.exe escaping only runs on Windows, but the escaping module is
  // platform-independent, so the Windows fix can be checked on Linux too.
  const crossSpawn = require.resolve('cross-spawn')
  const escape = createRequire(crossSpawn)('./lib/util/escape.js')

  assert.throws(() => escape.argument('safe\r\ncalc.exe'), TypeError)
  assert.throws(() => escape.command('tool\ncalc.exe'), TypeError)
  // %VAR% is broken up with an empty %cd:~,% substring so cmd.exe cannot expand it.
  assert.equal(escape.argument('%COMSPEC%'), '^"%%cd:~,%COMSPEC%%cd:~,%^"')

  // Batch files are re-parsed by cmd.exe, so they need their own escaping.
  assert.equal(typeof escape.batchArgument, 'function')
  assert.equal(escape.batchArgument('a"&calc'), '"a""&calc"')
  // Backslashes before a quote are doubled instead of escaping the quote.
  assert.equal(escape.batchArgument('x\\"&calc'), '"x\\\\""&calc"')
  // Command names are quoted so cmd.exe cannot split them at spaces.
  assert.equal(escape.command('C:\\Program Files\\tool.exe'), '"C:\\Program Files\\tool.exe"')
})
