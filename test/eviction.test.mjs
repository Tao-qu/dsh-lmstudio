import test from 'node:test'
import assert from 'node:assert/strict'
import { plan } from '../lib/scheduler/eviction.js'

const row = (id, bytes, lastUsed = 0, reloadMs) => ({ id, bytes, lastUsed, reloadMs })
const ids = (rows, bytes) => plan(rows, bytes, 100_000, 15_000).map((r) => r.id)

test('minimum count and best fit choose one medium instance or a pair', () => {
  const fleet = Object.freeze([row('a', 8, 1), row('b', 17, 2), row('c', 30, 3)])
  assert.deepEqual(ids(fleet, 14), ['b'])
  assert.deepEqual(ids(fleet, 23), ['c'])
  assert.deepEqual(ids(fleet, 35), ['a', 'c'])
  assert.deepEqual(ids(fleet, 55), ['a', 'b', 'c'])
  assert.deepEqual(ids(fleet, 56), [])
  assert.deepEqual(ids([], 1), [])
})

test('grace is a preference after count and before excess; exact expiry is eligible', () => {
  const fleet = [row('hot', 10, 99_000), row('cold', 14, 85_000), row('old', 4)]
  assert.deepEqual(ids(fleet, 10), ['cold'])
  assert.deepEqual(ids(fleet, 16), ['old', 'cold'])
  assert.deepEqual(ids(fleet, 23), ['cold', 'hot'])
  assert.deepEqual(ids([row('a', 4), row('b', 6), row('hot', 10, 99_000)], 10), ['hot'])
})

test('equal sizes prefer cheaper reload, then LRU, then a stable ID', () => {
  const fleet = [row('b', 6, 300, 5), row('a', 6, 300, 5), row('c', 6, 3, 35)]
  assert.deepEqual(ids(fleet, 5), ['a'])
  assert.deepEqual(ids(fleet, 10), ['a', 'b'])
  assert.deepEqual(ids(fleet.reverse(), 5), ['a'])
  assert.deepEqual(ids([row('old', 10, 1, 4), row('new', 10, 5)], 8), ['old'])
})

test('unreliable estimates release one LRU instance; never double-count a duplicate', () => {
  for (const unknown of [0, -5, undefined, NaN, Infinity, 2 ** 54]) {
    assert.deepEqual(ids([row('new', 9, 4), row('old', 1)], unknown), ['old'])
    assert.deepEqual(ids([row('new', unknown, 4), row('old', 1)], 7), ['old'])
  }
  assert.deepEqual(ids([row('x', 6), row('x', 6)], 10), [])
})

test('small fleets match exhaustive optimization across every integer deficit', () => {
  const fleet = [5, 8, 11, 16, 3, 7, 6, 10].map((size, i) => row(String(i), size, i * 15_000, 11 - i))
  function score(subset) {
    return [
      subset.length,
      subset.filter((r) => r.lastUsed > 85_000).length,
      subset.reduce((n, r) => n + r.bytes, 0),
      subset.reduce((n, r) => n + r.reloadMs, 0),
    ]
  }
  const scores = Array.from({ length: 1 << fleet.length }, (_, mask) =>
    score(fleet.filter((_, i) => mask & (1 << i))),
  )
  scores.sort(([a, b, c, d], [w, x, y, z]) => a - w || b - x || c - y || d - z)
  for (let bytes = 1; bytes <= 66; bytes++) {
    const result = plan(fleet, bytes, 100_000, 15_000)
    assert.deepEqual(
      score(result),
      scores.find((s) => s[2] >= bytes),
    )
  }
})

test('large fleets avoid exponential enumeration, preserving count and grace preference', () => {
  const fleet = Array.from({ length: 100 }, (_, i) => row(String(i), i < 50 ? 10 : 12, i * 1900))
  const selected = plan(fleet, 601, 100_000, 15_000)
  assert.equal(selected.length, 51)
  assert.equal(selected.filter((r) => r.lastUsed > 85_000).length, 46)
  assert.deepEqual(ids(fleet, 12), ['50'])
})
