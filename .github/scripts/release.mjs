#!/usr/bin/env node
/**
 * Release automation for the fork, with a manual publish step.
 *
 *   plan             pick the next fork version and write the release notes
 *   draft            check the candidate images and create or refresh the draft release
 *   publish-check    find the release to publish and check its images without signing in
 *   publish-promote  move the version and latest tags, then publish the draft
 *
 * Nothing reaches installs before publish-promote. Candidate images only carry the
 * moving `candidate` tag, and draft releases are invisible to the in-app update check.
 * See docs/MAINTAINER_PLAYBOOK.md, Part 3.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const REGISTRY = 'ghcr.io/bigmoontech'

/**
 * Every image a release publishes, in promotion order. The Command Center pins the
 * runtime images to its own version, so they move first and the Command Center last.
 */
export const IMAGES = [
  'project-nomad-wsl-ollama',
  'project-nomad-wsl-translate',
  'project-nomad-wsl-kolibri',
  'project-nomad-wsl-disk-collector',
  'project-nomad-wsl-sidecar-updater',
  'project-nomad-wsl',
]

export const CANDIDATE_ASSET = 'release-candidate.json'
export const CANDIDATE_WORKFLOW = 'release-candidate.yml'
export const PUBLISH_WORKFLOW = 'publish-release.yml'
export const RELEASE_NOTES_PATH = 'admin/docs/release-notes.md'
const UPSTREAM_PULLS = 'https://github.com/Crosstalk-Solutions/project-nomad/pull'
const PACKAGES_PAGE = 'https://github.com/BigMoonTech?tab=packages'
const ARCHITECTURES = ['amd64', 'arm64']
const DIGEST = /^sha256:[0-9a-f]{64}$/

// ---------------------------------------------------------------------------
// Versions (docs/MAINTAINER_PLAYBOOK.md, Part 2)
// ---------------------------------------------------------------------------

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?$/

export function parseVersion(value) {
  const match = VERSION_PATTERN.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  }
}

/** Numeric comparison per segment, like admin/app/utils/version.ts. */
export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) throw new Error(`Cannot compare versions "${a}" and "${b}"`)
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  if (left.prerelease === right.prerelease) return 0
  if (left.prerelease === null) return 1
  if (right.prerelease === null) return -1
  return left.prerelease.localeCompare(right.prerelease, 'en', { numeric: true }) < 0 ? -1 : 1
}

export function formatForkVersion(major, minor, patch) {
  return `${major}.${minor}.${String(patch).padStart(3, '0')}`
}

/**
 * The fork numbers releases `<upstream major>.<upstream minor>.<P><FF>`: P is the
 * upstream patch, FF the fork's own sequence. Merging upstream `.Z` starts at `.Z00`,
 * a new upstream minor at `.001`, and anything else adds one.
 */
export function nextForkVersion(previous, upstream) {
  const prev = parseVersion(previous)
  if (!prev || prev.prerelease) {
    throw new Error(`The latest release "${previous}" is not a plain fork version`)
  }
  const up = upstream ? parseVersion(upstream) : null
  if (up && (up.major > prev.major || (up.major === prev.major && up.minor > prev.minor))) {
    return formatForkVersion(up.major, up.minor, up.patch === 0 ? 1 : up.patch * 100)
  }
  if (
    up &&
    up.major === prev.major &&
    up.minor === prev.minor &&
    up.patch > Math.floor(prev.patch / 100)
  ) {
    return formatForkVersion(prev.major, prev.minor, up.patch * 100)
  }
  if (prev.patch % 100 === 99) {
    throw new Error(
      `${previous} is the last fork release on this upstream base. Run Release Candidate with a version.`
    )
  }
  return formatForkVersion(prev.major, prev.minor, prev.patch + 1)
}

// ---------------------------------------------------------------------------
// Release notes
// ---------------------------------------------------------------------------

/** Splits upstream's admin/docs/release-notes.md into its `## ` sections. */
export function parseReleaseNotes(markdown) {
  const sections = []
  let current = null
  for (const line of String(markdown ?? '').split(/\r?\n/)) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading) {
      current = { heading: heading[1], lines: [] }
      sections.push(current)
    } else if (current) {
      current.lines.push(line)
    }
  }
  return sections.map(({ heading, lines }) => {
    const version = /^Version\s+(\d+\.\d+\.\d+)\s*(?:[-–—]\s*(.+))?$/i.exec(heading)
    return {
      heading,
      version: version?.[1] ?? null,
      date: version?.[2]?.trim() ?? null,
      unreleased: /^unreleased$/i.test(heading),
      body: lines.join('\n').trim(),
    }
  })
}

/** Upstream releases (and unreleased upstream notes) merged since the previous release. */
export function upstreamChanges(headMarkdown, previousMarkdown) {
  const head = parseReleaseNotes(headMarkdown)
  const previous = parseReleaseNotes(previousMarkdown)
  const headVersion = head.find((section) => section.version)?.version ?? null
  const previousVersion = previous.find((section) => section.version)?.version ?? null

  const releases = []
  const seen = new Set()
  for (const section of head) {
    if (!section.version || seen.has(section.version)) continue
    seen.add(section.version)
    const isNew = previousVersion
      ? compareVersions(section.version, previousVersion) > 0
      : section.version === headVersion
    if (isNew && formatUpstreamBody(section.body)) releases.push(section)
  }

  const unreleased = head.find((section) => section.unreleased && formatUpstreamBody(section.body))
  const previousUnreleased = previous.find((section) => section.unreleased)
  const sameAsBefore =
    unreleased &&
    previousUnreleased &&
    collapse(unreleased.body) === collapse(previousUnreleased.body)

  return {
    headVersion,
    previousVersion,
    releases,
    unreleased: unreleased && !sameAsBefore ? unreleased : null,
  }
}

