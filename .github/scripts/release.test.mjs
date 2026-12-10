// Tests for .github/scripts/release.mjs. Run with: node --test .github/scripts/release.test.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, test } from 'node:test'

import {
  CANDIDATE_ASSET,
  GitHubClient,
  IMAGES,
  NON_IMAGE_PATHS,
  REGISTRY,
  buildReleaseNotes,
  compareVersions,
  draft,
  formatUpstreamBody,
  isNonImagePath,
  nextForkVersion,
  plan,
  platformDigests,
  publishCheck,
  publishPromote,
  releaseTarget,
  sameImages,
  upstreamChanges,
} from './release.mjs'

const REPO = 'BigMoonTech/project-nomad-wsl'
const HEAD = 'a'.repeat(40)
const OLD = 'b'.repeat(40)
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const digest = (seed) => `sha256:${sha256(String(seed))}`

const UPSTREAM_NOTES_1_35_3 = `# Release Notes

## Version 1.35.3 - December 8, 2026

### Features

### Bug Fixes

### Improvements
- **Dependencies**: update various dependencies (#1727). Thanks @jakeaturner for the contribution!

## Version 1.35.2 - November 24, 2026

### Features

### Bug Fixes
- **Apps**: keep a path UI location when editing an app (#1584, #1604). Thanks @FuryNocturn and @jakeaturner for the contribution!
- **Docker**: cap container logs at 3 x 10 MB (#1419). Thanks @chriscrosstalk for the contribution!

### Improvements

## Version 1.35.1 - October 5, 2026

### Bug Fixes
- **AI**: probe a model before disabling image attachments (#1409). Thanks @chriscrosstalk for the contribution!
`
const UPSTREAM_NOTES_1_35_1 = UPSTREAM_NOTES_1_35_3.slice(
  UPSTREAM_NOTES_1_35_3.indexOf('## Version 1.35.1')
)

const GENERATED = `## What's Changed
* fix(security): block other websites from driving the Command Center by @BigMoonTech in https://github.com/${REPO}/pull/9
* fix(deps): patch critical advisories by @BigMoonTech in https://github.com/${REPO}/pull/10


**Full Changelog**: https://github.com/${REPO}/compare/v1.35.106...v1.35.300`

describe('fork version numbers', () => {
  const cases = [
    ['1.35.106', '1.35.3', '1.35.300', 'upstream patch 3 starts the .300 block'],
    ['1.35.300', '1.35.3', '1.35.301', 'a fork-only release adds one'],
    ['1.35.301', '1.35.4', '1.35.400', 'the next upstream patch takes over'],
    ['1.35.300', '1.36.0', '1.36.001', 'a new upstream minor starts at .001'],
    ['1.35.300', '1.36.2', '1.36.200', 'a new minor that is already patched'],
    ['1.36.001', '1.36.0', '1.36.002', 'fork releases on a new minor'],
    ['1.35.300', null, '1.35.301', 'unknown upstream adds one'],
    ['1.35.401', '1.35.3', '1.35.402', 'an older upstream never lowers the number'],
  ]
  for (const [previous, upstream, expected, why] of cases) {
    test(`${previous} + upstream ${upstream} -> ${expected} (${why})`, () => {
      assert.equal(nextForkVersion(previous, upstream), expected)
      assert.equal(compareVersions(expected, previous), 1)
    })
  }

  test('stops before the fork sequence runs into the next upstream block', () => {
    assert.throws(() => nextForkVersion('1.35.399', '1.35.3'), /last fork release/)
  })

  test('compares like the in-app updater', () => {
    assert.equal(compareVersions('1.35.300', '1.35.106'), 1)
    assert.equal(compareVersions('1.36.001', '1.35.399'), 1)
    assert.equal(compareVersions('v1.35.300', '1.35.300'), 0)
    assert.equal(compareVersions('1.35.301-rc.1', '1.35.301'), -1)
    assert.equal(compareVersions('1.35.301-rc.10', '1.35.301-rc.2'), 1)
  })
})

