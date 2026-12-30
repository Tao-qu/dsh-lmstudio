// Narrow boundary for modules supplied by DSH. Never load a second copy of its services.
declare module '@deepseek-ai/dsh-llm' {
  export class LlmError extends Error {
    constructor(message: string, code: string)
  }
  export function resolveImageAttachmentAccess(
    attachments: unknown,
    map: (path: string) => unknown,
    ref: unknown,
  ): unknown
  export function resolveRetryPolicy(
    policy: { mode: 'normal'; maxRetries: number },
    path: string,
  ): unknown
}
declare module '@deepseek-ai/dsh-llm-pi-ai' {
  export type Request = {
    provider: string
    model: string
    reasoningEffort?: string
    maxTokens?: number
    signal?: AbortSignal
    tools?: unknown[]
  }
  export class PiAiAdapter {
    constructor(options: {
      profiles(): Map<string, unknown>
      resolveApiKey(): Promise<string>
      resolveAttachments(): unknown
      resolveImageAccess(attachments: unknown, ref: unknown): unknown
    })
    resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<unknown>
    stream(request: Request): AsyncIterable<unknown>
    imageRequestTarget(provider: string, model: string, image: unknown): unknown
  }
}
declare module '@earendil-works/pi-ai/api/openai-completions.lazy' {
  export function openAICompletionsApi(): {
    stream(...args: unknown[]): unknown
    streamSimple(...args: unknown[]): unknown
  }
}
declare module '@deepseek-ai/dsh-launch-environment' {
  export function launchEnvironmentOf(ctx: unknown): {
    get(name: string): { value: string } | undefined
  }
}
declare module '@deepseek-ai/schemastery' {
  interface Schema {
    default(value: unknown): Schema
    volatile(): Schema
    role(name: string): Schema
  }
  const z: {
    object(properties: Record<string, Schema>): Schema
    dict(item: Schema): Schema
    string(): Schema
    number(): Schema
    boolean(): Schema
  }
  export default z
}
declare module '@deepseek-ai/dsh-tools' {
  export function defineTool<T extends {name: string;description: string}>(options: T): T
}
