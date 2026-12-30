import test from 'node:test'
import assert from 'node:assert/strict'
import { dailyRequest } from '../lib/daily.js'

const text = text => ({ type: 'text', text })
const user = s => ({role:'user', source:{kind:'user'}, content:[text(s)]})
const tool = name => ({name})
const payload = question => ({
  tools: ['bash','read','edit','custom','skill','comfy_status','novel_books','paper','literature_search',
    'mcp__notion__load_tools','session_search','web_search','terminal_list','subagent',
    ...Array.from({length:30},(_,i)=>'comfy_'+i)].map(tool),
  messages: [{role:'system',content:[text('Keep workspace rules'),text('### On-demand tools from MCP server notion\nCatalog'),text('# ComfyUI\n本机 ComfyUI 在 localhost')]},
    user(question),{role:'user',source:{kind:'skill-catalog'},content:[text('小说 绘图 文献 Notion')]}],
  maxTokens:4096
})
const names = x => dailyRequest(x).tools.map(t=>t.name)
test('daily requests preserve core, unknown tools, limits and host history',()=>{
 const x=payload('你好，查看本机硬件')
 const prev=structuredClone(x)
 const result=dailyRequest(x)
 assert.deepEqual(names(x),['bash','read','edit','custom','skill'])
 assert.deepEqual(result.messages[0].content,[text('Keep workspace rules')])
 assert.equal(result.messages[2],x.messages[2])
 assert.equal(result.maxTokens,4096)
 assert.deepEqual(x,prev)
})
test('specialist requests and follow-ups use only offered tools',()=>{
 for(const [prompt,expected] of [['从书库查章节','novel_books'],['read a PDF','paper'],['检索论文','literature_search'],['画一张图','comfy_status'],['Notion 周报','mcp__notion__load_tools'],['session history','session_search'],['用终端','terminal_list'],['web search','web_search'],['并行任务','subagent']]){
  const x=payload(prompt)
  x.messages.push(user('继续'))
  assert(names(x).includes(expected))
  assert(!names(x).includes('not_provided'))
 }
})
test('keep past and newly loaded calls and separate instruction blocks',()=>{
 const x=payload('继续')
 x.messages.push({role:'assistant',content:[{type:'tool-call',name:'comfy_status'}]})
 x.tools.push(tool('mcp__notion__search'))
 assert(names(x).includes('comfy_status'))
 assert(names(x).includes('mcp__notion__load_tools'))
 assert.deepEqual(dailyRequest(x).messages,x.messages)
})
test('pass through custom small menus, explicit full requests and pinned calls',()=>{
 for(const x of [payload('使用完整工具'),{...payload('hi'),tools:[tool('read')]},{...payload('hi'),toolChoice:'required'},{...payload('hi'),messages:[]}]){
  assert.equal(dailyRequest(x),x)
 }
})
