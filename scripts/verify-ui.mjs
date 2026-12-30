// The Python launcher owns the disposable profile and the only network fixture.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
const { chromium } = createRequire(import.meta.url)('playwright')
const fixture = JSON.parse(readFileSync(0, 'utf8'))
const url = new URL(fixture.url)
const restart = fixture.phase === 'restart'
const settingsTitle = restart ? 'Settings' : '设置'
assert.equal(url.protocol, 'http:')
assert.equal(url.hostname, '127.0.0.1')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({
    viewport: { width: 1240, height: 980 },
    deviceScaleFactor: process.argv[2] ? 2 : 1,
    locale: restart ? 'en-US' : 'zh-CN',
    colorScheme: 'light',
  })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.name))
  await page.route('**/*', (r) =>
    new URL(r.request().url()).origin === url.origin ? r.continue() : r.abort(),
  )
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' })
  const content = page.getByRole('region', { name: 'LM Studio' })
  const wait = (action) =>
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/lmstudio/' + action)
  async function click(name, action) {
    const [response] = await Promise.all([wait(action), button(name).click()])
    assert.equal(response.status(), 200, action)
    await page.locator('.dsh-lms[aria-busy=false]').waitFor()
    const data = await response.json()
    if (fixture.key) assert.ok(!JSON.stringify(data).includes(fixture.key))
    return data
  }
  async function shot(file) {
    if (process.argv[2])
      await page
        .getByRole('dialog', { name: settingsTitle })
        .screenshot({ path: join(process.argv[2], file + '.png'), animations: 'disabled' })
  }

  await page.goto(url.href)
  if (!restart) await button('继续').click()
  async function openSettings() {
    // DSH 0.4 closes open dialogs when the initial workspace finishes restoring.
    await button(restart ? /^Select model/ : /^请?选择模型/).first().waitFor()
    await button(restart ? 'Account menu' : '账号菜单').click()
    await page.getByText(settingsTitle, { exact: true }).first().click()
  }
  await openSettings()
  if (restart) {
    const restored = await click('LM Studio', 'status')
    assert.equal(restored.baseURL, fixture.origin + '/v1')
    assert.equal(restored.hasCredential, true)
    assert.equal(restored.useCredential, true)
    assert.equal(restored.schedulerEnabled, true)
    assert.equal((await click('Test connection', 'test')).online, true)
    await button('Refresh models').waitFor()
    const row = restored.models.find((m) => m.name === 'Qwen4-35B-A3B')
    assert.deepEqual(
      [row.enabled, row.contextWindow, row.maxTokens, row.defaultEffort, row.eviction],
      [true, 12288, 2048, 'high', 'protect'],
    )
    await button(/^Qwen4/).click()
    await content.getByRole('switch', { name: 'On-demand scheduling' }).waitFor()
    await shot('settings-en')
    console.log('PASS DSH Web restart, credentials, model preferences, scheduling and English UI')
  } else {
    await install()
  }
  assert.deepEqual(errors, [])

  async function install() {
    await page.route(
      '**/api/lmstudio/status',
      (r) => r.fulfill({ status: 503, json: { message: 'Test failure' } }),
      { times: 1 },
    )
    await button('LM Studio').click()
    await content.getByRole('alert').waitFor()
    const initial = await click('重试', 'status')
    assert.equal(initial.hasCredential, false)
    assert.equal(initial.online, false)
    assert.equal(initial.schedulerEnabled, false)
    const address = content.getByLabel('服务地址')
    const key = content.getByLabel('API 密钥')
    assert.equal(await key.getAttribute('type'), 'password')
    await page.setViewportSize({ width: 1240, height: 454 })
    await shot('setup')
    await page.setViewportSize({ width: 1240, height: 980 })
    await address.fill('https://example.invalid')
    assert.equal(await button('保存并连接').isDisabled(), true)
    await address.fill(fixture.origin)
    await key.fill(fixture.key)
    const connected = await click('保存并连接', 'connect')
    assert.equal(connected.hasCredential, true)
    assert.equal(connected.useCredential, true)
    assert.equal(connected.online, true)
    assert.equal(connected.cliAvailable, true)
    await button('连接设置').click()
    assert.equal(await key.inputValue(), '')
    const reuse = content.getByRole('checkbox', { name: '使用已保存的密钥' })
    assert.equal(await reuse.isChecked(), true)
    await address.fill('http://127.0.0.1:1/v1')
    assert.equal(await button('保存并连接').isDisabled(), true)
    await reuse.uncheck()
    assert.equal(await button('保存并连接').isEnabled(), true)
    await button('取消').click()
    // A rejected replacement must preserve the working DSH credential.
    await button('连接设置').click()
    await key.fill('invalid-fixture-value')
    const [denied] = await Promise.all([wait('connect'), button('保存并连接').click()])
    assert.equal(denied.status(), 401)
    await content.getByRole('alert').waitFor()
    await button('取消').click()
    assert.equal((await click('测试连接', 'test')).online, true)
    const catalog = await click('刷新模型', 'refresh')
    assert.equal(catalog.models.length, 2)
    const search = content.getByRole('searchbox', { name: '搜索模型' })
    await search.fill('Qwen4')
    assert.equal(await button(/^Qwen3/).count(), 0)
    await button(/^Qwen4/).click()
    await search.fill('')
    assert.equal(await content.getByRole('combobox', { name: '回收策略' }).count(), 0)
    const scheduler = content.getByRole('switch', { name: '按需调度' })
    await scheduler.click()
    assert.equal((await click('保存', 'save')).schedulerEnabled, true)
    await scheduler.click()
    assert.equal((await click('保存', 'save')).schedulerEnabled, false)
    await scheduler.click()
    assert.equal((await click('保存', 'save')).schedulerEnabled, true)
    await button(/^Qwen3\.8/).click()
    const effort = content.getByRole('combobox', { name: '默认思考等级' })
    const eviction = content.getByRole('combobox', { name: '回收策略' })
    const levels = () => effort.locator('option').evaluateAll((xs) => xs.map((x) => x.value))
    assert.equal(await eviction.inputValue(), 'auto')
    assert.deepEqual(await eviction.locator('option').evaluateAll((xs) => xs.map((x) => x.value)), [
      'auto',
      'protect',
      'manual',
    ])
    assert.deepEqual(await levels(), ['off', 'low', 'medium', 'xhigh'])
    await button(/^Qwen4/).click()
    assert.deepEqual(await levels(), ['off', 'low', 'high', 'xhigh'])
    await shot('settings')
    const name = content.getByRole('textbox', { name: '显示名称' })
    const limit = content.getByRole('spinbutton', { name: '单次最大输出' })
    const budget = content.getByRole('spinbutton', { name: '上下文长度' })
    assert.equal(await budget.inputValue(), '8192')
    await eviction.selectOption('manual')
    await content.getByText(/也允许本插件回收/).waitFor()
    await limit.fill('32768')
    assert.equal(await button('保存').isDisabled(), true)
    await button('取消').click()
    assert.equal(await limit.inputValue(), '4096')
    assert.equal(await eviction.inputValue(), 'auto')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width: 430, height: 730 })
    await eviction.scrollIntoViewIfNeeded()
    await shot('narrow')
    await name.fill('UI-Probe')
    await limit.fill('2048')
    await budget.fill('12288')
    await effort.selectOption('high')
    await eviction.selectOption('protect')
    await content.getByText(/本插件不会主动卸载/).waitFor()
    assert.equal(await button('刷新模型').isDisabled(), true)
    assert.ok(await content.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await page.route(
      '**/api/lmstudio/save',
      (r) =>
        r.continue({
          postData: JSON.stringify({ ...r.request().postDataJSON(), revision: 'stale' }),
        }),
      { times: 1 },
    )
    await button('保存').click()
    await content.getByRole('alert').waitFor()
    assert.equal(await name.inputValue(), 'UI-Probe')
    assert.equal(await eviction.inputValue(), 'protect')
    await page.setViewportSize({ width: 1240, height: 980 })
    const saved = await click('保存', 'save')
    const row = saved.models.find((m) => m.name === 'UI-Probe')
    assert.deepEqual(
      [row.contextWindow, row.maxTokens, row.defaultEffort, row.eviction],
      [12288, 2048, 'high', 'protect'],
    )
    await content.getByRole('switch', { name: /UI-Probe/ }).click()
    const hidden = await click('保存', 'save')
    assert.equal(hidden.models.find((m) => m.name === 'UI-Probe').enabled, false)
    await page.reload()
    await openSettings()
    const latest = await click('LM Studio', 'status')
    const restored = latest.models.find((m) => m.name === 'UI-Probe')
    assert.deepEqual(
      [restored.enabled, restored.contextWindow, restored.maxTokens, restored.defaultEffort],
      [false, 12288, 2048, 'high'],
    )
    await button(/^UI-Probe/).click()
    assert.equal(await eviction.inputValue(), 'protect')
    await button(/^Qwen3\.8/).click()
    assert.equal(await eviction.inputValue(), 'auto')
    await eviction.selectOption('manual')
    const allowed = await click('保存', 'save')
    assert.equal(allowed.models.find((m) => m.name.startsWith('Qwen3.8')).eviction, 'manual')
    await button('恢复默认值').click()
    assert.equal(await eviction.inputValue(), 'auto')
    const reset = await click('保存', 'save')
    assert.equal(reset.models.find((m) => m.name.startsWith('Qwen3.8')).eviction, 'auto')
    writeFileSync('add-model', '', { flag: 'wx' })
    assert.equal((await click('刷新模型', 'refresh')).models.length, 3)
    await button(/^New entry/).click()
    assert.equal(await effort.count(), 0)
    assert.equal(await eviction.inputValue(), 'auto')
    unlinkSync('add-model')
    assert.equal((await click('刷新模型', 'refresh')).models.length, 2)
    await content.getByRole('switch', { name: /UI-Probe/ }).click()
    await click('保存', 'save')
    async function openPicker() {
      await page
        .getByRole('dialog', { name: settingsTitle })
        .getByRole('button', { name: '关闭' })
        .click()
      // A fresh profile with no default opens the model list directly.
      const unselected = await button('请选择模型').isVisible()
      await button(/^请?选择模型/)
        .first()
        .click()
      if (!unselected) await page.getByRole('menuitem', { name: /^模型 / }).click()
    }
    await openPicker()
    const choice = page.getByRole('menuitemradio', { name: 'UI-Probe' })
    await choice.waitFor()
    await choice.click()
    await button(/^选择模型，当前 UI-Probe，推理等级 High/).waitFor()
    await button(/^请?选择模型/).click()
    await page.getByRole('menuitem', { name: /^模型 / }).click()
    await page.getByRole('menuitemradio', { name: 'Qwen3.8-27B' }).click()
    await openSettings()
    await click('LM Studio', 'status')
    await button(/^UI-Probe/).click()
    await name.fill('Qwen4-35B-A3B')
    await click('保存', 'save')
    if (process.argv[2]) {
      await openPicker()
      await page.getByRole('menuitemradio', { name: 'Qwen4-35B-A3B' }).waitFor()
      const composer = await page.getByRole('textbox', { name: /^描述你想/ }).boundingBox()
      assert.ok(composer)
      await page.screenshot({
        path: join(process.argv[2], 'picker.png'),
        animations: 'disabled',
        clip: { x: composer.x - 44, y: composer.y - 130, width: composer.width + 88, height: 268 },
      })
    }
    console.log(
      'PASS DSH Web setup, credential rollback, scheduler toggle, model edits and reset, retry, reload, visibility, picker, narrow view',
    )
  }
} catch (error) {
  const message = fixture.key ? error.message.replaceAll(fixture.key, '[redacted]') : error.message
  console.error(message.replaceAll(/http\S+/g, '[host]').slice(0, 650))
  process.exitCode = 1
} finally {
  await browser.close()
}
