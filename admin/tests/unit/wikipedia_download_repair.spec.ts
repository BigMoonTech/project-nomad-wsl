import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  decideWikipediaDownloadRepair,
  WIKIPEDIA_REPAIR_GRACE_MS,
} from '../../app/utils/wikipedia_download_repair.js'

const now = 1_800_000_000_000
const old = now - WIKIPEDIA_REPAIR_GRACE_MS - 1

test('a finished file with no download job marks the selection installed', () => {
  for (const jobState of [null, 'completed', 'unknown', 'failed']) {
    assert.equal(
      decideWikipediaDownloadRepair({
        status: 'downloading',
        jobState,
        finalFileExists: true,
        updatedAtMs: old,
        nowMs: now,
      }),
      'installed'
    )
  }
})

test('no file and no download job marks the selection failed so it can be retried', () => {
  assert.equal(
    decideWikipediaDownloadRepair({
      status: 'downloading',
      jobState: null,
      finalFileExists: false,
      updatedAtMs: old,
      nowMs: now,
    }),
    'failed'
  )
})

test('a running, queued or retrying download is left alone', () => {
  for (const jobState of ['active', 'waiting', 'delayed', 'prioritized', 'waiting-children']) {
    assert.equal(
      decideWikipediaDownloadRepair({
        status: 'downloading',
        jobState,
        finalFileExists: false,
        updatedAtMs: old,
        nowMs: now,
      }),
      'leave'
    )
  }
})

test('a selection saved moments ago is left alone while its job is being queued', () => {
  assert.equal(
    decideWikipediaDownloadRepair({
      status: 'downloading',
      jobState: null,
      finalFileExists: false,
      updatedAtMs: now - 1000,
      nowMs: now,
    }),
    'leave'
  )
  assert.equal(
    decideWikipediaDownloadRepair({
      status: 'downloading',
      jobState: null,
      finalFileExists: true,
      updatedAtMs: null,
      nowMs: now,
    }),
    'leave'
  )
})

test('selections that are not downloading are never touched', () => {
  for (const status of ['none', 'installed', 'failed']) {
    assert.equal(
      decideWikipediaDownloadRepair({
        status,
        jobState: null,
        finalFileExists: true,
        updatedAtMs: old,
        nowMs: now,
      }),
      'leave'
    )
  }
})
