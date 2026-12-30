import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, localURL } from '../lib/catalog.js'

test('accept only local LM Studio URLs, never forward a key to another origin', () => {
  assert.equal(localURL('http://127.0.0.1:1234'), 'http://127.0.0.1:1234/v1')
  assert.equal(localURL('http://localhost:2345/v1/'), 'http://localhost:2345/v1')
  for (const address of [
    'http://example.org/v1',
    'http://localhost@evil.test',
    'http://127.0.0.1:1234/admin',
    'http://localhost/v1?key=value',
    'https://localhost',
  ]) {
    assert.throws(() => localURL(address))
  }
})
test('discover chat models only and deduplicate by stable key', () => {
  const row = {
    type: 'llm',
    key: 'model-a',
    display_name: 'Model A',
    capabilities: { vision: true, trained_for_tool_use: true },
  }
  const models = catalog(
    {
      models: [
        null,
        { type: 'embedding', key: 'embed' },
        row,
        row,
        { type: 'decision', key: 'decide' },
        { type: 'llm', key: '__proto__' },
      ],
    },
    {},
  )
  assert.equal(models.length, 1)
  assert.equal(models[0].id, 'model-a')
  assert.ok(models[0].vision && models[0].toolUse)
  assert.throws(() => catalog({ items: [] }, {}))
})
test('advertised capacity never overrides a smaller configured or loaded budget', () => {
  const row = { type: 'llm', key: 'a', max_context_length: 262144 }
  const parse = (overrides = {}) => catalog({ models: [row] }, overrides)[0]
  assert.equal(parse().contextWindow, 8192)
  const custom = { a: { contextWindow: 65536, name: 'Local', maxTokens: 4096 } }
  assert.equal(parse(custom).contextWindow, 65536)
  row.loaded_instances = [{ config: { context_length: 16384 } }]
  assert.equal(parse(custom).contextWindow, 16384)
  assert.equal(parse(custom).name, 'Local')
})

import { thinkingMap } from '../lib/catalog.js'
test('each model advertises only its supported effort levels', () => {
  const models = [['off', 'low', 'medium', 'xhigh'], ['off', 'low', 'high', 'xhigh'], []].map(
    (options, i) => ({
      type: 'llm',
      key: 'm' + i,
      capabilities: { reasoning: { allowed_options: options, default: 'high' } },
    }),
  )
  const [old, newer, plain] = catalog({ models }, { m1: { defaultEffort: 'off' } })
  assert.deepEqual(old.efforts, ['off', 'low', 'medium', 'xhigh'])
  assert.equal(old.defaultEffort, 'off')
  assert.equal(newer.defaultEffort, 'off')
  const map = thinkingMap(newer.efforts)
  assert.equal(map.off, 'none')
  assert.equal(map.medium, null)
  assert.equal(map.high, 'high')
  assert.deepEqual(plain.efforts, [])
  assert.equal(plain.defaultEffort, '')
})
test('do not leak one model’s overrides or a stale effort to another', () => {
  const row = {
    type: 'llm',
    key: 'model',
    max_context_length: 4096,
    capabilities: { reasoning: { allowed_options: ['low', 'high'] } },
  }
  const [a, b] = catalog(
    { models: [row, { ...row, key: 'other' }] },
    { model: { enabled: false, contextWindow: 2048, maxTokens: 1536, defaultEffort: 'medium' } },
  )
  assert.equal(a.maxTokens, 1536)
  assert.equal(a.enabled, false)
  assert.equal(a.defaultEffort, 'low')
  assert.equal(b.enabled, true)
  assert.equal(b.contextWindow, 4096)
  assert.equal(b.maxTokens, 2048)
})

import { modelPolicies } from '../lib/catalog.js'
test('leave manual model and unrelated provider compaction policies intact', () => {
  const config = {
    headroomTokens: 65536,
    modelPolicies: [
      { provider: 'cloud', model: 'a' },
      { provider: 'mac-local', model: 'a', headroomTokens: 1024 },
    ],
  }
  const result = modelPolicies(config, ['a', 'b', 'b'])
  assert.equal(result.headroomTokens, 65536)
  assert.equal(config.modelPolicies.length, 2)
  assert.deepEqual(result.modelPolicies.slice(0, 2), config.modelPolicies)
  assert.deepEqual(result.modelPolicies[2], {
    provider: 'mac-local',
    model: 'b',
    headroomTokens: 3072,
    maxTokens: 2048,
  })
})

test('DSH 0.4 leaves enough summary room when switching local models', () => {
  const [policy] = modelPolicies({}, ['local/test']).modelPolicies
  for (const window of [8192, 16384, 32768, 65536]) {
    const threshold = Math.floor(Math.min(window * 0.9, window - policy.headroomTokens))
    const room = window - threshold
    // DSH 0.4 reserves up to a quarter of available space for estimation error.
    const summaryCap = Math.floor(room - Math.min(32768, room / 4))
    assert.ok(summaryCap >= policy.maxTokens, 'insufficient summary space at ' + window)
  }
})