describe('release notes', () => {
  test('finds the upstream releases merged since the previous release', () => {
    const upstream = upstreamChanges(UPSTREAM_NOTES_1_35_3, UPSTREAM_NOTES_1_35_1)
    assert.equal(upstream.headVersion, '1.35.3')
    assert.equal(upstream.previousVersion, '1.35.1')
    assert.deepEqual(
      upstream.releases.map((section) => section.version),
      ['1.35.3', '1.35.2']
    )
    assert.equal(upstreamChanges(UPSTREAM_NOTES_1_35_3, UPSTREAM_NOTES_1_35_3).releases.length, 0)
  })

  test('includes unreleased upstream notes once', () => {
    const head = UPSTREAM_NOTES_1_35_3.replace(
      '## Version 1.35.3',
      '## Unreleased\n\n### Bug Fixes\n- **Maps**: fix a thing (#1800). Thanks @someone for the contribution!\n\n## Version 1.35.3'
    )
    const fresh = upstreamChanges(head, UPSTREAM_NOTES_1_35_3)
    assert.match(fresh.unreleased.body, /fix a thing/)
    assert.equal(upstreamChanges(head, head).unreleased, null)
  })

  test('drops empty subsections and contributor mentions, and links upstream PRs', () => {
    const [section] = upstreamChanges(UPSTREAM_NOTES_1_35_3, UPSTREAM_NOTES_1_35_1).releases
    assert.equal(
      formatUpstreamBody(section.body),
      '**Improvements**\n- **Dependencies**: update various dependencies ([#1727](https://github.com/Crosstalk-Solutions/project-nomad/pull/1727)).'
    )
    const formatted = formatUpstreamBody(
      '### Bug Fixes\n- a (#1584, #1604). Thanks @x and @y for the contribution!'
    )
    assert.match(formatted, /\(\[#1584\]\(\S+\/pull\/1584\), \[#1604\]\(\S+\/pull\/1604\)\)\.$/)
    assert.doesNotMatch(formatted, /@/)
  })

  test('writes the fork changes, upstream notes and update steps', () => {
    const notes = buildReleaseNotes({
      repository: REPO,
      version: '1.35.300',
      previousTag: 'v1.35.106',
      upstream: upstreamChanges(UPSTREAM_NOTES_1_35_3, UPSTREAM_NOTES_1_35_1),
      generatedNotes: GENERATED,
    })
    assert.equal(notes.title, 'v1.35.300 — Upstream 1.35.3')
    assert.match(
      notes.body,
      /^This release brings the Windows\/WSL2 and ARM64 fork up to upstream \*\*Project N\.O\.M\.A\.D\. 1\.35\.3\*\* and includes 2 pull requests merged since v1\.35\.106\./
    )
    assert.match(notes.body, /## Fork changes\n\n\* fix\(security\)/)
    assert.match(
      notes.body,
      /## From upstream 1\.35\.2 and 1\.35\.3\n\n### 1\.35\.3 \(December 8, 2026\)/
    )
    assert.match(
      notes.body,
      /### 1\.35\.2 \(November 24, 2026\)\n\n\*\*Bug Fixes\*\*\n- \*\*Apps\*\*/
    )
    assert.match(notes.body, /update the Command Center to \*\*1\.35\.300\*\*/)
    assert.match(notes.body, /up -d --no-deps --pull always updater disk-collector/)
    assert.match(
      notes.body,
      /\*\*Full changelog:\*\* https:\/\/github\.com\/\S+\/compare\/v1\.35\.106\.\.\.v1\.35\.300\n$/
    )
    assert.doesNotMatch(notes.body, /What's Changed|Full Changelog\*\*:|Thanks @|1\.35\.1 \(/)
  })

  test('keeps a fork-only release short', () => {
    const notes = buildReleaseNotes({
      repository: REPO,
      version: '1.35.301',
      previousTag: 'v1.35.300',
      upstream: upstreamChanges(UPSTREAM_NOTES_1_35_3, UPSTREAM_NOTES_1_35_3),
      generatedNotes: `## What's Changed\n* fix(rag): restore Qdrant access by @BigMoonTech in https://github.com/${REPO}/pull/15\n\n**Full Changelog**: x`,
      prerelease: true,
    })
    assert.equal(notes.title, 'v1.35.301')
    assert.match(notes.body, /^This release includes 1 pull request merged since v1\.35\.300\./)
    assert.match(notes.body, /\*\*Pre-release\.\*\*/)
    assert.doesNotMatch(notes.body, /From upstream/)
  })
})

describe('image checks', () => {
  test('reads both Linux architectures and ignores attestations', () => {
    const raw = indexFor('x')
    assert.deepEqual(Object.keys(platformDigests(raw, 'ref')).sort(), ['amd64', 'arm64'])
  })

  test('rejects an image that is missing an architecture', () => {
    const raw = JSON.stringify({
      manifests: [{ digest: digest(1), platform: { os: 'linux', architecture: 'amd64' } }],
    })
    assert.throws(() => platformDigests(raw, 'ref'), /has amd64; a release needs amd64 and arm64/)
  })
})

describe('release commit', () => {
  test('knows which paths never reach an image', () => {
    assert.deepEqual(NON_IMAGE_PATHS, ['docs/**', 'CLAUDE.md', 'FAQ.md', '.github/**'])
    for (const path of ['docs/a.md', 'CLAUDE.md', 'FAQ.md', '.github/workflows/x.yml']) {
      assert.ok(isNonImagePath(path), path)
    }
    for (const path of ['README.md', 'admin/docs/release-notes.md', 'admin/CLAUDE.md', 'docs']) {
      assert.ok(!isNonImagePath(path), path)
    }
  })

  test('Release Candidate builds every merge to main, so the draft follows main', () => {
    const workflow = readFileSync(
      new URL('../workflows/release-candidate.yml', import.meta.url),
      'utf8'
    )
    assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]\n {2}workflow_dispatch:/m)
    assert.doesNotMatch(workflow, /paths(-ignore)?:/)
  })

  test('only counts a later commit with no image changes as the same images', async () => {
    const compare = (result) => ({ compareCommits: async () => result })
    const ahead = (...files) => compare({ status: 'ahead', files })
    assert.equal((await sameImages(ahead({ filename: 'docs/a.md' }), OLD, HEAD)).same, true)
    const renamed = await sameImages(
      ahead({ filename: 'docs/a.md', previous_filename: 'admin/a.md' }),
      OLD,
      HEAD
    )
    assert.deepEqual(renamed, { same: false, changed: ['admin/a.md'] })
    for (const status of ['behind', 'diverged']) {
      assert.equal((await sameImages(compare({ status, files: [] }), OLD, HEAD)).same, false)
    }
    assert.equal((await sameImages(compare(null), OLD, HEAD)).same, false)
    const many = Array.from({ length: 300 }, (_, index) => ({ filename: `docs/${index}.md` }))
    assert.equal((await sameImages(ahead(...many), OLD, HEAD)).same, false)
  })

  test('tags the build commit while it is the head, and a pre-release tag as built', async () => {
    const github = new FakeGitHub()
    const main = await releaseTarget(github, { ref: 'refs/heads/main', commit: HEAD })
    assert.equal(main.commit, HEAD)
    const fromTag = await releaseTarget(github, { ref: 'refs/tags/rc', commit: OLD })
    assert.equal(fromTag.commit, OLD)
    await assert.rejects(
      releaseTarget(github, { ref: 'refs/heads/gone', commit: OLD }),
      /The branch gone/
    )
  })
})

// ---------------------------------------------------------------------------
// Fakes for the command tests
// ---------------------------------------------------------------------------

function indexFor(seed) {
  return JSON.stringify({
    schemaVersion: 2,
    manifests: [
      { digest: digest(`${seed}-amd64`), platform: { os: 'linux', architecture: 'amd64' } },
      { digest: digest(`${seed}-att`), platform: { os: 'unknown', architecture: 'unknown' } },
      { digest: digest(`${seed}-arm64`), platform: { os: 'linux', architecture: 'arm64' } },
    ],
  })
}

class FakeRegistry {
  constructor() {
    this.manifests = new Map()
    this.calls = []
    this.private = new Set()
  }

  push(name, seed) {
    const raw = indexFor(seed)
    const ref = `${REGISTRY}/${name}@sha256:${sha256(raw)}`
    this.manifests.set(ref, raw)
    return `sha256:${sha256(raw)}`
  }

  inspectRaw(reference) {
    this.calls.push(['inspect', reference])
    const name = reference.slice(REGISTRY.length + 1).split(/[@:]/)[0]
    if (this.private.has(name)) throw new Error('unauthorized: authentication required')
    const raw = this.manifests.get(reference)
    if (!raw) throw new Error(`${reference}: not found`)
    return raw
  }

  tag(source, targets) {
    this.calls.push(['tag', source, ...targets])
    for (const target of targets) this.manifests.set(target, this.manifests.get(source))
  }
}

class FakeGitHub {
  constructor(releases = []) {
    this.releases = releases
    this.assets = new Map()
    this.tags = new Map()
    this.branches = new Map([['main', HEAD]])
    // Commits merged after HEAD: sha -> { parent, files }.
    this.history = new Map()
    // Commits that change a workflow file. Like GitHub, the fake refuses the Actions
    // token a release or tag at one unless a branch or tag already points at it.
    this.workflowCommits = new Set()
    this.calls = []
    this.nextId = 100
    this.generated = GENERATED
  }

  /** Merges a commit that changes `files` onto main. */
  merge(sha, files) {
    this.history.set(sha, { parent: this.branches.get('main'), files })
    this.branches.set('main', sha)
    if (files.some((file) => file.startsWith('.github/workflows/'))) this.workflowCommits.add(sha)
    return sha
  }

  refuseWorkflowCommit(sha) {
    const refs = [...this.branches.values(), ...this.tags.values()]
    if (this.workflowCommits.has(sha) && !refs.includes(sha)) {
      const error = new Error('GitHub failed with 403: Resource not accessible by integration')
      error.status = 403
      throw error
    }
  }

  addRelease(fields, candidate) {
    const release = {
      id: this.nextId++,
      draft: false,
      prerelease: false,
      name: fields.tag_name,
      body: '',
      assets: [],
      ...fields,
    }
    release.html_url = `https://github.com/${REPO}/releases/${release.id}`
    release.upload_url = `https://uploads.github.com/repos/${REPO}/releases/${release.id}/assets{?name,label}`
    this.releases.unshift(release)
    if (candidate) this.attach(release, candidate)
    return release
  }

  attach(release, candidate) {
    const asset = { id: this.nextId++, name: CANDIDATE_ASSET }
    this.assets.set(asset.id, JSON.stringify(candidate))
    release.assets.push(asset)
  }

  async latestRelease() {
    return (
      this.releases.find((release) => !release.draft && !release.prerelease && release.latest) ??
      null
    )
  }

  async publishedReleaseByTag(tag) {
    return this.releases.find((release) => !release.draft && release.tag_name === tag) ?? null
  }

  async getRelease(id) {
    return this.releases.find((release) => release.id === id)
  }

  async listReleases() {
    return [...this.releases]
  }

  async createRelease(data) {
    this.calls.push(['create', data])
    if (!this.tags.has(data.tag_name)) this.refuseWorkflowCommit(data.target_commitish)
    return this.addRelease(data)
  }

  async updateRelease(id, data) {
    this.calls.push(['update', id, data])
    if (data.target_commitish && !this.tags.has(data.tag_name)) {
      this.refuseWorkflowCommit(data.target_commitish)
    }
    const release = await this.getRelease(id)
    Object.assign(release, data)
    if (data.draft === false) {
      if (!this.tags.has(release.tag_name))
        this.tags.set(release.tag_name, release.target_commitish)
      if (data.make_latest === 'true') {
        for (const other of this.releases) other.latest = false
        release.latest = true
      }
    }
    return release
  }

  async deleteRelease(id) {
    this.calls.push(['delete-release', id])
    this.releases = this.releases.filter((release) => release.id !== id)
  }

  async generateNotes(data) {
    this.calls.push(['generate-notes', data])
    return { body: this.generated }
  }

  async dispatchWorkflow(workflow, ref) {
    this.calls.push(['dispatch', workflow, ref])
  }

  async tagCommit(tag) {
    return this.tags.get(tag) ?? null
  }

  async branchHead(branch) {
    return this.branches.get(branch) ?? null
  }

  async compareCommits(base, head) {
    const files = []
    for (let sha = this.branches.get(head) ?? head; sha; sha = this.history.get(sha)?.parent) {
      if (sha === base) {
        const status = files.length || sha !== head ? 'ahead' : 'identical'
        return { status, files: files.map((filename) => ({ filename, status: 'modified' })) }
      }
      files.push(...(this.history.get(sha)?.files ?? []))
      if (!this.history.has(sha)) break
    }
    return { status: 'diverged', files: [] }
  }

  async createTag(tag, sha) {
    this.calls.push(['create-tag', tag, sha])
    if (this.tags.has(tag))
      throw Object.assign(new Error('Reference already exists'), { status: 422 })
    this.refuseWorkflowCommit(sha)
    this.tags.set(tag, sha)
  }

  async deleteTag(tag) {
    this.calls.push(['delete-tag', tag])
    this.tags.delete(tag)
  }

  async uploadAsset(release, name, text) {
    this.calls.push(['upload', release.id, name])
    const asset = { id: this.nextId++, name }
    this.assets.set(asset.id, text)
    release.assets.push(asset)
    return asset
  }

  async downloadAsset(id) {
    return this.assets.get(id)
  }

  async deleteAsset(id) {
    this.calls.push(['delete-asset', id])
    for (const release of this.releases) {
      release.assets = release.assets.filter((asset) => asset.id !== id)
    }
    this.assets.delete(id)
  }
}

function context({ github, registry, env = {}, files = {}, git } = {}) {
  const outputs = {}
  const messages = { notice: [], warning: [], info: [], summary: [] }
  return {
    env: { GITHUB_REPOSITORY: REPO, GITHUB_SHA: HEAD, GITHUB_EVENT_NAME: 'push', ...env },
    github,
    registry,
    git:
      git ??
      ((args) => {
        if (args[0] === 'rev-parse') return `${OLD}\n`
        if (args[0] === 'show') {
          const notes = { [`${HEAD}:admin/docs/release-notes.md`]: UPSTREAM_NOTES_1_35_3 }
          if (args[1] in notes) return notes[args[1]]
          if (args[1].startsWith('v1.35.300:')) return UPSTREAM_NOTES_1_35_3
          throw new Error('missing')
        }
        throw new Error(`unexpected git ${args.join(' ')}`)
      }),
    readFile: (path) => {
      if (!(path in files)) throw new Error(`no file ${path}`)
      return files[path]
    },
    writeFile: (path, text) => {
      files[path] = text
    },
    out: {
      setOutput: (name, value) => {
        outputs[name] = value
      },
      summary: (text) => messages.summary.push(text),
      info: (text) => messages.info.push(text),
      notice: (text) => messages.notice.push(text),
      warning: (text) => messages.warning.push(text),
    },
    outputs,
    messages,
    files,
  }
}

function publishedBaseline() {
  const github = new FakeGitHub()
  github.addRelease({ tag_name: 'v1.35.300', target_commitish: 'main', latest: true })
  github.tags.set('v1.35.300', OLD)
  return github
}

function buildCandidate(registry) {
  return Object.fromEntries(IMAGES.map((name) => [name, registry.push(name, `${name}-${HEAD}`)]))
}

describe('plan', () => {
  test('picks the next fork version and asks GitHub for the merged pull requests', async () => {
    const github = publishedBaseline()
    const ctx = context({ github, env: { PLAN_DIR: '' } })
    const result = await plan(ctx)
    assert.equal(result.version, '1.35.301')
    assert.equal(ctx.outputs.version, '1.35.301')
    assert.equal(ctx.outputs.skip, 'false')
    assert.deepEqual(github.calls[0], [
      'generate-notes',
      { tag_name: 'v1.35.301', target_commitish: HEAD, previous_tag_name: 'v1.35.300' },
    ])
    assert.equal(result.title, 'v1.35.301')
    assert.match(result.body, /2 pull requests merged since v1\.35\.300/)
  })

  test('skips when main is still the released commit', async () => {
    const github = publishedBaseline()
    const ctx = context({
      github,
      git: (args) => (args[0] === 'rev-parse' ? `${HEAD}\n` : ''),
    })
    assert.deepEqual(await plan(ctx), { skip: true })
    assert.equal(ctx.outputs.skip, 'true')
  })

  test('dry runs on pull requests without asking for generated notes', async () => {
    const github = publishedBaseline()
    const ctx = context({
      github,
      env: { RELEASE_DRY_RUN: 'true', GITHUB_EVENT_NAME: 'pull_request' },
    })
    const result = await plan(ctx)
    assert.equal(result.version, '1.35.301')
    assert.equal(github.calls.length, 0)
    assert.match(
      ctx.messages.summary[0],
      /If this merged now, the next release would be v1\.35\.301/
    )
  })

  test('builds stable releases only from main', async () => {
    const github = publishedBaseline()
    await assert.rejects(
      plan(context({ github, env: { GITHUB_REF: 'refs/heads/feature' } })),
      /Releases are built from main/
    )
    const fromMain = await plan(context({ github, env: { GITHUB_REF: 'refs/heads/main' } }))
    assert.equal(fromMain.version, '1.35.301')
    const rc = await plan(
      context({
        github,
        env: {
          GITHUB_REF: 'refs/heads/feature',
          INPUT_VERSION: '1.35.301-rc.1',
          INPUT_PRERELEASE: 'true',
        },
      })
    )
    assert.equal(rc.tag, 'v1.35.301-rc.1')
  })

  test('accepts a chosen version but refuses unsafe ones', async () => {
    const github = publishedBaseline()
    const chosen = await plan(context({ github, env: { INPUT_VERSION: 'v1.35.400' } }))
    assert.equal(chosen.version, '1.35.400')
    await assert.rejects(plan(context({ github, env: { INPUT_VERSION: '1.35.300' } })), /not newer/)
    await assert.rejects(
      plan(context({ github, env: { INPUT_VERSION: '1.35.301-rc.1' } })),
      /Tick "prerelease"/
    )
    await assert.rejects(
      plan(context({ github, env: { INPUT_PRERELEASE: 'true' } })),
      /Enter a version/
    )
    const rc = await plan(
      context({ github, env: { INPUT_VERSION: '1.35.301-rc.1', INPUT_PRERELEASE: 'true' } })
    )
    assert.equal(rc.prerelease, true)
  })
})

function plannedFor(version = '1.35.301') {
  return {
    schema: 1,
    version,
    tag: `v${version}`,
    commit: HEAD,
    previous_tag: 'v1.35.300',
    prerelease: false,
    title: `v${version}`,
    body: 'Generated notes\n',
  }
}

function draftContext(github, registry, digests, planned = plannedFor()) {
  return context({
    github,
    registry,
    env: { PLAN_FILE: '/plan.json', IMAGE_DIGESTS: JSON.stringify(digests) },
    files: { '/plan.json': JSON.stringify(planned) },
  })
}

describe('draft', () => {
  test('creates one draft with the checked image digests attached', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    const digests = buildCandidate(registry)
    const ctx = draftContext(github, registry, digests)
    await draft(ctx)

    const drafts = github.releases.filter((release) => release.draft)
    assert.equal(drafts.length, 1)
    assert.equal(drafts[0].tag_name, 'v1.35.301')
    assert.equal(drafts[0].target_commitish, HEAD)
    const record = JSON.parse(github.assets.get(drafts[0].assets[0].id))
    assert.deepEqual(record.images, digests)
    assert.equal(record.generated_body_sha256, sha256('Generated notes\n'))
    assert.ok(
      registry.calls.every(([kind]) => kind === 'inspect'),
      'draft never moves tags'
    )
    assert.match(ctx.messages.summary[0], /v1\.35\.301 is ready to publish/)
  })

  test('refreshes the draft for a newer commit and keeps notes edited by hand', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    await draft(draftContext(github, registry, buildCandidate(registry)))
    const [existing] = github.releases.filter((release) => release.draft)
    existing.body = 'Josh wrote this\n'

    const newer = { ...plannedFor(), commit: 'c'.repeat(40), body: 'Newer generated notes\n' }
    github.merge(newer.commit, ['admin/app/services/docker_service.ts'])
    const digests = Object.fromEntries(
      IMAGES.map((name) => [name, registry.push(name, `${name}-new`)])
    )
    const ctx = draftContext(github, registry, digests, newer)
    await draft(ctx)

    const drafts = github.releases.filter((release) => release.draft)
    assert.equal(drafts.length, 1)
    assert.equal(drafts[0].target_commitish, 'c'.repeat(40))
    assert.equal(drafts[0].body, 'Josh wrote this\n')
    assert.equal(drafts[0].assets.length, 1)
    assert.deepEqual(JSON.parse(github.assets.get(drafts[0].assets[0].id)).images, digests)
    assert.match(ctx.messages.warning[0], /notes were edited by hand/)

    // Untouched notes are replaced on the next refresh.
    drafts[0].body = 'Generated notes\n'
    const third = draftContext(github, registry, digests, { ...newer, body: 'Third notes\n' })
    // The record still holds the first generated hash, so the reset body counts as untouched.
    await draft(third)
    assert.equal(github.releases.find((release) => release.draft).body, 'Third notes\n')
  })

  test('replaces an automated draft for another version but leaves hand-made drafts', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    const stale = github.addRelease({ tag_name: 'v1.35.301', draft: true }, { schema: 1 })
    const handmade = github.addRelease({ tag_name: 'v9.9.9', draft: true })
    await draft(draftContext(github, registry, buildCandidate(registry), plannedFor('1.35.400')))
    assert.ok(!github.releases.includes(stale))
    assert.ok(github.releases.includes(handmade))
    assert.ok(github.releases.some((release) => release.draft && release.tag_name === 'v1.35.400'))
  })

  test('drafts at the head of main when the build commit changed a workflow', async () => {
    // What stopped the first automated 1.35.301: the build commit merged a workflow
    // fix, a CI-only merge moved main mid-build, and GitHub refused the old commit.
    const github = publishedBaseline()
    github.workflowCommits.add(HEAD)
    const later = github.merge('e'.repeat(40), [
      '.github/workflows/build-admin-on-pr.yml',
      'docs/MAINTAINER_PLAYBOOK.md',
    ])
    await assert.rejects(
      github.createRelease({ tag_name: 'v0', target_commitish: HEAD }),
      /403/,
      'the fake refuses a workflow commit with no branch or tag, like GitHub'
    )
    const registry = new FakeRegistry()
    const ctx = draftContext(github, registry, buildCandidate(registry))
    await draft(ctx)

    const [made] = github.releases.filter((release) => release.draft)
    assert.equal(made.target_commitish, later)
    const record = JSON.parse(github.assets.get(made.assets[0].id))
    assert.equal(record.commit, HEAD)
    assert.equal(record.ref, 'refs/heads/main')
    assert.match(ctx.messages.summary[0], /Built from: a{40}\n- Release commit: e{40}/)
  })

  test('leaves the draft to the newer run when main gained image changes', async () => {
    const github = publishedBaseline()
    github.merge('f'.repeat(40), ['admin/app/services/docker_service.ts', 'docs/a.md'])
    const registry = new FakeRegistry()
    const ctx = draftContext(github, registry, buildCandidate(registry))
    assert.deepEqual(await draft(ctx), { superseded: true })
    assert.ok(!github.calls.some(([kind]) => kind === 'create'))
    assert.match(
      ctx.messages.warning[0],
      /not in these images \(admin\/app\/services\/docker_service\.ts\)/
    )
  })

  test('looks again when main moves while the draft is made', async () => {
    const github = publishedBaseline()
    github.workflowCommits.add(HEAD)
    const create = github.createRelease.bind(github)
    github.createRelease = async (data) => {
      if (!github.history.size) github.merge('9'.repeat(40), ['docs/a.md'])
      return create(data)
    }
    const registry = new FakeRegistry()
    await draft(draftContext(github, registry, buildCandidate(registry)))
    const targets = github.calls
      .filter(([kind]) => kind === 'create')
      .map(([, data]) => data.target_commitish)
    assert.deepEqual(targets, [HEAD, '9'.repeat(40)])
    assert.equal(github.releases.find((release) => release.draft).target_commitish, '9'.repeat(40))
  })

  test('starts over when a release went out while the images were building', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    github.releases[0].latest = false
    github.addRelease({ tag_name: 'v1.35.301', target_commitish: OLD, latest: true })
    const ctx = draftContext(github, registry, buildCandidate(registry))
    assert.deepEqual(await draft(ctx), { restarted: true })
    assert.deepEqual(github.calls, [['dispatch', 'release-candidate.yml', 'main']])
    assert.equal(github.releases.filter((release) => release.draft).length, 0)
  })

  test('explains how to fix a package that GitHub left private', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    const digests = buildCandidate(registry)
    registry.private.add('project-nomad-wsl-kolibri')
    await assert.rejects(
      draft(draftContext(github, registry, digests)),
      /project-nomad-wsl-kolibri: could not be read without signing in.*Change visibility → Public/
    )
    assert.equal(github.calls.length, 0)
  })
})

