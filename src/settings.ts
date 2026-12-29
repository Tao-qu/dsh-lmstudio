import { createHash } from 'node:crypto'
import { object, positive, safeString, type Snapshot, type Overrides, type Entry } from './catalog.js'

export class UserError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly offlineCode?: Snapshot['offlineCode'],
  ) {
    super(message)
  }
}

export function revision(models: Entry[], overrides: Overrides, serial: number) {
  return createHash('sha256')
    .update(JSON.stringify([models, overrides, serial]))
    .digest('hex')
}

// The browser may change only preferences. Never accept capabilities, addresses,
// credential references or new model IDs through this endpoint.
export function editedOverrides(input: unknown, state: Snapshot, stored: Overrides): Overrides {
  if (!object(input) || !Array.isArray(input.models)) throw new UserError('模型设置格式无效')
  if (input.revision !== state.revision) throw new UserError('设置已变化，请刷新后再保存', 409)
  const before = new Map(state.models.map((m) => [m.id, m]))
  const resets = input.resetIds ?? []
  if (
    !Array.isArray(resets) ||
    resets.some((key) => typeof key !== 'string' || !before.get(key)?.defaults)
  )
    throw new UserError('无效的重置列表')
  const reset = new Set(resets)
  const next = { ...stored }
  for (const row of input.models) {
    if (!object(row) || typeof row.id !== 'string') throw new UserError('无效的模型 ID')
    const base = before.get(row.id)
    const current = reset.has(row.id) ? base?.defaults : base
    if (reset.has(row.id)) delete next[row.id]
    if (!current) throw new UserError('模型已移除或重复，请刷新')
    before.delete(row.id)
    const { name, contextWindow, maxTokens, enabled, defaultEffort } = row
    if (!safeString(name) || name.length > 120 || typeof enabled !== 'boolean')
      throw new UserError('请填写有效的显示名称')
    if (
      !positive(contextWindow) ||
      contextWindow > (current.limit ?? 16_777_216) ||
      !positive(maxTokens) ||
      maxTokens >= contextWindow
    )
      throw new UserError('请检查上下文和最大输出设置')
    if (
      typeof defaultEffort !== 'string' ||
      (current.efforts.length ? !current.efforts.includes(defaultEffort) : defaultEffort !== '')
    )
      throw new UserError('当前模型不支持这个思考等级')
    if (
      row.eviction !== undefined &&
      !['auto', 'protect', 'manual'].some((policy) => row.eviction === policy)
    )
      throw new UserError('无效的模型回收策略')
    const prior = next[row.id]
    // A temporary hot-instance clamp must not silently replace the saved
    // cold-start context when the user edits a different field.
    const updated = { ...prior }
    if (row.eviction !== undefined && row.eviction !== current.eviction)
      updated.eviction = row.eviction as Entry['eviction']
    if (name.trim() !== current.name) updated.name = name.trim()
    if (enabled !== current.enabled) updated.enabled = enabled
    if (contextWindow !== current.contextWindow) updated.contextWindow = contextWindow
    if (maxTokens !== current.maxTokens) updated.maxTokens = maxTokens
    if (defaultEffort !== current.defaultEffort) updated.defaultEffort = defaultEffort
    if (Object.keys(updated).length) next[row.id] = updated
  }
  if (before.size) throw new UserError('模型列表已变化，请重新载入', 409)
  return next
}

export interface Settings {
  configure(options: { auto: false }, fiber: unknown): () => void
  describe(options: { redactSecrets: true }): Array<{ ns: string; revision: number }>
  mutate(
    id: string,
    ops: Array<{ op: 'set'; path: string[]; value: unknown }>,
    revision: number,
  ): Promise<void>
}
export interface Server {
  settings: Settings
  connection: {
    fetch: {
      register(route: {
        path: string
        methods: string[]
        requestBody: 'buffered'
        fetch(request: Request): Promise<Response>
      }): () => void
    }
  }
  effect(setup: () => () => void, label: string): void
}

export function register(
  server: Server,
  handler: (action: string, data: unknown) => Promise<Snapshot>,
) {
  for (const action of ['status', 'test', 'refresh', 'save', 'connect']) {
    // DSH exact fetch routes require its authenticated owner peer.
    server.effect(
      () =>
        server.connection.fetch.register({
          path: '/api/lmstudio/' + action,
          methods: ['POST'],
          requestBody: 'buffered',
          async fetch(request) {
            try {
              if (
                request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
                'application/json'
              )
                throw new UserError('请使用 JSON 格式', 415)
              let data: unknown
              if (action === 'save' || action === 'connect') {
                const raw = await request.text()
                if (raw.length > 1024 * 1024) throw new UserError('请求过大', 413)
                try {
                  data = JSON.parse(raw)
                } catch {
                  throw new UserError('设置格式错误')
                }
              }
              return Response.json(await handler(action, data), {
                headers: { 'Cache-Control': 'no-store' },
              })
            } catch (error) {
              const known = error instanceof UserError
              return Response.json(
                {
                  offlineCode: known ? error.offlineCode : undefined,
                  message: known ? error.message : '无法更新设置，请重新载入后再试。',
                },
                { status: known ? error.status : 500 },
              )
            }
          },
        }),
      'lmstudio: ' + action,
    )
  }
}
