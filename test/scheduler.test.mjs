import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { Scheduler } from '../lib/scheduler/scheduler.js'
import {
  LMStudioRuntime,
  instances,
  resourceFailure,
  trustedEstimate,
} from '../lib/scheduler/runtime.js'

const target = (key) => ({ key, contextWindow: 16384 })
const make = (key, id = key) => ({
  key,
  id,
  local: true,
  status: 'idle',
  queued: 0,
  contextWindow: 16384,
  ttlMs: 300000,
})
class Fake {
  rows = []
  events = []
  loads = 0
  peak = 0
  limit = 1
  count = 0
  async inspect() {
    this.count++
    await this.beforeInspect?.(this)
    return structuredClone(this.rows)
  }
  async load({ key }, id) {
    this.events.push('load ' + key)
    this.peak = Math.max(this.peak, ++this.loads)
    try {
      await this.beforeLoad?.(key)
      if (this.rows.length >= this.limit) return 'insufficient'
      this.rows.push(make(key, id))
      return 'loaded'
    } finally {
      this.loads--
    }
  }
  async unload(id, beforeSend) {
    beforeSend()
    const row = this.rows.find((r) => r.id === id)
    assert.ok(row?.status === 'idle' && row.queued === 0)
    this.events.push('unload ' + row.key)
    this.rows = this.rows.filter((r) => r.id !== id)
  }
}
const claim = async (s, key) => {
  const l = await s.acquire(target(key))
  l.release()
  return l.id
}
const barrier = () => {
  let done
  const p = new Promise((resolve) => (done = resolve))
  return { p, done }
}
test('same cold request shares loading, cancels one waiter and serializes other model loads', async () => {
  const rt = new Fake()
  rt.limit = 3
  const s = new Scheduler(rt, {})
  const gate = barrier(),
    started = barrier()
  rt.beforeLoad = async () => {
    started.done()
    await gate.p
  }
  const ctrl = new AbortController()
  const a = s.acquire(target('a'), ctrl.signal)
  await started.p
  const b = s.acquire(target('a'))
  const c = s.acquire(target('b'))
  ctrl.abort()
  await assert.rejects(a, { name: 'AbortError' })
  assert.deepEqual(rt.events, ['load a'])
  gate.done()
  const leases = await Promise.all([b, c])
  for (const lease of leases) lease.release()
  assert.equal(rt.peak, 1)
  assert.deepEqual(rt.events, ['load a', 'load b'])
  assert.equal(await claim(s, 'a'), leases[0].id)
})

