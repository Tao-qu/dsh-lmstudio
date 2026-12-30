import { continuation, full, makeSelector, project } from './select.js';
export const findName = 'lmstudio_find_tools';
export function userText(m) {
    if (m?.role !== 'user' || (m.source && m.source.kind !== 'user') || !Array.isArray(m.content))
        return '';
    const q = m.content
        .filter((p) => p.type === 'text')
        .map((p) => p.text ?? '')
        .join('\n')
        .trim();
    return q.startsWith('<system-reminder>') ? '' : q;
}
export function standard(tools) {
    return (tools.length >= 40 &&
        tools.some((t) => t.name === 'bash') &&
        tools.some((t) => t.name === 'read') &&
        !tools.some((t) => t.name === 'run_code'));
}
export function keepGuide(text, omitted) {
    const match = /^### On-demand tools from MCP server (notion|obsidian|zotero)\n/.exec(text);
    if (match)
        return !omitted('mcp__' + match[1] + '__');
    if (text.startsWith('# ComfyUI\n本机 ComfyUI 在 '))
        return !omitted('comfy_');
    if (text.startsWith('【小说写作助手】已挂载 novel_'))
        return !omitted('novel_');
    return true;
}
// Fallback for older hosts and profiles whose host registry is already occupied.
export function dailyRequest(request) {
    const { messages, tools } = request;
    if (!messages?.length ||
        !tools ||
        request.toolChoice ||
        !tools.every((t) => t && typeof t.name === 'string') ||
        !messages.every((m) => Array.isArray(m.content)))
        return request;
    const offered = tools;
    if (!standard(offered) || offered.some((t) => t.name === findName))
        return request;
    let intent = '';
    const used = new Set();
    for (const m of messages) {
        const q = userText(m);
        if (q) {
            if (!continuation(q)) {
                used.clear();
                intent = '';
            }
            intent = (intent + '\n' + q).slice(-4096);
        }
        for (const p of m.content) {
            if (p.type === 'tool-addition' || p.type === 'tool-removal')
                return request;
            if (p.toolName)
                used.add(p.toolName);
            if (p.type === 'tool-call' && p.name)
                used.add(p.name);
        }
    }
    if (!intent || full.test(intent))
        return request;
    const picked = makeSelector(offered)(intent);
    for (const n of used)
        picked.add(n);
    const retained = project(offered, picked);
    if (retained.length === tools.length)
        return request;
    const omitted = (prefix) => offered.some((t) => t.name.startsWith(prefix)) &&
        !retained.some((t) => t.name.startsWith(prefix));
    return {
        ...request,
        tools: retained,
        messages: messages.map((m) => {
            if (m.role !== 'system')
                return m;
            const content = m.content.filter((p) => p.type !== 'text' || !p.text || keepGuide(p.text, omitted));
            return content.length && content.length !== m.content.length ? { ...m, content } : m;
        }),
    };
}
