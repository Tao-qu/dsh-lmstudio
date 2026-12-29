// Only the local CLI exposes per-instance busy/queued state. Never pass it a
// credential, accept a binary from PATH or ask it to approve a guardrail.
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { object, positive, safeString, localURL } from '../catalog.js'

export interface Target {
  key: string
  contextWindow: number
}
export interface Instance {
  key: string
  id: string
  status: string
  queued?: number
  lastUsed?: number
  ttlMs?: number | null
  contextWindow?: number
  local: boolean
}
export interface Runtime {
  inspect(key: string): Promise<Instance[]>
  load(target: Target, id: string): Promise<'loaded' | 'insufficient'>
  unload(id: string, beforeSend: () => void): Promise<void>
  estimate?(target: Target): Promise<number | undefined>
}

export class ScheduleError extends Error {}
export const ttlSeconds = 300

export function resourceFailure(message: string) {
  return /^(?:Error:\s*)?Model loading was stopped due to insufficient system resources\./im.test(
    message.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim(),
  )
}

type CommandResult = { success: boolean; stdout: string; stderr: string }
export type Command = (args: string[]) => Promise<CommandResult>
export const cliPath=()=>join(homedir(),'.lmstudio','bin',process.platform==='win32'?'lms.exe':'lms')
const run: Command = (args) =>
  new Promise((resolve, reject) => {
    const home = homedir()
    const child = execFile(
      cliPath(),
      args,
      {
        timeout: args[0] === 'load' && !args.includes('--estimate-only') ? 240000 : 5000,
        cwd: home,
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
        env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', NO_COLOR: '1' },
      },
      (error, stdout, stderr) => {
        if (error && (error.killed || typeof error.code !== 'number')) {
          reject(new ScheduleError('无法运行本机 lms 或等待超时，请检查 LM Studio CLI。'))
        } else resolve({ success: !error, stdout, stderr })
      },
    )
    child.stdin?.end()
  })

function parse(result: CommandResult): unknown {
  if (result.success) {
    try {
      return JSON.parse(result.stdout)
    } catch {
      /* fail closed */
    }
  }
  throw new ScheduleError('无法读取 LM Studio CLI 状态。')
}

export function instances(data: unknown): Instance[] {
  if (!Array.isArray(data)) throw new ScheduleError('LM Studio 实例列表无效。')
  const seen = new Set<string>()
  const rows: Instance[] = []
  for (const item of data) {
    if (!object(item) || item.type !== 'llm') continue
    const {
      modelKey: key,
      identifier: id,
      status,
      deviceIdentifier,
      queued,
      lastUsedTime,
      ttlMs,
      contextLength,
    } = item
    if (!safeString(key) || !safeString(id) || seen.has(id))
      throw new ScheduleError('无法确定唯一的 LM Studio 实例。')
    seen.add(id)
    rows.push({
      key,
      id,
      status: safeString(status) ? status : 'unknown',
      local: deviceIdentifier === null,
      queued:
        typeof queued === 'number' && Number.isSafeInteger(queued) && queued >= 0 ? queued : undefined,
      lastUsed: positive(lastUsedTime) ? lastUsedTime : undefined,
      ttlMs: ttlMs === null || positive(ttlMs) ? ttlMs : undefined,
      contextWindow: positive(contextLength) ? contextLength : undefined,
    })
  }
  return rows
}

// Use only explicit high-confidence figures. Unit-rounded values are planning
// estimates, never grounds to evict before a real refusal.
export function trustedEstimate(output: string): number | undefined {
  if (!/^Confidence:\s*HIGH\s*$/im.test(output)) return
  const match = /^Estimated Total Memory:\s*([0-9]+(?:\.[0-9]+)?)\s*(B|KiB|MiB|GiB)\s*$/m.exec(output)
  if (!match) return
  const n = Math.round(Number(match[1]) * 1024 ** ['B', 'KiB', 'MiB', 'GiB'].indexOf(match[2]))
  return positive(n) ? n : undefined
}
export class LMStudioRuntime implements Runtime {
  private readonly origin: string
  constructor(
    url: string,
    private token: () => Promise<string>,
    private command: Command = run,
  ) {
    this.origin = new URL(localURL(url)).origin
  }

  private async request(path: string, body?: unknown, beforeSend?: () => void) {
    const token = await this.token()
    beforeSend?.()
    const response = await fetch(this.origin + '/api/v1/models' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token?{Authorization:'Bearer '+token}:{}), 'Content-Type':'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new ScheduleError('LM Studio 实例操作失败，HTTP ' + response.status + '。')
    }
    return response.json() as Promise<unknown>
  }

  private async ps() {
    return instances(parse(await this.command(['ps', '--json'])))
  }

  async inspect(key: string) {
    const [status, catalog] = await Promise.all([
      this.command(['server', 'status', '--json']).then(parse),
      this.request(''),
    ])
    if (
      !object(status) ||
      status.running !== true ||
      status.port !== Number(new URL(this.origin).port || 80)
    )
      throw new ScheduleError('lms 与 DSH 配置的本地服务不一致，已停止调度。')
    if (!object(catalog) || !Array.isArray(catalog.models))
      throw new ScheduleError('无法验证本机模型目录。')
    const index = new Map<string, string>()
    let targetFound = false
    for (const row of catalog.models) {
      if (!object(row) || row.type !== 'llm' || !safeString(row.key)) continue
      if (row.key === key) targetFound = true
      if (Array.isArray(row.loaded_instances))
        for (const i of row.loaded_instances) {
          if (object(i) && safeString(i.id)) index.set(i.id, row.key)
        }
    }
    if (!targetFound) throw new ScheduleError('目标模型已不在 LM Studio 目录中。')
    const rows = await this.ps()
    // A CLI can refer to a different daemon or a partially loaded instance.
    // Such a row may never authorize an unload.
    for (const row of rows) if (index.get(row.id) !== row.key) row.local = false
    for (const [id, model] of index)
      if (model === key && !rows.some((r) => r.id === id && r.key === key))
        rows.push({ id, key, local: false, status: 'unknown' })
    return rows
  }

  async load(target: Target, id: string) {
    if (!safeString(target.key) || target.key.startsWith('-') || !positive(target.contextWindow))
      throw new ScheduleError('无效的 LM Studio 加载参数。')
    const result = await this.command([
      'load',
      target.key,
      '--identifier',
      id,
      '--ttl',
      String(ttlSeconds),
      '--context-length',
      String(target.contextWindow),
      '--parallel',
      '1',
    ])
    if (result.success) return 'loaded' as const
    if (resourceFailure(result.stderr)) return 'insufficient' as const
    throw new ScheduleError('LM Studio 加载失败，未确认资源不足。请检查模型、模板和运行时。')
  }

  async estimate(target: Target) {
    if (!safeString(target.key) || target.key.startsWith('-') || !positive(target.contextWindow)) return
    const result = await this.command([
      'load',
      target.key,
      '--context-length',
      String(target.contextWindow),
      '--parallel',
      '1',
      '--estimate-only',
    ])
    return result.success ? trustedEstimate(result.stdout) : undefined
  }
  async unload(id: string, beforeSend: () => void) {
    const result = await this.request('/unload', { instance_id: id }, beforeSend)
    if (!object(result) || result.instance_id !== id)
      throw new ScheduleError('LM Studio 未确认指定实例的卸载。')
    for (let step = 0; step < 10; step++) {
      if (!(await this.ps()).some((i) => i.id === id)) return
      await delay(150)
    }
    throw new ScheduleError('等待模型卸载超时，已停止继续回收。')
  }
}
