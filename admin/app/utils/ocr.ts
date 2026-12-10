import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createWorker, type Worker } from 'tesseract.js'

const require = createRequire(import.meta.url)

/** Language file name inside the language directory (tesseract.js reads it gzipped). */
export const OCR_LANGUAGE_FILE = 'eng.traineddata.gz'

/**
 * Directory holding the English OCR model that ships with the app.
 *
 * tesseract.js otherwise downloads this file from cdn.jsdelivr.net the first time
 * it runs and caches it in the working directory, which is wiped on every update.
 * `4.0.0_best_int` is the exact model it downloads by default (LSTM engine), taken
 * from the same npm package the CDN serves, so OCR output is unchanged.
 *
 * Returns null if the package is missing, so callers fall back to the download.
 */
export function bundledOcrLangPath(): string | null {
  try {
    return join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int')
  } catch {
    return null
  }
}

export interface OcrWorkerOptions {
  /** Directory containing eng.traineddata.gz. Defaults to the bundled copy. */
  langPath?: string | null
  /** Called with any error the OCR worker reports, after it has been turned into a rejection. */
  onError?: (error: Error) => void
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Start a tesseract.js worker for English without needing the internet.
 *
 * Two tesseract.js behaviours make the plain `createWorker('eng')` unsafe in a
 * background job:
 * - Without an `errorHandler`, a failure inside the worker (a language file that
 *   can't be fetched, an image it can't decode) is rethrown from a message
 *   listener. That is an uncaught exception, which ends the whole `queue:work`
 *   process and with it every background queue.
 * - With an `errorHandler`, a failed language load is swallowed internally and
 *   `createWorker` never settles, so the job would hang instead.
 * So the handler also rejects a promise raced against `createWorker`.
 */
export async function createOcrWorker(options: OcrWorkerOptions = {}): Promise<Worker> {
  const langPath = options.langPath === undefined ? bundledOcrLangPath() : options.langPath

  if (langPath) {
    // Fail before starting a worker thread: a failed load can't be terminated
    // (tesseract.js never hands back the worker), so it would linger.
    try {
      await access(join(langPath, OCR_LANGUAGE_FILE))
    } catch {
      throw new Error(`OCR language data not found at ${join(langPath, OCR_LANGUAGE_FILE)}`)
    }
  }

  let rejectLoad: (error: Error) => void = () => {}
  const loadFailed = new Promise<never>((_resolve, reject) => {
    rejectLoad = reject
  })
  // Errors reported after the worker has loaded belong to that call's own
  // promise (e.g. recognize); keep this one from becoming an unhandled rejection.
  loadFailed.catch(() => {})

  const worker = createWorker('eng', undefined, {
    // 'none' reads the bundled file directly instead of writing a cache copy into
    // the app directory, which is not persisted across updates anyway.
    ...(langPath ? { langPath, cacheMethod: 'none' } : {}),
    errorHandler: (value: unknown) => {
      const error = toError(value)
      options.onError?.(error)
      rejectLoad(error)
    },
  })

  return Promise.race([worker, loadFailed])
}

/** OCR one image with a short-lived worker that is always terminated. */
export async function recognizeImageText(
  image: Buffer,
  options: OcrWorkerOptions = {}
): Promise<string> {
  const worker = await createOcrWorker(options)
  try {
    const result = await worker.recognize(image)
    return result.data.text
  } finally {
    await worker.terminate().catch(() => {})
  }
}
