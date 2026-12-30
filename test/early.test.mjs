import test from 'node:test'
import assert from 'node:assert/strict'
import { router } from '../lib/early.js'
import { makeSelector } from '../lib/select.js'
import { indexTools } from '../lib/rank.js'

const agent = (provider = 'mac-local') => ({
  model: { current: () => ({ provider, model: 'local/qwen' }) },
})
const message = (text) => ({
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text }],
})
const catalog = [
  'bash',
  'read',
  'edit',
  'skill',
  'custom',
  'comfy_run',
  'comfy_status',
  'comfy_result',
  'novel_read',
  'novel_books',
  'paper',
  'literature_sources',
  'literature_search',
  'mcp__notion__load_tools',
  ...Array.from({ length: 40 }, (_, i) => 'novel_' + i),
].map((name) => Object.freeze({ name, description: name }))
const has = (entries, k) => entries.some((t) => t.name === k)
function create() {
  const r = router(),
    a = agent()
  let turn = 0
  const send = (text) => r.claim({ agent: a, message: message(text), turn: ++turn })
  return { r, a, send, read: () => r.select(catalog, a) }
}

test('preserve original definitions, stable order and unknown extensions', () => {
  const { r, a, send, read } = create()
  assert.equal(read(), catalog)
  send('你好')
  assert.deepEqual(read(), catalog.slice(0, 5))
  assert(read().every((t) => catalog.includes(t)))
  assert.equal(r.select(catalog.slice(0, 6), a).length, 6)
  const special = [...catalog, { name: 'run_code' }]
  assert.equal(r.select(special, a), special)
  send('使用完整工具')
  assert.equal(read(), catalog)
  send('hi')
  assert(!has(read(), 'comfy_run'))
})
test('the local view is isolated across agents, model changes and providers', () => {
  const { r, a, send, read } = create()
  send('读论文')
  assert(has(read(), 'paper'))
  assert.equal(r.select(catalog, agent()), catalog)
  a.model.current = () => ({ provider: 'deepseek-account', model: 'flash' })
  assert.equal(read(), catalog)
  assert.equal(r.search('paper', a), 'No matching tools.')
  send('hello')
  a.model.current = () => ({ provider: 'mac-local', model: 'local/qwen' })
  assert.equal(read(), catalog)
  const other = router(() => false)
  other.claim({ agent: a, turn: 1, message: message('你好') })
  assert.equal(other.select(catalog, a), catalog)
})
test('discovery only reveals a current root tool on the next snapshot; no execution', () => {
  const { r, a, send, read } = create()
  send('hi')
  const prev = read()
  assert(!has(prev, 'literature_sources'))
  assert.equal(r.search('literature_sources', a), 'literature_sources')
  assert(!has(prev, 'literature_sources'))
  assert(has(read(), 'literature_sources'))
  send('继续')
  assert(has(read(), 'literature_sources'))
  assert(
    !has(
      r.select(
        catalog.filter((t) => t.name !== 'literature_sources'),
        a,
      ),
      'literature_sources',
    ),
  )
  send('写一段 Python 代码')
  assert(!has(read(), 'literature_sources'))
})
test('MCP loading and follow-up routing respect the step catalog', () => {
  const { r, a, send, read } = create()
  send('查 Notion')
  assert(has(read(), 'mcp__notion__load_tools'))
  const loaded = [...catalog, { name: 'mcp__notion__search' }]
  assert(has(r.select(loaded, a), 'mcp__notion__search'))
  send('看看天气')
  assert(!has(read(), 'mcp__notion__load_tools'))
  send('从书库读小说')
  assert(has(read(), 'novel_read'))
  send('接着看')
  assert(has(read(), 'novel_read'))
  send('本周实验记录')
  assert(!has(read(), 'novel_read'))
})
test('explicit tools, new domains, plain writing and weak lexical matches', () => {
  const select = makeSelector(catalog)
  assert(select('搜索最新的具身预印本').has('literature_search'))
  assert(select('只用 comfy_status').has('comfy_status'))
  assert(!select('解释一下终端速度').has('terminal_open'))
  assert(!select('润色这篇论文的摘要').has('paper'))
  assert(!select('用飞书整理周报').has('mcp__notion__load_tools'))
  assert(!select('写两句轻小说').has('novel_books'))
  assert.equal(select('写一个 Python 平均值函数').size, 0)
  assert.equal(select('天气怎么样').size, 0)
})
test('CJK bigrams find individual tools and exact names win over descriptions', () => {
  const defs = [{ name: 'novel_abc', description: '检查人物逻辑是否存在矛盾' }, ...catalog]
  assert(indexTools(defs)('人物矛盾').get('novel_abc') > 0)
  assert(makeSelector(defs)('需要检查人物逻辑', true).has('novel_abc'))
  assert.deepEqual([...makeSelector(defs)('novel_read', true)], ['novel_read'])
})