const collapse = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Turns an upstream section into release text: empty subsections go, subsection
 * headings become bold labels, "Thanks @user" trailers are dropped so publishing
 * does not mention upstream contributors, and PR numbers link to upstream.
 */
export function formatUpstreamBody(body) {
  const output = []
  let label = null
  for (const raw of String(body ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    const heading = /^#{3,}\s+(.+)$/.exec(line)
    if (heading) {
      label = heading[1].trim()
      continue
    }
    if (!line.trim()) {
      if (output.length && output.at(-1) !== '') output.push('')
      continue
    }
    if (label) {
      if (output.length && output.at(-1) !== '') output.push('')
      output.push(`**${label}**`)
      label = null
    }
    output.push(linkUpstreamPulls(line.replace(/\s*Thanks @\S.*$/, '')))
  }
  return output.join('\n').trim()
}

function linkUpstreamPulls(line) {
  return line.replace(
    /(^|[\s(,])#(\d{1,6})\b/g,
    (_match, before, number) => `${before}[#${number}](${UPSTREAM_PULLS}/${number})`
  )
}

function joinWords(items) {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** GitHub's generated notes, without the parts this script writes itself. */
export function forkChanges(generatedNotes) {
  const text = String(generatedNotes ?? '')
  const count = (text.match(/^\* .+ by @\S+ in https:\/\/\S+\/pull\/\d+\s*$/gm) ?? []).length
  const body = text
    .replace(/^\*\*Full Changelog\*\*:.*$/m, '')
    .replace(/^## What's Changed\s*$/m, '')
    .replace(/^## /gm, '### ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { count, body }
}

export function buildReleaseNotes({
  repository,
  version,
  previousTag,
  upstream,
  generatedNotes,
  prerelease = false,
}) {
  const tag = `v${version}`
  const changes = forkChanges(generatedNotes)
  const upstreamVersions = upstream.releases.map((section) => section.version)
  const pulls = `${changes.count} pull request${changes.count === 1 ? '' : 's'}`
  const since = previousTag ? ` since ${previousTag}` : ''

  let intro
  if (upstreamVersions.length && changes.count) {
    intro = `This release brings the Windows/WSL2 and ARM64 fork up to upstream **Project N.O.M.A.D. ${upstream.headVersion}** and includes ${pulls} merged${since}.`
  } else if (upstreamVersions.length) {
    intro = `This release brings the Windows/WSL2 and ARM64 fork up to upstream **Project N.O.M.A.D. ${upstream.headVersion}**.`
  } else if (changes.count) {
    intro = `This release includes ${pulls} merged${since}.`
  } else {
    intro = `This release rebuilds the fork from main${since}.`
  }
  const parts = [
    `${intro} It continues to support **Windows/WSL2, ARM64 Linux (including DGX Spark) and amd64 Linux**.`,
  ]
  if (prerelease) {
    parts.push('> **Pre-release.** Installs only see this version when Early Access is turned on.')
  }

  if (changes.body) parts.push(`## Fork changes\n\n${changes.body}`)

  if (upstreamVersions.length || upstream.unreleased) {
    const ordered = [...upstreamVersions].sort(compareVersions)
    const heading = ordered.length ? `## From upstream ${joinWords(ordered)}` : '## From upstream'
    const blocks = []
    const single = upstream.releases.length === 1 && !upstream.unreleased
    for (const section of upstream.releases) {
      const body = formatUpstreamBody(section.body)
      blocks.push(
        single
          ? body
          : `### ${section.version}${section.date ? ` (${section.date})` : ''}\n\n${body}`
      )
    }
    if (upstream.unreleased) {
      blocks.push(
        `### Not yet in an upstream release\n\n${formatUpstreamBody(upstream.unreleased.body)}`
      )
    }
    parts.push(`${heading}\n\n${blocks.join('\n\n')}`)
  }

  parts.push(
    [
      '## Updating',
      '',
      `Existing users: open **Settings → Check for Updates** and update the Command Center to **${version}**. Migrations run on startup.`,
      '',
      'The in-app update recreates the Command Center only. To also pick up the new updater and disk collector, run this once in the Linux or WSL2 terminal:',
      '',
      '```bash',
      'sudo docker compose -p project-nomad -f /opt/project-nomad/compose.yml up -d --no-deps --pull always updater disk-collector',
      '```',
      '',
      `For a fresh installation, follow the [installation instructions](https://github.com/${repository}#installation--quickstart).`,
    ].join('\n')
  )

  if (previousTag) {
    parts.push(
      `**Full changelog:** https://github.com/${repository}/compare/${previousTag}...${tag}`
    )
  }

  const title = upstreamVersions.length ? `${tag} — Upstream ${upstream.headVersion}` : tag
  return { title, body: `${parts.join('\n\n')}\n` }
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** The linux/amd64 and linux/arm64 manifest digests of an image index. */
export function platformDigests(raw, reference) {
  let index
  try {
    index = JSON.parse(raw)
  } catch {
    throw new Error(`${reference} did not return a manifest`)
  }
  if (!Array.isArray(index.manifests)) {
    throw new Error(`${reference} is a single-platform image; a release needs amd64 and arm64`)
  }
  const platforms = {}
  for (const manifest of index.manifests) {
    const platform = manifest.platform ?? {}
    if (platform.os === 'linux' && ARCHITECTURES.includes(platform.architecture)) {
      platforms[platform.architecture] = manifest.digest
    }
  }
  const found = Object.keys(platforms).sort()
  if (found.join() !== ARCHITECTURES.join()) {
    throw new Error(
      `${reference} has ${found.join(' and ') || 'no Linux images'}; a release needs amd64 and arm64`
    )
  }
  return platforms
}

/**
 * Reads each image the way an install would, without signing in, so a package that
 * GitHub left private fails here instead of on users' machines.
 */
export function verifyImages(registry, digests) {
  const images = {}
  const problems = []
  for (const name of IMAGES) {
    const digest = digests?.[name]
    if (!DIGEST.test(String(digest ?? ''))) {
      problems.push(`${name}: no image digest was recorded for this build`)
      continue
    }
    const reference = `${REGISTRY}/${name}@${digest}`
    let raw
    try {
      raw = registry.inspectRaw(reference)
    } catch (error) {
      problems.push(
        `${name}: could not be read without signing in, so installs could not pull it either. If it is a new package, open ${PACKAGES_PAGE}, choose ${name}, then Package settings → Change visibility → Public, and re-run the failed job. (${firstLine(error)})`
      )
      continue
    }
    try {
      images[name] = { digest, platforms: platformDigests(raw, reference) }
    } catch (error) {
      problems.push(`${name}: ${error.message}`)
    }
  }
  if (problems.length) throw new Error(`Image check failed:\n- ${problems.join('\n- ')}`)
  return images
}

/** Checks that a tag now serves exactly the images that were built and checked. */
function verifyAlias(registry, reference, expected) {
  const actual = platformDigests(registry.inspectRaw(reference), reference)
  for (const architecture of ARCHITECTURES) {
    if (actual[architecture] !== expected[architecture]) {
      throw new Error(
        `${reference} serves ${actual[architecture]} for ${architecture}, expected ${expected[architecture]}`
      )
    }
  }
}

function firstLine(error) {
  return String(error?.stderr || error?.message || error)
    .trim()
    .split('\n')
    .at(-1)
}

// ---------------------------------------------------------------------------
// The commit a release is tagged at
// ---------------------------------------------------------------------------

/**
 * Paths that never reach an image. Release Candidate does not build for pushes that
 * only touch these, so its paths-ignore list must match this one (a test checks).
 */
export const NON_IMAGE_PATHS = ['docs/**', 'CLAUDE.md', 'FAQ.md', '.github/**']

export function isNonImagePath(path) {
  return NON_IMAGE_PATHS.some((pattern) =>
    pattern.endsWith('/**') ? path.startsWith(pattern.slice(0, -2)) : path === pattern
  )
}

const shortSha = (sha) => String(sha ?? '').slice(0, 7)
const branchOf = (ref) => /^refs\/heads\/(.+)$/.exec(ref ?? 'refs/heads/main')?.[1] ?? null

/**
 * Whether `later` holds the same image inputs as the build commit: it is that commit,
 * or a descendant that only changed NON_IMAGE_PATHS. `changed` lists the paths that
 * would change an image.
 */
export async function sameImages(github, commit, later) {
  if (!later) return { same: false, changed: [] }
  if (later === commit) return { same: true, changed: [] }
  const comparison = await github.compareCommits(commit, later)
  if (!comparison || !['ahead', 'identical'].includes(comparison.status)) {
    return { same: false, changed: [`${later} does not come after ${shortSha(commit)}`] }
  }
  const files = comparison.files ?? []
  // GitHub lists at most 300 files, so a longer diff cannot be checked.
  if (files.length >= 300) return { same: false, changed: [`${files.length}+ files`] }
  const changed = files
    .flatMap((file) => [file.filename, file.previous_filename])
    .filter((path) => path && !isNonImagePath(path))
  return { same: changed.length === 0, changed: [...new Set(changed)] }
}

/**
 * Where to tag a release built from `commit` on `ref`.
 *
 * GitHub will not let the Actions token create a release or tag at a commit that
 * changes a workflow file unless a branch or tag already points at that commit
 * (GitHub changelog, 2023-11-02). The build commit stops being the head of main as
 * soon as anything else merges, so the release goes on the branch's current head
 * instead, as long as everything merged since only touched NON_IMAGE_PATHS. Returns
 * `commit: null` with the image changes when the branch has moved past the images.
 */
export async function releaseTarget(github, { ref, commit }) {
  const branch = branchOf(ref)
  // Built from a tag (a pre-release): that tag already points at the commit.
  if (!branch) return { commit, branch: null, changed: [] }
  const head = await github.branchHead(branch)
  if (!head) throw new Error(`The branch ${branch} that ${shortSha(commit)} was built from is gone`)
  const check = await sameImages(github, commit, head)
  return { commit: check.same ? head : null, branch, head, changed: check.changed }
}

function movedOnMessage(target, commit) {
  const files = target.changed.slice(0, 10).join(', ')
  const more = target.changed.length > 10 ? ` and ${target.changed.length - 10} more` : ''
  return `${target.branch} has changes since ${shortSha(commit)} that are not in these images (${files}${more})`
}

/**
 * Runs `action(commit)` at the release target, which is looked up again if GitHub
 * refuses because the branch moved. `known` is a target that was just looked up.
 */
async function atReleaseTarget(github, candidate, action, known = null) {
  for (let attempt = 1; ; attempt++) {
    const target = attempt === 1 && known ? known : await releaseTarget(github, candidate)
    if (!target.commit) return { target }
    try {
      return { target, result: await action(target.commit) }
    } catch (error) {
      // 403 here means the target stopped being a branch head before GitHub saw it.
      if (error.status !== 403 || attempt >= 3) throw error
    }
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const isTrue = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase() === 'true'
const sha256 = (text) =>
  createHash('sha256')
    .update(String(text ?? ''), 'utf8')
    .digest('hex')
const hasCandidate = (release) =>
  (release.assets ?? []).some((asset) => asset.name === CANDIDATE_ASSET)

function required(env, name) {
  const value = env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

function readAt(git, ref, path) {
  try {
    return git(['show', `${ref}:${path}`])
  } catch {
    return ''
  }
}

function details(summary, body) {
  return `<details><summary>${summary}</summary>\n\n${body}\n\n</details>\n`
}

/** Release Candidate, first job: decide the version and write the notes. */
export async function plan(ctx) {
  const { env, github, git, out } = ctx
  const repository = required(env, 'GITHUB_REPOSITORY')
  const commit = required(env, 'GITHUB_SHA')
  const dryRun = isTrue(env.RELEASE_DRY_RUN)
  const prerelease = isTrue(env.INPUT_PRERELEASE)
  const requested = String(env.INPUT_VERSION ?? '')
    .trim()
    .replace(/^v/, '')

  if (!dryRun && !prerelease && env.GITHUB_REF && env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error(
      `Releases are built from main, not ${env.GITHUB_REF}. Choose main under "Use workflow from", or draft a pre-release.`
    )
  }

  const latest = await github.latestRelease()
  const previousTag = latest?.tag_name ?? null

  if (previousTag && !requested) {
    let previousCommit = null
    try {
      previousCommit = git(['rev-parse', `${previousTag}^{commit}`]).trim()
    } catch {
      // The tag is missing locally; treat main as changed.
    }
    if (previousCommit === commit) {
      out.notice(`main is still at ${previousTag}. There is nothing new to release.`)
      out.setOutput('skip', 'true')
      return { skip: true }
    }
  }

  const upstream = upstreamChanges(
    readAt(git, commit, RELEASE_NOTES_PATH),
    previousTag ? readAt(git, previousTag, RELEASE_NOTES_PATH) : ''
  )

  let version
  if (requested) {
    const parsed = parseVersion(requested)
    if (!parsed) throw new Error(`"${requested}" is not a version like 1.35.301`)
    if (parsed.prerelease && !prerelease) {
      throw new Error(
        `"${requested}" has a suffix, which installs treat as a pre-release. Tick "prerelease" or use a plain version.`
      )
    }
    version = requested
  } else if (prerelease) {
    throw new Error('Enter a version, such as 1.35.301-rc.1, to draft a pre-release.')
  } else if (!previousTag) {
    throw new Error(
      'There is no published release to count from. Run Release Candidate with a version.'
    )
  } else {
    version = nextForkVersion(previousTag, upstream.headVersion)
  }

  const tag = `v${version}`
  if (previousTag && compareVersions(version, previousTag) <= 0) {
    throw new Error(`${tag} is not newer than the latest release, ${previousTag}`)
  }
  if (await github.publishedReleaseByTag(tag)) {
    throw new Error(`${tag} is already released`)
  }

  let generatedNotes = ''
  if (!dryRun) {
    const generated = await github.generateNotes({
      tag_name: tag,
      target_commitish: commit,
      ...(previousTag ? { previous_tag_name: previousTag } : {}),
    })
    generatedNotes = generated?.body ?? ''
  }

  const notes = buildReleaseNotes({
    repository,
    version,
    previousTag,
    upstream,
    generatedNotes,
    prerelease,
  })
  const result = {
    schema: 1,
    version,
    tag,
    commit,
    ref: env.GITHUB_REF || 'refs/heads/main',
    previous_tag: previousTag,
    upstream_version: upstream.headVersion,
    prerelease,
    title: notes.title,
    body: notes.body,
  }

  if (env.PLAN_DIR) {
    mkdirSync(env.PLAN_DIR, { recursive: true })
    ctx.writeFile(join(env.PLAN_DIR, 'plan.json'), `${JSON.stringify(result, null, 2)}\n`)
  }
  out.setOutput('skip', 'false')
  out.setOutput('version', version)
  out.setOutput('tag', tag)

  const heading = dryRun
    ? `If this merged now, the next release would be ${tag}`
    : `Release plan: ${tag}`
  out.summary(
    [
      `### ${heading}`,
      '',
      `- Previous release: ${previousTag ?? 'none'}`,
      `- Upstream in this build: ${upstream.headVersion ?? 'unknown'}${upstream.releases.length ? ' (new since the previous release)' : ''}`,
      `- Commit: ${commit}`,
      dryRun ? "- GitHub's list of merged pull requests is added when the real draft is made." : '',
      '',
      details(`Release notes: ${notes.title}`, notes.body),
    ].join('\n')
  )
  return result
}

/** Release Candidate, last job: check the images, then create or refresh the draft. */
export async function draft(ctx) {
  const { env, github, registry, out } = ctx
  const planned = JSON.parse(ctx.readFile(required(env, 'PLAN_FILE')))
  const digests = JSON.parse(required(env, 'IMAGE_DIGESTS'))
  const images = verifyImages(registry, digests)

  // A release may have gone out while these images were building. Their baked-in
  // version could then be stale, so start a fresh candidate instead.
  const latest = await github.latestRelease()
  const latestTag = latest?.tag_name ?? null
  if (latestTag !== planned.previous_tag || (await github.publishedReleaseByTag(planned.tag))) {
    out.warning(
      `The latest release changed from ${planned.previous_tag} to ${latestTag} while this candidate was building. Starting a fresh Release Candidate run from main.`
    )
    await github.dispatchWorkflow(CANDIDATE_WORKFLOW, 'main')
    return { restarted: true }
  }

  const source = { ref: planned.ref ?? 'refs/heads/main', commit: planned.commit }
  const ahead = await releaseTarget(github, source)
  if (!ahead.commit) {
    // A push with image changes starts its own Release Candidate run, which drafts.
    out.warning(
      `Not drafting ${planned.tag}: ${movedOnMessage(ahead, planned.commit)}. The newer Release Candidate run drafts the release; if none is running, run Release Candidate again.`
    )
    return { superseded: true }
  }

  const releases = await github.listReleases()
  const automated = releases.filter((release) => release.draft && hasCandidate(release))
  const existing = automated.find((release) => release.tag_name === planned.tag) ?? null
  for (const release of automated) {
    if (release === existing) continue
    await github.deleteRelease(release.id)
    out.info(`Removed the superseded draft ${release.tag_name}.`)
  }
  const handmade = releases.filter(
    (release) => release.draft && !hasCandidate(release) && release.tag_name === planned.tag
  )
  if (handmade.length) {
    out.warning(
      `There is also a hand-made draft for ${planned.tag}. Publish Release only publishes the automated draft.`
    )
  }

  const candidate = {
    schema: 1,
    version: planned.version,
    tag: planned.tag,
    commit: planned.commit,
    ref: source.ref,
    previous_tag: planned.previous_tag,
    prerelease: planned.prerelease,
    images: Object.fromEntries(IMAGES.map((name) => [name, images[name].digest])),
    run_url: env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : null,
  }

  let previous = null
  if (existing) {
    const asset = existing.assets.find((item) => item.name === CANDIDATE_ASSET)
    try {
      previous = JSON.parse(await github.downloadAsset(asset.id))
    } catch {
      out.warning('Could not read the previous candidate record; replacing the draft notes.')
    }
  }
  const keptTitle = Boolean(previous && existing.name !== previous.generated_title)
  const keptBody = Boolean(previous && sha256(existing.body) !== previous.generated_body_sha256)
  const fields = {
    tag_name: planned.tag,
    name: keptTitle ? existing.name : planned.title,
    body: keptBody ? existing.body : planned.body,
    draft: true,
    prerelease: planned.prerelease,
  }
  const { target, result: release } = await atReleaseTarget(
    github,
    source,
    (commit) =>
      existing
        ? github.updateRelease(existing.id, { ...fields, target_commitish: commit })
        : github.createRelease({ ...fields, target_commitish: commit }),
    ahead
  )
  if (!release) {
    out.warning(
      `Not drafting ${planned.tag}: ${movedOnMessage(target, planned.commit)}. The newer Release Candidate run drafts the release.`
    )
    return { superseded: true }
  }
  candidate.generated_title = keptTitle ? previous.generated_title : release.name
  candidate.generated_body_sha256 = keptBody ? previous.generated_body_sha256 : sha256(release.body)
  for (const item of (existing?.assets ?? []).filter((entry) => entry.name === CANDIDATE_ASSET)) {
    await github.deleteAsset(item.id)
  }
  await github.uploadAsset(release, CANDIDATE_ASSET, `${JSON.stringify(candidate, null, 2)}\n`)

  const server = env.GITHUB_SERVER_URL ?? 'https://github.com'
  const lines = [
    `### ${planned.tag} is ready to publish`,
    '',
    `- Draft release: ${release.html_url}`,
    `- Built from: ${planned.commit}`,
    ...(target.commit === planned.commit
      ? []
      : [
          `- Release commit: ${target.commit}, the head of ${target.branch} (later commits only change docs or CI)`,
        ]),
    `- To publish: [Publish Release](${server}/${env.GITHUB_REPOSITORY}/actions/workflows/${PUBLISH_WORKFLOW}) → Run workflow`,
    '',
    '| Image | Candidate digest |',
    '| --- | --- |',
    ...IMAGES.map((name) => `| ${name} | \`${images[name].digest}\` |`),
    '',
  ]
  if (keptTitle || keptBody) {
    const kept = [keptTitle && 'title', keptBody && 'notes'].filter(Boolean).join(' and ')
    out.warning(
      `The draft's ${kept} were edited by hand, so they were kept. Fresh notes are in this run's summary.`
    )
    lines.push(details('Freshly generated notes (not applied)', planned.body))
  }
  out.summary(lines.join('\n'))
  return { release, candidate }
}

/** Publish Release, first step: find what to publish and check it before signing in. */
export async function publishCheck(ctx) {
  const { env, github, registry, out } = ctx
  let release
  let mode
  if (env.GITHUB_EVENT_NAME === 'release') {
    const event = JSON.parse(ctx.readFile(required(env, 'GITHUB_EVENT_PATH')))
    release = await github.getRelease(event.release.id)
    mode = 'published'
  } else {
    const drafts = (await github.listReleases()).filter((item) => item.draft && hasCandidate(item))
    if (!drafts.length) {
      throw new Error(
        'No release is waiting. Release Candidate prepares a draft after each merge to main; check its latest run.'
      )
    }
    if (drafts.length > 1) {
      throw new Error(
        `More than one automated draft exists (${drafts.map((item) => item.tag_name).join(', ')}). Delete the ones you do not want, then run this again.`
      )
    }
    release = drafts[0]
    mode = 'draft'
  }

  const tag = release.tag_name
  const asset = (release.assets ?? []).find((item) => item.name === CANDIDATE_ASSET)
  if (!asset) {
    // Published by hand after running the manual image workflows: confirm installs
    // can pull every image for this version, but move nothing.
    const version = tag.replace(/^v/, '')
    const problems = []
    for (const name of IMAGES) {
      const reference = `${REGISTRY}/${name}:${version}`
      try {
        platformDigests(registry.inspectRaw(reference), reference)
      } catch (error) {
        problems.push(`${reference}: ${firstLine(error)}`)
      }
    }
    await removeAutomatedDrafts(github, out, tag)
    if (problems.length) {
      throw new Error(
        `${tag} was published by hand, but installs cannot pull all of its images. Run the three Build workflows with version ${version}:\n- ${problems.join('\n- ')}`
      )
    }
    out.setOutput('promote', 'false')
    out.summary(
      `### ${tag} was published by hand\n\nAll ${IMAGES.length} images for ${version} are public on amd64 and arm64.\n`
    )
    return { promote: false }
  }

  const candidate = JSON.parse(await github.downloadAsset(asset.id))
  if (candidate.schema !== 1 || !candidate.images) {
    throw new Error('The draft has an unreadable candidate record. Run Release Candidate again.')
  }
  if (candidate.tag !== tag) {
    throw new Error(
      `The draft's tag was changed to ${tag}, but its images were built as ${candidate.tag}. Change it back, or run Release Candidate with that version.`
    )
  }

  const source = { ref: candidate.ref ?? 'refs/heads/main', commit: candidate.commit }
  const tagCommit = await github.tagCommit(tag)
  let target
  if (mode === 'draft') {
    if (
      release.target_commitish !== candidate.commit &&
      !(await sameImages(github, candidate.commit, release.target_commitish)).same
    ) {
      throw new Error(
        `The draft's target was changed to ${release.target_commitish}, but its images were built from ${candidate.commit}. Run Release Candidate again.`
      )
    }
    if (await github.publishedReleaseByTag(tag)) throw new Error(`${tag} is already released`)
    if (tagCommit) {
      // Left by an earlier Publish Release run that stopped part way.
      if (!(await sameImages(github, candidate.commit, tagCommit)).same) {
        throw new Error(
          `The tag ${tag} already exists at ${tagCommit}, which does not match the images built from ${candidate.commit}. Delete the tag, then run this again.`
        )
      }
      target = tagCommit
    } else {
      const found = await releaseTarget(github, source)
      if (!found.commit) {
        throw new Error(
          `${movedOnMessage(found, candidate.commit)}. Publish the draft from the newer Release Candidate run instead; if that run failed, run Release Candidate again.`
        )
      }
      target = found.commit
    }
    const latest = await github.latestRelease()
    if (latest && !release.prerelease && compareVersions(candidate.version, latest.tag_name) <= 0) {
      throw new Error(`${tag} is not newer than the latest release, ${latest.tag_name}`)
    }
  } else {
    if (!(await sameImages(github, candidate.commit, tagCommit)).same) {
      throw new Error(
        `${tag} was published at ${tagCommit ?? 'an unknown commit'}, but its images were built from ${candidate.commit}. Mark the release as a draft again and run Release Candidate.`
      )
    }
    target = tagCommit
  }

  const setLatest =
    !release.prerelease && (mode === 'draft' || (await github.latestRelease())?.id === release.id)
  const images = verifyImages(registry, candidate.images)
  const state = {
    mode,
    release_id: release.id,
    html_url: release.html_url,
    tag,
    version: candidate.version,
    commit: candidate.commit,
    ref: source.ref,
    target,
    tag_exists: Boolean(tagCommit),
    prerelease: Boolean(release.prerelease),
    set_latest: setLatest,
    asset_id: asset.id,
    images,
  }
  ctx.writeFile(required(env, 'STATE_FILE'), `${JSON.stringify(state, null, 2)}\n`)
  out.setOutput('promote', 'true')
  out.info(
    `Ready to publish ${tag} at ${target}${target === candidate.commit ? '' : ` (images built from ${candidate.commit})`}${setLatest ? ' as the latest release' : ''}.`
  )
  return state
}

/** Publish Release, second step (signed in): move tags, then publish the release. */
export async function publishPromote(ctx) {
  const { env, github, registry, out } = ctx
  const state = JSON.parse(ctx.readFile(required(env, 'STATE_FILE')))
  const versionAliases = [state.version, `v${state.version}`]
  const reference = (name, alias) => `${REGISTRY}/${name}:${alias}`
  const source = (name) => `${REGISTRY}/${name}@${state.images[name].digest}`
  const aliases = state.set_latest ? [...versionAliases, 'latest'] : versionAliases

  // The git tag goes first, so that if GitHub refuses it nothing has moved yet.
  let target = state.target
  let createdTag = false
  if (state.mode === 'draft' && !state.tag_exists) {
    let tagged
    try {
      tagged = await atReleaseTarget(github, state, async (commit) => {
        await github.createTag(state.tag, commit)
        return commit
      })
    } catch (error) {
      throw new Error(
        `Could not create the tag ${state.tag} (${firstLine(error)}). Nothing was published. Publish the draft from the Releases page instead; this workflow then moves the image tags by itself.`
      )
    }
    if (!tagged.result) {
      throw new Error(
        `${movedOnMessage(tagged.target, state.commit)}. Nothing was published. Publish the draft from the newer Release Candidate run instead.`
      )
    }
    target = tagged.result
    createdTag = true
  }

  try {
    // Version tags first: no install looks for them until the release is public.
    for (const name of IMAGES) {
      registry.tag(
        source(name),
        versionAliases.map((alias) => reference(name, alias))
      )
    }
    // Fresh installs pull :latest, so it moves only once every version tag is in place,
    // with the Command Center last.
    if (state.set_latest) {
      for (const name of IMAGES) registry.tag(source(name), [reference(name, 'latest')])
    }
    for (const name of IMAGES) {
      for (const alias of aliases) {
        verifyAlias(registry, reference(name, alias), state.images[name].platforms)
      }
    }
  } catch (error) {
    if (createdTag) {
      try {
        await github.deleteTag(state.tag)
      } catch (cleanup) {
        out.warning(`Could not remove the tag ${state.tag}: ${firstLine(cleanup)}`)
      }
    }
    throw error
  }

  let url = state.html_url
  if (state.mode === 'draft') {
    let published
    try {
      published = await github.updateRelease(state.release_id, {
        tag_name: state.tag,
        target_commitish: target,
        draft: false,
        prerelease: state.prerelease,
        make_latest: state.set_latest ? 'true' : 'false',
      })
    } catch (error) {
      throw new Error(
        `The images are live, but GitHub did not publish ${state.tag} (${firstLine(error)}). Run Publish Release again, or publish the draft from the Releases page.`
      )
    }
    if (published.draft) throw new Error(`GitHub kept ${state.tag} as a draft`)
    url = published.html_url
    const tagCommit = await github.tagCommit(state.tag)
    if (tagCommit && tagCommit !== target) {
      out.warning(`The tag ${state.tag} points at ${tagCommit}, expected ${target}`)
    }
  }
  try {
    await github.deleteAsset(state.asset_id)
  } catch (error) {
    out.warning(`Could not remove ${CANDIDATE_ASSET} from the release: ${firstLine(error)}`)
  }

  out.summary(
    [
      `### Published ${state.tag}`,
      '',
      `- Release: ${url}`,
      `- Commit: ${target}${target === state.commit ? '' : ` (images built from ${state.commit})`}`,
      `- Tags moved: ${aliases.map((alias) => `\`${alias}\``).join(', ')} on all ${IMAGES.length} images`,
      '',
    ].join('\n')
  )
  return { url, aliases }
}

async function removeAutomatedDrafts(github, out, tag) {
  const stale = (await github.listReleases()).filter(
    (release) => release.draft && hasCandidate(release) && release.tag_name === tag
  )
  for (const release of stale) {
    await github.deleteRelease(release.id)
    out.info(`Removed the automated draft for ${tag}, which this release replaces.`)
  }
}

// ---------------------------------------------------------------------------
// GitHub, registry and Actions plumbing
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const encodePath = (value) => String(value).split('/').map(encodeURIComponent).join('/')

export class GitHubClient {
  constructor({
    token,
    repository,
    apiUrl = 'https://api.github.com',
    fetchImpl = globalThis.fetch,
  }) {
    if (!token) throw new Error('GH_TOKEN is not set')
    if (!repository) throw new Error('GITHUB_REPOSITORY is not set')
    this.token = token
    this.repository = repository
    this.apiUrl = apiUrl.replace(/\/$/, '')
    this.fetch = fetchImpl
  }

  headers(extra = {}) {
    return {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${this.token}`,
      'User-Agent': 'nomad-release-automation',
      'X-GitHub-Api-Version': '2022-11-28',
      ...extra,
    }
  }

  async request(method, path, { body, headers, allowNotFound = false } = {}) {
    const url = /^https:\/\//.test(path) ? path : `${this.apiUrl}/repos/${this.repository}/${path}`
    const init = { method, headers: this.headers(headers) }
    if (body !== undefined) {
      if (typeof body === 'string' || body instanceof Uint8Array) {
        init.body = body
      } else {
        init.body = JSON.stringify(body)
        init.headers['Content-Type'] = 'application/json'
      }
    }
    for (let attempt = 1; ; attempt++) {
      let response
      try {
        response = await this.fetch(url, init)
      } catch (error) {
        if (attempt < 3) {
          await sleep(2000 * attempt)
          continue
        }
        throw error
      }
      if (response.status >= 500 && attempt < 3) {
        await sleep(2000 * attempt)
        continue
      }
      if (allowNotFound && response.status === 404) return null
      if (!response.ok) {
        const text = await response.text()
        const error = new Error(
          `GitHub ${method} ${url} failed with ${response.status}: ${text.slice(0, 500)}`
        )
        error.status = response.status
        throw error
      }
      if (response.status === 204) return null
      const text = await response.text()
      return text ? JSON.parse(text) : null
    }
  }

  latestRelease() {
    return this.request('GET', 'releases/latest', { allowNotFound: true })
  }

  publishedReleaseByTag(tag) {
    return this.request('GET', `releases/tags/${encodeURIComponent(tag)}`, { allowNotFound: true })
  }

  getRelease(id) {
    return this.request('GET', `releases/${id}`)
  }

  async listReleases() {
    const releases = []
    for (let page = 1; page <= 10; page++) {
      const batch = await this.request('GET', `releases?per_page=100&page=${page}`)
      releases.push(...batch)
      if (batch.length < 100) break
    }
    return releases
  }

  createRelease(data) {
    return this.request('POST', 'releases', { body: data })
  }

  updateRelease(id, data) {
    return this.request('PATCH', `releases/${id}`, { body: data })
  }

  deleteRelease(id) {
    return this.request('DELETE', `releases/${id}`)
  }

  generateNotes(data) {
    return this.request('POST', 'releases/generate-notes', { body: data })
  }

  dispatchWorkflow(workflow, ref) {
    return this.request('POST', `actions/workflows/${workflow}/dispatches`, { body: { ref } })
  }

  async branchHead(branch) {
    const ref = await this.request('GET', `git/ref/heads/${encodePath(branch)}`, {
      allowNotFound: true,
    })
    return ref?.object?.sha ?? null
  }

  /** null when GitHub cannot compare the two (an unknown commit or branch). */
  compareCommits(base, head) {
    return this.request('GET', `compare/${encodePath(base)}...${encodePath(head)}`, {
      allowNotFound: true,
    })
  }

  createTag(tag, sha) {
    return this.request('POST', 'git/refs', { body: { ref: `refs/tags/${tag}`, sha } })
  }

  deleteTag(tag) {
    return this.request('DELETE', `git/refs/tags/${encodePath(tag)}`)
  }

  async tagCommit(tag) {
    const ref = await this.request('GET', `git/ref/tags/${encodeURIComponent(tag)}`, {
      allowNotFound: true,
    })
    if (!ref) return null
    if (ref.object.type === 'tag') {
      return (await this.request('GET', `git/tags/${ref.object.sha}`)).object.sha
    }
    return ref.object.sha
  }

  uploadAsset(release, name, text) {
    const url = `${release.upload_url.replace(/\{.*\}$/, '')}?name=${encodeURIComponent(name)}`
    return this.request('POST', url, {
      body: new TextEncoder().encode(text),
      headers: { 'Content-Type': 'application/json' },
    })
  }

  async downloadAsset(id) {
    const url = `${this.apiUrl}/repos/${this.repository}/releases/assets/${id}`
    let response = await this.fetch(url, {
      headers: this.headers({ Accept: 'application/octet-stream' }),
      redirect: 'manual',
    })
    // The file itself lives on another host, which must not receive the token.
    if (response.status >= 300 && response.status < 400) {
      response = await this.fetch(response.headers.get('location'))
    }
    if (!response.ok)
      throw new Error(`Downloading release asset ${id} failed with ${response.status}`)
    return response.text()
  }

  deleteAsset(id) {
    return this.request('DELETE', `releases/assets/${id}`)
  }
}

function retrySync(action, attempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action()
    } catch (error) {
      if (attempt >= attempts) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000 * attempt)
    }
  }
}

export class DockerRegistry {
  constructor(run) {
    this.run =
      run ??
      ((args) =>
        execFileSync('docker', args, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: 16 * 1024 * 1024,
        }))
  }

  /** The raw image index, exactly as the registry serves it. */
  inspectRaw(reference) {
    return retrySync(() => this.run(['buildx', 'imagetools', 'inspect', reference, '--raw']))
  }

  /** Points each target tag at the source image, copying it as-is. */
  tag(source, targets) {
    const args = ['buildx', 'imagetools', 'create']
    for (const target of targets) args.push('--tag', target)
    args.push(source)
    return retrySync(() => this.run(args))
  }
}

const escapeCommand = (text) =>
  String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

export function actionsOutput(env) {
  return {
    setOutput(name, value) {
      if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`)
      else console.log(`${name}=${value}`)
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
      else console.log(markdown)
    },
    info: (message) => console.log(message),
    notice: (message) => console.log(`::notice::${escapeCommand(message)}`),
    warning: (message) => console.log(`::warning::${escapeCommand(message)}`),
  }
}

export const COMMANDS = {
  plan,
  draft,
  'publish-check': publishCheck,
  'publish-promote': publishPromote,
}

async function main(argv, env) {
  const command = COMMANDS[argv[0]]
  if (!command) {
    throw new Error(`Usage: release.mjs <${Object.keys(COMMANDS).join('|')}>`)
  }
  await command({
    env,
    github: new GitHubClient({
      token: env.GH_TOKEN || env.GITHUB_TOKEN,
      repository: env.GITHUB_REPOSITORY,
      apiUrl: env.GITHUB_API_URL,
    }),
    registry: new DockerRegistry(),
    git: (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
    readFile: (path) => readFileSync(path, 'utf8'),
    writeFile: (path, text) => writeFileSync(path, text),
    out: actionsOutput(env),
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).catch((error) => {
    console.log(`::error::${escapeCommand(error.message)}`)
    process.exitCode = 1
  })
}
