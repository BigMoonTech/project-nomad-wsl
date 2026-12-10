import { isNewerVersion } from './version.js'

export const NOMAD_KOLIBRI_REPOSITORY = 'ghcr.io/bigmoontech/project-nomad-wsl-kolibri'
export const NOMAD_KOLIBRI_SOURCE = 'https://github.com/BigMoonTech/project-nomad-wsl'
export const FIRST_NOMAD_KOLIBRI_RELEASE = '1.35.300'
export const NOMAD_KOLIBRI_IMAGE = `${NOMAD_KOLIBRI_REPOSITORY}:${FIRST_NOMAD_KOLIBRI_RELEASE}`

export function isNomadKolibriImage(image: string): boolean {
  return image.startsWith(`${NOMAD_KOLIBRI_REPOSITORY}:`)
}

export function canMigrateKolibriRuntime(image: string): boolean {
  // Only the known Gen 2 stable builds. Never downgrade newer upstream, legacy,
  // digest-pinned, rolling, or custom images.
  return /^(?:(?:docker\.io|registry-1\.docker\.io)\/)?learningequality\/kolibri:0\.19\.[45]$/.test(
    image
  )
}

export function isNomadKolibriRelease(version: string): boolean {
  return /^1\.\d+\.\d+$/.test(version) && !isNewerVersion(FIRST_NOMAD_KOLIBRI_RELEASE, version)
}

export function selectKolibriRuntimeImage(
  image: string,
  managed: boolean,
  targetVersion?: string
): string {
  if (managed && canMigrateKolibriRuntime(image)) {
    if (!targetVersion) return NOMAD_KOLIBRI_IMAGE
    if (isNomadKolibriRelease(targetVersion)) return `${NOMAD_KOLIBRI_REPOSITORY}:${targetVersion}`
    // A stale offer saved before the upgrade can still name a stock build with the
    // blank-page bug. Install the patched runtime instead of reinstalling that bug.
    if (/^0\.19\.[45]$/.test(targetVersion)) return NOMAD_KOLIBRI_IMAGE
  }
  if (!targetVersion) return image
  if (isNomadKolibriImage(image) && !isNomadKolibriRelease(targetVersion)) {
    throw new Error('Invalid NOMAD Kolibri runtime version')
  }
  const separator = image.lastIndexOf(':')
  const base = separator > image.lastIndexOf('/') ? image.slice(0, separator) : image
  return `${base}:${targetVersion}`
}
