import { dailyRequest } from './daily.js'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmError, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type Request } from '@deepseek-ai/dsh-llm-pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { type Entry, provider, thinkingMap } from './catalog.js'
import type { Scheduler } from './scheduler/scheduler.js'
import { ScheduleError } from './scheduler/runtime.js'

export interface Context {
  on(
    event: 'internal/config',
    hook: (fiber: { entry?: { options: { name?: string } } }, next: () => unknown) => unknown,
  ): void
  llm: { registerAdapter(ids: string[], adapter: LocalAdapter): { replace(ids: string[]): void } }
  get(name: 'credentials'):
    | {
        resolve(ref: string): Promise<{ value: string; source?: string } | undefined>
        set(ref: string, value: string): Promise<void>
        unset(ref: string): Promise<void>
      }
    | undefined
  get(name: 'attachments'): unknown
  get(name: 'fs'): { processPathFromHostPath(path: string): unknown } | undefined
}

export async function credential(ctx: Context, ref: string) {
  // The desktop credential provider initializes asynchronously. Do not cache its
  // startup miss or read the managed file directly. Headless uses the launch environment.
  for (const wait of [0, 25, 75, 150, 250]) {
    if (wait) await delay(wait)
    const credentials = ctx.get('credentials')
    const hit = credentials ? await credentials.resolve(ref) : launchEnvironmentOf(ctx).get(ref)
    if (hit?.value?.trim() && !/[\r\n]/.test(hit.value)) return hit.value
    if (!hit && credentials && wait >= 25) return ''
  }
  return ''
}
const retryPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, 'lmstudio')
const api = openAICompletionsApi()

// Each generation owns its own immutable pi-ai profile. In-flight streams keep their
// original limits and model even if the user refreshes the catalog mid-turn.
function delegate(ctx: Context, baseUrl: string, token: () => Promise<string>, model: Entry) {
  const descriptor = {
    provider,
    id: model.id,
    name: model.name,
    baseUrl,
    api: 'openai-completions',
    reasoning: model.efforts.length > 0,
    thinkingLevelMap: thinkingMap(model.efforts),
    input: model.vision ? ['text', 'image'] : ['text'],
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    compat: {
      supportsStore: false,
      supportsDeveloperRole: false,
      maxTokensField: 'max_tokens',
      thinkingFormat: 'openai',
      supportsReasoningEffort: model.efforts.length > 0,
    },
  }
  const piProvider = {
    id: provider,
    name: 'LM Studio',
    baseUrl,
    auth: {
      apiKey: {
        name: 'LM Studio',
        async resolve({ credential }: { credential?: { key: string } }) {
          return { auth: { apiKey: credential?.key }, source: 'LM Studio' }
        },
      },
    },
    getModels: () => [descriptor],
    stream: (...args: unknown[]) => api.stream(...args),
    streamSimple: (...args: unknown[]) => api.streamSimple(...args),
  }
  const profiles = new Map([
    [
      provider,
      {
        provider,
        displayName: 'LM Studio',
        piProvider,
        retryPolicy,
        reasoning: model.defaultEffort || undefined,
        modelErrors: new Map(),
        configuredMaxTokens: new Map([[model.id, model.maxTokens]]),
        maxRequestImageBytes: 20971520,
        maxRequestImages: 50,
        imageOffloadCountQuantum: 10,
        requestImagePixelBudget: 4194304,
        // 0.2 uses the raw request setting. 0.4 consumes a resolved
        // per-image cap and apportions the base64 budget across 20 images.
        requestImageMaxBytes: 1048576,
        maxImageBytes: 1048576,
        requestImageBudgetCount: 20,
        streamIdleTimeoutMs: 2400000,
        timeoutMs: 4200000,
      },
    ],
  ])
  return new PiAiAdapter({
    profiles: () => profiles,
    // pi-ai expects a key even when a local LM Studio server has auth disabled.
    resolveApiKey: async () => (await token()) || 'lm-studio',
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (a, r) =>
      resolveImageAttachmentAccess(a, (p) => ctx.get('fs')?.processPathFromHostPath(p), r),
  })
}

export type Binding = { dailyTools?: boolean; url: string; token: () => Promise<string>; scheduler?: Scheduler }
export class LocalAdapter {
  private entries = new Map<string, { model: Entry; delegate: PiAiAdapter; binding: Binding }>()
  constructor(
    private ctx: Context,
    private ready: () => Promise<unknown>,
  ) {}
  update(models: Entry[], binding: Binding) {
    this.entries = new Map(
      models
        .filter((m) => m.enabled)
        .map((model) => [
          model.id,
          { model, binding, delegate: delegate(this.ctx, binding.url, binding.token, model) },
        ]),
    )
  }
  providerInfo() {
    return { id: provider, name: 'LM Studio' }
  }
  providerRetryPolicy() {
    return retryPolicy
  }
  imageRequestPricing() {
    return undefined
  }
  imageRequestTarget(p: string, id: string, image: unknown) {
    return this.entry(id).delegate.imageRequestTarget(p, id, image)
  }
  async listModels() {
    await this.ready()
    return Array.from(this.entries.values(), ({ model: m }) => ({
      id: m.id,
      name: m.name,
      provider,
      inputModalities: m.vision ? ['text', 'image'] : ['text'],
    }))
  }
  private entry(id: string) {
    const hit = this.entries.get(id)
    if (!hit) throw new LlmError('LM Studio 模型不可用，请在设置中刷新模型列表', 'UNKNOWN_MODEL')
    return hit
  }
  async resolveModel(p: string, id: string, signal?: AbortSignal) {
    await this.ready()
    return this.entry(id).delegate.resolveModel(p, id, signal)
  }
  async prepareCall(p: string, id: string, signal?: AbortSignal) {
    await this.ready()
    const { model, delegate, binding } = this.entry(id)
    return {
      model: await delegate.resolveModel(p, id, signal),
      stream: (request: Request) => this.dispatch(model, delegate, request, binding),
    }
  }
  private async *dispatch(model: Entry, route: PiAiAdapter, request: Request, binding: Binding) {
    let lease
    try {
      lease = await binding.scheduler?.acquire(
        { key: model.id, contextWindow: model.contextWindow },
        request.signal,
      )
    } catch (error) {
      request.signal?.throwIfAborted()
      throw new LlmError(
        error instanceof ScheduleError ? error.message : '无法确认本机 LM Studio 实例状态。',
        'INVALID_CONFIG',
      )
    }
    // The DSH catalog and history retain the model key. Only the pi-ai wire
    // request is addressed to the exact, possibly short-lived instance.
    try {
      request.signal?.throwIfAborted()
      const id = lease?.id ?? model.id
      const active =
        id === model.id ? route : delegate(this.ctx, binding.url, binding.token, { ...model, id })
      yield* active.stream({
        ...(binding.dailyTools && model.toolUse ? dailyRequest(request) : request),
        model: id,
        ...(model.toolUse ? {} : { tools: [] }),
        maxTokens: Math.min(request.maxTokens ?? model.maxTokens, model.maxTokens),
      })
    } finally {
      lease?.release()
    }
  }
  async *stream(request: Request) {
    const prepared = await this.prepareCall(request.provider, request.model, request.signal)
    yield* prepared.stream(request)
  }
}
