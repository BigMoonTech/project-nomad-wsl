import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canMigrateKolibriRuntime,
  isNomadKolibriRelease,
  NOMAD_KOLIBRI_IMAGE,
  NOMAD_KOLIBRI_REPOSITORY,
  selectKolibriRuntimeImage,
} from '../../app/utils/kolibri_runtime.js'

test('known Gen 2 images select the stable backport on both supported architectures', () => {
  for (const image of [
    'learningequality/kolibri:0.19.4',
    'docker.io/learningequality/kolibri:0.19.5',
  ]) {
    assert.equal(canMigrateKolibriRuntime(image), true)
    assert.equal(selectKolibriRuntimeImage(image, true), NOMAD_KOLIBRI_IMAGE)
    assert.equal(
      selectKolibriRuntimeImage(image, true, '1.35.301'),
      `${NOMAD_KOLIBRI_REPOSITORY}:1.35.301`
    )
  }
})

test('legacy, newer, rolling, custom and pinned images are not automatically migrated', () => {
  for (const image of [
    'treehouses/kolibri:0.12.8',
    'learningequality/kolibri:0.19.6',
    'learningequality/kolibri:0.20.0',
    'learningequality/kolibri:latest',
    'example/kolibri:0.19.4',
    'learningequality/kolibri@sha256:abc',
  ]) {
    assert.equal(canMigrateKolibriRuntime(image), false)
    assert.equal(selectKolibriRuntimeImage(image, true), image)
  }
  assert.equal(
    selectKolibriRuntimeImage('learningequality/kolibri:0.19.4', false),
    'learningequality/kolibri:0.19.4'
  )
})

test('explicit upstream updates retain their repository and managed tags are validated', () => {
  assert.equal(
    selectKolibriRuntimeImage('learningequality/kolibri:0.19.4', false, '0.19.5'),
    'learningequality/kolibri:0.19.5'
  )
  assert.equal(selectKolibriRuntimeImage(NOMAD_KOLIBRI_IMAGE, true), NOMAD_KOLIBRI_IMAGE)
  assert.throws(() => selectKolibriRuntimeImage(NOMAD_KOLIBRI_IMAGE, true, '0.19.5'))
  for (const tag of ['1.35.106', '1.35.107', 'latest', '1.35.300-rc.1', '2.0.0'])
    assert.equal(isNomadKolibriRelease(tag), false)
  assert.equal(isNomadKolibriRelease('1.35.300'), true)
})

test('a stale stock offer installs the patched runtime instead of the buggy build', () => {
  for (const image of ['learningequality/kolibri:0.19.4', 'learningequality/kolibri:0.19.5']) {
    for (const tag of ['0.19.4', '0.19.5'])
      assert.equal(selectKolibriRuntimeImage(image, true, tag), NOMAD_KOLIBRI_IMAGE)
    // User-modified or custom installs keep the exact upstream tag they asked for.
    assert.equal(
      selectKolibriRuntimeImage(image, false, '0.19.5'),
      'learningequality/kolibri:0.19.5'
    )
  }
  // Newer upstream tags are never rewritten.
  assert.equal(
    selectKolibriRuntimeImage('learningequality/kolibri:0.19.5', true, '0.19.6'),
    'learningequality/kolibri:0.19.6'
  )
})
