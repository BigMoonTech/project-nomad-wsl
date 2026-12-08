// These existing node:test suites import Adonis services and need a booted app.
// Run in smoke-compose's disposable environment; no live socket or storage.
import 'reflect-metadata'
import { after } from 'node:test'
import { Ignitor } from '@adonisjs/core'
const root = new URL('file:///app/')
const app = new Ignitor(root, { importer: (path) => import(path.startsWith('.') ? new URL(path, root).href : path) })
  .tap((application) => application.booting(() => import('#start/env'))).createApp('console')
await app.init()
await app.boot()
after(async () => app.terminate())
for (const name of ['app_auto_update', 'content_auto_update', 'content_auto_update_backoff', 'custom_app_guard']) {
  await import(`./tests/unit/${name}.spec.js`)
}
