import env from '#start/env'
import { defineConfig } from '@adonisjs/cors'
import { isTrustedOrigin, parseAllowedHosts } from '../app/utils/local_request_guard.js'

const allowedHosts = parseAllowedHosts(env.get('NOMAD_ALLOWED_HOSTS'))

/**
 * Configuration options to tweak the CORS policy. The following
 * options are documented on the official documentation website.
 * NOTE: maps routes have their own CORS handling. Config applied
 * here may be overwritten on those routes.
 *
 * https://docs.adonisjs.com/guides/security/cors
 *
 * The Command Center UI is served from the same origin as its API, so it
 * never needs CORS. Only the Command Center itself (and any host listed in
 * NOMAD_ALLOWED_HOSTS) may read API responses from a browser; other websites
 * get no CORS headers and the browser hides the response from them.
 * Server-to-server callers (containers, scripts, curl) are not affected by CORS.
 */
const corsConfig = defineConfig({
  enabled: true,
  origin: (origin, ctx) => isTrustedOrigin(origin, ctx.request.header('host'), allowedHosts),
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  headers: true,
  exposeHeaders: [],
  credentials: false,
  maxAge: 90,
})

export default corsConfig
