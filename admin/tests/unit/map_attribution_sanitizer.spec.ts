import * as assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// Browser regression check for GHSA-jrc7-96c5-q579. MapLibre renders source
// attribution as HTML, and offline region files (PMTiles metadata) can supply
// that attribution, so a crafted map file must not be able to run script.
// Needs Playwright's Chromium; it is skipped where no browser is installed,
// such as the production image. The dependency floor in
// security_dependencies.spec.ts still guards the patched version there.

const require = createRequire(import.meta.url)

// Playwright is not a project dependency; type only the launcher this test uses.
type Chromium = { launch(options?: { args?: string[] }): Promise<any> }

function loadPlaywright(): { chromium: Chromium } | null {
  try {
    return require('playwright')
  } catch {
    return null
  }
}

const playwright = loadPlaywright()

const ATTRIBUTION = [
  '<a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  // Several adjacent disallowed attributes: removing one while walking the
  // live attribute list used to skip the next one.
  '<img src="x" data-a="1" onerror="window.__nomadXss=1" data-b="2" onload="window.__nomadXss=2">',
  '<a href="javascript:window.__nomadXss=3" id="js-link">click</a>',
  '<svg><animate onbegin="window.__nomadXss=4" attributeName="x" dur="1s"></animate></svg>',
  '<form><input name="remove"><img src="x" onerror="window.__nomadXss=5"></form>',
].join(' ')

test(
  'map attribution from an untrusted source cannot inject script',
  { skip: playwright ? false : 'Playwright is not installed', timeout: 60_000 },
  async () => {
    const browser = await playwright!.chromium.launch({
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    })
    try {
      const page = await browser.newPage()
      const pageErrors: string[] = []
      page.on('pageerror', (error: Error) => pageErrors.push(error.message))
      await page.setContent(
        '<!doctype html><html><body><div id="map" style="width:640px;height:480px"></div></body></html>'
      )
      await page.addStyleTag({ path: require.resolve('maplibre-gl/dist/maplibre-gl.css') })
      await page.addScriptTag({ path: require.resolve('maplibre-gl/dist/maplibre-gl.js') })

      // Callbacks passed to page.evaluate run in the browser. The server
      // tsconfig has no DOM types, so browser objects are typed loosely.
      await page.evaluate((attribution: string) => {
        const browserGlobal = globalThis as any
        browserGlobal.__nomadMap = new browserGlobal.maplibregl.Map({
          container: 'map',
          attributionControl: { compact: false },
          style: {
            version: 8,
            sources: {
              region: {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] },
                attribution,
              },
            },
            layers: [{ id: 'region', type: 'circle', source: 'region' }],
          },
        })
      }, ATTRIBUTION)

      const inner = page.locator('.maplibregl-ctrl-attrib-inner')
      await inner.locator('a[href="https://www.openstreetmap.org/copyright"]').waitFor()
      // Give any injected error/load handlers a chance to fire.
      await page.waitForTimeout(500)

      const result = await inner.evaluate((element: any) => ({
        handlers: Array.from<any>(element.querySelectorAll('*')).flatMap((node) =>
          node.getAttributeNames().filter((name: string) => name.toLowerCase().startsWith('on'))
        ),
        scriptUrls: Array.from<any>(element.querySelectorAll('[href],[src]'))
          .map((node): string => node.getAttribute('href') ?? node.getAttribute('src') ?? '')
          .filter((url) => /^\s*(javascript|data):/i.test(url)),
        foreign: element.querySelectorAll('svg, math, form, input').length,
        xss: (globalThis as any).__nomadXss ?? null,
      }))

      assert.deepEqual(result.handlers, [])
      assert.deepEqual(result.scriptUrls, [])
      assert.equal(result.foreign, 0)
      assert.equal(result.xss, null)
      assert.equal(await inner.getByText('OpenStreetMap').count(), 1)
      assert.deepEqual(pageErrors, [])
    } finally {
      await browser.close()
    }
  }
)
