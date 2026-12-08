import * as assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Windows editors install with --ignore-scripts. The application and these
// native checks run in Linux containers on both amd64 and arm64 in CI.
const nativeOptions = {
  skip: process.platform === 'win32' ? 'Run native checks in the Linux application image' : false,
  timeout: 60_000,
}

test(
  'native ZIM reader preserves catalog metadata, illustrations and article content',
  nativeOptions,
  async () => {
    const { Archive, Blob, Creator, StringItem } = await import('@openzim/libzim')
    const { default: sharp } = await import('sharp')
    const directory = await mkdtemp(join(tmpdir(), 'nomad-native-zim-'))
    try {
      const illustration = await sharp({
        create: { width: 48, height: 48, channels: 4, background: '#556b2f' },
      })
        .png()
        .toBuffer()

      const archivePath = join(directory, 'fixture.zim')
      const creator = new Creator().configNbWorkers(1).configIndexing(false, 'eng')
      creator.startZimCreation(archivePath)
      const metadata = {
        Title: 'NOMAD café fixture',
        Description: 'Offline library and extraction compatibility',
        Language: 'eng',
        Creator: 'NOMAD tests',
        Publisher: 'NOMAD tests',
        Date: '2026-01-01',
        Name: 'nomad-native-fixture',
        Tags: '_category:test',
      }
      for (const [key, value] of Object.entries(metadata)) creator.addMetadata(key, value)
      let illustrationSent = false
      creator.addIllustration(48, {
        size: illustration.length,
        feed() {
          if (illustrationSent) return new Blob()
          illustrationSent = true
          return new Blob(illustration)
        },
      })
      const articles = [
        {
          path: 'first.html',
          title: 'First article',
          html: '<html><body><h1>First</h1><p>Offline knowledge.</p></body></html>',
        },
        {
          path: 'café.html',
          title: 'Café',
          html: '<html><body><h1>Café</h1><p>Unicode survives: 日本語.</p></body></html>',
        },
      ]
      for (const article of articles) {
        await creator.addItem(
          new StringItem(
            article.path,
            'text/html',
            article.title,
            { FRONT_ARTICLE: 1 },
            article.html
          )
        )
      }
      creator.addRedirection('redirect.html', 'Redirect', 'first.html')
      creator.setMainPath('first.html')
      await creator.finishZimCreation()

      const archive = new Archive(archivePath)
      assert.equal(archive.check(), true)
      assert.ok(archive.uuid)
      assert.ok(Number(archive.filesize) > 0)
      assert.ok(archive.articleCount >= articles.length)
      for (const [key, value] of Object.entries(metadata))
        assert.equal(archive.getMetadata(key), value)
      assert.throws(() => archive.getMetadata('NotPresent'))
      assert.ok(archive.illustrationSizes.has(48))
      assert.equal(archive.getIllustrationItem(48).mimetype, 'image/png')
      assert.deepEqual(archive.getIllustrationItem(48).data.data, illustration)

      // These are the same reader APIs used by the catalog and AI ZIM extraction.
      const content = [...archive.iterByPath()]
        .filter((entry) => !entry.isRedirect && entry.item.mimetype === 'text/html')
        .map((entry) => ({
          path: entry.path,
          title: entry.title,
          html: entry.item.data.data.toString('utf8'),
        }))
      assert.deepEqual(
        content.sort((a, b) => a.path.localeCompare(b.path)),
        articles.sort((a, b) => a.path.localeCompare(b.path))
      )
      const redirect = archive.getEntryByPath('redirect.html')
      assert.equal(redirect.isRedirect, true)
      assert.equal(redirect.getItem(true).path, 'first.html')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
)

test('native SQLite binding can commit and reopen a database', nativeOptions, async () => {
  const Database = createRequire(import.meta.url)('better-sqlite3')
  const directory = await mkdtemp(join(tmpdir(), 'nomad-native-sqlite-'))
  const filename = join(directory, 'fixture.sqlite')
  let database = new Database(filename)
  try {
    database.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT NOT NULL)')
    database.transaction(() => {
      database.prepare('INSERT INTO messages (body) VALUES (?)').run('Offline café')
    })()
    database.close()
    database = new Database(filename, { readonly: true })
    assert.deepEqual(database.prepare('SELECT body FROM messages WHERE id = 1').get(), {
      body: 'Offline café',
    })
  } finally {
    database.close()
    await rm(directory, { recursive: true, force: true })
  }
})
