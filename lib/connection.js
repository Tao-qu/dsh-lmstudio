import { createHash } from 'node:crypto';
import { access, constants } from 'node:fs/promises';
import { catalog, localURL, object, safeString } from './catalog.js';
import { UserError } from './settings.js';
import { cliPath } from './scheduler/runtime.js';
export async function cliAvailable() {
    return access(cliPath(), constants.X_OK).then(() => true, () => false);
}
// A changed origin never gets a credential borrowed from a different origin.
// The browser cannot name arbitrary credential slots in the DSH store.
export function connectionDraft(data, state, current) {
    if (!object(data) || typeof data.baseURL !== 'string' || typeof data.useCredential !== 'boolean')
        throw new UserError('请填写本地服务地址');
    if (data.revision !== state.revision)
        throw new UserError('连接设置已变化', 409);
    let url;
    try {
        url = localURL(data.baseURL.trim());
    }
    catch {
        throw new UserError('只支持本机 HTTP 地址', 400, 'network');
    }
    const useCredential = data.useCredential;
    const key = useCredential ? data.apiKey : undefined;
    if (key !== undefined && (!safeString(key) || key.length > 4096 || !/^\S+$/.test(key)))
        throw new UserError('无效的 LM Studio 密钥', 400, 'auth');
    const moved = url !== current.url;
    if (moved && useCredential && state.hasCredential && !key)
        throw new UserError('变更服务地址请重新输入密钥', 400, 'auth');
    const ref = moved
        ? 'DSH_LMSTUDIO_' + createHash('sha256').update(url).digest('hex').slice(0, 16).toUpperCase()
        : current.ref;
    return { url, ref, key, useCredential };
}
export function connectionError(error) {
    if (error instanceof UserError)
        return error;
    if (error instanceof Error && error.name === 'TimeoutError')
        return new UserError('服务响应超时。', 504, 'timeout');
    return new UserError('无法连接 LM Studio，请检查本地服务。', 503, 'network');
}
export async function readCatalog(url, key) {
    const response = await fetch(new URL('/api/v1/models', url), {
        headers: key ? { Authorization: 'Bearer ' + key } : {},
        signal: AbortSignal.timeout(4000),
        redirect: 'error',
    });
    if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403].includes(response.status))
            throw new UserError('认证失败，请检查 LM Studio 密钥。', 401, 'auth');
        throw new UserError('无法读取模型列表，HTTP ' + response.status, 502, 'catalog');
    }
    try {
        const data = await response.json();
        const defaults = catalog(data, {});
        return { data, defaults };
    }
    catch {
        throw new UserError('响应不是 LM Studio 模型目录。', 502, 'catalog');
    }
}
