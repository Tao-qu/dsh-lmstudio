import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog } from '../lib/catalog.js'
import { editedOverrides, revision, register } from '../lib/settings.js'

const stored = {
  model: { contextWindow: 65536, maxTokens: 4096, defaultEffort: 'low' },
  disconnected: { enabled: false },
}
const data = {
  models: [
    {
      type: 'llm',
      key: 'model',
      max_context_length: 262144,
      loaded_instances: [{ config: { context_length: 32768 } }],
      capabilities: { reasoning: { allowed_options: ['off', 'low'] } },
    },
    { type: 'llm', key: 'other', display_name: 'Other' },
  ],
}
const rows = catalog(data, stored)
const state = { models: rows, revision: revision(rows, stored, 7) }

test('edits are whitelisted, preserve absent models and never persist a runtime clamp', () => {
  const input = structuredClone(state)
  Object.assign(input.models[0], {
    name: 'New label',
    enabled: false,
    vision: true,
    apiKey: 'ignore',
    defaultEffort: 'off',
  })
  Object.assign(input.models[1], { contextWindow: 12288, maxTokens: 1024 })
  assert.deepEqual(editedOverrides(input, state, stored), {
    model: {
      name: 'New label',
      enabled: false,
      contextWindow: 65536,
      maxTokens: 4096,
      defaultEffort: 'off',
    },
    disconnected: { enabled: false },
    other: { contextWindow: 12288, maxTokens: 1024 },
  })
  assert.equal(stored.model.defaultEffort, 'low')
})
test('reject stale or incomplete edits without changing the source', () => {
  for (const input of [
    {},
    { ...state, revision: revision(rows, stored, 8) },
    { ...state, models: [rows[0]] },
    { ...state, models: [rows[0], rows[0]] },
  ]) {
    assert.throws(() => editedOverrides(input, state, stored))
  }
  assert.notEqual(state.revision, revision(rows, {}, 7))
})
test('model settings must be in range and consistent with discovered capabilities', () => {
  for (const edit of [
    { enabled: 'true' },
    { name: ' ' },
    { name: 'line\nbreak' },
    { id: '__proto__' },
    { contextWindow: 262145 },
    { contextWindow: 0 },
    { maxTokens: 32768 },
    { maxTokens: 0.1 },
    { defaultEffort: 'medium' },
  ]) {
    const input = structuredClone(state)
    Object.assign(input.models[0], edit)
    assert.throws(() => editedOverrides(input, state, stored))
  }
})
test('only POST JSON is accepted and untrusted exception messages do not escape', async () => {
  const routes = new Map()
  register(
    { effect: (create) => create(), connection: { fetch: { register: (r) => routes.set(r.path, r) } } },
    async () => {
      throw Error('sensitive data')
    },
  )
  assert.equal(routes.size, 5)
  const route = routes.get('/api/lmstudio/save')
  assert.deepEqual(route.methods, ['POST'])
  for (const [type, body, status] of [
    ['text/plain', '{}', 415],
    ['application/json', 'broken', 400],
    ['application/json', '{}', 500],
  ]) {
    const res = await route.fetch(
      new Request('http://localhost/api/lmstudio/save', {
        method: 'POST',
        headers: { 'content-type': type },
        body,
      }),
    )
    assert.equal(res.status, status)
    assert.doesNotMatch(await res.text(), /sensitive data/)
  }
})
