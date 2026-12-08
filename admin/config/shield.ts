import { defineConfig } from '@adonisjs/shield'

const shieldConfig = defineConfig({
  /**
   * Configure CSP policies for your app. Refer documentation
   * to learn more
   */
  csp: {
    enabled: false,
    directives: {},
    reportOnly: false,
  },

  /**
   * Configure CSRF protection options. Refer documentation
   * to learn more
   */
  /**
   * Token-based CSRF stays off on purpose. It protects cookie sessions, and the
   * Command Center has none: it would need a session store plus a token header
   * on every fetch, Transmit and Inertia call, and would reject callers that
   * cannot carry one. Cross-site requests are instead refused by
   * #middleware/local_request_guard_middleware, which checks the Origin and
   * Sec-Fetch-Site headers on every POST/PUT/PATCH/DELETE and the Host header
   * on every request (DNS rebinding).
   */
  csrf: {
    enabled: false,
    exceptRoutes: [],
    enableXsrfCookie: true,
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
  },

  /**
   * Control how your website should be embedded inside
   * iFrames
   */
  xFrame: {
    enabled: true,
    action: 'DENY',
  },

  /**
   * Force browser to always use HTTPS
   */
  hsts: {
    enabled: false, // TODO: Enable HSTS in production
    maxAge: '180 days',
  },

  /**
   * Disable browsers from sniffing the content type of a
   * response and always rely on the "content-type" header.
   */
  contentTypeSniffing: {
    enabled: true,
  },
})

export default shieldConfig
