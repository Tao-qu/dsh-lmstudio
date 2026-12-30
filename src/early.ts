import { provider } from './catalog.js'
import { findName, keepGuide, standard, userText, type Message } from './daily.js'
import { continuation, full, makeSelector, project } from './select.js'
import type { Candidate } from './rank.js'

type Agent = { model?: { current?(): { provider?: string; model?: string } | undefined } }
type Registry = {
  getAll(scope?: Agent): Candidate[]
  get(name: string, scope?: Agent): Candidate | undefined
}
type Claim = { agent: Agent; message: Message; turn: number }
type Assembly = { sections: { name: string; order: number; text?: string; complete?: boolean }[] }
type View = {
  modelSelection?: { provider?: string }
  toolStep?: { agent?: Agent; declarations?: Candidate[] }
}
type Search = (q: string, agent: Agent) => string
interface Scope {
  tools: { setHosts?(r: Registry & { include(source: Registry): () => void }): () => void }
  on(event: 'agent/inbox/claimed', fn: (claim: Claim) => void, opts: { global: true }): void
  on(
    event: 'system-prompt/assemble',
    fn: (a: Assembly, c: View, next: () => Promise<Assembly>) => Promise<Assembly>,
    opts: { global: true },
  ): void
}
export interface DailyHost {
  inject(names: ['tools'], fn: (scope: Scope) => void): void
}

// A host view only narrows the root offered by DSH. The original definitions
// stay intact so the host can check step identity, approvals and execution.
export function router(eligible: (id: string) => boolean = () => true) {
  type State = {
    turn: number
    model: string
    intent: string
    extra: Set<string>
    catalog?: Candidate[]
    select?: ReturnType<typeof makeSelector>
  }
  const states = new WeakMap<Agent, State>()
  function local(agent?: Agent) {
    const model = agent?.model?.current?.()
    return model?.provider === provider && model.model && eligible(model.model)
      ? model.model
      : undefined
  }
  function current(agent?: Agent) {
    const state = agent && states.get(agent)
    return state && state.model === local(agent) ? state : undefined
  }
  function claim({ agent, message, turn }: Claim) {
    const model = local(agent)
    if (!model) {
      states.delete(agent)
      return
    }
    const q = userText(message)
    if (!q) {
      if (message?.role === 'user' && message.source?.kind === 'user') states.delete(agent)
      return
    }
    const prev = current(agent)
    const follow = prev && (prev.turn === turn || continuation(q))
    states.set(agent, {
      ...prev,
      model,
      turn,
      intent: follow
        ? (prev.intent + '\n' + q).slice(-4096)
        : q.length > 4096
          ? q.slice(0, 2048) + '\n' + q.slice(-2048)
          : q,
      extra: follow ? prev.extra : new Set(),
    })
  }
  function select(all: Candidate[], agent?: Agent) {
    const state = current(agent)
    if (!state || !standard(all) || full.test(state.intent) || all.some((t) => t.name === findName))
      return all
    if (
      !state.select ||
      state.catalog?.length !== all.length ||
      all.some((t, i) => t !== state.catalog?.[i])
    ) {
      state.catalog = all.slice()
      state.select = makeSelector(all)
    }
    const picked = state.select(state.intent)
    for (const name of state.extra) picked.add(name)
    const retained = project(all, picked)
    return retained.length === all.length ? all : retained
  }
  const search: Search = (q, agent) => {
    const s = current(agent)
    if (!s?.select || !s.catalog || typeof q !== 'string' || !q.trim()) return 'No matching tools.'
    const hits = s.select(q.slice(0, 512), true)
    const found = s.catalog.filter((t) => hits.has(t.name) && !t.deferLoading).slice(0, 5)
    for (const t of found) s.extra.add(t.name)
    while (s.extra.size > 10) s.extra.delete(s.extra.values().next().value!)
    return (
      found.map((t) => t.name).join(', ') || 'No match. Try a shorter keyword or ask for 完整工具.'
    )
  }
  return { claim, select, search, current }
}

export function installDaily(host: DailyHost, eligible: (id: string) => boolean) {
  host.inject(['tools'], async (scope) => {
    if (typeof scope.tools.setHosts !== 'function') return
    const policy = router(eligible)
    let source: Registry
    let finder: Candidate
    try {
      const { defineTool } = await import('@deepseek-ai/dsh-tools')
      finder = defineTool({
        name: findName,
        description:
          'Find missing tools by short keyword or exact name. Matching tools become available next step. Never executes a tool.',
        parameters: { query: { type: 'string', required: true } },
        output: {
          schema: { type: 'string' },
          render: (_: unknown, value: string) => [{ type: 'text', text: value }],
        },
        execute: async ({ query }: { query: string }, exec: { agent: Agent }) =>
          policy.search(query, exec.agent),
      })
      scope.tools.setHosts({
        include(root) {
          source = root
          return () => {}
        },
        get(name, agent) {
          return (
            source.get(name, agent) ??
            (name === findName && policy.current(agent) ? finder : undefined)
          )
        },
        getAll(agent) {
          const all = source.getAll(agent)
          const selected = policy.select(all, agent)
          return selected === all ? all : [...selected, finder]
        },
      })
    } catch {
      // An existing host (or an older runtime) keeps its registry. Use wire filtering.
      return
    }
    scope.on('agent/inbox/claimed', policy.claim, { global: true })
    scope.on(
      'system-prompt/assemble',
      async (_, view, next) => {
        const value = await next()
        const entries = view.toolStep?.declarations
        if (view.modelSelection?.provider !== provider || !entries?.includes(finder)) return value
        const all = policy.current(view.toolStep?.agent)?.catalog
        if (!all) return value
        const omitted = (prefix: string) =>
          all.some((t) => t.name.startsWith(prefix)) &&
          !entries.some((t) => t.name.startsWith(prefix))
        if (value.sections.some((s) => s.complete)) return value
        const sections = value.sections.filter((s) => !s.text || keepGuide(s.text, omitted))
        const active = entries
          .map((t) => t.name)
          .filter((n) => /^(novel_|literature_|paper$|comfy_|mcp__|terminal_|session_)/.test(n))
          .slice(0, 12)
        sections.push({
          name: 'lmstudio:daily',
          order: 10000,
          text:
            'Answer directly in the requested language and format. Keep private planning out of the answer. Only call names in the current tool list. If a required tool is absent, use lmstudio_find_tools with a short keyword.' +
            (active.length
              ? ' Prefer these current tools for this task: ' + active.join(', ') + '.'
              : ''),
        })
        return { ...value, sections }
      },
      { global: true },
    )
  })
}
