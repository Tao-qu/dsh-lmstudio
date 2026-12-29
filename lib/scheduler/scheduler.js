import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { positive } from '../catalog.js';
import { plan } from './eviction.js';
import { ScheduleError, ttlSeconds } from './runtime.js';
const MiB = 1024 ** 2;
const seconds = (n, fallback) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 3600 ? n * 1000 : fallback * 1000;
const bytes = (n) => (positive(n) && Number.isSafeInteger(n * MiB) ? n * MiB : undefined);
const canServe = (r) => ['idle', 'generating', 'processingPrompt', 'predicting', 'generatingResponse'].includes(r.status);
const identity = (r) => JSON.stringify([r.id, r.key]);
const timeout = () => new ScheduleError('等待空闲模型超时，未中断正在执行或排队的请求。');
const idle = (i) => i.status === 'idle' && i.queued === 0;
// A cancellation detaches this caller only. The last waiter cancels admission,
// never a stream belonging to another waiter or a CLI already changing state.
function abortable(promise, signal) {
    if (!signal)
        return promise;
    return new Promise((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        signal.addEventListener('abort', cancel, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
        if (signal.aborted)
            cancel();
    });
}
export class Scheduler {
    runtime;
    options;
    policy;
    pending = new Map();
    demand = new Map();
    owned = new Map();
    tail = Promise.resolve();
    wait;
    grace;
    constructor(runtime, options, policy = () => 'auto') {
        this.runtime = runtime;
        this.options = options;
        this.policy = policy;
        this.wait = seconds(options.waitSeconds, 60);
        this.grace = seconds(options.graceSeconds, 15);
    }
    async acquire(target, signal) {
        signal?.throwIfAborted();
        const key = target.key;
        this.demand.set(key, (this.demand.get(key) ?? 0) + 1);
        let flight = this.pending.get(key);
        if (!flight) {
            const controller = new AbortController();
            const result = this.admit(target, controller.signal).finally(() => {
                if (this.pending.get(key)?.controller === controller)
                    this.pending.delete(key);
            });
            flight = { controller, result, waiters: 0 };
            this.pending.set(key, flight);
        }
        flight.waiters++;
        let released = false;
        let id;
        const release = () => {
            if (released)
                return;
            released = true;
            const previous = id ? this.owned.get(id) : undefined;
            if (previous)
                previous.lastUsed = Date.now();
            const left = (this.demand.get(key) ?? 1) - 1;
            if (left > 0)
                this.demand.set(key, left);
            else
                this.demand.delete(key);
        };
        try {
            const instance = await abortable(flight.result, signal);
            signal?.throwIfAborted();
            if (!instance.contextWindow || instance.contextWindow < target.contextWindow)
                throw new ScheduleError('已加载的模型窗口小于请求预算或无法确认，请刷新模型或在空闲时重新加载。');
            id = instance.id;
            return { id, release };
        }
        catch (error) {
            release();
            throw error;
        }
        finally {
            // Existing leases do not count as waiters for a replacement load.
            if (--flight.waiters === 0 && this.pending.get(key) === flight) {
                this.pending.delete(key);
                flight.controller.abort();
            }
        }
    }
    // Hold the per-host gate for state changes only, not for streaming or busy waits.
    async admit(target, signal) {
        const state = { tried: new Set(), sizes: new Map() };
        for (;;) {
            const step = this.tail.then(() => this.step(target, state, signal));
            this.tail = step.then(() => { }, () => { });
            const ready = await step;
            if (ready)
                return ready;
            state.deadline ??= Date.now() + this.wait;
            const remaining = state.deadline - Date.now();
            if (remaining <= 0)
                throw timeout();
            await delay(Math.min(750, remaining), undefined, { signal });
        }
    }
    allowed(row) {
        if (!row.local)
            return false;
        const policy = this.policy(row.key);
        if (policy === 'protect')
            return false;
        const owner = this.owned.get(row.id);
        if (owner?.key === row.key && row.ttlMs === ttlSeconds * 1000)
            return true;
        // An explicit exception is per model, only for manual (no TTL) loads.
        return policy === 'manual' && row.ttlMs === null;
    }
    async estimates(target, rows, state, signal) {
        if (!bytes(this.options.budgetMiB))
            return;
        const targets = [
            target,
            ...rows.filter((r) => r.local).map((r) => ({ key: r.key, contextWindow: r.contextWindow ?? 0 })),
        ];
        for (const item of targets) {
            const index = JSON.stringify([item.key, item.contextWindow]);
            if (state.sizes.has(index))
                continue;
            const fixed = bytes(this.options.footprintsMiB?.[item.key]);
            signal.throwIfAborted();
            const estimate = fixed ??
                (item.contextWindow ? await this.runtime.estimate?.(item).catch(() => undefined) : undefined);
            state.sizes.set(index, estimate);
            if (!estimate)
                break;
        }
    }
    choose(target, rows, state) {
        const { tried } = state;
        const pool = state.pool;
        const available = rows.filter((row) => row.key !== target.key &&
            pool.has(identity(row)) &&
            !tried.has(row.id) &&
            this.allowed(row) &&
            idle(row) &&
            !this.demand.has(row.key));
        const size = (r) => state.sizes.get(JSON.stringify([r.key, r.contextWindow ?? 0]));
        const budget = bytes(this.options.budgetMiB);
        const needed = size(target);
        const local = rows.filter((row) => row.local);
        // A disk size or LM Studio's LOW confidence estimate is not a resident footprint.
        const gap = budget && needed && local.every((r) => size(r))
            ? needed + local.reduce((n, r) => n + size(r), 0) - budget
            : undefined;
        const candidates = available.map((row) => {
            const cost = this.owned.get(row.id);
            return {
                id: row.id,
                lastUsed: Math.max(row.lastUsed ?? 0, cost?.lastUsed ?? 0),
                bytes: size(row),
                reloadMs: cost?.reloadMs,
            };
        });
        return plan(candidates, gap, Date.now(), this.grace)[0]?.id;
    }
    async step(target, state, signal) {
        const check = () => {
            signal.throwIfAborted();
            if (state.deadline !== undefined && Date.now() >= state.deadline)
                throw timeout();
        };
        // A TTL expiry or another client may have released *any* resident model.
        // Invalidate the refusal before considering even a previously chosen victim.
        const freed = (rows) => state.observed?.some((old) => old.local && !state.tried.has(old.id) && !rows.some((r) => identity(r) === identity(old)));
        for (;;) {
            check();
            const rows = await this.runtime.inspect(target.key);
            check();
            const ids = new Set(rows.map((i) => i.id));
            for (const id of this.owned.keys())
                if (!ids.has(id))
                    this.owned.delete(id);
            const matching = rows.filter((r) => r.key === target.key);
            if (matching.length) {
                const usable = matching.filter((r) => r.local && canServe(r));
                usable.sort((a, b) => Number((b.contextWindow ?? 0) >= target.contextWindow) -
                    Number((a.contextWindow ?? 0) >= target.contextWindow) ||
                    Number(idle(b)) - Number(idle(a)) ||
                    Number(b.id === target.key) - Number(a.id === target.key));
                return usable[0];
            }
            if (!state.failed || freed(rows)) {
                const id = 'dsh-lmstudio-' + randomUUID();
                const started = Date.now();
                if ((await this.runtime.load(target, id)) === 'loaded') {
                    const loaded = (await this.runtime.inspect(target.key)).find((r) => r.key === target.key && r.id === id && r.local);
                    if (!loaded ||
                        loaded.ttlMs !== ttlSeconds * 1000 ||
                        loaded.status !== 'idle' ||
                        loaded.contextWindow !== target.contextWindow)
                        throw new ScheduleError('LM Studio 未确认请求的实例、上下文或空闲时限，已停止调度。');
                    this.owned.set(id, { key: target.key, lastUsed: Date.now(), reloadMs: Date.now() - started });
                    return loaded;
                }
                if (!state.pool) {
                    state.pool = new Set(rows.filter((r) => this.allowed(r)).map(identity));
                    state.observed = rows;
                }
                else {
                    // Never expand a request's finite pool when a new model appears.
                    state.observed = state.observed?.filter((r) => rows.some((i) => identity(r) === identity(i)));
                }
                state.failed = true;
                continue;
            }
            await this.estimates(target, rows, state, signal);
            check();
            const candidate = this.choose(target, rows, state);
            if (!candidate) {
                const blocked = rows.some((r) => state.pool.has(identity(r)) &&
                    this.allowed(r) &&
                    (this.demand.has(r.key) ||
                        (r.queued ?? 0) > 0 ||
                        (!idle(r) && !['unknown', 'error'].includes(r.status))));
                if (blocked)
                    return;
                const names = rows.map((r) => r.key).join('、') || '无其他模型';
                throw new ScheduleError('LM Studio 资源不足，无法继续安全回收。当前占用：' + names);
            }
            const latest = await this.runtime.inspect(target.key);
            check();
            if (freed(latest) || latest.some((i) => i.key === target.key)) {
                state.failed = false;
                continue;
            }
            const victim = latest.find((i) => i.id === candidate);
            if (!victim || this.choose(target, latest, state) !== candidate)
                return;
            await this.runtime.unload(candidate, () => {
                // Credential resolution can yield. Recheck local work immediately
                // before sending the unload, with no further await on the caller side.
                check();
                if (this.demand.has(victim.key) || !this.allowed(victim))
                    throw new ScheduleError('实例已被占用或保护，已取消回收。');
            });
            state.tried.add(candidate);
            this.owned.delete(candidate);
            state.failed = false;
        }
    }
}
