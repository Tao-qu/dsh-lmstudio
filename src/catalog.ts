export interface Entry {
  id: string
  eviction: 'auto' | 'protect' | 'manual'
  name: string
  enabled: boolean
  contextWindow: number
  maxTokens: number
  vision: boolean
  toolUse: boolean
  efforts: string[]
  defaultEffort: string
  loaded: boolean
  limit: number | null
}
export type Overrides = Record<
  string,
  Partial<
    Pick<Entry, 'name' | 'enabled' | 'contextWindow' | 'maxTokens' | 'defaultEffort' | 'eviction'>
  >
>
export type Options = { baseURL?: string; apiKeyEnv?: string; overrides?: Overrides }
export type Snapshot = {
  baseURL: string
  schedulerEnabled?: boolean
  cliAvailable?: boolean
  hasCredential?: boolean
  useCredential?: boolean
  offlineCode?: 'auth' | 'network' | 'catalog' | 'timeout' | 'cli'
  online: boolean
  message: string
  models: (Entry & { defaults?: Entry })[]
  revision: string
}
export const provider = 'mac-local'
export const defaultUrl = 'http://127.0.0.1:1234/v1'
export const defaultKey = 'DSH_LMSTUDIO_KEY'
export const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
export const positive = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0
export const safeString = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && !/[\u0000-\u001f\u007f]/.test(v)
const supported = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function localURL(input: string): string {
  const u = new URL(input)
  if (
    u.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !['/', '/v1', '/v1/'].includes(u.pathname)
  )
    throw new Error('LM Studio 仅支持本机 HTTP 服务地址')
  return u.origin + '/v1'
}

// pi-ai uses null to remove a level. Its "off" must explicitly send OpenAI's
// "none" or a reasoning-on model may keep thinking at its server default.
export function thinkingMap(efforts: string[]) {
  return Object.fromEntries(
    supported.map((level) => [
      level,
      !efforts.includes(level) ? null : level === 'off' ? 'none' : level,
    ]),
  )
}

export function catalog(data: unknown, overrides: Overrides): Entry[] {
  if (!object(data) || !Array.isArray(data.models)) throw new Error('invalid catalog')
  const seen = new Set<string>()
  const models: Entry[] = []
  for (const row of data.models) {
    if (!object(row) || row.type !== 'llm' || !safeString(row.key)) continue
    const id = row.key
    if (seen.has(id) || Object.hasOwn(Object.prototype, id)) continue
    seen.add(id)
    const override = Object.hasOwn(overrides, id) ? overrides[id] : {}
    const instances = Array.isArray(row.loaded_instances) ? row.loaded_instances.filter(object) : []
    const caps = object(row.capabilities) ? row.capabilities : {}
    const reasoning = object(caps.reasoning) ? caps.reasoning : {}
    const offered = Array.isArray(reasoning.allowed_options) ? reasoning.allowed_options : []
    const levels = supported.filter((v) => offered.includes(v))
    const efforts = levels.some((v) => v !== 'off') ? levels : []
    const preferred = override.defaultEffort ?? String(reasoning.default)
    const lengths = instances
      .map((i) => (object(i.config) ? i.config.context_length : null))
      .filter(positive)
    const limit = positive(row.max_context_length) ? row.max_context_length : null
    const maximum = Math.min(limit ?? Infinity, ...lengths)
    if (maximum < 2) continue
    // A cold catalog only describes the architecture, not the local JIT budget.
    const configured =
      positive(override.contextWindow) && override.contextWindow >= 2
        ? override.contextWindow
        : lengths.length
          ? Math.min(...lengths)
          : 8192
    const contextWindow = Math.min(configured, maximum)
    const tokens = positive(override.maxTokens) ? override.maxTokens : 4096
    models.push({
      id,
      eviction:
        override.eviction === 'manual' || override.eviction === 'protect' ? override.eviction : 'auto',
      name: safeString(override.name)
        ? override.name
        : safeString(row.display_name)
          ? row.display_name
          : id,
      contextWindow,
      maxTokens: tokens < contextWindow ? tokens : Math.floor(contextWindow / 2),
      vision: caps.vision === true,
      toolUse: caps.trained_for_tool_use === true,
      loaded: instances.length > 0,
      limit,
      enabled: override.enabled !== false,
      efforts,
      defaultEffort: efforts.includes(preferred) ? preferred : (efforts[0] ?? ''),
    })
  }
  return models
}

// DSH 0.4 reserves a quarter of the remaining summary room as a margin.
// Keep at least 2048 usable tokens while using only fields also understood by 0.2.
// Never change an existing user policy or the host's global defaults.
export function modelPolicies(config: unknown, ids: Iterable<string>) {
  const base = object(config) ? config : {}
  const policies = Array.isArray(base.modelPolicies) ? [...base.modelPolicies] : []
  for (const model of ids) {
    if (policies.some((p) => p.provider === provider && p.model === model)) continue
    policies.push({ provider, model, headroomTokens: 3072, maxTokens: 2048 })
  }
  return { ...base, modelPolicies: policies }
}
