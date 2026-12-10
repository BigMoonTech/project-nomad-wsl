import * as assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { bundledOcrLangPath, createOcrWorker, recognizeImageText } from '../../app/utils/ocr.js'

// "OFFLINE NOMAD" rendered to a 2-colour PNG, inlined so the test needs no fonts
// or fixture files. The image test suite runs with --network none, so this also
// proves OCR no longer needs the jsDelivr download.
const OFFLINE_NOMAD_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAqAAAABkAQMAAABjFBANAAAABlBMVEX///8AAABVwtN+AAAACXBIWXMAAAsSAAALEgHS3X78AAAEj0lEQVRo3u3YTZKcIBQAYCwXLrlBk4NMtdfKYqo0J8lVmJOErl7MMs7OVBnJ+wF84E+crLKQqulSBz5FEB4odaUrXelKV7rS/5za8bMlGv/XLN5/FjXe/fW2mKXzkCb88cWDV3RxyB9jyrJMG7dFhkrO9PubLrSeijJJaEUUHNYeK2f4Rq231cz5hA3POJ9EZ0Y1nPcbqLdLXWztd9C5QD2jZlSdA3TkZ7KVD/nSi8PbdD1fnOuADoxy5meBus4qMwi0juic2gnq2EJL4YU73kG91vRyur6GSqrK4Wk1UJP1dARGA6ChbNDKiCrIpfH/lDRkh/ueQy0eYSa8JtCerlTppWp4ymYPtQXq8IjOIaOZw7UmoPimQ4+yXJlN1G2i+C79Fmpib24tX9hEhwLF8wHrhW1r6FUCqn0wdGz+rufKnEJHPMJWwGdZo03s/p06QMcCpSPjGL1hrZsfgGLvwVx17FM+/OD5S4H+nCKqCH1fUPi5dQE1Ea3i0DQLlB6Z/0/o+5xQ+i+dD9gKjGIbfwfUBFT55YOCk34TfRbo0y/owKgG9I6tzmgv0G4H9Tn6gELVgBZ+MzesNT7lgnaMRmATJUSgjtG+RHVCrUQtojdCXxbUQV9hdAioTeiobviAd0BfsX9SoVai7Q7aRXRkFL7DavAHqEuD1AHqcrQdIgpf9g1r/QroV0TOo4hIFIZniY6Mjgk1AaXscIdNFBGJakJDuRuWHRGtE8ojij5EdYlOCZ0AnQiFcWs+RKcCnXK0mSVK3eIQpSmGJ9oFRcTVcUrDQ1V9LOhMI8EyF5xDEdlHK7ylcbXDgeQ8WhUoTH0S9ar+J7TPUAgSBAqDUm2Na6z6FIpIhnYuQ/smoD0X0uvWv6+6FCKy9Qu065ue0G4fXfdT+EeOtkOGWg2o7nFAOt/5EclQM0q0tVr9AwpIhupRdH4oZhhtP4XqqUAniRqHf4bKS/R4QFHNnKNwvgwoYNwZNQV6OPSt0NqLoQ8a+4WeFrE9dDVHESLnKOjI3yQ6vgJ6X6H1MQpIhqqI4nQC8ldAW4qJ5SAtJ74NVPm3An1bJj6o5ghOR1+cnE4Op+gNtHssUzRkHDbRw2CCkBxtP5ZgQmFYyOiUTdGHYQ8hOWo+lliKIl7jRmpuGUwcBmiEFOivQ7Rfh5ISHQL6K0f17yWUxDUYHAwUmMoALQt6BVoFVPscbWDBF4NeRh8SleH5tIs2AR0FSuF5jyhG/ohWcx70yoXEBloXKDR4XEgE9OlIy8JzueQ5gcIKJS55bvS8Ek0LCXxDethFqwJVPi3OEIWHelpqoWzJQ8tIt4uqNRpDhxvX9H1B0+KMFrx2H+0KtEsL3jWalpHoYPfaQ9sCheiSl+YJ7elTyha8YRMhoJNA1SaKK33aRIjoz4QuS3Pc7pjol3YIxGYE71+YR9qtoR0caAPe7tC0Z6KptObs83pjZhvVCa0iWlM2E1E6LvaJGiq7izYFil2fTjdQK3aZeBPnJFpjF6T3skJnuZsV3uw2Wj/SZpfn7Q44+kLcyPWM73S6djivdKUrXelK/3f6Aw4xGhk6QKcgAAAAAElFTkSuQmCC',
  'base64'
)

const ocrOptions = { timeout: 60_000 }

test('bundled English OCR model is installed with the app', () => {
  const langPath = bundledOcrLangPath()
  assert.ok(langPath, '@tesseract.js-data/eng should resolve')
  assert.match(langPath, /4\.0\.0_best_int$/)
})

test('OCR reads text from an image using only the bundled model', ocrOptions, async () => {
  const text = await recognizeImageText(OFFLINE_NOMAD_PNG)
  assert.match(text.toUpperCase(), /OFFLINE\s+NOMAD/)
})

test('missing OCR language data rejects instead of crashing or hanging', ocrOptions, async () => {
  const empty = await mkdtemp(join(tmpdir(), 'nomad-ocr-missing-'))
  try {
    await assert.rejects(createOcrWorker({ langPath: empty }), /OCR language data not found/)
  } finally {
    await rm(empty, { recursive: true, force: true })
  }
})

test('an image the OCR engine cannot read rejects instead of crashing', ocrOptions, async () => {
  const reported: Error[] = []
  await assert.rejects(
    recognizeImageText(Buffer.from('not an image'), { onError: (error) => reported.push(error) })
  )
  assert.ok(reported.length > 0, 'the worker error should be reported to onError')
})
