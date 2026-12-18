// 视频工作台：一个文件的本机服务，没有依赖。
// 真正的内容都在文件夹里（原片、剪辑工程、大纲），这里只负责扫描和显示。
// videos.json 只记文件夹里看不出来的东西：标题、是不是做完了、审片链接。
import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawn, execFile } from 'node:child_process'

const HERE = import.meta.dirname
const ROOT = fs.realpathSync(process.env.DESK_ROOT || path.dirname(HERE))
const DATA = process.env.DESK_DATA || path.join(HERE, 'videos.json')
const CACHE = path.join(os.homedir(), 'Library/Caches/视频工作台')
const PORT = Number(process.env.PORT || 4400)
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`])
const ENV = {
  ...process.env,
  PATH: [process.env.DESK_BIN, path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', process.env.PATH]
    .filter(Boolean).join(':'),
}

const MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.aifc': 'audio/mp4', '.aif': 'audio/mp4', '.aiff': 'audio/mp4',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
}
const isVideo = n => /\.(mp4|m4v|mov|webm)$/i.test(n)
const isAudio = n => /\.(m4a|mp3|wav|aifc?|aiff)$/i.test(n)
const kindOf = n => isVideo(n) ? 'video' : isAudio(n) ? 'audio' : /\.(png|jpe?g|webp|gif)$/i.test(n) ? 'image' : 'other'

class Bad extends Error { constructor(msg, code = 400) { super(msg); this.code = code } }

// ---------- 档案 ----------
const TRASH = path.join(path.dirname(DATA), '已删除.json')
async function save(file, list) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    await fsp.writeFile(tmp, JSON.stringify(list, null, 2) + '\n', { flag: 'wx', flush: true })
    await fsp.rename(tmp, file)
  } finally { await fsp.rm(tmp, { force: true }) }
}
function batch({ ids }) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(x => typeof x !== 'string' || !x.trim()) || new Set(ids).size !== ids.length)
    throw new Bad('请选 1 到 200 支视频，编号不能为空或重复')
  return ids
}
async function selected(list, ids) {
  const all = await withFolders([...list])
  return ids.map(id => {
    const v = all.find(x => x.id === id)
    if (!v) throw new Bad('找不到视频：' + id, 404)
    return v
  })
}
function putBack(list, { video, index, next, prev }) { // 删掉的记录放回原来的位置
  const right = list.findIndex(v => v.id === next), left = list.findIndex(v => v.id === prev)
  list.splice(right >= 0 ? right : left >= 0 ? left + 1 : index, 0, video)
}
async function load(file = DATA) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) }
  catch (e) { if (e.code === 'ENOENT') return []; throw new Bad(`${path.basename(file)} 读不出来：${e.message}`, 500) }
}
let queue = Promise.resolve()
function change(fn) { // 排队改，先写临时文件再替换，避免写坏
  const run = queue.then(async () => {
    const list = await load()
    // 删除先存备份，恢复先存档案。中途失败也至少留有一份。
    let after
    const out = await fn(list, task => { after = task })
    await save(DATA, list)
    if (after) await after()
    return out
  })
  queue = run.catch(() => {})
  return run
}
// 卡片删了、文件夹还在：删的时候记下文件夹的系统编号（ino），名字和编号都对得上才算「已删」。
// 移走后再建的同名文件夹编号不同，会照常出现；一时读不到，也不会误当成移走了。
const plain = s => String(s || '').normalize().toLowerCase()
async function dropped(trash, folder) { // 返回它在「已删除」里的位置，没删过是 -1
  const same = trash.map(x => !!x.ino && plain(x.video.folder) === plain(folder))
  if (!same.includes(true)) return -1
  const s = await stat(path.join(ROOT, folder))
  return trash.findLastIndex((x, i) => same[i] && (!s || x.ino === s.ino))
}
// 没登记过的日期文件夹（比如 12-20）也要出现，第一次改它时才写进档案
async function withFolders(list) {
  const known = new Set(list.map(v => v.folder).filter(Boolean)), trash = await load(TRASH)
  for (const d of await dirs(ROOT)) if (/^\d{1,2}-\d{1,2}/.test(d) && !known.has(d) && await dropped(trash, d) < 0) {
    const old = list.find(v => v.id === d) // 以前只留了记录，文件夹又搬回来了：接上原来那条
    if (old && !old.folder) old.folder = d
    else if (!old) list.push({ id: d, title: d, folder: d })
  }
  return list
}
async function getVideo(list, id) {
  const v = (await withFolders(list)).find(x => x.id === id)
  if (!v) throw new Bad('没有这支视频', 404)
  return v
}

// ---------- 扫描文件夹 ----------
async function entries(dir) { try { return await fsp.readdir(dir, { withFileTypes: true }) } catch { return [] } }
async function dirs(dir) { return (await entries(dir)).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name) }
async function stat(p) { try { return await fsp.stat(p) } catch { return null } }
const cut = state => ['done', 'upload', 'uploaded'].includes(state) // 已经有成片
const vnum = v => Number(/\d+/.exec(v || '')?.[0] || 0) // 'v12' → 12
const byName = (a, b) => a.localeCompare(b, 'zh', { numeric: true })

// 列出文件夹里的东西。deep：往下看几层子文件夹；到底了还有子文件夹，就把它当成一项列出来
async function files(dir, deep = 0, pre = '') {
  const out = []
  for (const e of await entries(dir)) {
    if (e.name.startsWith('.') || e.name.endsWith('.md') || !(e.isFile() || e.isDirectory())) continue
    const p = path.join(dir, e.name), name = pre + e.name
    if (e.isDirectory() && deep) { out.push(...await files(p, deep - 1, name + '/')); continue }
    const s = await stat(p)
    if (s) out.push({ name, path: path.relative(ROOT, p), size: s.size, mtime: s.mtimeMs, kind: e.isDirectory() ? 'folder' : kindOf(e.name) })
  }
  return out.sort((a, b) => byName(a.name, b.name))
}
const recorded = list => list.filter(f => f.kind === 'video' || f.kind === 'audio')

async function v2id(dir) { // v2 第一次上传后，会在工程的 git 配置里记一个线上编号
  try {
    const m = (await fsp.readFile(path.join(dir, '.git/config'), 'utf8')).match(/\[v2\][^[]*?video\s*=\s*(\S+)/)
    return m ? m[1] : null
  } catch { return null }
}

async function project(dir, v) {
  const json = async f => { try { return JSON.parse(await fsp.readFile(path.join(dir, '.v2', f), 'utf8')) } catch { return {} } }
  const [commit, config, online] = [await json('commit.json'), await json('config.json'), await v2id(dir)]
  const file = path.resolve(dir, config.render || 'out/final.mp4')
  const s = file.startsWith(dir + path.sep) ? await stat(file) : null
  const rel = path.relative(ROOT, dir)
  const saved = commit.saved_at ? Date.parse(commit.saved_at) : 0
  const branch = await branchOf(dir)
  const p = {
    branch, path: rel, name: path.basename(dir),
    version: commit.version || null, message: commit.message || '', savedAt: saved,
    final: s ? { path: path.relative(ROOT, file), size: s.size, mtime: s.mtimeMs } : null,
    unsaved: !!s && s.mtimeMs > saved + 60_000, // 成片比最后一次存版本还新
    notes: await openNotes(dir, branch), // 还没处理的评论有几条
    online: !!online, link: v.links?.[rel] || null,
    pushed: v.pushed?.[pushKey(rel, branch)] || null, // 线上最新是第几版；'v5+' 表示线上比这个文件夹还新
  }
  p.uploaded = p.online && !!p.version && vnum(p.pushed) >= vnum(p.version)
  checkOnline(p)
  p.checkFailed = !!checks.get(rel)?.failed
  return p
}

async function chapter(base, name, v) {
  const dir = path.join(base, name)
  const projects = []
  const self = !!(await stat(path.join(dir, '.v2'))) // 以前有的章节文件夹本身就是工程
  if (self) projects.push(await project(dir, v))
  else for (const d of await dirs(dir)) if (await stat(path.join(dir, d, '.v2'))) projects.push(await project(path.join(dir, d), v))
  projects.sort((a, b) => b.savedAt - a.savedAt)
  // 分类只看放在哪个文件夹（见 剪辑标准.md），不猜内容；直接丢在章节里的都算还没分类
  const raws = self ? [] : await files(path.join(dir, '原片'), 2)
  const mats = self ? [] : await files(path.join(dir, '素材'), 2)
  const known = new Set(['原片', '素材', ...projects.map(p => p.name)])
  const loose = self ? recorded(await files(dir)) : (await files(dir)).filter(f => !known.has(f.name))
  const use = projects.find(p => p.path === v.picks?.[name]) || projects[0] || null
  const behind = use?.version && !use.uploaded && (!use.online || use.pushed) // 线上有这个工程、但还没查到第几版时，先不下结论
  const state = use?.final ? (behind ? 'upload' : use.uploaded && !use.unsaved ? 'uploaded' : 'done') : use ? 'editing' : raws.length || loose.length ? 'recorded' : 'empty'
  return { name, state, use: use?.path || null, projects, raws, mats, loose }
}

async function scan(v) {
  const base = v.folder && path.join(ROOT, v.folder)
  if (!base || !(await stat(base))) return { exists: false, chapters: [], loose: [] }
  const chapters = []
  for (const d of (await dirs(base)).sort(byName)) {
    const c = await chapter(base, d, v)
    if (/^\d+[-_. ]/.test(d) || c.projects.length) chapters.push(c)
  }
  return { exists: true, chapters, loose: recorded(await files(base)), cover: await cover(base) }
}

async function cover(base) {
  const look = async (dir, deep) => {
    const es = await entries(dir)
    const f = es.find(e => e.isFile() && /16[x×:]9.*\.(png|jpe?g|webp)$/i.test(e.name))
    if (f) return path.relative(ROOT, path.join(dir, f.name))
    if (deep) for (const e of es) if (e.isDirectory() && e.name !== '草稿') { const r = await look(path.join(dir, e.name)); if (r) return r }
    return null
  }
  return look(path.join(base, '封面'), true)
}

async function free() { const s = await fsp.statfs(ROOT); return s.bavail * s.bsize }

// ---------- 大纲 ----------
const dateKey = s => s.normalize().replace(/^(\d{1,2})-(\d{1,2})(?!\d)/, (_, m, d) => +m + '-' + +d)
const hash = text => crypto.createHash('sha256').update(text).digest('hex')
const clash = () => { throw new Bad('大纲刚改过，请再看一眼', 409) }
async function localDir(folder) {
  if (!/^\d{1,2}-\d{1,2}(?!\d)/.test(folder) || /[\/\\\0]/.test(folder)) return null
  const dir = path.join(ROOT, folder)
  return (await fsp.lstat(dir).catch(() => null))?.isDirectory() ? dir : null
}
// 用原文下标切，开头的属性、节间分隔线和末尾换行都留在输入框外面。
function sections(text) {
  const heads = [], start = text.match(/^\uFEFF?(?:---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*(?:\r?\n|$))?/m)?.[0].length || 0
  let fence
  for (const m of text.slice(start).matchAll(/^[^\r\n]+/gm)) {
    const line = m[0]
    if (fence) { if (fence.test(line)) fence = null; continue }
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (f) { fence = new RegExp('^ {0,3}' + f[1][0] + '{' + f[1].length + ',}\\s*$'); continue }
    const h = line.match(/^(#{1,2})[ \t]+(.+)/)
    if (h) heads.push({ at: start + m.index, level: h[1], heading: h[2].trim() })
  }
  const titles = heads.filter(h => h.level === '#')
  const level = titles.length < 3 && heads.length - titles.length >= 2 ? '##' : '#'
  const cuts = [{ at: start, heading: '' }, ...heads.filter(h => h.level === level)]
  const parts = []
  for (const [i, { at, heading }] of cuts.entries()) {
    const lines = text.slice(at, cuts[i+1]?.at).split('\n')
    while (lines.length && /^(?:---[ \t]*)?\s*$/.test(lines.at(-1))) lines.pop()
    const raw = lines.join('\n').replace(/\r$/, '')
    if (raw.trim()) parts.push({ at, heading, raw, name: chapterName(heading) })
  }
  return { parts, level, title: titles.length === 1 && !/^(intro|开场|开头|引子)$/i.test(titles[0].heading) ? titles[0].heading : '', version: hash(text), eol: text.match(/\r?\n/)?.[0] || '\n' }
}
const sameName = s => s.normalize().replace(/^(intro|开头|引子)$/i, '开场')
function matchChapters(v, parts, chapters) {
  for (const exact of [true, false]) for (const c of chapters) {
    if (c.outline) continue
    const name = sameName(c.name.replace(/^\d+[-_. ]\s*/, ''))
    const hit = parts.find(p => !p.chapter && (exact ? p.heading === v.headings?.[c.name] : sameName(p.name) === name))
    if (hit) { hit.chapter = c.name; c.outline = hit }
  }
}
async function outline(v, chapters = []) {
  const dir = await localDir(v.folder)
  if (!dir) return {}
  const files = (await entries(dir)).filter(e => e.isFile() && /\.md$/i.test(e.name)).map(e => e.name)
  const file = files.find(n => n.normalize() === v.outlineFile?.normalize()) ||
    files.find(n => n.normalize() === v.folder.normalize() + '.md') ||
    files.find(n => dateKey(n.slice(0,-3)) === dateKey(v.folder))
  if (!file) return { dir, files }
  const handle = await fsp.open(path.join(dir, file), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  let text
  try { text = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(await handle.readFile()) }
  finally { await handle.close() }
  const doc = { file, ...sections(text) }
  matchChapters(v, doc.parts, chapters)
  return { dir, text, doc }
}
const displayTitle = (v, doc) => (!v.title || v.title === v.folder) && doc?.title || v.title || v.folder || v.id
async function writeDoc(v, file, text, before) {
  const dir = await localDir(v.folder)
  if (!dir || !/^[^/\\\0]+\.md$/i.test(file)) throw new Bad('大纲位置不对')
  const dest = path.join(dir, file), tmp = path.join(dir, '.' + crypto.randomUUID())
  try {
    await fsp.writeFile(tmp, text, { flag: 'wx', flush: true })
    if (before === undefined) await fsp.link(tmp, dest) // 已有同名文件时绝不替换
    else {
      const current = await outline(v)
      if (current.doc?.file !== file || current.text !== before) clash()
      await fsp.rename(tmp, dest)
    }
  } catch (e) { if (e.code === 'EEXIST') clash(); throw e }
  finally { await fsp.rm(tmp, { force: true }) }
}
function checkImport(b) {
  if (typeof b.text !== 'string' || (b.filename != null && !/^[^/\\\0]+\.md$/i.test(b.filename))) throw new Bad('请选择 Markdown 文件')
}
async function createDoc(v, b) {
  checkImport(b)
  await writeDoc(v, v.folder + '.md', b.text)
  delete v.outlineFile
  if (b.filename && (!v.title || v.title === v.folder)) v.title = b.filename.slice(0,-3) // 自己起过名的不覆盖
}
async function editOutline(list, b) {
  const v = await getVideo(list, b.id)
  const { dir, doc, files, text } = await outline(v)
  if (!dir) throw new Bad('找不到日期文件夹', 403)
  if (b.action === 'create' || b.action === 'choose') {
    if (doc) clash()
    if (b.action === 'create') await createDoc(v, b)
    else {
      const file = files.find(n => n.normalize() === b.file?.normalize?.())
      if (!file) throw new Bad('请选择文件夹里的大纲')
      v.outlineFile = file
    }
    return { ok: true }
  }
  if (!doc || b.file !== doc.file) clash()
  const chapters = (await dirs(dir)).sort(byName).map(name => ({ name }))
  matchChapters(v, doc.parts, chapters)
  const same = b.version === doc.version
  if (b.action === 'link') { // 标题在别处改过，和文件夹对不上了：人来指定这一节是哪一章
    const p = doc.parts.find(p => p.at === b.at), c = chapters.find(c => c.name === b.chapter)
    if (!same || !p || p.chapter || !c || c.outline) clash()
    ;(v.headings ??= {})[c.name] = p.heading
    return { ok: true }
  }
  if (b.action === 'build') {
    if (!same) clash()
    if (!Array.isArray(b.rows) || !b.rows.length) throw new Bad('留一章再建吧')
    const used = new Set()
    let next = Math.max(-1, ...chapters.map(c => +(c.name.match(/^(\d+)[-_. ]/)?.[1] ?? -1))) + 1
    const rows = b.rows.map(r => {
      const p = doc.parts.find(p => p.at === r?.at)
      if (!p || p.chapter || used.has(p)) clash()
      used.add(p)
      if (typeof r.name !== 'string' || !clean(r.name) || clean(r.name) !== r.name || Buffer.byteLength(r.name) > 220) throw new Bad('请检查章节名')
      return { name: next++ + '-' + r.name, heading: p.heading }
    })
    for (const r of rows) {
      await fsp.mkdir(path.join(dir, r.name))
      ;(v.headings ??= {})[r.name] = r.heading
    }
    return { ok: true }
  }
  let at, raw, value, chapter
  if (b.action === 'add') {
    at = text.length; raw = ''
    value = (text ? doc.eol.repeat(2) : '') + doc.level + ' 新一节' + doc.eol
  } else if (b.action === 'undo') {
    if (!same || !Number.isInteger(b.at) || b.at < 0 || b.at > text.length || typeof b.raw !== 'string') clash()
    at = b.at; raw = ''; value = b.raw
  } else {
    if (b.action !== 'edit' || typeof b.before !== 'string' || typeof b.text !== 'string' || !Number.isInteger(b.at) || b.at < 0) throw new Bad('请检查这一节')
    // 连续打字时，标题可能只打了一半。文件没变就继续用上一次保存的范围。
    const part = doc.parts.find(p => p.at === b.at)
    if (!same && (!part || part.raw !== b.before)) clash()
    at = b.at; raw = b.before; value = b.text
    if (at > text.length || text.slice(at, at + raw.length) !== raw) clash()
    chapter = part?.chapter || chapters.find(c => c.name === b.chapter)?.name
  }
  const updated = text.slice(0, at) + value + text.slice(at + raw.length)
  await writeDoc(v, doc.file, updated, text)
  const parsed = sections(updated)
  const hit = parsed.parts.find(p => p.at === at)
  if (chapter && hit) (v.headings ??= {})[chapter] = hit.heading
  return { version: parsed.version, at, raw, heading: hit?.heading }
}
const clean = s => s.replace(/[\/\\:*?"<>|「」『』《》“”‘’\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')
function chapterName(h) {
  if (!h) return '开场'
  const s = h.replace(/^([一二三四五六七八九十]+|\d+)\s*[、.．]\s*/, '')
  return clean(s.split(/[：:？?，,。]/)[0]).replace(/ /g, '').slice(0, 18) || '未命名'
}

// ---------- v2 ----------
function run(cmd, args, cwd, ms = 60_000) {
  return new Promise(res => execFile(cmd, args, { cwd, env: ENV, timeout: ms, maxBuffer: 8e6 }, (err, out, errout) =>
    res({ ok: !err, text: (out + (errout ? '\n' + errout : '')).trim() })))
}
const LINK = /https:\/\/v2\.video\/[\w-]+\/[\w-]+/
async function query(args, dir) { // 连 v2.video 偶尔会断，只读的查询多试两次
  let r
  for (let i = 0; i < 3; i++) { r = await run('v2', args, dir, 20_000); if (r.ok) break }
  return r
}
async function projectDir(rel) {
  const dir = await inside(rel)
  if (!(await fsp.lstat(path.join(dir, '.v2')).catch(() => null))?.isDirectory()) throw new Bad('这个文件夹不是 v2 工程')
  return dir
}
const pushKey = (rel, branch) => branch === 'main' ? rel : JSON.stringify([rel, branch])
async function saveLink(rel, link, version, branch = 'main') {
  const key = pushKey(rel, branch)
  await change(async list => {
    const v = (await withFolders(list)).find(x => x.folder && (rel + '/').startsWith(x.folder + '/'))
    if (!v) return
    if (link) (v.links ??= {})[rel] = link
    if (version && (!v.pushed?.[key] || vnum(version) > vnum(v.pushed[key]))) (v.pushed ??= {})[key] = version
  })
}

// 线上最新是第几版。v2 只有 sync 会说，但线上更新时 sync 会改文件夹，
// 所以拿一份只有代码、没有素材的临时副本去问，问完就删，不碰真正的工程。
async function onlineVersion(dir) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'videodesk-'))
  try {
    const box = path.join(tmp, 'p')
    const c = await run('git', ['clone', '-q', '--shared', dir, box], tmp)
    if (!c.ok) throw new Error(c.text)
    await run('git', ['remote', 'remove', 'origin'], box)
    await run('git', ['config', 'v2.video', await v2id(dir)], box)
    await fsp.mkdir(path.join(box, '.v2'), { recursive: true })
    for (const f of ['commit.json', 'config.json', 'assets.json']) await fsp.copyFile(path.join(dir, '.v2', f), path.join(box, '.v2', f)).catch(() => {})
    let text = ''
    for (let i = 0; i < 3; i++) {
      text = await new Promise(res => {
        let out = ''
        const p = spawn('v2', ['sync'], { cwd: box, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
        const timer = setTimeout(() => p.kill(), 20_000)
        const add = b => { out += b; if (/^history:/m.test(out)) { p.kill(); clearTimeout(timer); res(out) } } // 开始下载，说明线上更新，不用真下
        p.stdout.on('data', add); p.stderr.on('data', add)
        p.on('error', e => { out += e.message })
        p.on('close', () => { clearTimeout(timer); res(out) })
      })
      const m = /already up to date: v(\d+) is the newest version on v2\.video/i.exec(text)
      if (m) return 'v' + m[1]
      if (/^history:/m.test(text)) return JSON.parse(await fsp.readFile(path.join(box, '.v2/commit.json'), 'utf8')).version + '+'
    }
    throw new Error(text.trim().slice(0, 300) || 'v2 没有回应')
  } finally { await fsp.rm(tmp, { recursive: true, force: true }) }
}
const checks = new Map() // 每个工程上次查线上版本的时间和结果
let lane = Promise.resolve() // 一个一个查
function checkOnline(p) { // 知道这一版已经在线上就不再查；没传的、没查到的，隔 30 秒再看一次（agent 可能自己传了）
  const c = checks.get(p.path)
  if (p.branch !== 'main' || !p.online || !p.version || p.uploaded || c?.busy || Date.now() - (c?.at || 0) < 30_000 || jobs.get(p.path)?.state === 'running') return
  const now = { busy: true, at: 0, failed: !!c?.failed }
  checks.set(p.path, now)
  lane = lane.then(async () => {
    try {
      const v = await onlineVersion(path.join(ROOT, p.path))
      if (!p.pushed || vnum(v) > vnum(p.pushed)) await saveLink(p.path, null, v)
      now.failed = false
    } catch (e) { now.failed = true; console.error(`查不到 ${p.path} 的线上版本：${e.message}`) }
    now.busy = false; now.at = Date.now()
  })
}
const jobs = new Map() // 上传进度，只放内存
async function push(rel, expected) {
  const dir = await projectDir(rel)
  if (jobs.get(rel)?.state === 'running') return
  const { version } = JSON.parse(await fsp.readFile(path.join(dir, '.v2/commit.json'), 'utf8').catch(() => '{}'))
  if (!version) throw new Bad('这个工程还没存过版本，先让 Agent 存一版')
  const branch = await branchOf(dir)
  if (expected.branch && (expected.branch !== branch || expected.version !== version)) throw new Bad('最新版本已变化，请重新确认上传', 409)
  const job = { state: 'running', text: '', at: Date.now() }
  jobs.set(rel, job)
  const p = spawn('v2', ['push'], { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
  const add = b => { job.text = (job.text + b).slice(-4000) }
  p.stdout.on('data', add); p.stderr.on('data', add)
  p.on('error', e => { job.state = 'failed'; job.text += e.message })
  p.on('close', async code => {
    const link = job.text.match(LINK)?.[0]
    // 命令成功并且给了链接，才算上传成功
    if (code === 0 && link) { try { await saveLink(rel, link, version, branch) } catch (e) { add('\n' + e.message) } job.state = 'ok'; job.version = version }
    else if (job.state === 'running') job.state = 'failed'
  })
}

// ---------- 评论 ----------
// 直接用 v2 自己的评论文件 .v2/comments/comments.json，Agent 用 `v2 comments` 就读得到，`--resolves` 也照常管用。
// 只在本机读写，不联网。这个文件 v2 也会写，所以每次都重新读，写完再看一眼有没有被它盖掉。
const notesDir = dir => path.join(dir, '.v2/comments')
const NOTES = 'comments.json', PNG = /^[\w-]{1,80}\.png$/
const open = n => !n.done_in
async function readNotes(dir) {
  const at = notesDir(dir), file = path.join(at, NOTES), kind = async p => fsp.lstat(p).catch(e => { if (e.code === 'ENOENT') return null; throw e })
  const [d, f] = [await kind(at), await kind(file)]
  if (d && !d.isDirectory() || f && !f.isFile()) throw new Bad('评论文件的位置不对，没有动它', 403)
  const text = f ? await fsp.readFile(file, 'utf8') : ''
  let list
  try { list = text.trim() ? JSON.parse(text) ?? [] : [] } catch {}
  if (!Array.isArray(list) || list.some(n => !n || typeof n !== 'object' || typeof n.id !== 'string')) throw new Bad('评论文件读不出来，没有动它：' + file, 500)
  return { text, list }
}
// v2 可以分支，每个分支的 v3 不是同一个。评论带着分支名，主线上的不写；v2 只管当前分支的，这里也一样
async function branchOf(dir) {
  const head = /^ref: refs\/heads\/(.+)$/m.exec(await fsp.readFile(path.join(dir, '.git/HEAD'), 'utf8').catch(() => ''))?.[1]
  return !head || head === 'main' || !(await run('git', ['show-ref', '--verify', '-q', 'refs/heads/main'], dir, 10_000)).ok ? 'main' : head
}
const on = branch => n => (n.branch || 'main') === branch
const openNotes = async (dir, b) => { return readNotes(dir).then(r => r.list.filter(n => open(n) && on(b)(n)).length, () => null) }

// 现在这个成片是哪一版。v2 存版本时记了成片的大小和 sha256，对得上才算那一版，对不上就是还没存的新成片
const sums = new Map()
async function sum(file, s) {
  const key = `${file}|${s.size}|${s.mtimeMs}|${s.ctimeMs}`
  if (!sums.has(key)) {
    const h = crypto.createHash('sha256')
    sums.set(key, (async () => { for await (const b of fs.createReadStream(file, { highWaterMark: 1 << 20 })) h.update(b); return h.digest('hex') })().catch(e => { sums.delete(key); throw e }))
  }
  return sums.get(key)
}
// ---------- 按版本看片 ----------
// v2 0.12.5：主线用 tag，分支独立编号。只从已完成的 ref 读，避免读到正在 save 的半份清单。
// 提交编号识别版本，成片哈希只用来找文件和共用帧表。
const commits = new Map()
const gitRead = ['--no-optional-locks', '--no-lazy-fetch', '--no-replace-objects', '-c', 'gc.auto=0']
async function refsOf(dir, branch) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(branch)) throw new Bad('不支持这个分支')
  const git = path.join(dir, '.git')
  if (!(await fsp.lstat(git).catch(() => null))?.isDirectory()) return []
  const prefix = branch === 'main' ? 'refs/tags/' : 'refs/v2/branch/' + branch + '/'
  const r = await run('git', [...gitRead, 'for-each-ref', '--format=%(refname) %(objectname)', prefix], dir, 10000)
  if (!r.ok) throw new Bad('读不出工程的历史版本', 500)
  return r.text.split('\n').flatMap(line => {
    const [ref, oid] = line.split(' '), v = ref.slice(prefix.length)
    return ref.startsWith(prefix) && /^v\d+$/.test(v) && /^[a-f0-9]{40,64}$/.test(oid) ? [{ v, oid }] : []
  }).sort((a, b) => vnum(b.v) - vnum(a.v))
}
function readBatch(dir, refs) {
  // cat-file 按字节报长度，中文不能按 JS 字符数切。每版只缓存成片对应的那一条资产。
  const requests = refs.flatMap(({oid}) => ['commit', 'assets'].map(k => oid + ':.v2/' + k + '.json\n'))
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Bad('读不出版本记录', 500))
    const proc = execFile('git', [...gitRead, 'cat-file', '--batch'], { cwd: dir, env: ENV, encoding: 'buffer', timeout: 20000, maxBuffer: 64 << 20 }, (err, out) => {
      if (err) return fail()
      let pos = 0
      function next() {
        const end = out.indexOf(10, pos), head = out.toString('ascii', pos, end)
        pos = end + 1
        if (head.endsWith(' missing')) return {}
        const size = Number(head.split(' ').at(-1))
        if (end < 0 || !Number.isSafeInteger(size) || size < 0 || pos + size >= out.length) throw Error()
        const text = out.toString('utf8', pos, pos + size)
        pos += size + 1
        try { return JSON.parse(text) || {} } catch { return {} }
      }
      try {
        resolve(refs.map(({v, oid}) => {
          const info = next(), assets = next()
          const { message, render, prompts, prompt, model, saved_at, changes, cuts } = info
          const a = typeof render === 'string' && Object.hasOwn(assets, render) ? assets[render] : null
          const valid = a && isVideo(render) && /^[a-f0-9]{64}$/.test(a.sha256) && Number.isSafeInteger(a.size)
          const list = a => Array.isArray(a) ? a.filter(c => c && typeof c.text === 'string') : []
          const detail = {
            prompts: (Array.isArray(prompts) ? prompts : [prompt]).filter(t => typeof t === 'string' && t.trim()),
            model: typeof model === 'string' ? model : '',
            changes: [...list(cuts).map(x => ({...x, from:x.at, to:x.at, kind:'cut'})), ...list(changes)],
          }
          return { v, oid, at: Date.parse(saved_at) || 0, text: typeof message === 'string' ? message : '',
            render, detail, hash: valid ? a.sha256 : null, size: valid ? a.size : 0 }
        }))
      } catch { fail() }
    })
    proc.stdin.on('error', fail)
    proc.stdin.end(requests.join(''))
  })
}
async function records(dir, refs) {
  const key = x => dir + '\0' + x.oid
  const pending = refs.filter(x => !commits.has(key(x)))
  for (let i = 0; i < pending.length; i += 16) {
    for (const x of await readBatch(dir, pending.slice(i, i + 16))) {
      commits.set(key(x), x)
    }
  }
  const rows = refs.map(x => ({...commits.get(key(x)), ...x}))
  while (commits.size > 1024) commits.delete(commits.keys().next().value)
  return rows
}
async function objectFile(dir, x) {
  if (!x.hash) return null
  const file = path.join(dir, '.v2/objects', x.hash.slice(0, 2), x.hash.slice(2))
  // 包括中间的 objects 和两位前缀目录，均不跟随指向其他位置的链接。
  if (await fsp.realpath(file).catch(() => '') !== file) return null
  const s = await stat(file)
  return s?.isFile() && s.size > 0 && s.size === x.size ? file : null
}
async function revision(dir, {branch, v, oid}, media = false) {
  if (!/^v\d+$/.test(v)) throw new Bad('版本号不对')
  if (branch !== await branchOf(dir)) throw new Bad('工程已经切换分支', 409)
  const ref = (await refsOf(dir, branch)).find(x => x.v === v)
  if (!ref) throw new Bad('没有这个版本', 404)
  if (oid && oid !== ref.oid) throw new Bad('这个版本已经变了', 409)
  const [x] = await records(dir, [ref])
  if (media) {
    x.file = await objectFile(dir, x)
    if (!x.file) throw new Bad('本地找不到这一版成片', 404)
  }
  return x
}
async function versionQuery(q, media) {
  const dir = await projectDir(q.get('project'))
  return revision(dir, { branch:q.get('branch') || await branchOf(dir), v:q.get('v'), oid:q.get('oid') }, media)
}
async function versionFrames(x) {
  // 帧表同时缓存实际播放路径。对象路径已含哈希，同一工程内可以复用，不能跨工程借用路径。
  const ext = path.extname(x.render).toLowerCase()
  return probeFrames(x.file, ext, x.file + '|' + ext)
}
async function versionsFor(rel) {
  const dir = await projectDir(rel), branch = await branchOf(dir)
  const refs = await refsOf(dir, branch)
  const project = (await load()).find(x => x.folder && rel.startsWith(x.folder + '/'))
  const pushed = project?.pushed?.[pushKey(rel, branch)]
  const [rows, pic, notes] = await Promise.all([records(dir, refs), picture(dir), readNotes(dir).catch(() => null)])
  if (notes) await matchUnsaved(dir, branch, notes.list, pic, rows)
  const counts = new Map()
  for (const n of notes?.list || []) if (on(branch)(n) && open(n)) {
    const v = versionOf(n)
    counts.set(v, (counts.get(v) || 0) + 1)
  }
  const versions = await Promise.all(rows.map(async x => ({
    v:x.v, oid:x.oid, at:x.at, text:x.text, notes:counts.get(x.v) || 0,
    uploaded: !pushed ? null : vnum(x.v) <= vnum(pushed) ? true : pushed.endsWith('+') ? null : false,
    video: await objectFile(dir, x) ? 'ok' : x.render ? 'missing' : 'none',
  })))
  // 还没有该分支的版本时，不能把主线的编号当成分支的第一版。
  if (pic && pic.version === 'unsaved') versions.unshift({ v:'unsaved', video:'ok', final:pic, notes:counts.get('unsaved') || 0 })
  return { branch, versions, savedWork:pic && pic.version !== 'unsaved' ? {version:pic.version, mtime:pic.mtime} : null }
}

async function picture(dir) {
  const json = async f => { try { return JSON.parse(await fsp.readFile(path.join(dir, '.v2', f), 'utf8')) } catch { return {} } }
  const [commit, config, assets, branch] = await Promise.all([json('commit.json'), json('config.json'), json('assets.json'), branchOf(dir)])
  const render = config.render || 'out/final.mp4', file = path.resolve(dir, render)
  const s = file.startsWith(dir + path.sep) && isVideo(file) && await fsp.realpath(file).catch(() => '') === file ? await stat(file) : null
  if (!s?.isFile()) return null
  const a = assets[path.relative(dir, file)], saved = Date.parse(commit.saved_at) || 0
  const same = !!commit.version && (a?.sha256 ? a.size === s.size && (s.mtimeMs <= saved || await sum(file, s) === a.sha256) : s.mtimeMs <= saved + 60_000)
  // --render 可以只覆盖一次。配置中的旧文件没变，就不要冒充该次保存用的成片。
  if (same && commit.render && path.resolve(dir, commit.render) !== file) return null
  const stored = same && (branch === 'main' || (await refsOf(dir, branch)).some(x => x.v === commit.version))
  return { version: stored ? commit.version : 'unsaved', branch, path: path.relative(ROOT, file), size: s.size, mtime: s.mtimeMs }
}
// 未存的评论由 v2 原样保留。若同一成片连存两版，单看 mtime 会把评论从第一版移到第二版。
// 只为新写的未存评论缓存成片哈希和当时最新的版本号，不改 v2 的字段。旧评论继续按渲染时间判断。
function unsavedKey(dir, n) {
  const key = JSON.stringify([dir, n.branch || 'main', n.id, n.created_at])
  return path.join(CACHE, '未存评论', crypto.createHash('sha256').update(key).digest('hex') + '.json')
}
async function rememberUnsaved(dir, pic, n) {
  const file = path.join(ROOT, pic.path), s = await fsp.stat(file)
  if (s.mtimeMs !== pic.mtime) throw new Bad('成片已经变化', 409)
  const after = (await refsOf(dir, pic.branch))[0]?.v
  const hash = await sum(file, s)
  if ((await stat(file))?.ctimeMs !== s.ctimeMs) throw new Bad('成片已经变化', 409)
  const cache = unsavedKey(dir, n)
  await fsp.mkdir(path.dirname(cache), { recursive:true })
  await save(cache, {hash, after})
}
const detached = Symbol('已被替换的未存成片')
async function matchUnsaved(dir, branch, list, pic, rows) {
  const pending = list.filter(n => n.version === 'unsaved' && on(branch)(n))
  if (!pending.length) return
  rows ??= await records(dir, await refsOf(dir, branch))
  const oldest = rows.slice().reverse()
  for (const n of pending) {
    const key = await fsp.readFile(unsavedKey(dir,n),'utf8').then(JSON.parse).catch(() => null)
    const same = pic && Date.parse(n.created_at) >= Math.floor(pic.mtime / 1000) * 1000
    const first = key && oldest.find(x => vnum(x.v) > vnum(key.after) && x.hash === key.hash)
    if (first) n.version = first.v
    else if (!same || key && rows.length && pic.version !== 'unsaved') n[detached] = true
    else if (key && pic.version === 'unsaved') {
      const file = path.join(ROOT, pic.path)
      if (await sum(file, await fsp.stat(file)) !== key.hash) n[detached] = true
    }
    else if (pic.version !== 'unsaved') {
      const latest = rows.find(x => x.v === pic.version)
      n.version = (latest?.hash && oldest.find(x => x.hash === latest.hash && x.at >= Date.parse(n.created_at))?.v) || pic.version
    }
  }
}
const versionOf = n => n[detached] ? 'detached' : n.version
const about = (n, pic) => !!pic && on(pic.branch)(n) && versionOf(n) === pic.version

const lanes = new Map(), highest = new Map() // 每个工程排一条队；用过的编号不再用，免得 Agent 拿着旧编号销错
const pause = ms => new Promise(r => setTimeout(r, ms))
// step(list, pic) 改 list，返回 { out, kept }。kept(list)：之后再读，改动还在不在。可能会重来几次
function editNotes(dir, step) {
  const run = (lanes.get(dir) || Promise.resolve()).then(async () => {
    const at = notesDir(dir), file = path.join(at, NOTES), tmp = path.join(at, '.' + crypto.randomUUID() + '.tmp')
    for (let i = 0; i < 40; i++) {
      const { text, list } = await readNotes(dir), pic = await picture(dir)
      const branch = pic?.branch ?? await branchOf(dir)
      await matchUnsaved(dir, branch, list, pic)
      const { out, kept } = await step(list, pic, branch)
      await fsp.mkdir(at, { recursive: true })
      await fsp.writeFile(path.join(at, '.gitignore'), '*\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e })
      try {
        await fsp.writeFile(tmp, JSON.stringify(list, null, 2) + '\n', { flag: 'wx', flush: true })
        if ((await readNotes(dir)).text !== text) { await pause(10); continue } // 刚好有人在写，拿新的重来
        await fsp.rename(tmp, file)
      } finally { await fsp.rm(tmp, { force: true }) }
      await pause(120)
      if (kept((await readNotes(dir)).list)) return out
    }
    throw new Bad('评论没存上，v2 正在写同一个文件，等一下再试', 409)
  })
  lanes.set(dir, run.catch(() => {}))
  return run
}
function pngOf(b64) {
  if (typeof b64 !== 'string' || b64.length > 22_000_000) throw new Bad('图片太大', 413)
  const b = Buffer.from(b64, 'base64')
  if (b.length > 16_000_000) throw new Bad('图片太大', 413)
  if (b.length < 57 || b.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n' || b.toString('latin1', 12, 16) !== 'IHDR' || b.toString('latin1', b.length - 8, b.length - 4) !== 'IEND') throw new Bad('只收 PNG 图片', 415)
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20)
  if (!w || !h || w > 4096 || h > 4096) throw new Bad('图片尺寸不对', 415)
  return b
}
const say = (s, max = 4000) => {
  if (typeof s !== 'string') throw new Bad('请写点什么')
  if (s.length > max) throw new Bad(`太长了，${max} 字以内`)
  return s.replace(/\r\n?/g, '\n').trim()
}
const BIN = path.join(CACHE, '删掉的评论') // 删掉的在这里留一天，给「撤销」用
const numOf = id => Number(/^c(\d+)$/.exec(id)?.[1] || 0)
const noteActions = {
  async add(dir, b) {
    const png = b.drawing ? pngOf(b.drawing) : null, text = say(b.text ?? '') || (png ? '看图上的标记' : '')
    if (!text) throw new Bad('请写点什么')
    if (typeof b.at !== 'number' || !(b.at >= 0 && b.at < 86400)) throw new Bad('时间不对')
    const created_at = new Date().toISOString().slice(0, 19) + 'Z'
    let was
    return editNotes(dir, async (list, pic, branch) => {
      if (b.version && b.version !== 'unsaved') {
        if (!b.oid) throw new Bad('请重新打开这个版本', 409)
        const selected = await revision(dir, {branch:b.branch, v:b.version, oid:b.oid}, true)
        pic = { branch, version:selected.v }
      } else {
        if (b.branch && b.branch !== branch) throw new Bad('工程已经切换分支', 409)
        if (!pic) throw new Bad('成片不在了', 404)
        if (pic.mtime !== b.mtime) throw new Bad('成片刚换了新的，看过新的再评论', 409)
      }
      const n = Math.max(highest.get(dir) || 0, ...list.map(x => numOf(x.id)), was ? numOf(was.id) - 1 : 0) + 1
      const note = { id: 'c' + n, version: pic.version, at: Math.round(b.at * 1000) / 1000, text, ...(png && { drawing: `c${n}.png` }), created_at, ...(pic.branch !== 'main' && { branch: pic.branch }) }
      if (note.version === 'unsaved') await rememberUnsaved(dir, pic, note)
      if (png) {
        await fsp.mkdir(notesDir(dir), { recursive: true })
        const tmp = path.join(notesDir(dir), '.' + crypto.randomUUID() + '.tmp')
        try { await fsp.writeFile(tmp, png, { flag: 'wx', flush: true }); await fsp.rename(tmp, path.join(notesDir(dir), note.drawing)) }
        finally { await fsp.rm(tmp, { force: true }) }
        if (was && was.id !== note.id && !list.some(x => x.drawing === was.drawing)) await fsp.rm(path.join(notesDir(dir), was.drawing), { force: true })
      }
      list.push(was = note)
      return { out: { id: note.id }, kept: now => { const ok = now.some(x => x.id === note.id && x.text === text && x.created_at === created_at); if (ok) highest.set(dir, n); return ok } }
    })
  },
  edit(dir, b) {
    const text = say(b.text)
    if (!text) throw new Bad('请写点什么')
    return editNotes(dir, (list, _, branch) => {
      const n = pick(list, b.id, branch); verifyNote(n, b, branch); n.text = text
      return { out: { ok: true }, kept: now => now.find(x => x.id === b.id)?.text === text }
    })
  },
  done: (dir, b) => editNotes(dir, (list, _, branch) => { // 和 v2 自己的网页记法一样：谁标的。下次存版本时 v2 会清掉
    const n = pick(list, b.id, branch); n.done_in ||= 'you'
    return { out: { ok: true }, kept: now => !!(now.find(x => x.id === b.id)?.done_in ?? true) }
  }),
  reopen: (dir, b) => editNotes(dir, (list, _, branch) => {
    const n = pick(list, b.id, branch); delete n.done_in
    return { out: { ok: true }, kept: now => now.some(x => x.id === b.id && open(x)) }
  }),
  async delete(dir, b) {
    const token = crypto.randomUUID(), bin = path.join(BIN, token)
    for (const e of await entries(BIN)) { const p = path.join(BIN, e.name), s = await stat(p); if (s && Date.now() - s.mtimeMs > 86400_000) await fsp.rm(p, { recursive: true, force: true }) }
    let gone
    const out = await editNotes(dir, async (list, _, branch) => {
      const i = list.findIndex(x => x.id === b.id && on(branch)(x))
      if (i < 0 && !gone) pick(list, b.id, branch)
      if (i >= 0) {
        verifyNote(list[i], b, branch)
        gone = list.splice(i, 1)[0]
        await fsp.mkdir(bin, { recursive: true })
        await fsp.writeFile(path.join(bin, 'note.json'), JSON.stringify({ dir, note: gone, next: list[i]?.id }))
        if (PNG.test(gone.drawing)) await fsp.copyFile(path.join(notesDir(dir), gone.drawing), path.join(bin, 'drawing.png')).catch(() => {})
      }
      return { out: { token }, kept: now => !now.some(x => x.id === b.id) }
    })
    highest.set(dir, Math.max(highest.get(dir) || 0, numOf(gone.id)))
    if (PNG.test(gone.drawing)) await fsp.rm(path.join(notesDir(dir), gone.drawing), { force: true })
    return out
  },
  async undo(dir, b) {
    if (!/^[\da-f-]{36}$/.test(b.token)) throw new Bad('撤销不了了', 404)
    const bin = path.join(BIN, b.token)
    const { dir: from, note, next } = await fsp.readFile(path.join(bin, 'note.json'), 'utf8').then(JSON.parse).catch(() => ({}))
    if (from !== dir) throw new Bad('撤销不了了', 404)
    const out = await editNotes(dir, async (list, _, branch) => {
      if (!on(branch)(note)) throw new Bad('请回到原来的分支再撤销', 409)
      const back = { ...note }
      if (list.some(x => x.id === back.id)) back.id = 'c' + (Math.max(highest.get(dir) || 0, ...list.map(x => numOf(x.id))) + 1)
      if (PNG.test(note.drawing) && await stat(path.join(bin, 'drawing.png'))) {
        back.drawing = list.some(x => x.drawing === note.drawing) ? back.id + '.png' : note.drawing
        await fsp.mkdir(notesDir(dir), { recursive: true })
        await fsp.copyFile(path.join(bin, 'drawing.png'), path.join(notesDir(dir), back.drawing))
      }
      const i = list.findIndex(x => x.id === next)
      list.splice(i < 0 ? list.length : i, 0, back)
      return { out: { id: back.id }, kept: now => now.some(x => x.id === back.id && x.created_at === note.created_at) }
    })
    await fsp.rm(bin, { recursive: true, force: true })
    return out
  },
}
function verifyNote(n, b, branch) {
  if (b.branch && (b.branch !== branch || n.done_in || n.created_at !== b.created_at || n.at !== b.at || n.text !== b.before || n.version !== b.version))
    throw new Bad('这条评论已变化，刷新后再试', 409)
}
function pick(list, id, branch) {
  const n = list.find(x => x.id === id && on(branch)(x))
  if (!n) throw new Bad('这条评论已经不在了', 404)
  return n
}
// 成片每一帧是第几秒。帧率固定的只给帧率，不固定的把每一帧的时间都列出来
// 少数 MP4 的起点不在 0，Chrome 定位到关键帧前会跳过几帧。仅对这种成片缓存一份
// 从 0 开始的播放副本，不重编码，不写回工程。音视频有意错开起点的不处理。
async function alignStart(file, key) {
  const out = path.join(CACHE, crypto.createHash('sha1').update(key).digest('hex') + '.aligned.mp4')
  if ((await stat(out))?.size) return out
  return limited(async () => {
    await fsp.mkdir(CACHE, { recursive: true })
    const tmp = out + '.' + crypto.randomUUID() + '.mp4'
    try {
      const r = await run('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file', '-format_whitelist', 'mov',
        '-i', file, '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-movflags', '+faststart', tmp], CACHE, 120_000)
      if (!r.ok) return file
      await fsp.rename(tmp, out)
      return out
    } finally { await fsp.rm(tmp, { force: true }) }
  })
}
const timing = new Map()
async function frames(rel) {
  const file = await inside(rel)
  if (path.relative(ROOT, file).split(path.sep).some(x => x.startsWith('.')) || !isVideo(file)) throw new Bad('不能打开这个文件', 403)
  const s = await fsp.stat(file), key = `${file}|${s.size}|${s.mtimeMs}`
  return probeFrames(file, path.extname(file).toLowerCase(), key)
}
async function probeFrames(file, ext, key) {
  if (!timing.has(key)) timing.set(key, (async () => {
    const probe = async (input, entries) => {
      const r = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0', '-show_entries', entries, '-of', 'json', input], os.tmpdir(), 60_000)
      try { if (r.ok) return JSON.parse(r.text) } catch {}
      throw new Bad('读不出这个成片的帧率', 422)
    }
    const entries = 'format=start_time:stream=width,height,sample_aspect_ratio,r_frame_rate,avg_frame_rate,nb_frames,start_time:stream_side_data=rotation'
    const raw = await probe(file, entries), start = Number(raw.format?.start_time)
    const media = ext === '.mp4' && start > 0 && start === Number(raw.streams?.[0]?.start_time)
      ? await alignStart(file, key).catch(() => file) : file
    const v = (media === file ? raw : await probe(media, entries)).streams?.[0]
    if (!v?.width) throw new Bad('读不出这个成片的画面', 422)
    const rate = x => { const [a, b] = String(x).split('/').map(Number); return a > 0 && b > 0 ? a / b : 0 }
    const [sw, sh] = /^\d+:\d+$/.test(v.sample_aspect_ratio || '') ? v.sample_aspect_ratio.split(':').map(Number) : [1, 1]
    let [w, h] = [v.width * (sw && sh ? sw / sh : 1), v.height]
    if (Math.abs(v.side_data_list?.find(x => x.rotation)?.rotation || 0) % 180 === 90) [w, h] = [h, w]
    const fps = rate(v.avg_frame_rate), count = Number(v.nb_frames) || 0, base = { ratio: w / h, start: Number(v.start_time) || 0 }
    if (fps && count && Math.abs(fps / rate(v.r_frame_rate) - 1) < 1e-4) return { media, info: { ...base, fps, count } }
    const times = (await probe(media, 'packet=pts_time')).packets.map(p => Number(p.pts_time)).filter(Number.isFinite).sort((a, b) => a - b)
    if (!times.length) throw new Bad('读不出这个成片的帧率', 422)
    return { media, info: { ...base, count: times.length, times } }
  })().catch(e => { timing.delete(key); throw e }))
  if (timing.size > 128) timing.delete(timing.keys().next().value)
  return timing.get(key)
}
async function drawing(rel, name, small) {
  const dir = await projectDir(rel)
  if (!PNG.test(name || '')) throw new Bad('没有这张图', 404)
  await readNotes(dir) // 顺便确认文件夹不是软链接
  const file = path.join(notesDir(dir), name), s = await fsp.lstat(file).catch(() => null)
  if (!s?.isFile()) throw new Bad('没有这张图', 404)
  return small ? [await shrink(file, s), 'image/jpeg'] : [file, 'image/png']
}

// ---------- 播放 ----------
async function inside(rel) { // 只许访问素材文件夹里面的东西
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new Bad('路径不对')
  let p
  try { p = await fsp.realpath(path.resolve(ROOT, rel)) } catch { throw new Bad('文件不存在', 404) }
  if (!p.startsWith(ROOT + path.sep)) throw new Bad('只能打开素材文件夹里的东西', 403)
  return p
}
// 缩略图和录音转码共用两个名额
const waiting = []
let active = 0
async function limited(task) {
  if (active < 2) active++
  else await new Promise(resolve => waiting.push(resolve))
  try { return await task() }
  finally { if (waiting.length) waiting.shift()(); else active-- }
}
const converting = new Map()
async function thumbnail(rel, big) { // big：给播放器当封面的大图
  const file = await inside(rel), kind = kindOf(file)
  if (path.relative(ROOT, file).split(path.sep).some(x => x.startsWith('.')) || !['image', 'video'].includes(kind))
    throw new Bad('不能为这个文件生成缩略图', 403)
  const s = await fsp.stat(file)
  if (!s.isFile()) throw new Bad('请选择文件')
  return shrink(file, s, big)
}
async function shrink(file, s, big) {
  const kind = kindOf(file), out = path.join(CACHE, crypto.createHash('sha1').update(`${file}|${s.size}|${s.mtimeMs}`).digest('hex') + (big ? '.big.jpg' : '.jpg'))
  if (!converting.has(out)) converting.set(out, limited(async () => {
    if ((await stat(out))?.size) return
    await fsp.mkdir(CACHE, { recursive: true })
    const tmp = out + '.' + crypto.randomUUID() + '.part.jpg'
    const input = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm,image2,png_pipe,jpeg_pipe,webp_pipe,gif']
    const times = [0]
    if (kind === 'video') {
      const r = await run('ffprobe', [...input, '-show_entries', 'format=duration', '-of', 'csv=p=0', file], CACHE, 10000)
      times.unshift(r.ok && Number(r.text) > 0 ? Number(r.text) * .12 : 1)
    }
    for (const t of times) {
      try {
        const seek = t ? ['-ss', String(t)] : []
        const r = await run('ffmpeg', [...input, '-nostdin', ...seek, '-i', file, '-frames:v', '1', '-vf', `scale=${big ? 1600 : 640}:-2`, '-q:v', '3', tmp], CACHE, 30000)
        if (r.ok && (await stat(tmp))?.size) return await fsp.rename(tmp, out)
      } finally { await fsp.rm(tmp, { force: true }) }
    }
    throw new Bad('读不到画面，无法生成缩略图', 422)
  }).finally(() => converting.delete(out)))
  await converting.get(out)
  return out
}
async function playable(file) { // Chrome 放不了 QuickTime 录的 .aifc，第一次播时转一份小的放缓存
  if (!/\.(aifc?|aiff)$/i.test(file)) return file
  const s = await fsp.stat(file)
  const out = path.join(CACHE, crypto.createHash('sha1').update(`${file}|${s.size}|${s.mtimeMs}`).digest('hex') + '.m4a')
  if (await stat(out)) return out
  if (!converting.has(out)) converting.set(out, limited(async () => {
    await fsp.mkdir(CACHE, { recursive: true })
    const tmp = out.replace(/\.m4a$/, '.part.m4a')
    const r = await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-c:a', 'aac_at', '-b:a', '128k', '-movflags', '+faststart', tmp], CACHE, 300_000)
    if (!r.ok) throw new Bad('这段录音转不了：' + r.text.slice(0, 200), 500)
    await fsp.rename(tmp, out)
  }).finally(() => converting.delete(out)))
  await converting.get(out)
  return out
}
async function sendFile(req, res, rel, player) {
  const src = await inside(rel)
  const type = MIME[path.extname(src).toLowerCase()]
  if (!type || path.relative(ROOT, src).split(path.sep).some(x => x.startsWith('.'))) throw new Bad('这种文件不能在这里打开', 403)
  const file = player && /\.mp4$/i.test(src) ? await frames(rel).then(x => x.media, () => src) : await playable(src)
  return streamMedia(req, res, file, type)
}
async function streamMedia(req, res, file, type) {
  const { size } = await fsp.stat(file)
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
  let start = 0, end = size - 1
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end) } else start = Math.max(0, size - +m[2])
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
    head['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  head['Content-Length'] = size ? end - start + 1 : 0
  res.writeHead(head['Content-Range'] ? 206 : 200, head)
  if (req.method === 'HEAD' || !size) return res.end()
  const st = fs.createReadStream(file, { start, end })
  st.on('error', () => res.destroy()); res.on('close', () => st.destroy())
  st.pipe(res)
}

// ---------- 素材库 ----------
// 图形和字体在 Graphics_library，音乐在 Music_rep，各自还是独立的文件夹，这里只读
const KIT = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2' }
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https://fonts.googleapis.com; frame-ancestors 'none'"
async function sendKit(req, res, rel) {
  if (!/^(render\.html|(js|css|fonts)\/[^\0]+\.(js|css|ttf|otf|woff2))$/.test(rel) || /(^|\/)\./.test(rel)) throw new Bad('没有这个文件', 404)
  const file = await inside('Graphics_library/' + rel), s = await fsp.stat(file)
  if (!file.startsWith(path.join(ROOT, 'Graphics_library') + path.sep) || !s.isFile()) throw new Bad('没有这个文件', 404)
  const tag = `"${s.size}-${Math.round(s.mtimeMs)}"` // 没改过就不重传，一套中文字体有 8 MB
  const head = { 'Content-Type': KIT[path.extname(file)], 'Cache-Control': 'no-cache', ETag: tag, 'X-Content-Type-Options': 'nosniff', ...(rel.endsWith('.html') && { 'Content-Security-Policy': CSP }) }
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, head); return res.end() }
  res.writeHead(200, { ...head, 'Content-Length': s.size })
  const st = fs.createReadStream(file)
  st.on('error', () => res.destroy()); res.on('close', () => st.destroy())
  st.pipe(res)
}
async function music() {
  const dir = path.join(ROOT, 'Music_rep')
  let lib
  try { lib = JSON.parse(await fsp.readFile(path.join(dir, 'library.json'), 'utf8')) }
  catch (e) { throw e.code === 'ENOENT' ? new Bad('曲库找不到了，应该在「视频素材/Music_rep」', 404) : new Bad('曲库的 library.json 读不出来：' + e.message, 500) }
  return { dir, tracks: await Promise.all((lib.tracks || []).map(async t => {
    const wave = await fsp.readFile(path.join(dir, 'data/waves', path.basename(String(t.id)) + '.json'), 'utf8').then(JSON.parse).catch(() => null)
    const { sha256, source_sha256, original_path, original_name, ...rest } = t
    return { ...rest, path: 'Music_rep/' + t.file, exists: !!(await stat(path.join(dir, String(t.file)))), wave: wave?.db || [] }
  })) }
}

// ---------- 接口 ----------
const api = {
  async 'POST /api/finish'(_, b) {
    const ids = batch(b)
    if (typeof b.finished !== 'boolean') throw new Bad('请指定是否完成')
    return change(async list => {
      for (const v of await selected(list, ids)) {
        if (!list.includes(v)) list.push(v)
        if (b.finished) v.finished = true
        else delete v.finished
      }
      return { ok: true }
    })
  },
  async 'POST /api/title'(_, b) { // 留空就回到默认：大纲里的标题，没有就用文件夹名
    const ids = batch({ ids: [b.id] }), title = typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : null
    if (title === null) throw new Bad('请填标题')
    if (title.length > 100) throw new Bad('标题太长了，100 字以内')
    return change(async list => {
      const [v] = await selected(list, ids), was = v.title || ''
      if (!list.includes(v)) list.push(v)
      if (title) v.title = title
      else delete v.title
      return { title: displayTitle(v, (await outline(v)).doc), was }
    })
  },
  async 'POST /api/remove'(_, b) { // 只从视频库拿掉卡片，文件夹和里面的东西都不碰
    const ids = batch(b)
    return change(async list => {
      const records = await selected(list, ids), inos = new Map()
      for (const v of records) {
        if (v.folder) try { inos.set(v, (await fsp.stat(path.join(ROOT, v.folder))).ino) }
        catch (e) { if (e.code !== 'ENOENT') throw e; await fsp.stat(ROOT) } // 整个素材文件夹都读不到，就先不删
        if (!list.includes(v)) list.push(v)
      }
      const original = [...list], trash = await load(TRASH), deletedAt = new Date().toISOString()
      // 从后往前删，逆序撤销时下标仍然有效；分开撤销也可按相邻记录定位。
      for (let i = list.length - 1; i >= 0; i--) if (records.includes(list[i])) {
        trash.push({ video: list[i], index: i, next: original[i+1]?.id, prev: list[i-1]?.id, deletedAt, ino: inos.get(list[i]) })
        list.splice(i, 1)
      }
      await save(TRASH, trash)
      return { ok: true, removed: ids }
    })
  },
  async 'POST /api/restore'(_, b) {
    const ids = batch(b)
    return change(async (list, after) => {
      for (const id of ids) if (list.some(v => v.id === id)) throw new Bad('视频已存在：' + id, 409) // 只有同名文件夹、没有记录的，可以接回去
      const trash = await load(TRASH)
      const indexes = ids.map(id => {
        const i = trash.findLastIndex(x => x.video.id === id)
        if (i < 0) throw new Bad('找不到已删除的视频：' + id, 404)
        return i
      })
      for (const i of indexes.sort((a, b) => b - a)) {
        putBack(list, trash.splice(i, 1)[0])
      }
      after(() => save(TRASH, trash))
      return { ok: true, restored: ids }
    })
  },
  async 'GET /api/videos'() {
    const out = []
    for (const v of await withFolders(await load())) {
      const s = await scan(v), { doc } = await outline(v)
      const full = s.chapters.find(c => c.name.includes('完整版'))
      const parts = s.chapters.filter(c => c !== full)
      out.push({
        id: v.id, title: displayTitle(v, doc), date: v.date || v.folder, folder: v.folder || null, exists: s.exists, finished: !!v.finished,
        chapters: s.chapters.map(({ name, state, use, projects }) => {
          const p = projects.find(x => x.path === use)
          return { name, state, project: use, version: p?.version ?? null, message: p?.message ?? '', link: p?.link ?? null, final: p?.final ?? null }
        }),
        total: parts.length, done: parts.filter(c => cut(c.state)).length, full: !!full && cut(full.state),
        uploaded: parts.filter(c => c.state === 'uploaded').length, fullUploaded: full?.state === 'uploaded',
        review: (full?.use && v.links?.[full.use]) || v.review || null, cover: s.cover || null,
      })
    }
    return { root: ROOT, videos: out, free: await free() }
  },
  async 'GET /api/video'(q) {
    const v = await getVideo(await load(), q.get('id'))
    const s = await scan(v)
    const { doc, files } = await outline(v, s.chapters)
    const j = {}
    for (const [k, x] of jobs) if (v.folder && k.startsWith(v.folder + '/')) j[k] = { state: x.state, version: x.version, text: x.state === 'failed' ? x.text : '' }
    return {
      id: v.id, title: displayTitle(v, doc), folder: v.folder || null, review: v.review || null,
      outline: doc, candidates: files, jobs: j, free: await free(), ...s,
    }
  },
  'GET /api/music': music,
  async 'POST /api/outline'(_, b) { return change(list => editOutline(list, b)) },
  async 'GET /api/folder'() {
    const now = new Date(), base = `${now.getMonth() + 1}-${now.getDate()}`
    let folder = base
    const used = new Set((await load()).flatMap(v => [v.id, v.folder]))
    for (let i = 2; used.has(folder) || await stat(path.join(ROOT, folder)); i++) folder = `${base}-${i}`
    return { folder }
  },
  'GET /api/versions': q => versionsFor(q.get('project')),
  async 'GET /api/version'(q) {
    const { v, oid, text, at, detail } = await versionQuery(q)
    return { v, oid, text, at, ...detail }
  },
  async 'GET /api/review'(q) { // 传过、但还不知道审片链接时，问一次 v2。要联网
    const rel = q.get('project'), dir = await projectDir(rel)
    if (!(await v2id(dir))) return { link: null }
    const p = await query(['people'], dir), link = p.ok ? p.text.match(LINK)?.[0] || null : null
    if (link) await saveLink(rel, link)
    return { link }
  },
  async 'GET /api/comments'(q) {
    const dir = await projectDir(q.get('project')), { list } = await readNotes(dir), pic = await picture(dir)
    const branch = pic?.branch ?? await branchOf(dir)
    await matchUnsaved(dir, branch, list, pic)
    return { dir: notesDir(dir), project: dir, branch, final: pic,
      notes: list.filter(on(branch)).map(n => ({ ...n, version:versionOf(n), here:about(n, pic) })) }
  },
  async 'POST /api/comments'(_, b) {
    const dir = await projectDir(b.project)
    if (!Object.hasOwn(noteActions, b.action)) throw new Bad('没有这个操作')
    return noteActions[b.action](dir, b)
  },
  'GET /api/frames': async q => (await frames(q.get('path'))).info,
  async 'GET /api/imported'(q) { // 上传前给人看一眼会带上哪些原始素材
    const dir = await projectDir(q.get('project'))
    return { files: (await entries(path.join(dir, 'assets/imported'))).filter(e => !e.name.startsWith('.')).map(e => e.name).sort(byName) }
  },
  async 'POST /api/push'(_, b) { await push(b.project, b); return { ok: true } },
  async 'POST /api/reveal'(_, b) {
    const r = await run('/usr/bin/open', ['-R', await inside(b.path)])
    if (!r.ok) throw new Bad('Finder 没打开：' + r.text, 500)
    return { ok: true }
  },
  async 'POST /api/trash'(_, b) { // 只认网页上列出来的单个素材，剪辑工程、成片、大纲都不在里面
    const s = await scan(await getVideo(await load(), b.id))
    const f = [...s.loose, ...s.chapters.flatMap(c => [...c.raws, ...c.mats, ...c.loose])].find(f => f.path === b.path)
    if (!f) throw new Bad('这个素材不在了，刷新一下再看', 404)
    if (f.kind === 'folder') throw new Bad('文件夹请在 Finder 里删')
    const full = path.join(ROOT, f.path)
    if (await inside(f.path) !== full) throw new Bad('这个素材其实放在别处，请在 Finder 里删', 403)
    if (f.size !== b.size || f.mtime !== b.mtime) throw new Bad('这个文件刚变过，可能还在拷，等一下再删', 409)
    const r = await run('trash', ['-s', full])
    if (!r.ok || await stat(full)) throw new Bad('没能移到废纸篓：' + r.text.slice(0, 300), 500)
    return { ok: true }
  },
  async 'POST /api/video'(_, b) {
    return change(async list => {
      const v = await getVideo(list, b.id)
      if (b.pick) (v.picks ??= {})[String(b.pick.chapter)] = String(b.pick.project)
      return { ok: true }
    })
  },
  async 'POST /api/new'(_, b) {
    const folder = String(b.folder || '').normalize('NFD')
    if (clean(folder) !== folder) throw new Bad('请检查文件夹名')
    if (b.text != null || b.filename != null) checkImport(b)
    if (!/^\d{1,2}-\d{1,2}(?!\d)/.test(folder) || folder.includes('..') || folder.length > 60) throw new Bad('文件夹名要以日期开头，比如 12-16')
    const base = path.join(ROOT, folder)
    return change(async (list, after) => {
      if (await stat(base)) {
        const trash = await load(TRASH), at = list.some(v => plain(v.folder) === plain(folder)) ? -1 : await dropped(trash, folder)
        if (at < 0) throw new Bad(`${folder} 已经存在，换个名字`)
        const [x] = trash.splice(at, 1), v = x.video // 那天的卡片删过、文件夹还在：放回来接着用
        if (list.some(o => o.id === v.id)) throw new Bad(`${folder} 已经存在，换个名字`)
        putBack(list, x)
        const kept = b.text != null && !!(await outline(v)).doc // 里面已经有大纲，不拿新的盖掉
        if (b.text != null && !kept) await createDoc(v, b)
        after(() => save(TRASH, trash))
        return { id: v.id, back: true, kept }
      }
      const old = list.find(v => v.id === folder || v.folder === folder)
      if (old) throw new Bad(`《${old.title}》的记录已经用了 ${folder}，换个文件夹名，或者先在视频库删掉那条记录`)
      await fsp.mkdir(base)
      const v = { id: folder, title: folder, date: folder, folder }
      if (b.text != null) await createDoc(v, b)
      list.push(v)
      return { id: folder }
    })
  },
}

async function body(req, max = 4_000_000) {
  req.setEncoding('utf8')
  let s = ''
  for await (const c of req) { s += c; if (s.length > max) throw new Bad('内容太大', 413) }
  try { const b = JSON.parse(s || '{}'); if (b && typeof b === 'object') return b } catch {}
  throw new Bad('请求格式不对')
}

http.createServer(async (req, res) => {
  const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)) }
  try {
    // 只认本机网页自己发来的请求，别的网站碰不到
    if (!HOSTS.has(req.headers.host)) throw new Bad('只能在本机打开', 403)
    const url = new URL(req.url, `http://${req.headers.host}`)
    if (url.pathname !== '/' && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw new Bad('不接受其他网站的请求', 403)
    if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) throw new Bad('不接受其他网站的请求', 403)
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': CSP })
      return res.end(await fsp.readFile(path.join(HERE, 'index.html')))
    }
    const pic = { '/icons.svg': ['icons.svg', 'image/svg+xml'], '/logo.png': ['logo/mark.png', 'image/png'] }[url.pathname]
    if (pic && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': pic[1], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
      return res.end(await fsp.readFile(path.join(HERE, pic[0])))
    }
    if (['/kit.js', '/music.js', '/player.js', '/markdown.js', '/outline.js', '/editor.js', '/vendor/codemirror.js'].includes(url.pathname) && req.method === 'GET') {
      const code = await fsp.readFile(path.join(HERE, url.pathname))
      res.writeHead(200, { 'Content-Type': KIT['.js'], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
      return res.end(code)
    }
    if (url.pathname.startsWith('/gl/') && req.method === 'GET') return await sendKit(req, res, decodeURIComponent(url.pathname.slice(4)))
    if (url.pathname === '/thumb' && req.method === 'GET') {
      const data = await fsp.readFile(await thumbnail(url.searchParams.get('path'), url.searchParams.get('big') === '1'))
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' })
      return res.end(data)
    }
    if (url.pathname === '/drawing' && req.method === 'GET') {
      const [file, type] = await drawing(url.searchParams.get('project'), url.searchParams.get('name'), url.searchParams.get('small') === '1')
      const data = await fsp.readFile(file)
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' })
      return res.end(data)
    }
    if (url.pathname === '/version/frames' && req.method === 'GET') return json(200, (await versionFrames(await versionQuery(url.searchParams, true))).info)
    if (url.pathname === '/version/media' && ['GET', 'HEAD'].includes(req.method)) {
      const x = await versionQuery(url.searchParams, true)
      const { media } = await versionFrames(x)
      return await streamMedia(req, res, media, MIME[path.extname(x.render).toLowerCase()])
    }
    if (url.pathname === '/media' && ['GET', 'HEAD'].includes(req.method)) return await sendFile(req, res, url.searchParams.get('path'), url.searchParams.get('player') === '1')
    const fn = api[`${req.method} ${url.pathname}`]
    if (!fn) throw new Bad('没有这个页面', 404)
    json(200, await fn(url.searchParams, req.method === 'POST' ? await body(req, url.pathname === '/api/comments' ? 24_000_000 : undefined) : null))
  } catch (e) {
    if (!(e instanceof Bad)) console.error(e)
    if (res.headersSent) res.destroy()
    else json(e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message })
  }
}).listen(PORT, '127.0.0.1', () => console.log(`视频工作台 http://localhost:${PORT}`))
