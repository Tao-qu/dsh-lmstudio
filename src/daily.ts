// Reduce the local wire payload only. DSH retains the original history, permissions,
// tool implementations and attachment references. Unknown plugins pass through.
type Part = { type: string; text?: string; name?: string; toolName?: string }
type Message = { role: string; source?: { kind?: string }; content: Part[] }
type Tool = { name: string; deferLoading?: boolean }
type Input = { tools?: unknown[]; messages?: Message[]; toolChoice?: unknown }

const families: [RegExp, RegExp][] = [
  [/^comfy_/, /comfy|anima|krea|插画|绘图|生图|出图|修图|画一|生成.{0,8}(图片|图像|海报)|image (edit|generation)/i],
  [/^novel_/, /小说|书库|章节|人物卡|伏笔|分镜|设定集|续写|novel|chapter|story bible/i],
  [/^literature_/, /文献|论文|检索|期刊|arxiv|openreview|papers?\b|literature|bibliograph/i],
  [/^paper$/, /文献|论文|pdf|latex|\.tex\b|papers?\b|期刊/i],
  [/^mcp__notion__/, /notion|周报|研究随想|实验记录/i],
  [/^mcp__obsidian__/, /obsidian|双链|知识库|vault/i],
  [/^mcp__zotero__/, /zotero|文献库|引文|引用|bibtex|citation/i],
  [/^(list_mcp_|read_mcp_)/, /mcp|资源列表/i],
  [/^(terminal_|user_terminal_|job_)/, /终端|后台|进程|日志|启动|服务|terminal|process|server|background|job\b/i],
  [/^(subagent|list_agents|list_subagent_models|send_message|wait_agent)/, /agent|委派|并行|分工|协作|代理|智能体|delegate/i],
  [/^(create_goal|get_goal|update_goal|schedule_)/, /目标|定时|自动化|计划任务|每天|每周|提醒|schedule|goal|remind/i],
  [/^(cordis_|plugin_manager|load_workspace_dependencies)/, /插件|依赖|dsh|cordis|plugin|dependencies/i],
  [/^cua_/, /浏览器|网页操作|桌面|点击|电脑操作|截屏|截图|browser|click|desktop|screenshot/i],
  [/^session_/, /会话|历史|上次|之前|聊天记录|对话记录|session|history|previous/i],
  [/^web_/, /https?:|联网|搜索|查找|查询|网上|网页|最新|天气|新闻|检索|web|search|online|look up/i],
]

export function dailyRequest<T extends Input>(request: T): T {
  const { messages, tools } = request
  if (!messages?.length || !tools || tools.length < 40 || request.toolChoice ||
      !tools.every(t => t && typeof (t as Tool).name === 'string') ||
      !messages.every(m => Array.isArray(m.content))) return request
  const offered = tools as Tool[]
  const names = new Set(offered.map(t => t.name))
  if (!names.has('bash') || !names.has('read')) return request
  const turns: string[] = []
  const used = new Set<string>()
  for (const m of messages) {
    if (m.role === 'user' && (!m.source || m.source.kind === 'user')) {
      const text = m.content.filter(p => p.type === 'text').map(p => p.text ?? '').join('\n')
      if (text && !text.startsWith('<system-reminder>')) turns.push(text)
    }
    for (const p of m.content) {
      if (p.toolName) used.add(p.toolName)
      if (p.type === 'tool-call' && p.name) used.add(p.name)
    }
  }
  if (!turns.length) return request
  const intent = turns.slice(-3).join('\n')
  if (/完整工具|全部工具|所有工具|all tools|full tool(set| list)/i.test(intent)) return request
  const inactive = families.filter(([prefix, hint]) =>
    !hint.test(intent) && !offered.some(t => prefix.test(t.name) &&
      (used.has(t.name) || intent.includes(t.name) ||
       (t.name.startsWith('mcp__') && !t.name.endsWith('__load_tools')))))
  const retained = offered.filter(t => t.deferLoading || !inactive.some(([prefix]) => prefix.test(t.name)))
  if (retained.length === tools.length) return request
  const omitted = (prefix: string) => offered.some(t => t.name.startsWith(prefix)) &&
    !retained.some(t => t.name.startsWith(prefix))
  // Match only standalone host catalog blocks, never user content or workspace rules.
  function keep(p: Part) {
    if (p.type !== 'text' || !p.text) return true
    const match = /^### On-demand tools from MCP server (notion|obsidian|zotero)\n/.exec(p.text)
    if (match) return !omitted('mcp__' + match[1] + '__')
    if (p.text.startsWith('# ComfyUI\n本机 ComfyUI 在 ')) return !omitted('comfy_')
    if (p.text.startsWith('【小说写作助手】已挂载 novel_')) return !omitted('novel_')
    return true
  }
  return { ...request, tools: retained, messages: messages.map(m => {
    if (m.role !== 'system') return m
    const content = m.content.filter(keep)
    return content.length && content.length !== m.content.length ? { ...m, content } : m
  }) }
}