async function readyDraft({ prerelease = false } = {}) {
  const github = publishedBaseline()
  const registry = new FakeRegistry()
  const planned = { ...plannedFor(), prerelease }
  await draft(draftContext(github, registry, buildCandidate(registry), planned))
  github.calls = []
  registry.calls = []
  return { github, registry }
}

async function publish(github, registry, env = {}) {
  const files = {}
  const ctx = context({ github, registry, env: { STATE_FILE: '/state.json', ...env }, files })
  const checked = await publishCheck(ctx)
  if (ctx.outputs.promote === 'true') await publishPromote(ctx)
  return { ctx, checked }
}

describe('publish', () => {
  test('moves every version tag, then latest, then publishes the draft', async () => {
    const { github, registry } = await readyDraft()
    const { ctx } = await publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' })

    const tags = registry.calls.filter(([kind]) => kind === 'tag')
    assert.equal(tags.length, IMAGES.length * 2)
    const firstLatest = tags.findIndex((call) => call.at(-1).endsWith(':latest'))
    assert.equal(firstLatest, IMAGES.length, 'all version tags move before any latest tag')
    assert.ok(
      tags.at(-1)[2].startsWith(`${REGISTRY}/project-nomad-wsl:`),
      'Command Center moves last'
    )
    assert.deepEqual(tags[0].slice(2), [
      `${REGISTRY}/project-nomad-wsl-ollama:1.35.301`,
      `${REGISTRY}/project-nomad-wsl-ollama:v1.35.301`,
    ])

    const release = github.releases.find((item) => item.tag_name === 'v1.35.301')
    assert.equal(release.draft, false)
    assert.equal(release.latest, true)
    assert.equal(release.assets.length, 0)
    assert.equal(github.tags.get('v1.35.301'), HEAD)
    const update = github.calls.find(([kind]) => kind === 'update')
    assert.equal(update[2].make_latest, 'true')
    assert.equal(update[2].target_commitish, HEAD)
    assert.match(ctx.messages.summary.at(-1), /Published v1\.35\.301/)
  })

  test('checks the images without signing in before anything moves', async () => {
    const { github, registry } = await readyDraft()
    registry.private.add('project-nomad-wsl-translate')
    const ctx = context({
      github,
      registry,
      env: { STATE_FILE: '/s', GITHUB_EVENT_NAME: 'workflow_dispatch' },
    })
    await assert.rejects(publishCheck(ctx), /project-nomad-wsl-translate: could not be read/)
    assert.equal(ctx.outputs.promote, undefined)
  })

  test('leaves latest alone for a pre-release', async () => {
    const { github, registry } = await readyDraft({ prerelease: true })
    github.releases.find((item) => item.draft).prerelease = true
    await publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' })
    const targets = registry.calls
      .filter(([kind]) => kind === 'tag')
      .flatMap((call) => call.slice(2))
    assert.ok(targets.every((target) => !target.endsWith(':latest')))
    assert.equal(github.calls.find(([kind]) => kind === 'update')[2].make_latest, 'false')
  })

  test('refuses when nothing is waiting or the draft was retargeted', async () => {
    const empty = publishedBaseline()
    await assert.rejects(
      publishCheck(
        context({ github: empty, registry: new FakeRegistry(), env: { STATE_FILE: '/s' } })
      ),
      /No release is waiting/
    )
    const { github, registry } = await readyDraft()
    github.releases.find((item) => item.draft).target_commitish = 'd'.repeat(40)
    await assert.rejects(
      publishCheck(context({ github, registry, env: { STATE_FILE: '/s' } })),
      /target was changed/
    )
  })

  test('refuses a draft that is no longer newer than the latest release', async () => {
    const { github, registry } = await readyDraft()
    github.releases.find((item) => item.tag_name === 'v1.35.300').latest = false
    github.addRelease({ tag_name: 'v1.35.400', latest: true })
    await assert.rejects(
      publishCheck(context({ github, registry, env: { STATE_FILE: '/s' } })),
      /not newer than the latest release, v1\.35\.400/
    )
  })

  test('catches up the tags when the draft is published from the Releases page', async () => {
    const { github, registry } = await readyDraft()
    const release = github.releases.find((item) => item.draft)
    Object.assign(release, { draft: false })
    github.tags.set('v1.35.301', HEAD)
    for (const other of github.releases) other.latest = other === release
    const event = JSON.stringify({ release: { id: release.id } })
    const files = { '/event.json': event }
    const ctx = context({
      github,
      registry,
      env: { STATE_FILE: '/s', GITHUB_EVENT_NAME: 'release', GITHUB_EVENT_PATH: '/event.json' },
      files,
    })
    await publishCheck(ctx)
    await publishPromote(ctx)
    assert.ok(!github.calls.some(([kind]) => kind === 'update'), 'the release is already public')
    assert.ok(registry.manifests.has(`${REGISTRY}/project-nomad-wsl:latest`))
    assert.equal(release.assets.length, 0)
  })

  test('tags the head of main when later merges only change docs or CI', async () => {
    const { github, registry } = await readyDraft()
    github.workflowCommits.add(HEAD)
    const later = github.merge('e'.repeat(40), ['.github/workflows/publish-release.yml'])
    const tag = registry.tag.bind(registry)
    registry.tag = (source, targets) => {
      assert.equal(github.tags.get('v1.35.301'), later, 'the git tag exists before images move')
      return tag(source, targets)
    }
    const { ctx } = await publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' })

    const release = github.releases.find((item) => item.tag_name === 'v1.35.301')
    assert.equal(release.draft, false)
    assert.equal(release.latest, true)
    assert.equal(github.tags.get('v1.35.301'), later)
    assert.equal(github.calls.find(([kind]) => kind === 'update')[2].target_commitish, later)
    assert.match(ctx.messages.summary.at(-1), /Commit: e{40} \(images built from a{40}\)/)
  })

  test('stops before anything moves when main gained image changes', async () => {
    const { github, registry } = await readyDraft()
    github.merge('f'.repeat(40), ['install/entrypoint.sh'])
    const ctx = context({
      github,
      registry,
      env: { STATE_FILE: '/s', GITHUB_EVENT_NAME: 'workflow_dispatch' },
    })
    await assert.rejects(
      publishCheck(ctx),
      /not in these images \(install\/entrypoint\.sh\)\. Publish the draft from the newer Release Candidate run/
    )
    assert.equal(ctx.outputs.promote, undefined)
  })

  test('removes its git tag when the images cannot be moved', async () => {
    const { github, registry } = await readyDraft()
    registry.tag = () => {
      throw new Error('denied: permission_denied')
    }
    await assert.rejects(
      publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' }),
      /permission_denied/
    )
    assert.ok(!github.tags.has('v1.35.301'))
    assert.ok(github.calls.some(([kind]) => kind === 'delete-tag'))
    assert.ok(github.releases.find((item) => item.tag_name === 'v1.35.301').draft)
  })

  test('moves nothing and points to the Releases page when GitHub refuses the tag', async () => {
    const { github, registry } = await readyDraft()
    github.createTag = async () => {
      throw Object.assign(new Error('failed with 403: Resource not accessible by integration'), {
        status: 403,
      })
    }
    await assert.rejects(
      publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' }),
      /Could not create the tag v1\.35\.301 .*Nothing was published\. Publish the draft from the Releases page/
    )
    assert.ok(registry.calls.every(([kind]) => kind === 'inspect'))
  })

  test('reuses a tag left by an interrupted run, but not a stray one', async () => {
    const { github, registry } = await readyDraft()
    github.tags.set('v1.35.301', '7'.repeat(40))
    await assert.rejects(
      publishCheck(context({ github, registry, env: { STATE_FILE: '/s' } })),
      /already exists at 7{40}, which does not match .* Delete the tag/
    )
    github.tags.set('v1.35.301', HEAD)
    await publish(github, registry, { GITHUB_EVENT_NAME: 'workflow_dispatch' })
    assert.ok(!github.calls.some(([kind]) => kind === 'create-tag'))
    assert.equal(github.releases.find((item) => item.tag_name === 'v1.35.301').draft, false)
  })

  test('accepts a Releases page publish at a later docs-only commit only', async () => {
    const { github, registry } = await readyDraft()
    const release = github.releases.find((item) => item.draft)
    release.draft = false
    for (const other of github.releases) other.latest = other === release
    const files = { '/event.json': JSON.stringify({ release: { id: release.id } }) }
    const env = { STATE_FILE: '/s', GITHUB_EVENT_NAME: 'release', GITHUB_EVENT_PATH: '/event.json' }

    github.tags.set('v1.35.301', github.merge('e'.repeat(40), ['docs/a.md']))
    const state = await publishCheck(context({ github, registry, env, files }))
    assert.equal(state.target, 'e'.repeat(40))

    github.tags.set('v1.35.301', github.merge('f'.repeat(40), ['admin/package.json']))
    await assert.rejects(
      publishCheck(context({ github, registry, env, files })),
      /published at f{40}, but its images were built from a{40}/
    )
  })

  test('only checks the images of a release published by hand', async () => {
    const github = publishedBaseline()
    const registry = new FakeRegistry()
    const release = github.addRelease({ tag_name: 'v1.35.302', latest: true })
    const automated = github.addRelease({ tag_name: 'v1.35.302', draft: true }, { schema: 1 })
    const files = { '/event.json': JSON.stringify({ release: { id: release.id } }) }
    const env = { STATE_FILE: '/s', GITHUB_EVENT_NAME: 'release', GITHUB_EVENT_PATH: '/event.json' }

    await assert.rejects(
      publishCheck(context({ github, registry, env, files })),
      /published by hand, but installs cannot pull all of its images/
    )
    assert.ok(!github.releases.includes(automated), 'the automated draft it replaces is removed')

    for (const name of IMAGES) {
      const pushed = registry.push(name, `${name}-manual`)
      registry.manifests.set(
        `${REGISTRY}/${name}:1.35.302`,
        registry.manifests.get(`${REGISTRY}/${name}@${pushed}`)
      )
    }
    const ctx = context({ github, registry, env, files })
    assert.deepEqual(await publishCheck(ctx), { promote: false })
    assert.equal(ctx.outputs.promote, 'false')
    assert.ok(registry.calls.every(([kind]) => kind === 'inspect'))
  })
})

