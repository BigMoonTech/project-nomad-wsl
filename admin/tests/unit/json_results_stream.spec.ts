import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { loadResultsArrayStreamFactory } from '../../app/utils/json_results_stream.js'

// Mirrors the drug-label ingest chain: zip entry -> parser -> pick -> array -> writer.
async function collect(chunks: (string | Buffer)[]) {
  const create = await loadResultsArrayStreamFactory()
  const { parser, pick, streamArray } = create()
  const items: { key: number; value: unknown }[] = []
  await pipeline(
    Readable.from(chunks),
    parser,
    pick,
    streamArray,
    new Writable({
      objectMode: true,
      write(chunk, _encoding, callback) {
        items.push(chunk)
        callback()
      },
    })
  )
  return items
}

test('stream-json: emits each element of results and ignores the rest of the envelope', async () => {
  const doc = JSON.stringify({
    meta: { results: { total: 2 }, disclaimer: 'x' },
    results: [
      { set_id: 'a', openfda: { brand_name: ['A'] } },
      { set_id: 'b', nested: [1, [2, { deep: true }]] },
    ],
  })
  const items = await collect([Buffer.from(doc)])
  assert.deepEqual(
    items.map((item) => item.key),
    [0, 1]
  )
  assert.deepEqual(items[0].value, { set_id: 'a', openfda: { brand_name: ['A'] } })
  assert.deepEqual(items[1].value, { set_id: 'b', nested: [1, [2, { deep: true }]] })
})

test('stream-json: handles a document split into small buffer chunks', async () => {
  const records = Array.from({ length: 50 }, (_, i) => ({
    set_id: `id-${i}`,
    text: 'é'.repeat(i),
  }))
  const bytes = Buffer.from(JSON.stringify({ meta: {}, results: records }))
  const chunks: Buffer[] = []
  for (let i = 0; i < bytes.length; i += 7) chunks.push(bytes.subarray(i, i + 7))
  const items = await collect(chunks)
  assert.deepEqual(
    items.map((item) => item.value),
    records
  )
})

test('stream-json: does not let a __proto__ key pollute Object.prototype', async () => {
  const doc = '{"results":[{"__proto__":{"polluted":"yes"},"set_id":"p"}]}'
  const items = await collect([doc])
  assert.equal(items.length, 1)
  assert.equal(({} as Record<string, unknown>).polluted, undefined)
})

test('stream-json: rejects malformed JSON instead of hanging', async () => {
  await assert.rejects(collect(['{"results":[{"set_id":"a"},']))
})
