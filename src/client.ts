/** DSH loads this as a classic script. Both React and the controls belong to the host. */
interface StudioModel {
  id: string
  name: string
  enabled: boolean
  contextWindow: number
  maxTokens: number
  vision: boolean
  toolUse: boolean
  efforts: string[]
  defaultEffort: string
  eviction?: 'auto' | 'protect' | 'manual'
  loaded: boolean
  limit: number | null
  defaults: Pick<
    StudioModel,
    'name' | 'enabled' | 'contextWindow' | 'maxTokens' | 'defaultEffort' | 'eviction'
  >
}

interface StudioSnapshot {
  online: boolean
  schedulerEnabled?: boolean
  hasCredential: boolean
  useCredential: boolean
  cliAvailable: boolean
  offlineCode?: 'auth' | 'network' | 'catalog' | 'timeout' | 'cli'
  baseURL: string
  models: StudioModel[]
  revision: string
}

interface StudioLocale {
  getSnapshot(): { active: string }
  subscribe(listener: () => void): () => void
}
type StudioAction = 'connect' | 'status' | 'test' | 'refresh' | 'save'
type StudioFetch = (url: string, init: RequestInit) => Promise<Response>
interface StudioReact {
  useSyncExternalStore(subscribe: StudioLocale['subscribe'], snapshot: () => string): string
  createElement(component: unknown, props: object | null, ...children: unknown[]): unknown
  useState<T>(initial: T): [T, (value: T) => void]
  useEffect(effect: () => () => void, dependencies: unknown[]): void
  useRef<T>(initial: T): { current: T }
}
interface StudioSlots {
  inject(name: string, callback: () => unknown): void
  register(
    options: { name: string; id: string; label?: string; order?: number },
    component: () => unknown,
  ): unknown
}
interface StudioPage {
  __DSH_TRANSPORT__?: { fetch?: StudioFetch }
  __ModuleLoader__: {
    load(entry: { id: string; factory: (require: (id: string) => unknown) => unknown }): void
  }
}

