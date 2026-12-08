import env from '#start/env'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { checkLocalRequest, parseAllowedHosts } from '../utils/local_request_guard.js'

const allowedHosts = parseAllowedHosts(env.get('NOMAD_ALLOWED_HOSTS'))

/**
 * Blocks other websites from sending commands to the Command Center (cross-site
 * requests) and from reaching it through DNS rebinding. See
 * app/utils/local_request_guard.ts for the rules.
 */
export default class LocalRequestGuardMiddleware {
  async handle({ request, response, logger }: HttpContext, next: NextFn) {
    const host = request.header('host')
    const origin = request.header('origin')
    const verdict = checkLocalRequest(
      {
        method: request.method(),
        host,
        origin,
        secFetchSite: request.header('sec-fetch-site'),
      },
      allowedHosts
    )

    if (verdict.ok) return next()

    logger.warn(
      { host, origin, method: request.method(), url: request.url() },
      `Blocked request: untrusted ${verdict.reason}`
    )

    const message =
      verdict.reason === 'host'
        ? `This Command Center does not answer to the host name "${host}". ` +
          'If you reach it through your own domain name, add that name to ' +
          'NOMAD_ALLOWED_HOSTS in the admin container environment.'
        : 'Requests from other websites are not allowed to change the Command Center.'

    return response.status(403).send({ error: message })
  }
}