test('two outstanding streams hold distinct references until both close', async () => {
  const rt = new Fake()
  const s = new Scheduler(rt, { waitSeconds: 0 })
  const [a, b] = await Promise.all([s.acquire(target('a')), s.acquire(target('a'))])
  a.release()
  a.release()
  await assert.rejects(s.acquire(target('b')), /超时/)
  assert.deepEqual(rt.events, ['load a', 'load b'])
  b.release()
  await claim(s, 'b')
  assert.deepEqual(rt.events.slice(-3), ['load b', 'unload a', 'load b'])
})
test('a cancelled admission cannot evict a victim after a failing CLI load returns', async () => {
  const rt = new Fake()
  const s = new Scheduler(rt, {})
  await claim(s, 'a')
  const gate = barrier(),
    started = barrier()
  rt.beforeLoad = async () => {
    started.done()
    await gate.p
  }
  const ctrl = new AbortController()
  const b = s.acquire(target('b'), ctrl.signal)
  await started.p
  ctrl.abort()
  gate.done()
  await assert.rejects(b, { name: 'AbortError' })
  await claim(s, 'a')
  assert.deepEqual(rt.events, ['load a', 'load b'])
})
test('do not evict protected, manual, external, ambiguous or unverified instances', async () => {
  for (const patch of [
    { status: 'processingPrompt' },
    { status: 'generating' },
    { queued: 1 },
    { queued: undefined },
    { local: false },
    { ttlMs: 10000 },
    { ttlMs: null },
    { status: 'unknown' },
  ]) {
    const rt = new Fake(),
      s = new Scheduler(rt, { waitSeconds: 0 })
    await claim(s, 'a')
    Object.assign(rt.rows[0], patch)
    await assert.rejects(s.acquire(target('b')))
    assert.deepEqual(rt.events, ['load a', 'load b'])
  }
  for (const rule of ['auto', 'protect', 'manual']) {
    const rt = new Fake(),
      s = new Scheduler(rt, { waitSeconds: 0 }, () => rule)
    rt.rows = [{ ...make('a'), ttlMs: null }]
    if (rule === 'manual') await claim(s, 'b')
    else await assert.rejects(s.acquire(target('b')))
    assert.equal(rt.events.includes('unload a'), rule === 'manual')
  }
})
test('a freshly pinned model or queued request invalidates an earlier eviction choice', async () => {
  for (const mode of ['protect', 'queued', 'busy', 'replacement']) {
    let policy = 'auto'
    const rt = new Fake(),
      s = new Scheduler(rt, { waitSeconds: 0 }, () => policy)
    await claim(s, 'a')
    const finalCheck = rt.count + 3
    rt.beforeInspect = async () => {
      if (rt.count !== finalCheck) return
      if (mode === 'protect') policy = 'protect'
      if (mode === 'queued') rt.rows[0].queued = 1
      if (mode === 'busy') rt.rows[0].status = 'generating'
      if (mode === 'replacement') rt.rows = [make('external')]
    }
    await assert.rejects(s.acquire(target('b')))
    assert.deepEqual(
      rt.events,
      mode === 'replacement' ? ['load a', 'load b', 'load b'] : ['load a', 'load b'],
    )
  }
})
test('busy wait releases the admission gate; reuse proceeds and cancellation stops waiting', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, { waitSeconds: 3 })
  const a = await s.acquire(target('a'))
  const ctrl = new AbortController()
  const b = s.acquire(target('b'), ctrl.signal)
  await delay(15)
  assert.equal(await claim(s, 'a'), a.id)
  ctrl.abort()
  await assert.rejects(b, { name: 'AbortError' })
  assert.deepEqual(rt.events, ['load a', 'load b'])
  a.release()
})
test('waiter makes progress after the stream finishes without repeated failed loading', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, { waitSeconds: 3 })
  const lease = await s.acquire(target('a'))
  const b = s.acquire(target('b'))
  await delay(25)
  lease.release()
  ;(await b).release()
  assert.deepEqual(rt.events, ['load a', 'load b', 'unload a', 'load b'])
})
test('only a confirmed CLI memory refusal may cause eviction', async () => {
  assert.ok(
    resourceFailure(
      'Error: Model loading was stopped due to insufficient system resources. Continuing...',
    ),
  )
  for (const message of [
    'HTTP 400',
    'Out of memory',
    'UNKNOWN_MODEL',
    'Invalid template',
    'invalid credentials',
    'Failed to generate tokens',
  ]) {
    assert.ok(!resourceFailure(message))
  }
  const rt = new Fake(),
    s = new Scheduler(rt, {})
  await claim(s, 'a')
  rt.beforeLoad = async () => {
    throw Error('Bad template')
  }
  await assert.rejects(s.acquire(target('b')), /Bad template/)
  assert.deepEqual(rt.events, ['load a', 'load b'])
})
test('unknown CLI state fails closed; never run a load option as a model name', async () => {
  assert.throws(() => instances({}))
  const [row] = instances([{ type: 'llm', modelKey: 'x', identifier: 'y', status: 'idle' }])
  assert.equal(row.local, false)
  assert.equal(row.queued, undefined)
  const runtime = new LMStudioRuntime(
    'http://localhost:1234/v1',
    async () => '',
    () => assert.fail(),
  )
  await assert.rejects(runtime.load(target('--yes'), 'x'), /加载参数/)
})
test('failed unload aborts rather than moving down the candidate list', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, {})
  rt.limit = 2
  await claim(s, 'a')
  await claim(s, 'b')
  let tries = 0
  rt.unload = async () => {
    tries++
    throw Error('not confirmed')
  }
  await assert.rejects(s.acquire(target('c')), /not confirmed/)
  assert.equal(tries, 1)
  assert.equal(rt.rows.length, 2)
})
test('TTL frees even a protected model before eviction: retry before sacrificing the LRU', async () => {
  for (const phase of [2, 3]) {
    const rt = new Fake(),
      s = new Scheduler(rt, { waitSeconds: 0 })
    rt.limit = 2
    await claim(s, 'a')
    rt.rows.push({ ...make('external'), ttlMs: null })
    const at = rt.count + phase
    rt.beforeInspect = async () => {
      if (rt.count === at) rt.rows.pop()
    }
    await claim(s, 'b')
    assert.deepEqual(rt.events, ['load a', 'load b', 'load b'])
  }
})
test('active old lease does not keep a cancelled replacement flight alive', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, {})
  const old = await s.acquire(target('a'))
  rt.rows = []
  await claim(s, 'b')
  const gate = barrier(),
    started = barrier()
  rt.beforeLoad = async () => {
    started.done()
    await gate.p
  }
  const cancel = new AbortController()
  const replacement = s.acquire(target('a'), cancel.signal)
  await started.p
  cancel.abort()
  await assert.rejects(replacement, { name: 'AbortError' })
  old.release()
  gate.done()
  await claim(s, 'b')
  assert.deepEqual(rt.events, ['load a', 'load b', 'load a'])
})
test('last-moment credential wait cannot evict a model with new local demand', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, {})
  const a = await claim(s, 'a')
  const entered = barrier(),
    resume = barrier()
  rt.unload = async (id, beforeSend) => {
    entered.done()
    await resume.p
    beforeSend()
    assert.fail('unloaded')
  }
  const b = s.acquire(target('b'))
  await entered.p
  const next = claim(s, 'a')
  resume.done()
  await assert.rejects(b, /占用/)
  assert.equal(await next, a)
})
test('a shared load cannot promise a larger window than the returned instance', async () => {
  const rt = new Fake(),
    s = new Scheduler(rt, {})
  const [small, large] = await Promise.allSettled([
    s.acquire(target('a')),
    s.acquire({ key: 'a', contextWindow: 32768 }),
  ])
  assert.equal(small.status, 'fulfilled')
  small.value.release()
  assert.equal(large.status, 'rejected')
  assert.match(large.reason.message, /窗口/)
  assert.deepEqual(rt.events, ['load a'])
})
test('use estimates only with explicit high confidence, after actual pressure', async () => {
  const estimate = 'Estimated Total Memory:   2.50 GiB\nConfidence: '
  assert.equal(trustedEstimate(estimate + 'LOW'), undefined)
  assert.equal(trustedEstimate(estimate + 'HIGH'), 2.5 * 1024 ** 3)
  assert.equal(trustedEstimate('Confidence: HIGH'), undefined)
  const rt = new Fake(),
    s = new Scheduler(rt, { budgetMiB: 30, graceSeconds: 0 })
  const estimates = []
  rt.estimate = async ({ key }) => {
    estimates.push(key)
    return { a: 8, b: 17, c: 16 }[key] * 1048576
  }
  rt.limit = 2
  await claim(s, 'a')
  await claim(s, 'b')
  assert.deepEqual(estimates, [])
  await claim(s, 'c')
  assert.deepEqual(estimates.sort(), ['a', 'b', 'c'])
  assert.deepEqual(rt.events.slice(-3), ['load c', 'unload b', 'load c'])
})
test('a foreign service port never authorizes local CLI actions', async () => {
  const { LMStudioRuntime } = await import('../lib/scheduler/runtime.js')
  const orig = globalThis.fetch
  try {
    globalThis.fetch = async () => Response.json({ models: [{ key: 'a', type: 'llm' }] })
    const rt = new LMStudioRuntime(
      'http://localhost:2222/v1',
      async () => 'fixture',
      async (args) => {
        assert.deepEqual(args, ['server', 'status', '--json'])
        return { success: true, stdout: '{"running":true,"port":1234}', stderr: '' }
      },
    )
    await assert.rejects(rt.inspect('a'), /不一致/)
  } finally {
    globalThis.fetch = orig
  }
})
