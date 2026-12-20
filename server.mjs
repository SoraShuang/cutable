// 视频工作台：本机服务，没有第三方依赖。
// 真正的内容都在文件夹里（原片、剪辑工程），这里只负责扫描和显示。
// videos.json 只记文件夹里看不出来的东西：标题、是不是做完了、审片链接。
import { readHistory, highWater, reconcile, readRegular, checkPNG, HistoryError } from './cutable/history.mjs'
import { uploadJob, uploadProgress } from './cutable/upload-progress.mjs'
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
function queued(fn) {
  const run = queue.then(fn)
  queue = run.catch(() => {})
  return run
}
function change(fn) {
  return queued(async () => {
    const list = await load()
    // 删除先存备份，恢复先存档案。中途失败也至少留有一份。
    let after
    const out = await fn(list, task => { after = task })
    await save(DATA, list)
    if (after) await after()
    return out
  })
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
  const known = new Set(list.map(v => plain(v.folder)).filter(Boolean)), trash = await load(TRASH)
  for (const d of await dirs(ROOT)) if (dated(d) && !known.has(plain(d)) && await dropped(trash, d) < 0) {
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
async function files(dir, deep = 0, pre = '', raw = false) {
  const out = []
  for (const e of await entries(dir)) {
    if (e.name.startsWith('.') || /\.md$/i.test(e.name) || !(e.isFile() || e.isDirectory())) continue
    const p = path.join(dir, e.name), name = pre + e.name
    if (e.isDirectory() && deep) { out.push(...await files(p, deep - 1, name + '/',raw)); continue }
    const s = await stat(p)
    if (s) out.push({ name, path: path.relative(ROOT, p), ...(raw && {fileId:s.dev+':'+s.ino,mtimeMs:Math.floor(s.mtimeMs)}), size: s.size, mtime: s.mtimeMs, kind: e.isDirectory() ? 'folder' : kindOf(e.name) })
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

const RAW_BOOK = '.raw-comments.json'
const projectName = name => /^剪辑工程(?:-\d+)?$/.test(name)
const isDir = async p => !!(await fsp.lstat(p).catch(() => null))?.isDirectory()
const dated = name => /^\d{1,2}-\d{1,2}/.test(name)
const reserved = new Set(['工作台','Graphics_library','Music_rep','剪辑标准','shots','小吉','小双-3D'].map(plain))
function validName(name, video = false) {
  if (typeof name !== 'string' || !name || name !== name.trim() || /^[.]|[.]$|[\/\\:\x00-\x1f\x7f]/.test(name) ||
      Buffer.byteLength(name.normalize('NFD')) > 220 || video && reserved.has(plain(name))) throw new Bad('请检查名字')
  return name
}
const displayTitle = v => v.title || v.folder || v.id

async function chapter(base, name, v, children = []) {
  const root = name === '.', dir = path.join(base, name)
  const projects = [], hasRaw = await isDir(path.join(dir,'原片'))
  const self = await isDir(path.join(dir, '.v2'))
  if (self) projects.push(await project(dir, v))
  else for (const d of await dirs(dir)) {
    if (root && !projectName(d) || ['原片','素材'].includes(d)) continue
    if (await isDir(path.join(dir,d,'.v2'))) projects.push(await project(path.join(dir,d),v))
  }
  projects.sort((a,b) => b.savedAt - a.savedAt)
  const raws = hasRaw ? await files(path.join(dir, '原片'), 2, '', true) : []
  const mats = await isDir(path.join(dir,'素材')) ? await files(path.join(dir,'素材'),2) : []
  const known = new Set(['原片','素材', ...children, ...projects.map(p => p.name)])
  const loose = (await files(dir)).filter(f => !known.has(f.name) && !projectName(f.name) &&
    (!(self || root) || ['audio','video'].includes(f.kind)))
  const use = projects.find(p => p.path === v.picks?.[name]) || projects[0] || null
  const behind = use?.version && !use.uploaded && (!use.online || use.pushed)
  const state = use?.final ? (behind ? 'upload' : use.uploaded && !use.unsaved ? 'uploaded' : 'done') : use ? 'editing' : raws.length || loose.length ? 'recorded' : 'empty'
  const hasBook = !!await fsp.lstat(path.join(dir, RAW_BOOK)).catch(() => null)
  return { name, root, path:path.relative(ROOT,dir), hasRaw, hasBook, state, use:use?.path || null, projects, raws, mats, loose }
}

async function scan(v) {
  const base = v.folder && path.join(ROOT, v.folder)
  if (!base || path.dirname(base) !== ROOT || !await isDir(base)) return { exists:false, chapters:[], loose:[] }
  const chapters = []
  for (const d of (await dirs(base)).sort(byName)) {
    if (projectName(d) || ['原片','素材','BGM','封面'].includes(d)) continue
    const c = await chapter(base, d, v)
    if (/^\d+[-_. ]/.test(d) || c.projects.length) chapters.push(c)
  }
  const top = await chapter(base, '.', v, chapters.map(c => c.name))
  if (chapters.length && top.hasBook && !top.raws.length && !top.projects.length) {
    const book = await readBook(base).catch(() => null)
    if (book && !book.notes.length && !book.brief) top.hasBook = false
  }
  const mode = !chapters.length ? 'single' : top.raws.length || top.projects.length || top.hasBook ? 'mixed' : 'chapters'
  if (mode !== 'chapters') chapters.unshift(top)
  return { exists:true, mode, chapters, loose:mode === 'chapters' ? recorded(top.loose) : [], cover:await cover(base) }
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

// 原片意见只属于本次目录，和工程、分支、成片版本无关。
async function unit(id, name, undo = false) {
  const v = await getVideo(await load(), id), s = await scan(v)
  let c = s.chapters.find(c => c.name === name)
  // 原片已移走时，删除最后一条失联评论会让「原有内容」消失。撤销仍能凭令牌找到它。
  if (undo && name === '.' && s.mode === 'chapters') c = {path:v.folder,raws:[]}
  if (!c) throw new Bad('找不到这个目录', 404)
  const dir = path.join(ROOT, c.path)
  if (await inside(c.path) !== dir) throw new Bad('目录已经变了', 409)
  return { v, c, dir, mode:s.mode }
}
async function references(dir) {
  return (await entries(dir)).filter(e => e.isFile() && !e.name.startsWith('.') && /\.md$/i.test(e.name) &&
    !/^(readme|agents|skill|剪辑回报|剪辑提示词|新对话提示词|发布文案)\.md$|剪辑交接\.md$/i.test(e.name))
    .map(e => e.name).sort(byName).map(n => path.join(dir,n))
}
async function readBook(dir) {
  const file = path.join(dir, RAW_BOOK)
  let h
  try {
    h = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    if (!(await h.stat()).isFile()) throw Error()
    const book = JSON.parse(await h.readFile('utf8'))
    if (book.schema !== 1 || typeof book.brief !== 'string' || !Array.isArray(book.notes) ||
        new Set(book.notes.map(n => n.id)).size !== book.notes.length ||
        book.notes.some(n => !n || typeof n.id !== 'string' || typeof n.file !== 'string' || typeof n.text !== 'string' ||
          typeof n.fileId !== 'string' || !Number.isSafeInteger(n.size) || !Number.isSafeInteger(n.mtimeMs) || !Number.isSafeInteger(n.at) || n.at < 0)) throw Error()
    return book
  } catch (e) {
    if (e.code === 'ENOENT') return {schema:1,brief:'',notes:[]}
    throw new Bad('原片评论读不出来，没有改动文件', 409)
  } finally { await h?.close() }
}
const sameRaw = (f,n) => f.fileId === n.fileId && f.size === n.size && f.mtimeMs === n.mtimeMs
function locateRaw(files, n) {
  const matches = files.filter(f => sameRaw(f,n))
  return matches.find(f => f.name === n.file) || (matches.length === 1 ? matches[0] : null)
}
async function rawInfo(id, name, selected) {
  const {v,c,dir} = await unit(id,name), files = recorded(c.raws)
  const {brief,notes} = await readBook(dir)
  const md = [...(!c.root ? await references(path.join(ROOT,v.folder)) : []), ...await references(dir)]
  const p = c.projects.find(x => x.path === (selected || c.use))
  if (selected && !p) throw new Bad('工程已经变了，请刷新',409)
  let project = p ? path.join(ROOT,p.path) : path.join(dir,'剪辑工程')
  if (!p) {
    const children = new Set((await entries(dir)).map(e => e.name))
    for (let i = 2; children.has(path.basename(project)); i++) {
      if (await isDir(project) && !(await fsp.readdir(project)).length) break
      project = path.join(dir,'剪辑工程-' + i)
    }
  }
  return { dir, md, brief, files, project, branch:p?.branch, version:p?.version, notes:notes.map(n => {
    const f = locateRaw(files,n)
    return {...n, file:f?.name || n.file, missing:!f}
  }) }
}
const removedRaw = new Map()
async function writeRaw(b) {
  const {c,dir} = await unit(b.id,b.unit,b.action === 'undo'), files = recorded(c.raws)
  const book = await readBook(dir), {notes} = book
  const out = {ok:true}
  if (b.action === 'brief') {
    if (book.brief !== b.before) throw new Bad('说明已经变了，请重新打开',409)
    book.brief = say(b.brief, 10000)
  } else if (b.action === 'add') {
    const f = files.find(f => f.name === b.file && sameRaw(f,b))
    if (!f || await inside(f.path) !== path.join(ROOT,f.path)) throw new Bad('原片已变，请重新选择',409)
    const text = say(b.text)
    if (!text || !Number.isSafeInteger(b.at) || b.at < 0) throw new Bad('请检查时间和评论')
    out.id = 'r-' + crypto.randomUUID()
    notes.push({id:out.id,file:f.name,fileId:f.fileId,size:f.size,mtimeMs:f.mtimeMs,at:b.at,text})
  } else if (b.action === 'undo') {
    const item = removedRaw.get(b.token)
    if (!item || item.identity !== await chapterIdentity(dir) || notes.some(n => n.id === item.note.id)) throw new Bad('没找到这条评论',404)
    notes.splice(item.index,0,item.note)
  } else {
    if (!['edit','delete'].includes(b.action)) throw new Bad('没有这个操作')
    const index = notes.findIndex(n => n.id === b.note), n = notes[index]
    if (!n || n.text !== b.before) throw new Bad('原片评论已经变了',409)
    if (b.action === 'edit') {
      if (!locateRaw(files,n)) throw new Bad('原片未找到',409)
      n.text = say(b.text)
      if (!n.text) throw new Bad('请写点什么')
    } else {
      out.token = crypto.randomUUID()
      notes.splice(index,1)
      removedRaw.set(out.token,{note:n,index,identity:await chapterIdentity(dir)})
      setTimeout(() => removedRaw.delete(out.token), 3600000).unref()
    }
  }
  for (const n of notes) n.file = locateRaw(files,n)?.name || n.file
  await save(path.join(dir, RAW_BOOK),book)
  if (b.action === 'undo') removedRaw.delete(b.token)
  return out
}

function today() {
  const d = new Date()
  return [d.getMonth()+1,d.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
}

// ---------- v2 ----------
const toolPath = ENV.PATH.split(':').filter(p => path.isAbsolute(p))
const executable = file => { try { return fs.statSync(file).isFile() && (fs.accessSync(file, fs.constants.X_OK), true) } catch { return false } }
const locate = name => toolPath.map(dir => path.join(dir,name)).find(executable)
const trashBin = process.env.DESK_BIN ? path.resolve(process.env.DESK_BIN,'trash') : '/usr/bin/trash'
function requireTrash() {
  if (!executable(trashBin)) throw new Bad('系统不支持移到废纸篓',503)
  return trashBin
}
// 系统 git 是启动器。先看实际开发者目录，扫描和后台检查都不能拉起系统安装弹窗。
let gitProbe
async function gitBin() {
  const git = locate('git')
  if (!git || await fsp.realpath(git).catch(()=>null) !== '/usr/bin/git') return git
  if (!gitProbe || Date.now() - gitProbe.at > 5000) {
    gitProbe = {at:Date.now(), probe:run('/usr/bin/xcode-select',['-p'],'/',2000).then(r=>{
      const real = path.join(r.text,'usr/bin/git')
      return r.ok && path.isAbsolute(real) && executable(real) ? real : null
    })}
  }
  return gitProbe.probe
}
async function handoffTools() {
  const skill = path.join(ROOT,'剪辑标准/SKILL.md')
  const skillPath = await fsp.realpath(skill).catch(()=>null) === skill && (await stat(skill))?.isFile() ? skill : null
  const dirs = new Set()
  let canThumb = false
  for (const name of ['v2','ffmpeg','ffprobe','git']) {
    const file = locate(name)
    if (!file || name==='git' && !await gitBin() || process.env.DESK_ROOT && name==='v2' && path.dirname(file)!==process.env.DESK_BIN) continue
    if (name === 'ffmpeg') canThumb = true
    dirs.add(path.dirname(file))
  }
  return {skillPath,toolDirs:[...dirs],trashAvailable:executable(trashBin),canThumb}
}
async function run(cmd, args, cwd, ms = 60_000) {
  if (cmd === 'git' || cmd === 'v2') {
    const git = await gitBin()
    if (!git) return {ok:false,missing:true,text:'需要安装 Git'}
    if (cmd === 'git') cmd=git
  }
  return new Promise(res => execFile(cmd, args, { cwd, env: ENV, timeout: ms, maxBuffer: 8e6 }, (err, out, errout) =>
    res({ ok: !err, code: err?.code, missing: err?.code === 'ENOENT', text: (out + (errout ? '\n' + errout : '')).trim() })))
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
  if (process.env.DESK_BIN !== undefined || process.env.DESK_APP_DATA !== undefined) throw new Bad('测试模式下不能上传', 403)
  const dir = await projectDir(rel)
  if (jobs.get(rel)?.state === 'running') return
  const { version } = JSON.parse(await fsp.readFile(path.join(dir, '.v2/commit.json'), 'utf8').catch(() => '{}'))
  if (!version) throw new Bad('这个工程还没存过版本，先让 Agent 存一版')
  const branch = await branchOf(dir)
  if (expected.branch && (expected.branch !== branch || expected.version !== version)) throw new Bad('最新版本已变化，请重新确认上传', 409)
  if (!await gitBin()) throw new Bad('需要安装 Git',503)
  if (jobs.get(rel)?.state === 'running') return
  const job = { state: 'running', text: '', at: Date.now() }
  jobs.set(rel, job)
  // 与 Rust 一样，子进程写入时就合并两路，避免上一批的 stderr 百分比落到下一批 stdout 之后。
  const p = spawn('/bin/sh', ['-c', 'exec v2 push 2>&1'], { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
  const add = b => { job.text = (job.text + b).slice(-4000) }
  p.stdout.setEncoding('utf8').on('data', chunk => {
    job.progress = uploadProgress(job.progress, chunk)
    add(chunk)
  })
  p.stderr.on('data', add)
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
async function commentProject(rel) {
  const dir = await projectDir(rel)
  if (path.relative(ROOT,dir) !== rel) throw new Bad('评论工程的位置不对',403)
  return dir
}
async function readNotes(dir) {
  const at = notesDir(dir), file = path.join(at, NOTES), kind = async p => fsp.lstat(p).catch(e => { if (e.code === 'ENOENT') return null; throw e })
  const [d, f] = [await kind(at), await kind(file)]
  if (d && !d.isDirectory() || f && !f.isFile()) throw new Bad('评论文件的位置不对，没有动它', 403)
  const text = f ? (await readRegular(file)).toString('utf8') : ''
  let list
  try { list = f ? JSON.parse(text) ?? [] : [] } catch {}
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
const versionRefs = branch => branch === 'main' ? 'refs/tags' : 'refs/v2/branch/' + branch
const validBranch = branch => /^[a-z0-9][a-z0-9-]{0,39}$/.test(branch)
// save 先写 commit.json 后落版本标签。只查这两处的时间，轮询无需为每个工程启动 Git。
async function thumbRev(p) {
  if (!validBranch(p.branch)) return [null, null]
  return Promise.all([versionRefs(p.branch), 'packed-refs'].map(async name => {
    const file = path.join(ROOT, p.path, '.git', name)
    if (await fsp.realpath(file).catch(() => null) !== file) return null
    const s = await fsp.stat(file, { bigint: true }).catch(() => null)
    return s?.mtimeNs.toString() ?? null
  }))
}
async function refsOf(dir, branch) {
  if (!validBranch(branch)) throw new Bad('不支持这个分支')
  const git = path.join(dir, '.git')
  if (!(await fsp.lstat(git).catch(() => null))?.isDirectory()) return []
  const prefix = versionRefs(branch) + '/'
  if (!await gitBin()) throw new Bad('需要安装 Git',503)
  const r = await run('git', [...gitRead, 'for-each-ref', '--format=%(refname) %(objectname)', prefix], dir, 10000)
  if (!r.ok) throw new Bad('读不出工程的历史版本', 500)
  return r.text.split('\n').flatMap(line => {
    const [ref, oid] = line.split(' '), v = ref.slice(prefix.length)
    return ref.startsWith(prefix) && /^v\d+$/.test(v) && /^[a-f0-9]{40,64}$/.test(oid) ? [{ v, oid }] : []
  }).sort((a, b) => vnum(b.v) - vnum(a.v))
}
async function readBatch(dir, refs) {
  const git = await gitBin()
  if (!git) throw new Bad('需要安装 Git',503)
  // cat-file 按字节报长度，中文不能按 JS 字符数切。每版只缓存成片对应的那一条资产。
  const requests = refs.flatMap(({oid}) => ['commit', 'assets'].map(k => oid + ':.v2/' + k + '.json\n'))
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Bad('读不出版本记录', 500))
    const proc = execFile(git, [...gitRead, 'cat-file', '--batch'], { cwd: dir, env: ENV, encoding: 'buffer', timeout: 20000, maxBuffer: 64 << 20 }, (err, out) => {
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
  const project = (await load()).find(x => x.folder && (rel + '/').startsWith(x.folder + '/'))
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
// 只取标签和分支引用，不打开各版的 Git 对象。没有评论时也不用查引用。
async function mergeNotes(dir, branch, list, book, removed = [], write = false) {
  const refs = list.length || book.entries.length || removed.length ? await refsOf(dir,branch).catch(e => {
    if (e.code === 503) return [] // 未装 Git 也能读当前评论
    throw e
  }) : []
  // 未存成片可能在两次轮询间既存版、又清了评论。只有原有的指纹能证明归属。
  const saved = async n => {
    const hint = await fsp.readFile(unsavedKey(dir,n),'utf8').then(JSON.parse).catch(()=>null)
    if (!hint?.hash) return
    const later = refs.filter(r=>vnum(r.v)>vnum(hint.after))
    return (await records(dir,later)).reverse().find(r=>r.hash===hint.hash)?.v
  }
  return reconcile(dir,branch,new Map(refs.map(r=>[r.v,r.oid])),book,list,removed,write,saved)
}
async function commentView(dir) {
  const {list} = await readNotes(dir), pic = await picture(dir)
  const branch = pic?.branch ?? await branchOf(dir)
  await matchUnsaved(dir,branch,list,pic)
  const {history,historyPending,images} = await mergeNotes(dir,branch,list,await readHistory(dir))
  return {images, reply:{dir:notesDir(dir), project:dir, branch, final:pic, history, historyPending,
    notes:list.filter(on(branch)).map(n => ({...n,version:versionOf(n),here:about(n,pic)}))}}
}
// 补录和所有写操作共用一条队列。sync 只写历史，绝不重写 v2 原件。
function editNotes(dir, step, expectedBranch) {
  const run = (lanes.get(dir) || Promise.resolve()).then(async () => {
    const at = notesDir(dir), file = path.join(at, NOTES), tmp = path.join(at, '.' + crypto.randomUUID() + '.tmp')
    for (let i = 0; i < 40; i++) {
      const { text, list } = await readNotes(dir), pic = await picture(dir)
      const branch = pic?.branch ?? await branchOf(dir)
      if (expectedBranch && expectedBranch !== branch) throw new Bad('工程已经切换分支',409)
      await matchUnsaved(dir, branch, list, pic)
      const book = await readHistory(dir), before = list.slice()
      highest.set(dir,Math.max(highest.get(dir) || 0,highWater(book.entries)))
      const result = step && await step(list, pic, branch)
      const removed = before.filter(n=>!list.includes(n))
      const archive = await mergeNotes(dir,branch,list,book,removed,true)
      const unchanged = async () => (await readNotes(dir)).text === text
      if (!step) {
        if (await archive.commit(unchanged)) return {ok:true}
        await pause(10)
        continue
      }
      await fsp.mkdir(at, { recursive: true })
      await fsp.writeFile(path.join(at, '.gitignore'), '*\n', { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e })
      try {
        await fsp.writeFile(tmp, JSON.stringify(list, null, 2) + '\n', { flag: 'wx', flush: true })
        const saved = await archive.commit(async () => {
          if (!await unchanged()) return false
          await fsp.rename(tmp,file)
          return true
        })
        if (!saved) { await pause(10); continue }
      } finally { await fsp.rm(tmp, { force: true }) }
      await pause(120)
      if (result.kept((await readNotes(dir)).list)) return result.out
    }
    throw new Bad('评论没存上，v2 正在写同一个文件，等一下再试', 409)
  })
  lanes.set(dir, run.catch(() => {}))
  return run
}
function pngOf(b64) {
  if (typeof b64 !== 'string' || b64.length > 22_000_000) throw new Bad('图片太大', 413)
  const b = Buffer.from(b64, 'base64')
  return checkPNG(b)
}
const say = (s, max = 4000) => {
  if (typeof s !== 'string') throw new Bad('请写点什么')
  if (s.length > max) throw new Bad(`太长了，${max} 字以内`)
  return s.replace(/\r\n?/g, '\n').trim()
}
const BIN = path.join(CACHE, '删掉的评论') // 删掉的在这里留一天，给「撤销」用
const numOf = id => Number(/^c(\d+)$/.exec(id)?.[1] || 0)
const noteActions = {
  sync: (dir,b) => editNotes(dir,null,b.branch),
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
      if (!Number.isSafeInteger(n)) throw new Bad('评论编号不对',500)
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
        await fsp.writeFile(path.join(bin, 'note.json'), JSON.stringify({ dir, chapterIdentity: await chapterIdentity(dir), note: gone, next: list[i]?.id }))
        if (PNG.test(gone.drawing)) {
          const src = path.join(notesDir(dir),gone.drawing)
          if ((await fsp.lstat(src).catch(()=>null))?.isFile()) await fsp.writeFile(path.join(bin,'drawing.png'),await readRegular(src,16_000_000))
        }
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
    const { dir: from, chapterIdentity: fromId, note, next } = await fsp.readFile(path.join(bin, 'note.json'), 'utf8').then(JSON.parse).catch(() => ({}))
    if (fromId ? fromId !== await chapterIdentity(dir) : from !== dir) throw new Bad('撤销不了了', 404)
    const out = await editNotes(dir, async (list, _, branch) => {
      if (!on(branch)(note)) throw new Bad('请回到原来的分支再撤销', 409)
      const back = { ...note }
      if (list.some(x => x.id === back.id)) back.id = 'c' + (Math.max(highest.get(dir) || 0, ...list.map(x => numOf(x.id))) + 1)
      if (PNG.test(note.drawing) && await stat(path.join(bin, 'drawing.png'))) {
        back.drawing = list.some(x => x.drawing === note.drawing) ? back.id + '.png' : note.drawing
        await fsp.mkdir(notesDir(dir), { recursive: true })
        const dest = path.join(notesDir(dir),back.drawing), data = await readRegular(path.join(bin,'drawing.png'),16_000_000)
        try { await fsp.writeFile(dest,data,{flag:'wx',flush:true}) } catch(e) {
          if (e.code !== 'EEXIST' || !(await readRegular(dest,16_000_000)).equals(data)) throw new Bad('标记图已经被占用',409)
        }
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
async function drawing(rel, name, small, key) {
  const dir = await commentProject(rel)
  if (key !== null) {
    if (!/^[0-9a-f]{32}$/.test(key) || name !== null) throw new Bad('没有这张图',404)
    const {images,reply} = await commentView(dir)
    const file = images.get(key)
    if (!file || !reply.history.some(n=>n.key===key && n.hasDrawing)) throw new Bad('没有这张图',404)
    return small ? [await shrink(file,await fsp.lstat(file)), 'image/jpeg'] : [file,'image/png']
  }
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
// 历史对象没有后缀。只解码一帧，避免创建帧表或重封装整个文件。
async function versionThumbnail(q) {
  let file, render
  if (q.get('v') === 'latest') {
    const dir = await projectDir(q.get('project')), branch = q.get('branch')
    if (!branch) throw new Bad('请指定分支')
    if (branch !== await branchOf(dir)) throw new Bad('工程已经切换分支', 409)
    // 只在没有任何已存版本时使用工作成片，缺片不能借旧版或未存画面。
    const [ref] = await refsOf(dir, branch)
    if (ref) {
      const [x] = await records(dir, [ref])
      file = await objectFile(dir, x)
      if (!file) throw new Bad('本地找不到这一版成片',404)
      render = x.render
    } else {
      const x = await picture(dir)
      if (x?.version !== 'unsaved' || x.branch !== branch) throw new Bad('本地找不到未存成片',404)
      file = path.join(ROOT, x.path)
      render = x.path
    }
  } else if (q.get('v') === 'unsaved') {
    const x = await picture(await projectDir(q.get('project')))
    if (!x) throw new Bad('本地找不到这一版成片',404)
    if (x.version !== 'unsaved' || x.branch !== q.get('branch') || !q.has('mtime') || x.mtime !== Number(q.get('mtime')))
      throw new Bad('成片已经变化',409)
    render = x.path
    file = path.join(ROOT,x.path)
  } else {
    if (!q.get('branch') || !q.get('oid')) throw new Bad('请指定分支和版本')
    ;({file,render} = await versionQuery(q,true))
  }
  if (!isVideo(render)) throw new Bad('不是视频',403)
  const s = await fsp.lstat(file).catch(() => null)
  if (!s?.isFile()) throw new Bad('本地找不到这一版成片',404)
  return shrink(file,s,false,true)
}
async function shrink(file, s, big, small = false) {
  const kind = small ? 'video' : kindOf(file), out = path.join(CACHE, crypto.createHash('sha1').update(`${file}|${s.size}|${s.mtimeMs}`).digest('hex') + (small ? '.'+s.ctimeMs+'.vthumb.jpg' : big ? '.big.jpg' : '.jpg'))
  if (small && (await stat(out))?.size) return out
  if (!converting.has(out)) converting.set(out, limited(async () => {
    if ((await stat(out))?.size) return
    await fsp.mkdir(CACHE, { recursive: true })
    const tmp = out + '.' + crypto.randomUUID() + '.part.jpg'
    const input = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', small ? 'mov,matroska,webm' : 'mov,matroska,webm,image2,png_pipe,jpeg_pipe,webp_pipe,gif']
    const times = [0]
    if (kind === 'video') {
      const r = await run('ffprobe', [...input, '-show_entries', 'format=duration', '-of', 'csv=p=0', file], CACHE, 10000)
      times.unshift(r.ok && Number(r.text) > 0 ? Number(r.text) * .12 : 1)
    }
    for (const t of times) {
      try {
        const seek = t ? ['-ss', String(t)] : []
        const r = await run('ffmpeg', [...input, '-nostdin', ...seek, '-i', file, '-frames:v', '1', '-vf', small ? "scale='min(320,iw)':'min(180,ih)':force_original_aspect_ratio=decrease" : `scale=${big ? 1600 : 640}:-2`, '-q:v', '3', tmp], CACHE, 30000)
        if (small && r.missing) throw new Bad('找不到 ffmpeg',503)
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
// ---------- 章节编辑（调用方持有写入权） ----------
const chapterJournal = path.join(path.dirname(DATA), '.chapter-edit.json')
const deletedChapters = new Map()
const chapterHash = text => crypto.createHash('sha256').update(text).digest('hex')
const chapterConflict = (msg = '章节目录已变化，请刷新后再试') => { throw new Bad(msg, 409) }
const chapterStat = file => fsp.lstat(file, {bigint:true}).catch(e => {
  if (e.code === 'ENOENT') return null
  throw e
})
async function chapterIdentity(dir) {
  const st = await chapterStat(dir)
  if (!st) chapterConflict()
  if (!st.isDirectory()) throw new Bad('只允许操作真实目录', 403)
  return [st.dev, st.ino].join(':')
}
function chapterSegment(name) {
  if (typeof name !== 'string' || !name || name.startsWith('.') || /[\/\0]/.test(name) ||
      Buffer.from(name).toString() !== name) throw new Bad('目录位置不对',403)
  return name
}
const chapterSpecial = name => projectName(name) || ['原片','素材','BGM','封面'].includes(name)
const chapterFull = name => name.includes('完整版')
const chapterNumber = name => /^(\d+)([-_. ]\s*)(.*)$/s.exec(name)
const chapterTitle = name => chapterNumber(name)?.[3] ?? name

// 所有路径由已核验的父目录与单段名拼出。排他移动即使目标是空目录也不能替换它。
const chapterScript = "ObjC.import('Foundation'); ObjC.bindFunction('renamex_np',['int',['char *','char *','unsigned int']]); function run(a){return $.renamex_np(a[0],a[1],4)}"
async function moveChapterDir(from, to, identity) {
  if (await chapterStat(to) || await chapterIdentity(from) !== identity) chapterConflict()
  const r = await run('/usr/bin/osascript', ['-l','JavaScript','-e',chapterScript,from,to])
  if (!r.ok || r.text !== '0' || await chapterIdentity(to) !== identity)
    chapterConflict('目录移动失败，请检查占用和权限')
}

async function chapterText(file) {
  const st = await chapterStat(file)
  if (!st) return null
  if (!st.isFile()) throw new Bad('档案路径不安全',403)
  const fd = await fsp.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try { return await fd.readFile('utf8') } finally { await fd.close() }
}

async function chapterRev(v, s) {
  if (!s.exists) return null
  const base = path.join(ROOT, chapterSegment(v.folder))
  const rows = [v.folder, await chapterIdentity(base)]
  for (const c of s.chapters) if (!c.root) rows.push([c.name, await chapterIdentity(path.join(base,c.name))])
  return chapterHash(JSON.stringify(rows))
}

// 与 scan 的章节判定一致，但严格读目录，不启动线上查询。
async function chapterSnapshot(v) {
  const base = path.join(ROOT,chapterSegment(v.folder)), baseId = await chapterIdentity(base)
  const entries = await fsp.readdir(base,{withFileTypes:true}), chapters = []
  for (const d of entries.filter(e => e.isDirectory() && !e.name.startsWith('.') && !chapterSpecial(e.name)).sort((a,b) => byName(a.name,b.name))) {
    const name = d.name, dir = path.join(base,name), identity = await chapterIdentity(dir)
    const projects = []
    if ((await chapterStat(path.join(dir,'.v2')))?.isDirectory()) projects.push(dir)
    else for (const child of await fsp.readdir(dir,{withFileTypes:true})) {
      if (!child.isDirectory() || child.name.startsWith('.') || ['原片','素材'].includes(child.name)) continue
      const p = path.join(dir,child.name)
      if ((await chapterStat(path.join(p,'.v2')))?.isDirectory()) projects.push(p)
    }
    if (chapterNumber(name) || projects.length) chapters.push({name,identity,projects})
  }
  const rev = chapterHash(JSON.stringify([v.folder,baseId,...chapters.map(c => [c.name,c.identity])]))
  return {base,baseId,entries,chapters,rev}
}

function planChapters(b, {entries,chapters}) {
  const names = chapters.map(c => c.name).filter(n => !chapterFull(n))
  const renamed = [], titles = new Set()
  let deleted = null
  const add = (from,to) => {
    if (from.normalize() === to.normalize()) return
    validName(to)
    if (Buffer.from(to).toString() !== to || chapterSpecial(to)) throw new Bad('请检查章节名')
    renamed.push({from,to})
  }
  if (b.action === 'reorder') {
    if (!Array.isArray(b.order) || b.order.length !== names.length || new Set(b.order).size !== names.length ||
        b.order.some(n => !names.includes(n))) throw new Bad('请传入全部普通章节的顺序')
    const fixed = new Set(chapters.filter(c => chapterFull(c.name)).map(c => +chapterNumber(c.name)?.[1]))
    const slots = new Set()
    for (const name of names) {
      const title = plain(chapterTitle(name)), num = +chapterNumber(name)?.[1]
      if (titles.has(title)) chapterConflict('请先把重名章节改成不同的名字')
      titles.add(title)
      if (Number.isSafeInteger(num) && !fixed.has(num)) slots.add(num)
    }
    let next = Math.max(0,...slots)
    while (slots.size < names.length) {
      if (!Number.isSafeInteger(++next)) throw new Bad('编号太大了')
      if (!fixed.has(next)) slots.add(next)
    }
    const sorted = [...slots].sort((a,b) => a-b)
    b.order.forEach((from,i) => {
      const m = chapterNumber(from)
      if (Number(m?.[1]) !== sorted[i]) add(from,sorted[i]+(m?.[2] ?? '-')+chapterTitle(from))
    })
  } else {
    const from = b.unit
    if (from === '.' || typeof from === 'string' && chapterFull(from)) throw new Bad('原有内容和完整版不能编辑',403)
    if (!names.includes(from)) throw new Bad('请指定普通章节')
    if (b.action === 'delete') deleted = from
    else {
      const title = validName(b.newName), m = chapterNumber(from)
      if (chapterFull(title)) throw new Bad('普通章节不能改成完整版',400)
      if (!m && (chapterNumber(title) || title === "记录")) throw new Bad('旧章节名称不能添加编号')
      if (names.some(n => n !== from && plain(chapterTitle(n)) === plain(title))) chapterConflict('已经有同名章节')
      add(from,(m ? m[1]+m[2] : '')+title)
    }
  }
  const occupied = new Set(entries.filter(e => !renamed.some(r => r.from === e.name)).map(e => plain(e.name)))
  for (const {to} of renamed) {
    if (occupied.has(plain(to))) chapterConflict('目标名字已被占用')
    occupied.add(plain(to))
  }
  return {renamed,deleted}
}

async function chapterPreflight(s, changed, preview) {
  let count = 256, left = 2_000_000
  const refs = [], outputs = []
  async function inspect(file, from, config = false) {
    if (count <= 0 || left <= 0) return
    const st = await chapterStat(file)
    if (!st?.isFile() || st.size > left) return
    count--
    left -= Number(st.size)
    const text = await chapterText(file)
    if (!text) return
    if (config && changed.includes(from)) {
      let render
      try { render = JSON.parse(text)?.render } catch {}
      if (typeof render === 'string' && path.isAbsolute(render)) chapterConflict('请先将工程成片路径改为相对路径')
    }
    // 必须在路径里命中完整的一段，不能把注释中的同名标题算作引用。
    const source = plain(text)
    for (const to of changed) {
      if (to === from || refs.some(r => r.from === from && r.to === to)) continue
      const target = plain(to)
      let i = source.indexOf(target)
      while (i !== -1) {
        const a = source[i-1] || '', b = source[i+target.length] || ''
        const edge = ch => !ch || /[/\\\s"'`]/.test(ch)
        if (edge(a) && edge(b) && /[/\\]/.test(a+b)) { refs.push({from,to}); break }
        i = source.indexOf(target,i+1)
      }
    }
  }
  async function walk(dir, from, depth = 0) {
    if (depth > 8 || count <= 0 || left <= 0 || !(await chapterStat(dir))?.isDirectory()) return
    for (const f of await fsp.readdir(dir,{withFileTypes:true})) {
      if (f.name.startsWith('.') || f.name === 'node_modules') continue
      const file = path.join(dir,f.name)
      if (f.isDirectory() && (depth || f.name === 'src' || f.name === 'scripts')) await walk(file,from,depth+1)
      else if (f.isFile() && /\.(py|[cm]?js|tsx?|sh|swift|rb|jsx)$/i.test(f.name)) await inspect(file,from)
    }
  }
  for (const {name,projects} of s.chapters) {
    for (const project of projects) {
      const output = path.join(project,'out')
      if (changed.includes(name) && (await chapterStat(output))?.isDirectory()) outputs.push('+d',output)
      const git = path.join(project,'.git')
      if (changed.includes(name) && (await chapterStat(git))?.isDirectory() && await chapterStat(path.join(git,'index.lock')))
        chapterConflict('工程正在写入，请稍后再试')
      await inspect(path.join(project,'.v2','config.json'),name,true)
      await walk(project,name)
    }
  }
  // 预览只查脚本。确认后、移动前再查一次系统的写入者。lsof 无匹配时返回 1。
  if (!preview && outputs.length) {
    const result = await run('/usr/sbin/lsof',['-nP','-Ffa',...outputs],undefined,2000)
    if (!result.ok && result.code !== 1) chapterConflict('暂时无法检查工程占用，请稍后再试')
    if (/^a[wu]$/m.test(result.text)) chapterConflict('有程序正在写入章节，请稍后再试')
  }
  return refs
}

// 一次性按旧键映射，删除时只收走受影响的字段，撤销不覆盖后续编辑。
function chapterFields(v, moves, restore) {
  const removed = {}
  const remap = rel => {
    if (typeof rel !== 'string') return rel
    const [folder,name,...rest] = rel.split('/')
    const m = folder === v.folder && moves.find(r => r.from === name)
    return !m ? rel : m.to === null ? null : [folder,m.to,...rest].join('/')
  }
  for (const field of ['picks','links','pushed']) {
    if (!v[field] && !restore?.[field]) continue
    if (v[field] != null && (Array.isArray(v[field]) || typeof v[field] !== 'object')) chapterConflict('档案格式不对')
    const result = new Map()
    for (const [key,value] of Object.entries(v[field] ?? {})) {
      let k = key, val = value
      if (field === 'picks') {
        const m = moves.find(r => r.from === key)
        if (m) k = m.to
        val = remap(value)
      } else {
        let pair
        if (key.startsWith('[')) try { pair = JSON.parse(key) } catch {}
        if (Array.isArray(pair) && pair.length === 2) {
          const p = remap(pair[0])
          if (p !== pair[0]) k = p === null ? null : JSON.stringify([p,pair[1]])
        } else k = remap(key)
      }
      if (k === null || val === null && value !== null) (removed[field] ??= []).push([key,value])
      else {
        if (result.has(k)) chapterConflict('档案已有目标章节记录')
        result.set(k,val)
      }
    }
    for (const [k,val] of restore?.[field] ?? []) {
      if (result.has(k)) chapterConflict('原章节记录已被占用')
      result.set(k,val)
    }
    v[field] = Object.fromEntries(result)
  }
  return removed
}

async function copyChapterKeys(s, renamed) {
  for (const {from,to} of renamed) {
    for (const dir of s.chapters.find(c => c.name === from).projects) {
      const target = path.join(s.base,to,path.relative(path.join(s.base,from),dir))
      for (const n of (await readNotes(dir)).list) if (n.version === 'unsaved') {
        const src = unsavedKey(dir,n), dst = unsavedKey(target,n)
        const text = await chapterText(src)
        if (text === null) continue
        const old = await chapterText(dst)
        if (old === text) continue
        if (old !== null) chapterConflict('目标工程已有不同的评论记录')
        await fsp.copyFile(src,dst,fs.constants.COPYFILE_EXCL)
      }
    }
  }
}
function migrateChapterMemory(base, moves) {
  function replace(dir) {
    for (const {from,to} of moves) {
      const prefix = path.join(base,from)
      if (prefix === dir || dir.startsWith(prefix+'/')) return to ? path.join(base,to)+dir.slice(prefix.length) : null
    }
    return dir
  }
  for (const [dir,max] of [...highest]) {
    const target = replace(dir)
    if (target === dir) continue
    if (target) highest.set(target,Math.max(highest.get(target) ?? 0,max))
    highest.delete(dir)
  }
  for (const k of checks.keys()) if (replace(path.join(ROOT,k)) !== path.join(ROOT,k)) checks.delete(k)
  timing.clear()
  commits.clear()
  sums.clear()
  for (const key of jobs.keys()) if (replace(path.join(ROOT,key)) !== path.join(ROOT,key)) jobs.delete(key)
}

const chapterDigest = text => text === null ? null : chapterHash(text)
const archiveText = list => JSON.stringify(list,null,2)+'\n'
async function writeChapterArchive(before, text) {
  if (chapterDigest(await chapterText(DATA)) !== before) chapterConflict('档案已被其他程序修改')
  if (chapterDigest(text) !== before) {
    const tmp = DATA+'.'+crypto.randomUUID()+'.tmp'
    await fsp.writeFile(tmp,text,{flag:'wx',flush:true})
    try {
      if (chapterDigest(await chapterText(DATA)) !== before) chapterConflict('档案已变化')
      await fsp.rename(tmp,DATA)
    } finally { await fsp.rm(tmp,{force:true}) }
  }
}
async function checkChapterBase(j) {
  if (j.version !== 1 || j.root !== ROOT || !Array.isArray(j.moves) || !j.moves.length) chapterConflict('章节日志与当前库不符')
  const base = path.join(ROOT,chapterSegment(j.folder))
  if (await chapterIdentity(base) !== j.baseId) chapterConflict()
  for (const m of j.moves) {
    for (const name of [m.from,m.to]) {
      chapterSegment(name)
      if (chapterFull(name) || chapterSpecial(name)) chapterConflict()
    }
    if (!m.identity.startsWith(j.baseId.split(':')[0]+':')) chapterConflict('不能移动其他卷的目录')
  }
  return base
}

// 识别磁盘实际大小写。先把落在目标的目录收回各自暂名，再回原位。
async function recoverChapters() {
  const log = await chapterText(chapterJournal)
  if (log === null) return
  const j = JSON.parse(log), base = await checkChapterBase(j)
  const hash = chapterDigest(await chapterText(DATA))
  if (hash !== j.before && hash !== j.after || j.committed && hash !== j.after) chapterConflict('档案与章节日志不符')
  const entries = await fsp.readdir(base)
  if (['delete','undo'].includes(j.action)) {
    const [m] = j.moves
    if (j.moves.length !== 1 || m.from !== m.to || m.tmp !== '') chapterConflict()
    const dir = path.join(base,m.from), exists = !!await chapterStat(dir)
    if (exists && await chapterIdentity(dir) !== m.identity) chapterConflict('原路径已被占用')
    const moved = j.action === 'delete' ? !exists : exists
    if (moved && hash !== j.after) {
      if (typeof j.archive !== 'string' || chapterHash(j.archive) !== j.after || !Array.isArray(JSON.parse(j.archive))) chapterConflict()
      await writeChapterArchive(j.before,j.archive)
    } else if (!moved && (hash !== j.before || j.committed)) chapterConflict()
  } else {
    if (!['rename','reorder'].includes(j.action)) chapterConflict()
    const commit = j.committed || hash !== j.before
    const locations = []
    for (const m of j.moves) {
      if (!/^\.chapter-[a-f0-9-]{36}$/.test(m.tmp)) chapterConflict()
      const found = []
      for (const name of new Set([m.from,m.tmp,m.to])) if (entries.includes(name)) {
        if (await isDir(path.join(base,name)) && await chapterIdentity(path.join(base,name)) === m.identity) found.push(name)
      }
      if (found.length !== 1 || commit && found[0] !== m.to) chapterConflict('章节身份与日志不符')
      locations.push({...m,at:found[0]})
    }
    if (!commit) {
      for (const m of locations) if (m.at === m.to) {
        await checkChapterBase(j)
        await moveChapterDir(path.join(base,m.to),path.join(base,m.tmp),m.identity)
      }
      for (const m of locations) if (m.at !== m.from) {
        await checkChapterBase(j)
        await moveChapterDir(path.join(base,m.tmp),path.join(base,m.from),m.identity)
      }
    }
  }
  await fsp.unlink(chapterJournal)
}

async function trashChapter(dir, identity) {
  if (process.env.DESK_ROOT && !process.env.DESK_BIN) chapterConflict('测试需要临时废纸篓')
  const bin = requireTrash()
  if (await chapterIdentity(dir) !== identity) chapterConflict()
  const r = await run(bin,['-v','-s',dir])
  if (await chapterStat(dir)) chapterConflict('没能移到废纸篓，请检查权限')
  if (!r.ok) return null
  try {
    const prefix = '# Moved "'+dir+'" to "'
    const dest = r.text.startsWith(prefix) && r.text.endsWith('"') ? r.text.slice(prefix.length,-1) : JSON.parse(r.text).path
    if (!path.isAbsolute(dest) || path.normalize(dest) !== dest || await fsp.realpath(dest) !== dest ||
        await chapterIdentity(dest) !== identity) return null
    const parent = path.dirname(dest)
    if (!process.env.DESK_BIN && parent !== path.join(os.homedir(),'.Trash') &&
        !parent.endsWith('/.Trashes/'+process.getuid())) return null
    return {dest,parentId:await chapterIdentity(parent)}
  } catch { return null }
}

async function editChapter(b) {
  if (!['rename','reorder','delete','undo'].includes(b?.action) || typeof b.id !== 'string' ||
      b.preview !== undefined && typeof b.preview !== 'boolean') throw new Bad('请检查章节操作')
  await recoverChapters()
  const raw = await chapterText(DATA), list = JSON.parse(raw ?? '[]')
  const v = await getVideo([...list],b.id)
  if (!v.folder || await dropped(await load(TRASH),v.folder) >= 0) throw new Bad('没有这支视频',404)
  const inVideo = rel => (rel+'/').startsWith(v.folder+'/')
  if ([...jobs].some(([key,x]) => inVideo(key) && x.state === 'running') ||
      [...checks].some(([key,x]) => inVideo(key) && x.busy)) chapterConflict('正在处理工程，请稍后再试')
  const s = await chapterSnapshot(v)
  const undo = b.action === 'undo'
  const info = undo && deletedChapters.get(b.token)
  if (undo) {
    if (b.preview || !info || info.id !== b.id || info.folder !== v.folder || info.baseId !== s.baseId)
      chapterConflict('撤销凭据无效或已过期')
    if (s.entries.some(e => plain(e.name) === plain(info.name)) ||
        await fsp.realpath(info.dest).catch(() => null) !== info.dest ||
        await chapterIdentity(path.dirname(info.dest)) !== info.parentId || await chapterIdentity(info.dest) !== info.identity)
      chapterConflict('原位置已占用或废纸篓内容已变')
  } else {
    if (b.rev !== s.rev) chapterConflict()
    if (b.action !== 'reorder' && s.entries.some(e => e.name === b.unit && e.isSymbolicLink()))
      throw new Bad('不能编辑软链',403)
  }
  const {renamed,deleted} = undo ? {renamed:[],deleted:null} : planChapters(b,s)
  if (deleted) requireTrash()
  const changes = deleted ? [{from:deleted,to:null}] : renamed
  const moves = undo ? [{from:info.name,to:info.name,tmp:'',identity:info.identity}] :
    changes.map(({from,to}) => ({from,to:to ?? from,tmp:to ? '.chapter-'+crypto.randomUUID() : '',
      identity:s.chapters.find(c => c.name === from).identity}))
  const out = {ok:true,renamed,deleted,references:[]}
  if (!moves.length) return out
  const j = {version:1,folder:v.folder,root:ROOT,baseId:s.baseId,action:b.action,moves,committed:false}
  const base = await checkChapterBase(j)
  if (!undo) out.references = await chapterPreflight(s,changes.map(r => r.from),b.preview)
  const oldFields = JSON.stringify(v)
  const removed = chapterFields(v,changes,info?.removed)
  if (b.preview) return out
  if ((deleted || out.references.length) && b.confirm !== true) chapterConflict('请先确认章节操作')
  const text = oldFields === JSON.stringify(v) ? raw : archiveText(list)
  j.before = chapterDigest(raw)
  j.after = chapterDigest(text)
  if (deleted || undo) j.archive = j.before === j.after ? null : text
  if ((await chapterSnapshot(v)).rev !== s.rev || await chapterText(DATA) !== raw) chapterConflict()
  await copyChapterKeys(s,renamed)
  let trash, step = 0
  const move = async (from,to,identity) => {
    await checkChapterBase(j)
    await moveChapterDir(path.join(base,from),path.join(base,to),identity)
    if (process.env.DESK_BIN && process.env.HOME === process.env.DESK_BIN &&
        Number(await chapterText(path.join(process.env.DESK_BIN,'.chapter-fail'))) === ++step)
      throw new Bad('测试章节回滚',500)
  }
  await save(chapterJournal,j)
  try {
    await checkChapterBase(j)
    if (undo) await moveChapterDir(info.dest,path.join(base,info.name),info.identity)
    else if (deleted) trash = await trashChapter(path.join(base,deleted),moves[0].identity)
    else {
      for (const m of moves) await move(m.from,m.tmp,m.identity)
      for (const m of moves) await move(m.tmp,m.to,m.identity)
    }
    await checkChapterBase(j)
    const after = await chapterSnapshot(v)
    for (const m of moves) {
      if (deleted ? await chapterStat(path.join(base,deleted)) : !after.chapters.some(c => c.name === m.to && c.identity === m.identity))
        chapterConflict()
    }
    if (b.action === 'reorder') {
      const actual = after.chapters.filter(c => !chapterFull(c.name)).map(c => c.name)
      const expected = b.order.map(n => renamed.find(m => m.from === n)?.to ?? n)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) chapterConflict('重排结果不符')
    }
    await writeChapterArchive(j.before,text)
    await save(chapterJournal,{...j,committed:true})
    await fsp.unlink(chapterJournal)
  } catch (error) {
    await recoverChapters()
    throw error
  }
  migrateChapterMemory(base,changes)
  if (undo) deletedChapters.delete(b.token)
  if (trash) {
    const token = out.undoToken = crypto.randomUUID()
    deletedChapters.set(token,{...trash,id:b.id,folder:v.folder,baseId:s.baseId,name:deleted,identity:moves[0].identity,removed})
    setTimeout(() => deletedChapters.delete(token),3600000).unref()
  }
  return out
}


// 注释、导入和档案各有自己的写队列。改路径时也要挡住在这些队列外访问目录的请求。
let editing = null, apiReaders = 0
async function callApi(fn, query, data) {
  const edit = fn === editChapter
  while (editing) {
    if (edit) chapterConflict('正在编辑章节，请稍后再试')
    await editing.catch(() => {})
  }
  if (edit || fs.existsSync(chapterJournal)) {
    if (apiReaders) chapterConflict('正在处理工程，请稍后再试')
    editing = edit ? editChapter(data) : recoverChapters()
    try {
      const result = await editing
      if (edit) return result
    } finally { editing = null }
  }
  apiReaders++
  try { return await fn(query,data) } finally { apiReaders-- }
}

const api = {
  'POST /api/chapter/edit': editChapter,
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
  async 'POST /api/title'(_, b) {
    const ids = batch({ ids: [b.id] }), title = typeof b.title === 'string' ? b.title.replace(/\s+/g, ' ').trim() : null
    if (title === null) throw new Bad('请填标题')
    if (title.length > 100) throw new Bad('标题太长了，100 字以内')
    return change(async list => {
      const [v] = await selected(list, ids), was = v.title || ''
      if (!list.includes(v)) list.push(v)
      if (title) v.title = title
      else delete v.title
      return { title: displayTitle(v), was }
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
      const s = await scan(v)
      const full = s.chapters.find(c => c.name.includes('完整版'))
      const parts = s.chapters.filter(c => c !== full)
      out.push({
        id: v.id, title: displayTitle(v), mode:s.mode, date: v.date || v.folder, folder: v.folder || null, exists: s.exists, finished: !!v.finished,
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
    await Promise.all(s.chapters.flatMap(c => c.projects).map(async p => { p.thumbRev = await thumbRev(p) }))
    const j = {}
    for (const [k, x] of jobs) if (v.folder && (k + '/').startsWith(v.folder + '/')) j[k] = uploadJob(x)
    return {
      id: v.id, title: displayTitle(v), mode:s.mode, folder: v.folder || null, review: v.review || null,
      chapterRev: await chapterRev(v,s), jobs: j, free: await free(), ...s, ...await handoffTools(),
    }
  },
  'GET /api/music': music,
  async 'GET /api/folder'(q) {
    if (q.has('name')) {
      const name = validName(q.get('name'),true)
      return {exists:await isDir(path.join(ROOT,name))}
    }
    return { folder:today() }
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
    return (await commentView(await commentProject(q.get('project')))).reply
  },
  async 'POST /api/comments'(_, b) {
    const dir = await commentProject(b.project)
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
    let args
    if (b.unit != null) {
      const {dir,c,mode} = await unit(b.id,b.unit), raw = path.join(dir,'原片')
      // 不分章节的视频第一次点「打开文件夹」才建「原片」。新建视频时不建，分了章节就用不上它。
      if (!c.hasRaw && mode === 'single') await fsp.mkdir(raw).catch(e => { if (e.code !== 'EEXIST') throw e })
      const target = await isDir(raw) ? raw : dir
      if (await inside(path.relative(ROOT,target)) !== target) throw new Bad('目录已经变了',409)
      args = [target]
    } else args = ['-R',await inside(b.path)]
    const r = await run('/usr/bin/open', args)
    if (!r.ok) throw new Bad('Finder 没打开：' + r.text, 500)
    return { ok: true }
  },
  async 'POST /api/trash'(_, b) { // 只认网页上列出来的单个素材，剪辑工程、成片、文稿都不在里面
    const s = await scan(await getVideo(await load(), b.id))
    const f = [...s.loose, ...s.chapters.flatMap(c => [...c.raws, ...c.mats, ...c.loose])].find(f => f.path === b.path)
    if (!f) throw new Bad('这个素材不在了，刷新一下再看', 404)
    if (f.kind === 'folder') throw new Bad('文件夹请在 Finder 里删')
    const full = path.join(ROOT, f.path)
    if (await inside(f.path) !== full) throw new Bad('这个素材其实放在别处，请在 Finder 里删', 403)
    if (f.size !== b.size || f.mtime !== b.mtime) throw new Bad('这个文件刚变过，可能还在拷，等一下再删', 409)
    const r = await run(requireTrash(), ['-s', full])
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
    let folder = validName(b.folder, true)
    const base = path.join(ROOT,folder)
    if (b.text != null || b.filename != null) throw new Bad('请刷新页面后再新建')
    return change(async (list,after) => {
      const old = list.find(v => plain(v.folder) === plain(folder) || plain(v.id) === plain(folder))
      const exists = await fsp.lstat(base).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (exists && !exists.isDirectory()) throw new Bad('这个名字已被占用')
      if (exists && b.mode !== 'register') throw new Bad('这个文件夹已经有了',409)
      if (exists) {
        folder = path.basename(await fsp.realpath(base))
        if (old?.folder && plain(old.folder) === plain(folder)) return {id:old.id}
        const trash = await load(TRASH), at = await dropped(trash,folder)
        if (at >= 0) {
          const [x] = trash.splice(at,1)
          if (list.some(o => o.id === x.video.id)) throw new Bad('原来的编号已被占用',409)
          putBack(list,x)
          after(() => save(TRASH,trash))
          return {id:x.video.id,back:true}
        }
      } else if (b.mode === 'register') throw new Bad('文件夹已经移走',404)
      if (old) throw new Bad('这个名字已有记录，请换一个')
      if (!exists) await fsp.mkdir(base)
      const id = dated(folder) ? folder : crypto.randomUUID()
      list.push({id,folder,title:folder,date:dated(folder)?folder:today()})
      return {id}
    })
  },
  'POST /api/chapter'(_,b) {
    const name = validName(b.name)
    return queued(async () => {
      const v = await getVideo(await load(),b.id)
      if (!v.folder || !await scan(v).then(x => x.exists)) throw new Bad('找不到视频目录',404)
      const base = path.join(ROOT,v.folder)
      const nums = (await dirs(base)).map(n => /^(\d+)[-_. ]\s*(.*)$/.exec(n)).filter(Boolean)
      if (nums.some(m => plain(m[2]) === plain(name))) throw new Bad('已经有同名章节',409)
      const next = Math.max(0,...nums.map(m => +m[1]))+1
      if (!Number.isSafeInteger(next)) throw new Bad('编号太大了')
      const folder = next+'-'+name, dir = path.join(base,folder)
      try { await fsp.mkdir(dir) } catch (e) {
        if (e.code === 'EEXIST') throw new Bad('这个名字已被占用',409)
        throw e
      }
      await fsp.mkdir(path.join(dir,'原片'))
      return {name:folder,path:path.relative(ROOT,dir)}
    })
  },
  'GET /api/raw': q => rawInfo(q.get('id'),q.get('unit'),q.get('project')),
  'POST /api/raw': (_,b) => queued(() => writeRaw(b)),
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
    if (url.pathname === '/api/app/setup') throw new Bad('没有这个页面',404)
    if (url.pathname !== '/' && ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) throw new Bad('不接受其他网站的请求', 403)
    if (req.method === 'POST' && req.headers.origin !== `http://${req.headers.host}`) throw new Bad('不接受其他网站的请求', 403)
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY',
        'Content-Security-Policy': CSP })
      return res.end(await fsp.readFile(path.join(HERE, 'index.html')))
    }
    const model = /^\/logo\/models\/(?:gpt|claude|gemini)\.svg$/.test(url.pathname)
    const pic = model ? [url.pathname.slice(1),'image/svg+xml'] : { '/icons.svg': ['icons.svg', 'image/svg+xml'], '/logo.png': ['logo/mark.png', 'image/png'] }[url.pathname]
    if (pic && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': pic[1], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
      return res.end(await fsp.readFile(path.join(HERE, pic[0])))
    }
    if (['/kit.js', '/music.js', '/player.js', '/raw.js'].includes(url.pathname) && req.method === 'GET') {
      const code = await fsp.readFile(path.join(HERE, url.pathname))
      res.writeHead(200, { 'Content-Type': KIT['.js'], 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' })
      return res.end(code)
    }
    if (url.pathname.startsWith('/gl/') && req.method === 'GET') return await sendKit(req, res, decodeURIComponent(url.pathname.slice(4)))
    if (url.pathname === '/version/thumb' && req.method === 'GET') {
      let data
      try {
        data = await fsp.readFile(await versionThumbnail(url.searchParams))
      } catch (e) {
        if (url.searchParams.get('v') !== 'latest' || (e instanceof Bad && ![404,422,500,503].includes(e.code))) throw e
        res.writeHead(204, { 'Cache-Control': 'no-store' })
        return res.end()
      }
      res.writeHead(200, { 'Content-Type':'image/jpeg','Cache-Control':'private, no-cache','X-Content-Type-Options':'nosniff' })
      return res.end(data)
    }
    if (url.pathname === '/thumb' && req.method === 'GET') {
      const data = await fsp.readFile(await thumbnail(url.searchParams.get('path'), url.searchParams.get('big') === '1'))
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff' })
      return res.end(data)
    }
    if (url.pathname === '/drawing' && req.method === 'GET') {
      const [file, type] = await drawing(url.searchParams.get('project'), url.searchParams.get('name'), url.searchParams.get('small') === '1',url.searchParams.get('history'))
      const data = await readRegular(file,16_000_000)
      const cache = url.searchParams.has('history') ? 'no-store' : 'private, max-age=300'
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' })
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
    json(200, await callApi(fn, url.searchParams, req.method === 'POST' ? await body(req, url.pathname === '/api/comments' ? 24_000_000 : undefined) : null))
  } catch (e) {
    if (!(e instanceof Bad || e instanceof HistoryError)) console.error(e)
    if (res.headersSent) res.destroy()
    else json(e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message })
  }
}).listen(PORT, '127.0.0.1', () => console.log(`视频工作台 http://localhost:${PORT}`))
