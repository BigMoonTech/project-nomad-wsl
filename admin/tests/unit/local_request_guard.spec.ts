import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  checkLocalRequest,
  isAllowedHost,
  isTrustedOrigin,
  parseAllowedHosts,
  stripPort,
} from '../../app/utils/local_request_guard.js'

// Only validates Env; no Adonis application, database or installed services boot.
Object.assign(process.env, {
  NODE_ENV: 'test',
  PORT: '8080',
  APP_KEY: 'test-only-000000000000000000000000',
  HOST: '127.0.0.1',
  URL: 'http://localhost:8080',
  LOG_LEVEL: 'silent',
  DB_HOST: '127.0.0.1',
  DB_PORT: '3306',
  DB_USER: 'test',
  DB_DATABASE: 'test',
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '6379',
  NOMAD_ALLOWED_HOSTS: 'nomad.example.com',
})

test('stripPort handles names, IPv4 and IPv6', () => {
  assert.equal(stripPort('LocalHost:8080'), 'localhost')
  assert.equal(stripPort('192.168.1.20:9090'), '192.168.1.20')
  assert.equal(stripPort('[::1]:8080'), '::1')
  assert.equal(stripPort('::1'), '::1')
  assert.equal(stripPort('nomad'), 'nomad')
})

test('local ways of reaching the Command Center are allowed', () => {
  for (const host of [
    'localhost:8080',
    '127.0.0.1:8080',
    '[::1]:8080',
    '192.168.1.50:8080',
    '10.0.0.4',
    'nomad:8080',
    'my-pc',
    'nomad.local:8080',
    'nomad.lan',
    'nomad.home.arpa',
    'app.localhost:8080',
    'host.docker.internal:8080',
  ]) {
    assert.ok(isAllowedHost(host), host)
  }
})

test('public domain names are refused unless listed (DNS rebinding)', () => {
  assert.equal(isAllowedHost('evil.example.com:8080'), false)
  assert.equal(isAllowedHost('localhost.evil.com'), false)
  assert.equal(isAllowedHost(''), false)
  assert.equal(isAllowedHost(undefined), false)
  assert.ok(isAllowedHost('nomad.example.com', ['nomad.example.com']))
  assert.ok(isAllowedHost('a.example.com', ['.example.com']))
  assert.equal(isAllowedHost('example.com.evil.net', ['.example.com']), false)
})

test('parseAllowedHosts accepts names, host:port and URLs', () => {
  assert.deepEqual(parseAllowedHosts(' Nomad.Example.com , https://x.io:8443/ ,y.dev:80,, '), [
    'nomad.example.com',
    'x.io',
    'y.dev',
  ])
  assert.deepEqual(parseAllowedHosts(undefined), [])
})

test('isTrustedOrigin only trusts the Command Center itself', () => {
  assert.ok(isTrustedOrigin('http://localhost:8080', 'localhost:8080'))
  assert.ok(isTrustedOrigin('http://192.168.1.5:9090', '192.168.1.5:9090'))
  assert.ok(isTrustedOrigin('http://[::1]:8080', '[::1]:8080'))
  assert.ok(isTrustedOrigin('http://nomad', 'nomad'))
  // Another app on the same machine, a different port, is a different origin.
  assert.equal(isTrustedOrigin('http://localhost:8090', 'localhost:8080'), false)
  assert.equal(isTrustedOrigin('https://evil.example.com', 'localhost:8080'), false)
  assert.equal(isTrustedOrigin('null', 'localhost:8080'), false)
  assert.equal(isTrustedOrigin('file://', 'localhost:8080'), false)
  assert.ok(isTrustedOrigin('https://nomad.example.com', 'nomad_admin:8080', ['nomad.example.com']))
})

test('the Command Center UI can still read and write', () => {
  const host = 'localhost:8080'
  assert.deepEqual(checkLocalRequest({ method: 'GET', host }), { ok: true })
  assert.deepEqual(
    checkLocalRequest({
      method: 'POST',
      host,
      origin: 'http://localhost:8080',
      secFetchSite: 'same-origin',
    }),
    { ok: true }
  )
  assert.deepEqual(checkLocalRequest({ method: 'DELETE', host, secFetchSite: 'same-origin' }), {
    ok: true,
  })
})

test('scripts, containers and health checks without browser headers still work', () => {
  assert.deepEqual(checkLocalRequest({ method: 'GET', host: 'localhost:8080' }), { ok: true })
  assert.deepEqual(checkLocalRequest({ method: 'POST', host: 'nomad_admin:8080' }), { ok: true })
  assert.deepEqual(checkLocalRequest({ method: 'POST', host: '127.0.0.1:8080' }), { ok: true })
})

test('other websites cannot send commands', () => {
  const host = 'localhost:8080'
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.deepEqual(checkLocalRequest({ method, host, origin: 'https://evil.example.com' }), {
      ok: false,
      reason: 'origin',
    })
  }
  assert.deepEqual(checkLocalRequest({ method: 'POST', host, origin: 'null' }), {
    ok: false,
    reason: 'origin',
  })
  assert.deepEqual(checkLocalRequest({ method: 'POST', host, secFetchSite: 'cross-site' }), {
    ok: false,
    reason: 'origin',
  })
  assert.deepEqual(checkLocalRequest({ method: 'POST', host, secFetchSite: 'same-site' }), {
    ok: false,
    reason: 'origin',
  })
})

test('DNS-rebinding pages are refused even for reads', () => {
  assert.deepEqual(checkLocalRequest({ method: 'GET', host: 'rebind.attacker.com:8080' }), {
    ok: false,
    reason: 'host',
  })
  assert.deepEqual(
    checkLocalRequest({
      method: 'POST',
      host: 'rebind.attacker.com:8080',
      origin: 'http://rebind.attacker.com:8080',
    }),
    { ok: false, reason: 'host' }
  )
})

test('middleware answers 403 for blocked requests and passes the rest', async () => {
  const { default: LocalRequestGuardMiddleware } =
    await import('../../app/middleware/local_request_guard_middleware.js')
  const middleware = new LocalRequestGuardMiddleware()

  const run = async (method: string, headers: Record<string, string>) => {
    let status = 200
    let body: unknown
    let passed = false
    const ctx = {
      logger: { warn: () => {} },
      request: {
        header: (name: string) => headers[name.toLowerCase()],
        method: () => method,
        url: () => '/api/test',
      },
      response: {
        status(code: number) {
          status = code
          return this
        },
        send(value: unknown) {
          body = value
        },
      },
    }
    await middleware.handle(ctx as any, async () => {
      passed = true
    })
    return { status, body, passed }
  }

  const sameOrigin = await run('POST', { host: 'localhost:8080', origin: 'http://localhost:8080' })
  assert.equal(sameOrigin.passed, true)

  const crossSite = await run('POST', {
    host: 'localhost:8080',
    origin: 'https://evil.example.com',
  })
  assert.equal(crossSite.passed, false)
  assert.equal(crossSite.status, 403)

  const rebind = await run('GET', { host: 'evil.example.com:8080' })
  assert.equal(rebind.passed, false)
  assert.equal(rebind.status, 403)
  assert.match(String((rebind.body as any).error), /NOMAD_ALLOWED_HOSTS/)

  // NOMAD_ALLOWED_HOSTS is honoured.
  const listed = await run('GET', { host: 'nomad.example.com' })
  assert.equal(listed.passed, true)
})
