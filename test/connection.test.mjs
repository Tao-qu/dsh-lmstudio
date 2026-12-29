import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connectionDraft, readCatalog } from '../lib/connection.js'
import { catalog } from '../lib/catalog.js'
import { editedOverrides } from '../lib/settings.js'

const current = { url: 'http://127.0.0.1:1234/v1', ref: 'EXISTING_REF', useCredential: true }
const state = { revision: 'a', hasCredential: true }
const draft = { revision: 'a', baseURL: current.url, useCredential: true }

test('only accept a local origin, with one credential slot per address', () => {
  assert.equal(connectionDraft({ ...draft, apiKeyEnv: 'FORGED' }, state, current).ref, current.ref)
  for (const baseURL of [
    'https://example.org',
    'http://localhost@outside.invalid',
    'file:///tmp/x',
    'http://localhost/v1?token=a',
  ]) {
    assert.throws(() => connectionDraft({ ...draft, baseURL }, state, current))
  }
  const moved = { ...draft, baseURL: 'http://127.0.0.1:3333' }
  assert.throws(
    () => connectionDraft(moved, state, current),
    (e) => e.offlineCode === 'auth',
  )
  const configured = connectionDraft({ ...moved, apiKey: 'fixture' }, state, current)
  assert.notEqual(configured.ref, current.ref)
  assert.equal(configured.ref, connectionDraft({ ...moved, useCredential: false }, state, current).ref)
  assert.throws(
    () => connectionDraft({ ...draft, revision: 'b' }, state, current),
    (e) => e.status === 409,
  )
  assert.throws(() => connectionDraft({ ...draft, apiKey: 'a\nb' }, state, current))
})
test('anonymous discovery omits authorization and never follows redirects', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'http://127.0.0.1:1234/api/v1/models')
    assert.deepEqual(init.headers, {})
    assert.equal(init.redirect, 'error')
    return Response.json({ models: [{ key: 'test', type: 'llm' }] })
  })
  const { defaults } = await readCatalog(current.url, '')
  assert.equal(defaults[0].id, 'test')
  assert.equal(fetch.mock.callCount(), 1)
})
test('bad credentials or an invalid response do not expose service error bodies', async (t) => {
  const stub = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('redacted-content', { status: 401 }),
  )
  await assert.rejects(
    readCatalog(current.url, 'fixture'),
    (e) => e.offlineCode === 'auth' && !e.message.includes('redacted-content'),
  )
  stub.mock.mockImplementation(async () => Response.json({ error: 'redacted-content' }))
  await assert.rejects(
    readCatalog(current.url, 'fixture'),
    (e) => e.offlineCode === 'catalog' && !e.message.includes('redacted-content'),
  )
})
test('reset only one model, permit subsequent edits and reject forged capabilities', () => {
  const data = { models: [{ type: 'llm', key: 'a', display_name: 'A' }] }
  const original = { a: { name: 'Custom', enabled: false, eviction: 'protect' }, b: { enabled: false } }
  const defaults = catalog(data, {})[0]
  const selection = { revision: 'v', models: [{ ...catalog(data, original)[0], defaults }] }
  const reset = {
    revision: 'v',
    models: [{ ...defaults, vision: true, toolUse: true }],
    resetIds: ['a'],
  }
  assert.deepEqual(editedOverrides(reset, selection, original), { b: { enabled: false } })
  reset.models[0].name = 'New'
  assert.deepEqual(editedOverrides(reset, selection, original), {
    a: { name: 'New' },
    b: { enabled: false },
  })
  assert.throws(() => editedOverrides({ ...reset, resetIds: ['b'] }, selection, original))
  reset.models[0].eviction = 'invalid'
  assert.throws(() => editedOverrides(reset, selection, original))
})
