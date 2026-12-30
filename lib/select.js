import { indexTools } from './rank.js';
// Hints nominate individual actions. They never authorize or execute them.
const actions = [
    [
        /预印本|文献|论文|研究进展|最近.{0,5}文章|arxiv|openreview|papers?\b|literature/i,
        'literature_search literature_sources paper',
    ],
    [/pdf|latex|\.tex\b|阅读器/i, 'paper'],
    [/检索来源|数据源|检索源/, 'literature_sources'],
    [/bibtex|导出.{0,8}(检索|引用|文献)/i, 'literature_export'],
    [/zotero|文献库|引文/i, 'mcp__zotero__load_tools literature_zotero'],
    [
        /notion|^(?!.*(?:飞书|腾讯会议|obsidian)).*(?:周报|研究随想|实验记录)/i,
        'mcp__notion__load_tools',
    ],
    [/obsidian|双链|知识库|vault/i, 'mcp__obsidian__load_tools'],
    [/小说|书库|章节|人物卡|伏笔|续写|novel|chapter/i, 'novel_books novel_chapters novel_read'],
    [/前后.{0,6}矛盾|连续性|设定冲突|continuity/i, 'novel_continuity_check novel_read'],
    [/新章节|续写|下一章/, 'novel_new_chapter novel_chapter_brief novel_draft'],
    [/文风|风格特点/, 'novel_style_report novel_style_check'],
    [
        /comfy|anima|krea|绘图|生图|出图|修图|插画|画一|图片|工作流|image generation/i,
        'comfy_status comfy_inspect',
    ],
    [
        /生图|出图|绘图|修图|生成.{0,10}(图|海报)|画一|插画|提交.{0,8}工作流|取回.{0,8}图|image generation/i,
        'comfy_run comfy_result',
    ],
    [/放大|upscale/i, 'comfy_upscale'],
    [
        /终端(?!速度)|terminal(?! velocity)/i,
        'terminal_list terminal_open terminal_send terminal_read terminal_close',
    ],
    [/后台|任务.{0,6}输出|job\b/i, 'job_output job_list'],
    [/会话|对话记录|聊天记录|session|history/i, 'session_search session_event_read'],
    [/网页|联网|搜索|最新|天气|新闻|https?:|search|online|look up/i, 'web_search web_fetch'],
    [/浏览器|点击|桌面操作|截图|browser|click|screenshot/i, 'cua_run_code'],
    [/委派|并行|子代理|子智能体|subagent|delegate/i, 'subagent list_agents wait_agent send_message'],
    [
        /定时|自动化|每天|每周|提醒|schedule|remind/i,
        'schedule_list schedule_create schedule_view schedule_edit',
    ],
    [/插件|plugin|cordis/i, 'plugin_manager cordis_inspect'],
    [/目标|goal\b/i, 'create_goal update_goal get_goal'],
    [/mcp\b/i, 'list_mcp_resources list_mcp_resource_templates read_mcp_resource'],
];
export const full = /完整工具|全部工具|所有工具|\ball tools\b|\bfull tool(set| list)\b/i;
const family = /^(?:comfy_|literature_|novel_|terminal_|user_terminal_|job_|session_|mcp__|web_|cua_|schedule_|subagent|list_agents|list_subagent_models|send_message|wait_agent|cordis_|plugin_manager|load_workspace_dependencies|list_mcp_|read_mcp_|(?:create|update|get)_goal|paper$)/;
const plain = /^(你好|您好|嗨|早安|谢谢|晚安|hello|hi)[!！。，, .？?]*$/i;
const writing = /润色|改写|翻译|改短|写(?!的|完的|过的|好的).{0,8}(散文|故事|文案|短文|邮件|小说)|rewrite|translate|polish/i;
const external = /文件|附件|保存|读[取入]|打开|联网|书库|notion|zotero|obsidian|https?:|\.\w{2,5}\b/i;
export function continuation(s) {
    return /^(继续|接着|然后|再|刚才|上面|前面|这[些个篇本张]|那[些个篇本张]|改成|换成|第二|下一|取回|continue\b|go on\b|now (?:do|use) that)/i.test(s.trim());
}
export function makeSelector(tools) {
    const index = indexTools(tools);
    const ids = new Set(tools.map((t) => t.name));
    const size = new Map(tools.map((t) => [
        t.name,
        JSON.stringify({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
        }).length,
    ]));
    return (input, discovery = false) => {
        const q = input.trim();
        const named = new Set(q.match(/[a-zA-Z][a-zA-Z0-9_-]*/g)?.filter((n) => ids.has(n)) ?? []);
        if (!discovery && !named.size && (plain.test(q) || (writing.test(q) && !external.test(q))))
            return new Set();
        if (discovery && named.size && named.has(q))
            return new Set([q]);
        const hints = new Set(actions.filter(([r]) => r.test(q)).flatMap(([, list]) => list.split(' ')));
        const related = /工作流|检索|预印|文献|数据源|放大|章节|书库|人物|矛盾|图像|海报|绘制|提醒|引用|导出|会议记录|附件|引用库|检阅|笔记|排程/;
        if (!discovery && !hints.size && !related.test(q))
            return named;
        // A generic word such as "查看" must not pull in tools from unrelated plugins.
        const group = (n) => n.startsWith('mcp__') ? n.split('__').slice(0, 2).join('__') : n.split('_')[0];
        const domains = new Set([...hints].map(group));
        const scores = index(q);
        const rank = (n) => (named.has(n) ? 10000 : 0) + (hints.has(n) ? 12 : 0) + (scores.get(n) ?? 0);
        const sorted = tools
            .filter((t) => !t.deferLoading &&
            (discovery || (family.test(t.name) && (!domains.size || domains.has(group(t.name))))))
            .map((t) => t.name)
            .filter((n) => named.has(n) ||
            hints.has(n) ||
            (scores.get(n) ?? 0) >= (discovery ? 1 : hints.size ? 6 : 3))
            .sort((a, b) => rank(b) - rank(a));
        const chosen = new Set(named);
        let budget = 12000; // soft JSON-character bound for automatic specialist additions
        for (const name of sorted) {
            if (chosen.size >= (discovery ? 5 : hints.size ? 7 : 3))
                break;
            const cost = size.get(name) ?? 0;
            if (chosen.has(name) || (!discovery && chosen.size && cost > budget && !hints.has(name)))
                continue;
            chosen.add(name);
            budget -= cost;
        }
        return chosen;
    };
}
export function project(tools, picked) {
    for (const t of tools) {
        const server = /^mcp__(.+?)__/.exec(t.name);
        if (server && !t.deferLoading && !t.name.endsWith('__load_tools'))
            picked.add('mcp__' + server[1] + '__load_tools');
    }
    return tools.filter((t) => !family.test(t.name) ||
        t.deferLoading ||
        picked.has(t.name) ||
        // A server may register these dynamically between discovery and the next step.
        (t.name.startsWith('mcp__') && !t.name.endsWith('__load_tools')));
}
