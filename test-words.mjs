// node test-words.mjs：界面上的字有没有漏翻成英文。只读文件，不开服务。
// 页面里的中文都要包 zh，每句在 en.json 里都要有英文，{} 要一样多，en.json 里不留没人用的。后端会给人看的句子也查。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const me = fileURLToPath(import.meta.url), root = path.dirname(me)
if (!process.execArgv.includes('--expose-internals')) // 读代码用 Node 自带的解析器，要带上这个开关
  process.exit(spawnSync(process.execPath, ['--expose-internals', me], { stdio: 'inherit' }).status ?? 1)
const require = createRequire(import.meta.url)
const { parse } = require('internal/deps/acorn/acorn/dist/acorn'), { fullAncestor } = require('internal/deps/acorn/acorn-walk/dist/walk')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')
const HAN = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
const EN = JSON.parse(read('en.json'))
const used = new Set(), wrong = []
const found = (key, where) => {
  if (used.has(key)) return
  used.add(key)
  if (!(key in EN)) wrong.push(`没翻译    ${where}  ${key}`)
}
const holes = s => s.split('{}').length

// ---------- 页面 ----------
const TABLES = ['STATE', 'TABS', 'PHASE_LABEL', 'OFFLINE', 'PRESET'] // 先存着，用的时候才取词
const TO_AGENT = ['NOTE_RULE', 'rawNoteLines', 'placeLine', 'handoffText', 'TONGUE', 'REPLY', 'plain', 'quote', 'past', 'missed', 'prompt'] // 说给 Agent 听的，一直是中文
const FOLDERS = ['完整版', '其他素材', '记录', '大纲'] // 文件夹名和地址里的字
const text = n => n.type === 'Literal' && typeof n.value === 'string' ? n.value : n.type === 'TemplateLiteral' ? n.quasis.map(q => q.value.cooked).join('{}') : ''
const nameOf = n => n.type === 'VariableDeclarator' || n.type === 'FunctionDeclaration' ? n.id.name : ''
function kind(file, t, up) { // word：要翻。skip：不用翻。bare：该包 zh 没包
  const p = up[0], names = up.map(nameOf)
  if (p.type === 'TaggedTemplateExpression' && p.tag.name === 'zh') return 'word'
  if (p.type === 'CallExpression' && p.callee.name === 'zh') return p.arguments.length > 1 ? 'noted' : 'word'
  if (names.some(n => TABLES.includes(n))) return 'word'
  if (names.some(n => TO_AGENT.includes(n)) || p.type === 'CallExpression' && p.callee.name === 'whole') return 'skip'
  if (file === 'player.js' && (names.includes('label') || names.includes('modelLogo'))) return 'skip' // 「发给 Agent」那段话里的，和认模型名字用的
  if (p.type === 'ArrayExpression') { // 设置里的外观和语言、交接单里数了几样
    if (t === '中文') return 'skip'
    if (['浅色', '深色', '跟随系统'].includes(t) || up[1].type === 'ArrayExpression' && ['原片', '评论'].includes(t)) return 'word'
  }
  if (FOLDERS.includes(t) && (p.type === 'BinaryExpression' || p.type === 'CallExpression' && (p.callee.name === 'go' || p.callee.property?.name === 'includes'))) return 'skip'
  if (p.type === 'BinaryExpression' && (t === '这个文件夹已经有了' || t === '改这 {} 条')) return 'skip' // 跟后端的原话、记录里的原话比
  const prop = up.find(n => !['ConditionalExpression', 'LogicalExpression'].includes(n.type))
  if (prop.type === 'Property' && prop.key.name === 'text' || p.type === 'LogicalExpression' && t === '剪这一章') return 'skip' // 存进对话记录、发给 Agent 的
  return 'bare'
}
for (const file of ['index.html', 'raw.js', 'player.js', 'chat.js']) {
  const all = read(file)
  const parts = file.endsWith('.html') ? [...all.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => [m.index + m[0].indexOf(m[1]), m[1]]) : [[0, all]]
  for (const [from, code] of parts) {
    const top = all.slice(0, from).split('\n').length - 1
    fullAncestor(parse(code, { ecmaVersion: 'latest', locations: true }), (n, _, chain) => {
      const t = text(n), where = `${file}:${top + n.loc.start.line}`
      if (!HAN.test(t)) return
      const up = chain.slice(0, -1).reverse(), k = kind(file, t, up)
      if (k === 'word') found(t, where)
      else if (k === 'noted' && up[0].arguments[0] === n) found(`${t}（${text(up[0].arguments[1])}）`, where)
      else if (k === 'bare') wrong.push(`没包 zh   ${where}  ${t}`)
    })
  }
  const html = file.endsWith('.html') && all.replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>/g, '')
  if (html && HAN.test(html)) wrong.push(`没包 zh   ${file} 的标签里有中文`)
}
const pageWords = used.size

