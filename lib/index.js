import { installDaily } from './early.js';
import z from '@deepseek-ai/schemastery';
import { catalog, object, defaultKey, defaultUrl, localURL, modelPolicies, provider, } from './catalog.js';
import { LocalAdapter, credential } from './adapter.js';
import { editedOverrides, register, revision, UserError } from './settings.js';
import { Scheduler } from './scheduler/scheduler.js';
import { LMStudioRuntime } from './scheduler/runtime.js';
import { cliAvailable, connectionDraft, connectionError, readCatalog, } from './connection.js';
export const name = 'lmstudio';
export const inject = ['llm'];
export const Config = z.object({
    dailyTools: z.boolean().default(false),
    baseURL: z.string().default(defaultUrl).volatile(),
    useCredential: z.boolean().default(true).volatile(),
    apiKeyEnv: z.string().role('credential-ref').default(defaultKey).volatile(),
    scheduler: z
        .object({
        enabled: z.boolean().default(false),
        waitSeconds: z.number().default(60),
        graceSeconds: z.number().default(15),
        budgetMiB: z.number(),
        footprintsMiB: z.dict(z.number()),
    })
        .default({})
        .volatile(),
    overrides: z
        .dict(z.object({
        name: z.string(),
        eviction: z.string(),
        enabled: z.boolean(),
        contextWindow: z.number(),
        maxTokens: z.number(),
        defaultEffort: z.string(),
    }))
        .default({})
        .volatile(),
});
export function apply(ctx, config) {
    const connection = () => ({
        url: localURL(config.baseURL.get()),
        ref: config.apiKeyEnv.get(),
        useCredential: config.useCredential.get(),
    });
    let current = connection();
    let source = { data: { models: [] }, defaults: [] };
    let models = [];
    if (config.dailyTools)
        installDaily(ctx, (id) => models.some((m) => m.id === id && m.enabled && m.toolUse));
    let lastOverrides;
    let status;
    let next = 0;
    let binding;
    let inFlight;
    let editing = false;
    const adapter = new LocalAdapter(ctx, ensure);
    const registration = ctx.llm.registerAdapter([provider], adapter);
    const policy = (key) => config.overrides.get()[key]?.eviction ?? 'auto';
    function bind(c, options) {
        const token = async () => {
            if (c !== current)
                throw new UserError('连接已变更，请重新提交请求。', 409);
            return c.useCredential ? credential(ctx, c.ref) : '';
        };
        return {
            dailyTools: config.dailyTools,
            url: c.url,
            token,
            scheduler: options.enabled
                ? new Scheduler(new LMStudioRuntime(c.url, token), options, policy)
                : undefined,
        };
    }
    binding = bind(current, config.scheduler.get());
    function publish(force = false) {
        const overrides = config.overrides.get();
        const entries = catalog(source.data, overrides);
        lastOverrides = overrides;
        if (!force && JSON.stringify(entries) === JSON.stringify(models))
            return;
        models = entries;
        adapter.update(entries, binding);
        registration.replace([provider]);
    }
    function accept(listing, force = false) {
        source = listing;
        status = undefined;
        next = Date.now() + 30000;
        publish(force);
    }
    async function discover() {
        const generation = binding;
        try {
            const listing = await readCatalog(generation.url, await generation.token());
            if (generation === binding)
                accept(listing);
        }
        catch (error) {
            if (generation === binding) {
                next = Date.now() + 2500;
                status = connectionError(error);
            }
        }
    }
    function ensure(force = false) {
        if (inFlight)
            return inFlight;
        if (editing)
            return Promise.resolve();
        if (!force && Date.now() < next) {
            if (lastOverrides !== config.overrides.get())
                publish();
            return Promise.resolve();
        }
        return (inFlight = discover().finally(() => {
            inFlight = undefined;
        }));
    }
    ctx.on('internal/config', (fiber, nextConfig) => {
        const raw = nextConfig();
        if (fiber.entry?.options.name !== '@deepseek-ai/dsh-compaction-basic')
            return raw;
        return modelPolicies(raw, new Set([...Object.keys(config.overrides.get()), ...models.map((m) => m.id)]));
    });
    ctx.inject(['settings', 'connection'], (server) => {
        const id = ctx.fiber.entry?.options.id ?? name;
        server.effect(() => server.settings.configure({ auto: false }, ctx.fiber), 'lmstudio: settings');
        const serial = () => server.settings.describe({ redactSecrets: true }).find((d) => d.ns === id)?.revision;
        async function state(rev, notice = '') {
            const defaults = new Map(source.defaults.map((row) => [row.id, row]));
            const configured = !!(await ctx.get('credentials')?.resolve(current.ref))?.value;
            return {
                baseURL: current.url,
                schedulerEnabled: !!binding.scheduler,
                cliAvailable: await cliAvailable(),
                useCredential: current.useCredential,
                hasCredential: configured,
                online: !status,
                offlineCode: status?.offlineCode,
                models: models.map((row) => ({ ...row, defaults: defaults.get(row.id) })),
                message: status?.message ?? notice,
                revision: revision(models, config.overrides.get(), rev),
            };
        }
        register(server, async (action, input) => {
            await ensure(['status', 'refresh', 'test'].includes(action));
            const rev = serial();
            if (action !== 'save' && action !== 'connect')
                return state(rev ?? 0, action === 'test' ? '连接成功。' : '');
            if (rev === undefined)
                throw new UserError('当前配置不可编辑', 503);
            if (editing)
                throw new UserError('设置正在更新', 409);
            editing = true;
            async function persist(values) {
                try {
                    await server.settings.mutate(id, Object.entries(values).map(([key, value]) => ({ op: 'set', path: [key], value })), rev);
                }
                catch (error) {
                    if (serial() !== rev)
                        throw new UserError('设置已变化，请刷新', 409);
                    throw error;
                }
            }
            try {
                const before = await state(rev);
                if (action === 'connect') {
                    const { ref, key, url, useCredential } = connectionDraft(input, before, current);
                    const store = ctx.get('credentials');
                    if (key && !store)
                        throw new UserError('当前 DSH 未提供凭据存储', 503, 'auth');
                    const previous = await store?.resolve(ref);
                    const probeKey = useCredential
                        ? (key ?? (url === current.url ? previous?.value : '') ?? '')
                        : '';
                    const listing = await readCatalog(url, probeKey).catch((error) => {
                        throw connectionError(error);
                    });
                    if (serial() !== rev)
                        throw new UserError('设置已变化', 409);
                    if (key)
                        await store.set(ref, key);
                    try {
                        await persist({ baseURL: url, useCredential, apiKeyEnv: ref });
                    }
                    catch (error) {
                        if (key) {
                            if (previous?.source === 'file')
                                await store.set(ref, previous.value);
                            else
                                await store.unset(ref);
                        }
                        throw error;
                    }
                    if (current.url !== url ||
                        current.ref !== ref ||
                        current.useCredential !== useCredential) {
                        current = connection();
                        binding = bind(current, config.scheduler.get());
                    }
                    accept(listing, true);
                }
                else {
                    const nextOverrides = editedOverrides(input, before, config.overrides.get());
                    const enabled = object(input) && typeof input.schedulerEnabled === 'boolean'
                        ? input.schedulerEnabled
                        : before.schedulerEnabled;
                    const values = { overrides: nextOverrides };
                    const changed = enabled !== before.schedulerEnabled;
                    if (changed) {
                        if (enabled && !before.cliAvailable)
                            throw new UserError('未安装 LM Studio CLI', 400, 'cli');
                        values.scheduler = { ...config.scheduler.get(), enabled };
                    }
                    await persist(values);
                    if (changed)
                        binding = bind(current, config.scheduler.get());
                    publish(changed);
                }
                return state(serial() ?? 0, '设置已保存。');
            }
            finally {
                editing = false;
            }
        });
    });
}
