import { isIP } from 'node:net'

/**
 * Pure helpers that keep other websites from driving the Command Center.
 *
 * The Command Center has no login, so anything that can reach it can control
 * it. Two browser-based attacks matter even on a local-only install:
 *
 * 1. Cross-site requests: a page on any website you visit sends a POST or
 *    DELETE to http://localhost:8080/api/... The browser delivers it even
 *    though the page cannot read the answer. We stop this by checking the
 *    Origin (and Sec-Fetch-Site) header on every state-changing request.
 *
 * 2. DNS rebinding: an attacker's domain is made to resolve to 127.0.0.1, so
 *    their page becomes "same origin" with the Command Center and can read
 *    and write freely. The browser still sends the attacker's domain in the
 *    Host header, so we only answer requests whose Host is a local name or an
 *    IP address.
 *
 * Requests from scripts, containers and curl carry no Origin header and keep
 * working unchanged.
 */

/** Methods that never change state and therefore skip the Origin check. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Name suffixes that cannot be bought on the public internet, so an attacker
 * cannot point one at your machine from their own DNS.
 */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.lan', '.home.arpa', '.internal']

/**
 * Parse a comma-separated host list such as NOMAD_ALLOWED_HOSTS.
 * Entries may be bare hostnames ("nomad.example.com") or start with a dot
 * (".example.com") to allow every subdomain.
 */
export function parseAllowedHosts(raw: string | undefined | null): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .map((entry) => {
      // Accept full URLs or host:port for convenience.
      try {
        if (entry.includes('://')) return new URL(entry).hostname
      } catch {}
      return stripPort(entry)
    })
}

/** Remove the port and IPv6 brackets from a Host header value. */
export function stripPort(host: string): string {
  const value = host.trim().toLowerCase()
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    return end === -1 ? value : value.slice(1, end)
  }
  // A bare IPv6 address has several colons and no port.
  if (value.split(':').length > 2) return value
  const colon = value.indexOf(':')
  return colon === -1 ? value : value.slice(0, colon)
}

function matchesAllowList(hostname: string, allowed: string[]): boolean {
  return allowed.some((entry) =>
    entry.startsWith('.')
      ? hostname.endsWith(entry) || hostname === entry.slice(1)
      : hostname === entry
  )
}

/**
 * True when the Host header names this machine in a way an outside attacker
 * cannot control: an IP address, localhost, a single-label LAN name such as
 * "nomad", a reserved local suffix such as "nomad.local", or a name the user
 * listed in NOMAD_ALLOWED_HOSTS.
 */
export function isAllowedHost(hostHeader: string | undefined | null, allowed: string[] = []) {
  if (!hostHeader) return false
  const hostname = stripPort(hostHeader).replace(/\.$/, '')
  if (!hostname) return false
  if (isIP(hostname)) return true
  if (hostname === 'localhost') return true
  if (!hostname.includes('.')) return true
  if (LOCAL_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) return true
  return matchesAllowList(hostname, allowed)
}

/**
 * True when a browser Origin belongs to the Command Center itself (same host
 * and port as the request) or to a host the user explicitly allowed.
 */
export function isTrustedOrigin(
  origin: string | undefined | null,
  hostHeader: string | undefined | null,
  allowed: string[] = []
) {
  if (!origin || origin === 'null') return false
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (hostHeader && parsed.host === hostHeader.trim().toLowerCase()) return true
  return matchesAllowList(parsed.hostname, allowed)
}

export type GuardVerdict = { ok: true } | { ok: false; reason: 'host' | 'origin' }

/** Decide whether a request may proceed. */
export function checkLocalRequest(
  input: {
    method: string
    host?: string | null
    origin?: string | null
    secFetchSite?: string | null
  },
  allowed: string[] = []
): GuardVerdict {
  if (!isAllowedHost(input.host, allowed)) return { ok: false, reason: 'host' }

  if (SAFE_METHODS.has(input.method.toUpperCase())) return { ok: true }

  if (input.origin) {
    return isTrustedOrigin(input.origin, input.host, allowed)
      ? { ok: true }
      : { ok: false, reason: 'origin' }
  }

  // No Origin header. Browsers that hide it still say where the request came
  // from in Sec-Fetch-Site; anything without either header is not a browser.
  const site = input.secFetchSite?.toLowerCase()
  if (site === 'cross-site' || site === 'same-site') return { ok: false, reason: 'origin' }
  return { ok: true }
}