describe('GitHub client', () => {
  function fakeFetch(responses) {
    const calls = []
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, init })
      const next = responses.shift()
      const headers = new Headers(next.headers ?? {})
      return new Response(next.body ?? null, { status: next.status ?? 200, headers })
    }
    return { calls, fetchImpl }
  }
  const client = (fetchImpl) =>
    new GitHubClient({
      token: 't0k',
      repository: REPO,
      apiUrl: 'https://api.github.test',
      fetchImpl,
    })

  test('reads the latest release and treats 404 as none', async () => {
    const { calls, fetchImpl } = fakeFetch([
      { body: JSON.stringify({ tag_name: 'v1.35.300' }) },
      { status: 404, body: '{"message":"Not Found"}' },
    ])
    const github = client(fetchImpl)
    assert.equal((await github.latestRelease()).tag_name, 'v1.35.300')
    assert.equal(await github.publishedReleaseByTag('v1.35.301'), null)
    assert.equal(calls[0].url, `https://api.github.test/repos/${REPO}/releases/latest`)
    assert.equal(calls[0].init.headers.Authorization, 'Bearer t0k')
    assert.equal(calls[1].url, `https://api.github.test/repos/${REPO}/releases/tags/v1.35.301`)
  })

  test('retries a server error, then reports other failures', async () => {
    const { calls, fetchImpl } = fakeFetch([
      { status: 502, body: 'bad gateway' },
      { status: 201, body: JSON.stringify({ id: 7 }) },
      { status: 422, body: '{"message":"Validation Failed"}' },
    ])
    const github = client(fetchImpl)
    assert.equal((await github.createRelease({ tag_name: 'v1' })).id, 7)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].init.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(calls[1].init.body), { tag_name: 'v1' })
    await assert.rejects(github.updateRelease(7, {}), /failed with 422: .*Validation Failed/)
  })

  test('uploads to the release upload URL and downloads without leaking the token', async () => {
    const { calls, fetchImpl } = fakeFetch([
      { status: 201, body: JSON.stringify({ id: 9 }) },
      { status: 302, headers: { location: 'https://objects.example.test/file' } },
      { body: '{"schema":1}' },
    ])
    const github = client(fetchImpl)
    await github.uploadAsset(
      { upload_url: `https://uploads.github.test/repos/${REPO}/releases/5/assets{?name,label}` },
      CANDIDATE_ASSET,
      '{}'
    )
    assert.equal(
      calls[0].url,
      `https://uploads.github.test/repos/${REPO}/releases/5/assets?name=${CANDIDATE_ASSET}`
    )
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
    assert.equal(await github.downloadAsset(9), '{"schema":1}')
    assert.equal(calls[1].init.headers.Accept, 'application/octet-stream')
    assert.equal(calls[1].init.redirect, 'manual')
    assert.equal(calls[2].url, 'https://objects.example.test/file')
    assert.equal(calls[2].init.headers, undefined)
  })

  test('reads branch heads, compares commits and creates and deletes tags', async () => {
    const { calls, fetchImpl } = fakeFetch([
      { body: JSON.stringify({ object: { type: 'commit', sha: HEAD } }) },
      { status: 404, body: '{}' },
      { body: JSON.stringify({ status: 'ahead', files: [] }) },
      { status: 201, body: JSON.stringify({ ref: 'refs/tags/v1' }) },
      { status: 204 },
      { status: 403, body: '{"message":"Resource not accessible by integration"}' },
    ])
    const github = client(fetchImpl)
    assert.equal(await github.branchHead('main'), HEAD)
    assert.equal(await github.branchHead('feature/x'), null)
    assert.equal((await github.compareCommits(OLD, HEAD)).status, 'ahead')
    await github.createTag('v1', HEAD)
    await github.deleteTag('v1')
    const refused = await github.createTag('v2', HEAD).catch((error) => error)
    assert.equal(refused.status, 403)
    const base = `https://api.github.test/repos/${REPO}/`
    assert.deepEqual(
      calls.map(({ url, init }) => `${init.method} ${url.replace(base, '')}`),
      [
        'GET git/ref/heads/main',
        'GET git/ref/heads/feature/x',
        `GET compare/${OLD}...${HEAD}`,
        'POST git/refs',
        'DELETE git/refs/tags/v1',
        'POST git/refs',
      ]
    )
    assert.deepEqual(JSON.parse(calls[3].init.body), { ref: 'refs/tags/v1', sha: HEAD })
  })

  test('resolves annotated and lightweight tags to commits', async () => {
    const { fetchImpl } = fakeFetch([
      { body: JSON.stringify({ object: { type: 'commit', sha: HEAD } }) },
      { body: JSON.stringify({ object: { type: 'tag', sha: OLD } }) },
      { body: JSON.stringify({ object: { type: 'commit', sha: HEAD } }) },
      { status: 404, body: '{}' },
    ])
    const github = client(fetchImpl)
    assert.equal(await github.tagCommit('v1'), HEAD)
    assert.equal(await github.tagCommit('v2'), HEAD)
    assert.equal(await github.tagCommit('v3'), null)
  })
})
