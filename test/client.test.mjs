import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

test('client is one classic DSH module with a native settings section', () => {
  const packageInfo = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const source = readFileSync(new URL('../' + packageInfo.exports['./client'], import.meta.url), 'utf8')
  const entries = []
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: (entry) => entries.push(entry) } },
  })
  assert.equal(entries.length, 1)
  assert.equal(entries[0].id, packageInfo.name)
  assert.equal(packageInfo.dsh.client.platform, 'web')
  const plugin = entries[0].factory((id) => {
    assert.ok(['react', '@deepseek-ai/dsh-client-ui-primitives'].includes(id))
    return {}
  })
  assert.deepEqual([...plugin.inject], ['slots', 'locale'])
  const registrations = new Map()
  plugin.apply({
    slots: {
      inject: (_, mount) => mount(),
      register: (options, render) => {
        assert.equal(typeof render, 'function')
        registrations.set(options.name, options)
      },
    },
  })
  const section = registrations.get('settings.section')
  assert.equal(section.label, 'LM Studio')
  assert.equal(registrations.get('settings.section.icon').id, section.id)
})

// Mount the classic script against a minimal host so transport and edit behavior
// can be checked offline, including changes of language during a pending edit.
async function settings(snapshot) {
  let plugin, render, cursor, mount
  let language = 'en'
  const states = []
  const calls = []
  const react = {
    createElement(type, props, ...children) {
      return typeof type === 'function' ? type(props) : { type, props, children }
    },
    useState(initial) {
      const index = cursor++
      if (index === states.length) states.push(initial)
      return [
        states[index],
        (value) => {
          states[index] = value
        },
      ]
    },
    useRef(value) {
      return react.useState({ current: value })[0]
    },
    useEffect(effect) {
      mount ??= effect
    },
    useSyncExternalStore(_, read) {
      return read()
    },
  }
  const window = {
    __ModuleLoader__: {
      load(entry) {
        plugin = entry.factory((id) =>
          id === 'react' ? react : { Button: 'button', Switch: 'switch' },
        )
      },
    },
    __DSH_TRANSPORT__: {
      async fetch(url, { body }) {
        const action = new URL(url).pathname.split('/').at(-1)
        calls.push({ action, ...JSON.parse(body) })
        if (action === 'connect' && calls.at(-1).apiKey === 'rejected')
          return Response.json({ offlineCode: 'auth', message: 'rejected' }, { status: 401 })
        return Response.json({ ...snapshot, online: action !== 'status' })
      },
    },
  }
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window,
    document: { baseURI: 'http://localhost/' },
    URL,
    AbortController,
  })
  plugin.apply({
    locale: { getSnapshot: () => ({ active: language }) },
    slots: {
      inject: (_, mount) => mount(),
      register: ({ name }, component) => {
        if (name === 'settings.section') render = component
      },
    },
  })
  function nodes() {
    cursor = 0
    function flatten(node) {
      return node?.children ? [node, ...node.children.flatMap(flatten)] : [node]
    }
    return flatten(render())
  }
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  nodes()
  mount()
  await settle()
  return {
    calls,
    nodes,
    settle,
    setLanguage(value) {
      language = value
    },
    button: (name) => nodes().find((n) => n?.type === 'button' && n.children.includes(name))?.props,
    input: (type) => nodes().find((n) => n?.type === 'input' && n.props.type === type)?.props,
    toggle: (name) => nodes().find((n) => n?.type === 'switch' && n.props.label === name)?.props,
  }
}

const base = {
  revision: 'initial',
  baseURL: 'http://127.0.0.1:1234/v1',
  models: [],
  hasCredential: true,
  useCredential: true,
  cliAvailable: false,
  schedulerEnabled: false,
}

test('connection changes stay local and never echo a rejected key in messages', async () => {
  const page = await settings(base)
  assert.equal(page.toggle('On-demand scheduling').disabled, true)
  assert.equal(page.input('search'), undefined)
  assert.equal(page.input('password').value, '')
  const address = (value) => page.input('url').onChange({ currentTarget: { value } })
  for (const url of [
    'http://localhost.example',
    'http://user@localhost',
    'http://127.0.0.1:2333',
    'https://localhost',
  ]) {
    address(url)
    assert.equal(page.button('Save and connect').disabled, true)
  }
  page.setLanguage('zh')
  assert.equal(page.input('url').value, 'https://localhost')
  address('http://[::1]:2333')
  page.input('password').onChange({ currentTarget: { value: 'rejected' } })
  assert.equal(page.button('保存并连接').disabled, false)
  page.button('保存并连接').onClick()
  await page.settle()
  assert.equal(page.nodes().includes('rejected'), false)
  assert.ok(page.nodes().some((n) => n?.props?.role === 'alert' && n.children[0].includes('认证')))
  page.input('password').onChange({ currentTarget: { value: '' } })
  page.input('checkbox').onChange({ currentTarget: { checked: false } })
  page.button('保存并连接').onClick()
  await page.settle()
  assert.deepEqual(page.calls.at(-1), {
    action: 'connect',
    revision: 'initial',
    baseURL: 'http://[::1]:2333/v1',
    useCredential: false,
  })
  assert.ok(page.button('连接设置'))
})

test('reset, search and scheduling are staged until save', async () => {
  const defaults = {
    name: 'Original',
    enabled: true,
    contextWindow: 8192,
    maxTokens: 4096,
    defaultEffort: '',
    eviction: 'auto',
  }
  const models = ['one', 'two'].map((id) => ({
    ...defaults,
    id,
    name: id,
    defaults,
    limit: null,
    efforts: [],
  }))
  const page = await settings({ ...base, models, cliAvailable: true })
  page.input('search').onChange({ currentTarget: { value: 'ONE' } })
  assert.ok(page.toggle('Show in model picker: one'))
  assert.equal(page.toggle('Show in model picker: two'), undefined)
  page
    .nodes()
    .find((n) => n?.props?.['aria-expanded'] === false)
    .props.onClick()
  page.button('Reset to defaults').onClick()
  assert.equal(page.input('text').value, 'Original')
  page.button('Cancel').onClick()
  assert.equal(page.input('text').value, 'one')
  page.toggle('On-demand scheduling').onChange(true)
  page.button('Reset to defaults').onClick()
  page.input('text').onChange({ currentTarget: { value: 'New' } })
  assert.equal(page.calls.length, 1)
  page.button('Save').onClick()
  await page.settle()
  const saved = page.calls.at(-1)
  assert.deepEqual(saved.resetIds, ['one'])
  assert.equal(saved.schedulerEnabled, true)
  assert.equal(saved.models[0].name, 'New')
  assert.equal(saved.models[1].name, 'two')
  assert.equal('apiKey' in saved, false)
})