;(window as unknown as StudioPage).__ModuleLoader__.load({
  id: 'dsh-lmstudio',
  factory(require) {
    const {
      createElement: h,
      useState,
      useEffect,
      useRef,
      useSyncExternalStore,
    } = require('react') as StudioReact
    const { Button, Switch } = require('@deepseek-ai/dsh-client-ui-primitives') as {
      Button: unknown
      Switch: unknown
    }

    // Only the owner transport handles credentials. A stored key never returns to the view.
    class RequestError extends Error {
      constructor(
        readonly status: number,
        readonly code?: StudioSnapshot['offlineCode'],
      ) {
        super()
      }
    }
    async function request(action: StudioAction, body: object, signal: AbortSignal) {
      const carrier =
        (window as unknown as StudioPage).__DSH_TRANSPORT__?.fetch ?? window.fetch.bind(window)
      const response = await carrier(new URL('api/lmstudio/' + action, document.baseURI).href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new RequestError(response.status, data?.offlineCode)
      if (typeof data?.revision !== 'string' || !Array.isArray(data.models)) throw new RequestError(502)
      return data as StudioSnapshot
    }

    const css = `
    .dsh-lms { display:flex; flex-direction:column; gap:12px; max-width:720px; min-width:0;
      color:var(--dsw-alias-label-primary); font-size:14px; line-height:1.55; overflow-wrap:anywhere }
    .dsh-lms h2,.dsh-lms h3 { font-size:16px; line-height:24px; margin:0; font-weight:500 }
    .dsh-lms h3 { font-size:14px }
    .dsh-lms .lms-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center }
    .dsh-lms .lms-between { justify-content:space-between }
    .dsh-lms .lms-muted { font-size:13px; color:var(--dsw-alias-label-secondary) }
    .dsh-lms .lms-info { font-size:12px; color:var(--dsw-alias-label-tertiary) }
    .dsh-lms .lms-good { color:var(--dsw-alias-state-success-primary) }
    .dsh-lms .lms-error { color:var(--dsw-alias-state-error-primary) }
    .dsh-lms .lms-card { border:0.5px solid var(--dsw-alias-settings-card-stroke);
      background:var(--dsw-alias-settings-card-fill); border-radius:var(--dsw-radius-xl); padding:12px 14px }
    .dsh-lms .lms-head { display:flex; gap:10px; align-items:center; justify-content:space-between }
    .dsh-lms .lms-expand { display:flex; align-items:center; gap:8px; min-width:0; flex:1; text-align:left;
      background:none; border:0; color:inherit; padding:0; font:inherit; cursor:pointer }
    .dsh-lms .lms-expand svg { flex:none; color:var(--dsw-alias-label-secondary) }
    .dsh-lms .lms-expand span { display:block; min-width:0; overflow-wrap:anywhere }
    .dsh-lms .lms-fields { margin-top:12px; display:grid; gap:10px;
      grid-template-columns:repeat(auto-fit,minmax(min(168px,100%),1fr)) }
    .dsh-lms label { display:grid; gap:4px; min-width:0; color:var(--dsw-alias-label-secondary); font-size:13px }
    .dsh-lms .lms-all { grid-column:1/-1 }
    .dsh-lms .lms-control { font:inherit; color:var(--dsw-alias-label-primary); width:100%; box-sizing:border-box;
      background:var(--dsw-alias-bg-module-platform); border:1px solid var(--dsw-alias-border-l3);
      border-radius:var(--dsw-radius-md,8px); padding:6px 9px; min-width:0; min-height:34px }
    .dsh-lms .lms-control:focus-visible,.dsh-lms .lms-expand:focus-visible {
      outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px }
    .dsh-lms .lms-footer { position:sticky; bottom:0; padding:10px 0; background:var(--dsw-alias-bg-layer-2) }
    `

    function localAddress(value: string) {
      if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/v1)?\/?$/i.test(value.trim())) return ''
      try {
        return new URL(value.trim()).origin + '/v1'
      } catch {
        return ''
      }
    }

    function Section({ locale }: { locale: StudioLocale }) {
      const language = useSyncExternalStore(
        (fn) => locale.subscribe(fn),
        () => locale.getSnapshot().active,
      )
      const t = (zh: string, en: string) => (language.startsWith('zh') ? zh : en)
      const [editing, setEditing] = useState(false)
      const [address, setAddress] = useState('')
      const [useKey, setUseKey] = useState(true)
      const [key, setKey] = useState('')
      const [query, setQuery] = useState('')
      const [resets, setResets] = useState<string[]>([])
      const [saved, setSaved] = useState<StudioSnapshot | null>(null)
      const [draft, setDraft] = useState<StudioSnapshot | null>(null)
      const [busy, setBusy] = useState<StudioAction | null>('status')
      const [failure, setFailure] = useState<RequestError | null>(null)
      const [notice, setNotice] = useState<StudioAction>('status')
      const [open, setOpen] = useState<string | null>(null)
      const active = useRef<AbortController | null>(null)
      const dirty =
        resets.length > 0 ||
        (draft !== saved &&
          (draft?.schedulerEnabled !== saved?.schedulerEnabled ||
            JSON.stringify(draft?.models) !== JSON.stringify(saved?.models)))
      const locked = busy !== null
      const url = localAddress(address)
      const credential = !!key.trim() || useKey
      const connecting =
        editing && !!draft && (address !== draft.baseURL || !!key || useKey !== draft.useCredential)
      const connectionIssue = !url
        ? t(
            '请输入本机 HTTP 地址，例如 http://127.0.0.1:1234。',
            'Enter a local HTTP address such as http://127.0.0.1:1234.',
          )
        : draft?.hasCredential && useKey && !key.trim() && url !== localAddress(draft.baseURL)
          ? t(
              '更换地址时，请输入新密钥或取消使用已保存的密钥。',
              'Enter a new key or deselect the saved key for this address.',
            )
          : ''
      function restoreConnection(state: StudioSnapshot) {
        setAddress(state.baseURL)
        setUseKey(state.useCredential)
        setKey('')
      }
      function offline(code?: StudioSnapshot['offlineCode']) {
        switch (code) {
          case 'auth':
            return t(
              '认证失败，请检查 LM Studio 的 API 密钥。',
              'Authentication failed. Check your LM Studio API key.',
            )
          case 'cli':
            return t(
              '请先在 LM Studio 中安装 lms 命令行工具。',
              'Install the lms command-line tool in LM Studio first.',
            )
          case 'catalog':
            return t(
              '无法读取模型列表，请检查服务地址和 LM Studio 版本。',
              'Cannot read the model list. Check the server address and LM Studio version.',
            )
          case 'timeout':
            return t(
              '连接超时，请检查本机服务后重试。',
              'Connection timed out. Check the local server and try again.',
            )
          default:
            return t(
              '请在 LM Studio 的开发者页面启动本地服务，并核对端口。',
              'Start the local server in LM Studio’s Developer tab and check the port.',
            )
        }
      }
      const error = !failure
        ? ''
        : failure.status === 409
          ? t(
              '配置已有更新。请先记下修改，再载入最新配置。',
              'Settings changed elsewhere. Copy your edits before reloading.',
            )
          : failure.code
            ? offline(failure.code)
            : dirty
              ? t(
                  '保存失败，修改已保留。请检查设置后重试。',
                  'Could not save. Your edits are here. Check your settings and retry.',
                )
              : editing
                ? t(
                    '连接失败，请检查地址和密钥后重试。',
                    'Could not connect. Check the address and key and retry.',
                  )
                : t('无法连接 DSH 插件，请重试。', 'Could not reach the DSH plugin. Try again.')

      async function run(action: StudioAction) {
        active.current?.abort()
        const controller = new AbortController()
        active.current = controller
        setBusy(action)
        setFailure(null)
        setNotice('status')
        try {
          const body =
            action === 'save' && draft
              ? {
                  revision: draft.revision,
                  models: draft.models,
                  schedulerEnabled: !!draft.schedulerEnabled,
                  resetIds: resets,
                }
              : action === 'connect' && draft
                ? {
                    revision: draft.revision,
                    baseURL: url,
                    useCredential: credential,
                    apiKey: key.trim() || undefined,
                  }
                : {}
          const next = await request(action, body, controller.signal)
          if (controller.signal.aborted) return
          setSaved(next)
          setDraft(next)
          setResets([])
          restoreConnection(next)
          setEditing(!next.online && action !== 'save')
          if (action !== 'save' || next.models.length < 2) setQuery('')
          setNotice(action)
        } catch (reason) {
          if (controller.signal.aborted) return
          setFailure(reason instanceof RequestError ? reason : new RequestError(0))
        } finally {
          if (!controller.signal.aborted) setBusy(null)
        }
      }

      useEffect(() => {
        void run('status')
        return () => active.current?.abort()
      }, [])

      function button(label: string, onClick: () => void, disabled = false, variant = 'outline') {
        return h(
          Button,
          { type: 'button', size: 'sm', variant, onClick, disabled: locked || disabled },
          label,
        )
      }

      function edit(patch: Partial<StudioSnapshot>) {
        if (!draft || locked || connecting) return
        setEditing(false)
        setNotice('status')
        setFailure(null)
        setDraft({ ...draft, ...patch })
      }
      function row(model: StudioModel) {
        const expanded = open === model.id
        function change(patch: Partial<StudioModel>) {
          if (!draft || locked) return
          edit({
            models: draft.models.map((m) => (m.id === model.id ? { ...m, ...patch } : m)),
          })
        }
        function field(label: string, key: 'name' | 'contextWindow' | 'maxTokens') {
          const numeric = key !== 'name'
          return h(
            'label',
            { className: numeric ? undefined : 'lms-all' },
            label,
            h('input', {
              className: 'lms-control',
              type: numeric ? 'number' : 'text',
              disabled: locked || connecting,
              value: model[key] || '',
              min: numeric ? (key === 'contextWindow' ? 2 : 1) : undefined,
              max:
                key === 'contextWindow'
                  ? (model.limit ?? 16777216)
                  : key === 'maxTokens'
                    ? model.contextWindow - 1
                    : undefined,
              maxLength: numeric ? undefined : 120,
              onChange: (e: { currentTarget: HTMLInputElement }) =>
                change({ [key]: numeric ? Number(e.currentTarget.value) : e.currentTarget.value }),
            }),
          )
        }
        const policy =
          model.eviction === 'manual' || model.eviction === 'protect' ? model.eviction : 'auto'
        const policies = {
          auto: [
            t('自动', 'Automatic'),
            t('仅回收本插件加载的空闲实例。', 'Only unload idle instances loaded by this plugin.'),
          ],
          protect: [
            t('保护', 'Protected'),
            t('本插件不会主动卸载此模型。', 'The plugin will never unload this model.'),
          ],
          manual: [
            t('允许回收手动实例', 'Include manual loads'),
            t(
              '也允许本插件回收你在 LM Studio 手动加载的空闲实例。',
              'Also unload idle instances you loaded manually in LM Studio.',
            ),
          ],
        } as const
        const description = [
          model.loaded ? t('已加载', 'Loaded') : t('未加载', 'Unloaded'),
          model.vision && t('视觉', 'Vision'),
          model.toolUse && t('工具调用', 'Tools'),
          model.efforts.length > 0 && t('思考', 'Reasoning'),
          draft?.schedulerEnabled && policy !== 'auto' && policies[policy][0],
        ]
          .filter(Boolean)
          .join(' · ')
        return h(
          'div',
          { key: model.id, className: 'lms-card' },
          h(
            'div',
            { className: 'lms-head' },
            h(
              'button',
              {
                type: 'button',
                className: 'lms-expand',
                'aria-expanded': expanded,
                onClick: () => setOpen(expanded ? null : model.id),
              },
              h(
                'svg',
                {
                  width: 14,
                  height: 14,
                  viewBox: '0 0 16 16',
                  'aria-hidden': true,
                  style: { transform: expanded ? 'rotate(90deg)' : '' },
                },
                h('path', {
                  d: 'M6 3.5 10.5 8 6 12.5',
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: 1.6,
                  strokeLinecap: 'round',
                  strokeLinejoin: 'round',
                }),
              ),
              h(
                'span',
                null,
                h('span', { style: { fontWeight: 500 } }, model.name || model.id),
                h('span', { className: 'lms-info' }, description),
              ),
            ),
            h(Switch, {
              label: t('在模型选择器中显示 ', 'Show in model picker: ') + (model.name || model.id),
              checked: model.enabled,
              disabled: locked || connecting,
              onChange: (enabled: boolean) => change({ enabled }),
            }),
          ),
          expanded &&
            h(
              'div',
              { className: 'lms-fields' },
              h(
                'div',
                { className: 'lms-all lms-row lms-between' },
                h('span', { className: 'lms-info' }, model.id),
                model.defaults &&
                  button(
                    t('恢复默认值', 'Reset to defaults'),
                    () => {
                      change(model.defaults)
                      if (!resets.includes(model.id)) setResets([...resets, model.id])
                    },
                    connecting,
                  ),
              ),
              field(t('显示名称', 'Display name'), 'name'),
              field(t('上下文长度', 'Context length'), 'contextWindow'),
              field(t('单次最大输出', 'Max output'), 'maxTokens'),
              model.efforts.length > 0 &&
                h(
                  'label',
                  null,
                  t('默认思考等级', 'Default reasoning'),
                  h(
                    'select',
                    {
                      className: 'lms-control',
                      value: model.defaultEffort,
                      disabled: locked || connecting,
                      onChange: (e: { currentTarget: HTMLSelectElement }) =>
                        change({ defaultEffort: e.currentTarget.value }),
                    },
                    ...model.efforts.map((level) =>
                      h(
                        'option',
                        { key: level, value: level },
                        level.charAt(0).toUpperCase() + level.slice(1),
                      ),
                    ),
                  ),
                ),
              h(
                'div',
                { className: 'lms-info lms-all' },
                draft?.schedulerEnabled
                  ? t(
                      '长度以 token 计。上下文长度用于下次加载，已加载实例仍受当前窗口限制。',
                      'Lengths are in tokens. Changes apply on the next load. Running models keep their current limits.',
                    )
                  : t(
                      '长度以 token 计。上下文仅限制 DSH，请与 LM Studio 的加载设置保持一致。',
                      'Lengths are in tokens. Match the DSH context limit to your LM Studio load settings.',
                    ),
              ),
              draft?.schedulerEnabled &&
                h(
                  'div',
                  { className: 'lms-all lms-row' },
                  h(
                    'label',
                    null,
                    t('回收策略', 'Unload policy'),
                    h(
                      'select',
                      {
                        className: 'lms-control',
                        value: policy,
                        disabled: locked || connecting,
                        onChange: (e: { currentTarget: HTMLSelectElement }) =>
                          change({ eviction: e.currentTarget.value as StudioModel['eviction'] }),
                      },
                      ...Object.entries(policies).map(([value, [label]]) =>
                        h('option', { key: value, value }, label),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'lms-muted', style: { flex: '1 1 200px' } },
                    policies[policy][1],
                  ),
                ),
            ),
        )
      }

      let invalid = ''
      for (const m of draft?.models ?? []) {
        if (!m.name.trim() || m.name.length > 120)
          invalid =
            m.id + t(' 的显示名称应为 1–120 个字符。', ': Enter a display name of 1–120 characters.')
        else if (
          !Number.isSafeInteger(m.contextWindow) ||
          m.contextWindow < 2 ||
          m.contextWindow > (m.limit ?? 16777216)
        )
          invalid =
            m.name + t(' 的上下文长度应为 ', ': Context length must be ') + '2–' + (m.limit ?? 16777216)
        else if (
          !Number.isSafeInteger(m.maxTokens) ||
          m.maxTokens < 1 ||
          m.maxTokens >= m.contextWindow
        )
          invalid =
            m.name +
            t(
              ' 的单次最大输出应为小于上下文长度的正整数。',
              ': Max output must be a positive integer below the context length.',
            )
        if (invalid) break
      }
      const pending = {
        status: t('正在读取配置…', 'Reading settings…'),
        test: t('正在测试连接…', 'Testing connection…'),
        refresh: t('正在刷新模型…', 'Refreshing models…'),
        save: t('正在保存…', 'Saving…'),
        connect: t('正在连接…', 'Connecting…'),
      }
      const completed = {
        status: '',
        test: t('连接测试完成', 'Connection tested'),
        refresh: t('模型列表已刷新', 'Models refreshed'),
        save: t('设置已保存', 'Settings saved'),
        connect: t('连接已保存', 'Connection saved'),
      }
      const message =
        error || (busy ? pending[busy] : draft?.online || notice === 'save' ? completed[notice] : '')
      const filter = query.trim().toLowerCase()
      const visible = draft?.models.filter((m, i) =>
        [m.id, m.name, saved?.models[i]?.name].join(' ').toLowerCase().includes(filter),
      )
      return h(
        'section',
        { className: 'dsh-lms', 'aria-label': 'LM Studio', 'aria-busy': locked },
        h('style', null, css),
        h(
          'div',
          { className: 'lms-row lms-between' },
          h('h2', null, 'LM Studio'),
          draft &&
            h(
              'span',
              { className: draft.online ? 'lms-muted lms-good' : 'lms-muted lms-error' },
              draft.online ? t('已连接', 'Connected') : t('未连接', 'Disconnected'),
            ),
        ),
        draft &&
          h(
            'div',
            { className: 'lms-card', style: { display: 'grid', gap: 8 } },
            h(
              'div',
              { className: 'lms-row lms-between' },
              h('span', { className: 'lms-muted' }, draft.baseURL),
              h(
                'div',
                { className: 'lms-row' },
                !editing &&
                  button(
                    t('连接设置', 'Connection settings'),
                    () => {
                      setNotice('status')
                      setEditing(true)
                    },
                    dirty,
                  ),
                button(t('测试连接', 'Test connection'), () => void run('test'), dirty || connecting),
                button(t('刷新模型', 'Refresh models'), () => void run('refresh'), dirty || connecting),
              ),
            ),
            !draft.online &&
              !failure?.code &&
              h(
                'div',
                { className: 'lms-muted' },
                offline(draft.offlineCode),
                draft.models.length > 0 &&
                  t(' 正在显示上次读取的列表。', ' Showing the last known models.'),
              ),
            editing &&
              h(
                'div',
                {
                  className: 'lms-fields',
                  style: {
                    marginTop: 0,
                    gridTemplateColumns: 'repeat(auto-fit,minmax(min(210px,100%),1fr))',
                  },
                },
                h(
                  'label',
                  null,
                  t('服务地址', 'Server address'),
                  h('input', {
                    type: 'url',
                    className: 'lms-control',
                    value: address,
                    autoComplete: 'off',
                    spellCheck: false,
                    disabled: locked || dirty,
                    onChange: (e: { currentTarget: HTMLInputElement }) => {
                      setAddress(e.currentTarget.value)
                      setFailure(null)
                    },
                  }),
                ),
                h(
                  'label',
                  null,
                  t('API 密钥', 'API key'),
                  h('input', {
                    type: 'password',
                    className: 'lms-control',
                    value: key,
                    autoComplete: 'new-password',
                    placeholder:
                      draft.hasCredential && useKey
                        ? t('已保存，输入可替换', 'Saved · enter to replace')
                        : t('未启用认证时留空', 'Leave blank if not required'),
                    disabled: locked || dirty,
                    onChange: (e: { currentTarget: HTMLInputElement }) => {
                      setKey(e.currentTarget.value)
                      setFailure(null)
                    },
                  }),
                ),
                draft.hasCredential &&
                  !key.trim() &&
                  h(
                    'label',
                    { className: 'lms-row lms-all' },
                    h('input', {
                      type: 'checkbox',
                      checked: useKey,
                      disabled: locked || dirty,
                      onChange: (e: { currentTarget: HTMLInputElement }) => {
                        setUseKey(e.currentTarget.checked)
                        setFailure(null)
                      },
                    }),
                    t('使用已保存的密钥', 'Use saved key'),
                  ),
                h(
                  'div',
                  { className: 'lms-all lms-info' },
                  t(
                    '仅支持本机 HTTP 服务。密钥由 DSH 保存，连接成功后才更新设置。',
                    'Local HTTP only. DSH stores the key. Settings update only after a successful connection.',
                  ),
                ),
                connectionIssue &&
                  h('div', { className: 'lms-all lms-error', role: 'alert' }, connectionIssue),
                h(
                  'div',
                  { className: 'lms-all lms-row' },
                  button(
                    t('保存并连接', 'Save and connect'),
                    () => void run('connect'),
                    dirty || !!connectionIssue,
                    'primary',
                  ),
                  button(t('取消', 'Cancel'), () => {
                    restoreConnection(draft)
                    setEditing(false)
                    setFailure(null)
                  }),
                  failure?.status === 409 &&
                    button(t('载入最新配置', 'Reload settings'), () => void run('status')),
                ),
              ),
            h(
              'div',
              { className: 'lms-head', style: { marginTop: 4 } },
              h(
                'div',
                null,
                h('h3', null, t('按需调度', 'On-demand scheduling')),
                h(
                  'div',
                  { className: 'lms-info' },
                  !draft.cliAvailable
                    ? offline('cli')
                    : draft.schedulerEnabled
                      ? t(
                          '资源不足时才回收空闲实例，LM Studio 的空闲计时仍生效。',
                          'Unload idle instances only when resources run low. LM Studio’s idle timer (TTL) still applies.',
                        )
                      : t(
                          '按需调度已关闭。模型加载与卸载由 LM Studio 管理。',
                          'LM Studio manages loading and unloading.',
                        ),
                ),
              ),
              h(Switch, {
                label: t('按需调度', 'On-demand scheduling'),
                checked: !!draft.schedulerEnabled,
                disabled: locked || connecting || (!draft.cliAvailable && !draft.schedulerEnabled),
                onChange: (schedulerEnabled: boolean) => edit({ schedulerEnabled }),
              }),
            ),
          ),
        !dirty &&
          message &&
          h(
            'div',
            { role: error ? 'alert' : 'status', className: error ? 'lms-error' : 'lms-muted' },
            message,
          ),
        !draft &&
          !locked &&
          h(
            'div',
            { className: 'lms-row' },
            button(t('重试', 'Retry'), () => void run('status')),
          ),
        draft &&
          (draft.online || draft.models.length > 0) &&
          h(
            'div',
            { className: 'lms-row lms-between' },
            h('h3', null, t('对话模型', 'Chat models')),
            h(
              'span',
              { className: 'lms-info' },
              t('已显示 ', 'Visible ') +
                draft.models.filter((m) => m.enabled).length +
                ' / ' +
                draft.models.length,
            ),
          ),
        draft &&
          draft.models.length > 1 &&
          h('input', {
            type: 'search',
            className: 'lms-control',
            'aria-label': t('搜索模型', 'Search models'),
            placeholder: t('搜索模型名称或 ID', 'Search by name or ID'),
            value: query,
            onChange: (e: { currentTarget: HTMLInputElement }) => setQuery(e.currentTarget.value),
          }),
        draft &&
          draft.models.length > 0 &&
          !visible?.length &&
          h('div', { className: 'lms-muted' }, t('没有匹配的模型', 'No matching models')),
        draft?.models.length === 0 &&
          draft.online &&
          h(
            'div',
            { className: 'lms-muted' },
            t(
              '暂无对话模型。请在 LM Studio 中下载模型，再刷新列表。',
              'Download a chat model in LM Studio, then refresh the list.',
            ),
          ),
        ...(visible?.map(row) ?? []),
        dirty &&
          h(
            'div',
            { className: 'lms-footer lms-row lms-between' },
            h(
              'span',
              {
                role: error || invalid ? 'alert' : 'status',
                className: error || invalid ? 'lms-error' : 'lms-muted',
              },
              invalid || error || (busy ? pending[busy] : t('有尚未保存的修改', 'Unsaved changes')),
            ),
            h(
              'div',
              { className: 'lms-row' },
              button(t('取消', 'Cancel'), () => {
                setDraft(saved)
                setResets([])
                setFailure(null)
              }),
              failure?.status === 409 &&
                button(t('载入最新配置', 'Reload settings'), () => void run('status')),
              button(t('保存', 'Save'), () => void run('save'), !!invalid, 'primary'),
            ),
          ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx: { slots: StudioSlots; locale: StudioLocale }) {
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'lmstudio',
              label: 'LM Studio',
              order: 11,
            },
            () => h(Section, { locale: ctx.locale }),
          ),
        )
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register(
            {
              name: 'settings.section.icon',
              id: 'lmstudio',
            },
            () =>
              h(
                'svg',
                {
                  width: 16,
                  height: 16,
                  viewBox: '0 0 16 16',
                  'aria-hidden': true,
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: 1.3,
                  strokeLinecap: 'round',
                },
                h('rect', { x: 1.5, y: 2, width: 13, height: 9.5, rx: 2 }),
                h('path', { d: 'M8 11.5V14 M5 14h6 M5.5 6v1.5 M8 5v3.5 M10.5 6v1.5' }),
              ),
          ),
        )
      },
    }
  },
})
