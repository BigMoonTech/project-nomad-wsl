import type { Duplex } from 'node:stream'

export interface ResultsArrayStreams {
  parser: Duplex
  pick: Duplex
  streamArray: Duplex
}

/**
 * Loads stream-json and returns a function that builds the Node.js streams for
 * one `{ ..., results: [...] }` JSON document. Piped in order, they emit one
 * `{ key, value }` object per element of `results` without buffering the file.
 *
 * stream-json 3.x is native ESM with bundled types. Each module exports a
 * token-function factory with an `.asStream()` helper that wraps it in a
 * Node.js Duplex. Loading is async and done once; building the streams is
 * synchronous, so it is safe inside callback-style code such as yauzl's.
 */
export async function loadResultsArrayStreamFactory(): Promise<() => ResultsArrayStreams> {
  const { parser } = await import('stream-json')
  const { pick } = await import('stream-json/filters/pick.js')
  const { streamArray } = await import('stream-json/streamers/stream-array.js')

  // A factory that is not a function would otherwise throw inside a yauzl
  // callback, where the error is swallowed and the ingest hangs until the
  // watchdog fires (this was the stream-json 1.9.1 interop hang). Fail loudly.
  if (
    typeof parser?.asStream !== 'function' ||
    typeof pick?.asStream !== 'function' ||
    typeof streamArray?.asStream !== 'function'
  ) {
    throw new Error(
      'stream-json factory imports did not resolve to functions ' +
        `(parser=${typeof parser?.asStream}, pick=${typeof pick?.asStream}, ` +
        `streamArray=${typeof streamArray?.asStream})`
    )
  }

  return () => ({
    parser: parser.asStream({ jsonStreaming: false }),
    pick: pick.asStream({ filter: 'results' }),
    streamArray: streamArray.asStream(),
  })
}