// ---------- 后端：照旧说中文，由页面和系统菜单查同一本词典 ----------
const NAMES = new Set(['原片', '封面', '草稿', '记录', '素材', '完整版', '剪辑工程', '剪辑工程-', '剪辑工程-{}', '工作台', '剪辑标准', '小吉', '小双-3D', '未存评论', '删掉的评论', '看图上的标记', '剪辑标准/SKILL.md', '已删除.json',
  'Library/Caches/视频工作台', 'Library/Caches/视频工作台/未存评论', '已被替换的未存成片']) // 硬盘上的名字
const TESTING = /DESK_|^演示|^测试|请使用独立的|^测试请|\[已隐藏\]|CuTable 正在运行|缺少 HOME|脚本没有返回 JSON|快照|PNG 编码失败|需要 macOS 11|视频工作台 http/ // 只有测试和终端里看得到
const TO_AGENT_FILES = ['brief.rs', 'reports.rs', 'tools.rs'], TESTS = /_tests\.rs$|^driver\.rs$/
const SHOWN = /(?:\b(?:bad|other|conflict)\(\s*(?:\d+,\s*)?|\bErr\(|\bFailed\(|\bSome\(|"(?:text|error|message|why|detail)":\s*|\brecord\([^;]*?|\(\s*"(?:quota|auth|network|crash|other|look|edit|web)",\s*)&?(?:format!\(\s*)?$/ // 对话那三个文件里提示词多，只看报错和对话里的状态
function backend(file, t, where) {
  const key = t.replace(/\{[^{}]*\}/g, '{}').replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/：$/, '：{}')
  if (!/[\u4e00-\u9fff]/.test(key) || NAMES.has(key) || TESTING.test(key) || /[\\^$]/.test(key)) return
  found(key, where)
}
const rust = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(f => f.isDirectory() ? rust(dir + '/' + f.name) : f.name.endsWith('.rs') ? [dir + '/' + f.name] : [])
for (const file of [...rust('cutable/src'), 'cutable/native.m']) {
  const base = path.basename(file)
  if (TESTS.test(base) || TO_AGENT_FILES.includes(base)) continue
  const code = read(file).split('#[cfg(test)]\nmod')[0].replace(/^\s*\/\/.*$/gm, s => ' '.repeat(s.length))
  for (const m of code.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
    const before = code.slice(Math.max(0, m.index - 160), m.index)
    if (/\be?println!\(\s*$|\bassert\w*!\([^;]*$/.test(before)) continue
    if (['chat.rs', 'tree.rs', 'pics.rs'].includes(base) && !SHOWN.test(before)) continue
    backend(file, m[1], `${file}:${code.slice(0, m.index).split('\n').length}`)
  }
}
for (const file of ['server.mjs', 'cutable/history.mjs'])
  fullAncestor(parse(read(file), { ecmaVersion: 'latest', sourceType: 'module', locations: true }), n => { if (text(n)) backend(file, text(n), `${file}:${n.loc.start.line}`) })

// ---------- 词典 ----------
for (const [key, en] of Object.entries(EN)) {
  if (!used.has(key)) wrong.push(`没人用    en.json  ${key}`)
  if (typeof en !== 'string' || HAN.test(en.replace(/“(?:原片|完整版|工作台)”/g, '').replace(key === '第 {}/{} 条　{}' ? '　' : '', ''))) wrong.push(`英文里有中文  ${key} → ${en}`)
  else if (en.split('|').some(s => holes(s) !== holes(key))) wrong.push(`{} 不一样多  ${key} → ${en}`)
}
for (const x of wrong) console.log(x)
console.log(wrong.length ? `${wrong.length} 处要改` : `都有英文：页面 ${pageWords} 句，后端 ${used.size - pageWords} 句`)
process.exit(wrong.length ? 1 : 0)
