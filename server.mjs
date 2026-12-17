// 视频工作台：一个文件的本机服务，没有依赖。
// 真正的内容都在文件夹里（原片、剪辑工程、大纲），这里只负责扫描和显示。
// videos.json 只记文件夹里看不出来的东西：标题、发布链接、备注、审片链接。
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
const OUTLINES = process.env.DESK_OUTLINES || path.join(os.homedir(), 'Desktop/我的/Eric-Value/00-creating')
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
async function load() {
  try { return JSON.parse(await fsp.readFile(DATA, 'utf8')) }
  catch (e) { if (e.code === 'ENOENT') return []; throw new Bad(`videos.json 读不出来：${e.message}`, 500) }
}
let queue = Promise.resolve()
function change(fn) { // 排队改，先写临时文件再替换，避免写坏
  const run = queue.then(async () => {
    const list = await load()
    const out = await fn(list)
    await fsp.writeFile(DATA + '.tmp', JSON.stringify(list, null, 2) + '\n')
    await fsp.rename(DATA + '.tmp', DATA)
    return out
  })
  queue = run.catch(() => {})
  return run
}
// 没登记过的日期文件夹（比如 12-20）也要出现，第一次改它时才写进档案
async function withFolders(list) {
  const known = new Set(list.map(v => v.folder).filter(Boolean))
  for (const d of await dirs(ROOT)) if (/^\d{1,2}-\d{1,2}/.test(d) && !known.has(d)) list.push({ id: d, title: d, folder: d })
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
  const p = {
    path: rel, name: path.basename(dir),
    version: commit.version || null, message: commit.message || '', savedAt: saved,
    final: s ? { path: path.relative(ROOT, file), size: s.size, mtime: s.mtimeMs } : null,
    unsaved: !!s && s.mtimeMs > saved + 60_000, // 成片比最后一次存版本还新
    online: !!online, link: v.links?.[rel] || null,
    pushed: v.pushed?.[rel] || null, // 线上最新是第几版；'v5+' 表示线上比这个文件夹还新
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
async function outlineFiles() {
  const out = []
  const walk = async (dir, deep) => {
    for (const e of await entries(dir)) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && deep && !e.name.startsWith('.')) await walk(p, deep - 1)
      else if (e.isFile() && e.name.endsWith('.md')) out.push({ path: path.relative(OUTLINES, p), name: e.name.slice(0, -3), mtime: (await stat(p))?.mtimeMs || 0 })
    }
  }
  await walk(OUTLINES, 3)
  return out.sort((a, b) => b.mtime - a.mtime)
}
// 大纲从 draft 挪到 done 以后，按文件名也能找回来
async function readOutline(rel) {
  if (!rel) return null
  const all = await outlineFiles()
  const hit = all.find(f => f.path === rel) || all.find(f => path.basename(f.path) === path.basename(rel))
  if (!hit) return null
  const file = path.join(OUTLINES, hit.path)
  return { file, name: hit.name, text: await fsp.readFile(file, 'utf8') }
}
function sections(text) {
  const lines = text.split(/\r?\n/)
  const count = re => lines.filter(l => re.test(l)).length
  const re = count(/^## /) >= 2 && count(/^# /) < 3 ? /^## +(.+)/ : /^# +(.+)/
  const out = [{ heading: '', body: [] }]
  for (const l of lines) { const m = l.match(re); if (m) out.push({ heading: m[1].trim(), body: [] }); else out.at(-1).body.push(l) }
  return out.map(s => ({ heading: s.heading, body: s.body.join('\n').replace(/\n\s*---\s*$/g, '').trim() })).filter(s => s.heading || s.body)
}
const clean = s => s.replace(/[\/\\:*?"<>|「」『』《》“”‘’\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().replace(/^\.+/, '')
function chapterName(h) {
  if (!h || /^intro$/i.test(h)) return '开场'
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
  if (!(await stat(path.join(dir, '.v2')))) throw new Bad('这个文件夹不是 v2 工程')
  return dir
}
async function saveLink(rel, link, version) {
  await change(async list => {
    const v = (await withFolders(list)).find(x => x.folder && (rel + '/').startsWith(x.folder + '/'))
    if (!v) return
    if (link) (v.links ??= {})[rel] = link
    if (version && (!v.pushed?.[rel] || vnum(version) > vnum(v.pushed[rel]))) (v.pushed ??= {})[rel] = version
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
  if (!p.online || !p.version || p.uploaded || c?.busy || Date.now() - (c?.at || 0) < 30_000 || jobs.get(p.path)?.state === 'running') return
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
async function push(rel) {
  const dir = await projectDir(rel)
  if (jobs.get(rel)?.state === 'running') return
  const { version } = JSON.parse(await fsp.readFile(path.join(dir, '.v2/commit.json'), 'utf8').catch(() => '{}'))
  if (!version) throw new Bad('这个工程还没存过版本，先让 agent 存一版')
  const job = { state: 'running', text: '', at: Date.now() }
  jobs.set(rel, job)
  const p = spawn('v2', ['push'], { cwd: dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
  const add = b => { job.text = (job.text + b).slice(-4000) }
  p.stdout.on('data', add); p.stderr.on('data', add)
  p.on('error', e => { job.state = 'failed'; job.text += e.message })
  p.on('close', async code => {
    const link = job.text.match(LINK)?.[0]
    // 命令成功并且给了链接，才算上传成功
    if (code === 0 && link) { try { await saveLink(rel, link, version) } catch (e) { add('\n' + e.message) } job.state = 'ok'; job.version = version }
    else if (job.state === 'running') job.state = 'failed'
  })
}

// ---------- 播放 ----------
async function inside(rel) { // 只许访问素材文件夹里面的东西
  if (typeof rel !== 'string' || !rel || rel.includes('\0')) throw new Bad('路径不对')
  let p
  try { p = await fsp.realpath(path.resolve(ROOT, rel)) } catch { throw new Bad('文件不存在', 404) }
  if (!p.startsWith(ROOT + path.sep)) throw new Bad('只能打开素材文件夹里的东西', 403)
  return p
}
const converting = new Map()
async function playable(file) { // Chrome 放不了 QuickTime 录的 .aifc，第一次播时转一份小的放缓存
  if (!/\.(aifc?|aiff)$/i.test(file)) return file
  const s = await fsp.stat(file)
  const out = path.join(CACHE, crypto.createHash('sha1').update(`${file}|${s.size}|${s.mtimeMs}`).digest('hex') + '.m4a')
  if (await stat(out)) return out
  if (!converting.has(out)) converting.set(out, (async () => {
    await fsp.mkdir(CACHE, { recursive: true })
    const tmp = out.replace(/\.m4a$/, '.part.m4a')
    const r = await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-c:a', 'aac_at', '-b:a', '128k', '-movflags', '+faststart', tmp], CACHE, 300_000)
    if (!r.ok) throw new Bad('这段录音转不了：' + r.text.slice(0, 200), 500)
    await fsp.rename(tmp, out)
  })().finally(() => converting.delete(out)))
  await converting.get(out)
  return out
}
async function sendFile(req, res, rel) {
  const src = await inside(rel)
  const type = MIME[path.extname(src).toLowerCase()]
  if (!type || path.relative(ROOT, src).split(path.sep).some(x => x.startsWith('.'))) throw new Bad('这种文件不能在这里打开', 403)
  const file = await playable(src)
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

// ---------- 接口 ----------
const api = {
  async 'GET /api/videos'() {
    const out = []
    for (const v of await withFolders(await load())) {
      const s = await scan(v)
      const full = s.chapters.find(c => c.name.includes('完整版'))
      const parts = s.chapters.filter(c => c !== full)
      out.push({
        id: v.id, title: v.title, date: v.date || v.folder, folder: v.folder || null, exists: s.exists, finished: !!v.finished,
        total: parts.length, done: parts.filter(c => cut(c.state)).length, full: !!full && cut(full.state),
        uploaded: parts.filter(c => c.state === 'uploaded').length, fullUploaded: full?.state === 'uploaded',
        review: (full?.use && v.links?.[full.use]) || v.review || null, publish: v.publish || '', cover: s.cover || null,
      })
    }
    return { videos: out, free: await free() }
  },
  async 'GET /api/video'(q) {
    const v = await getVideo(await load(), q.get('id'))
    const s = await scan(v)
    const o = await readOutline(v.outline)
    const secs = o ? sections(o.text) : []
    for (const c of s.chapters) {
      const want = v.headings?.[c.name]
      const hit = want === undefined ? null : secs.find(x => x.heading === want)
      c.outline = hit ? hit.body : null
    }
    const j = {}
    for (const [k, x] of jobs) if (v.folder && k.startsWith(v.folder + '/')) j[k] = { state: x.state, version: x.version, text: x.state === 'failed' ? x.text : '' }
    return {
      id: v.id, title: v.title, folder: v.folder || null, finished: !!v.finished, publish: v.publish || '', note: v.note || '', review: v.review || null,
      outline: o && { name: o.name, text: o.text, file: o.file }, outlineMissing: !!v.outline && !o, jobs: j, free: await free(), ...s,
    }
  },
  async 'GET /api/outlines'() {
    const list = (await outlineFiles()).slice(0, 30)
    const now = new Date(), base = `${now.getMonth() + 1}-${now.getDate()}`
    let folder = base
    for (let i = 2; await stat(path.join(ROOT, folder)); i++) folder = `${base}-${i}`
    return { outlines: list, folder }
  },
  async 'GET /api/split'(q) {
    const o = await readOutline(q.get('path'))
    if (!o) throw new Bad('找不到这份大纲', 404)
    return { chapters: sections(o.text).map(s => ({ heading: s.heading, name: chapterName(s.heading) })) }
  },
  async 'GET /api/versions'(q) {
    const r = await run('v2', ['log'], await projectDir(q.get('project')))
    if (!r.ok) throw new Bad('v2 没读出版本：' + r.text.slice(0, 300), 500)
    return { versions: [...r.text.matchAll(/^(v\d+)\s+(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) UTC\s+(.*)$/gm)].map(m => ({ v: m[1], at: Date.parse(m[2].replace(' ', 'T') + 'Z'), text: m[3] })) }
  },
  async 'GET /api/review'(q) { // 问一次 v2：审片链接和没处理的评论。要联网，所以只在打开章节时问
    const rel = q.get('project'), dir = await projectDir(rel)
    if (!(await v2id(dir))) return { link: null, comments: '' }
    const [p, c] = await Promise.all([query(['people'], dir), query(['comments'], dir)])
    const link = p.ok ? p.text.match(LINK)?.[0] || null : null
    if (link) { const v = (await load()).find(x => x.links?.[rel] === link); if (!v) await saveLink(rel, link) }
    return { link, comments: !c.ok ? null : /^no open comments/i.test(c.text) ? '' : c.text }
  },
  async 'GET /api/imported'(q) { // 上传前给人看一眼会带上哪些原始素材
    const dir = await projectDir(q.get('project'))
    return { files: (await entries(path.join(dir, 'assets/imported'))).filter(e => !e.name.startsWith('.')).map(e => e.name).sort(byName) }
  },
  async 'POST /api/push'(_, b) { await push(b.project); return { ok: true } },
  async 'POST /api/reveal'(_, b) {
    const r = await run('/usr/bin/open', ['-R', await inside(b.path)])
    if (!r.ok) throw new Bad('Finder 没打开：' + r.text, 500)
    return { ok: true }
  },
  async 'POST /api/video'(_, b) {
    return change(async list => {
      const v = await getVideo(list, b.id)
      for (const k of ['title', 'publish', 'note']) if (typeof b[k] === 'string') v[k] = b[k].trim().slice(0, 2000)
      if (!v.title) v.title = v.folder || v.id
      if (v.publish && !/^https?:\/\//.test(v.publish)) throw new Bad('发布链接要以 http 开头')
      if (typeof b.finished === 'boolean') v.finished = b.finished
      if (b.pick) (v.picks ??= {})[String(b.pick.chapter)] = String(b.pick.project)
      return { ok: true }
    })
  },
  async 'POST /api/new'(_, b) {
    const folder = clean(String(b.folder || '')), title = String(b.title || '').trim()
    if (!title) throw new Bad('写个标题')
    if (!/^\d{1,2}-\d{1,2}(?!\d)/.test(folder) || folder.includes('..') || folder.length > 60) throw new Bad('文件夹名要以日期开头，比如 12-16')
    const names = (b.chapters || []).map(c => ({ heading: c.heading, name: clean(String(c.name || '')) })).filter(c => c.name)
    if (!names.length) throw new Bad('至少要有一章')
    const base = path.join(ROOT, folder)
    return change(async list => {
      if (await stat(base)) throw new Bad(`${folder} 已经存在，换个名字`)
      await fsp.mkdir(base)
      const headings = {}
      for (const [i, c] of names.entries()) {
        const d = `${i}-${c.name}`
        await fsp.mkdir(path.join(base, d))
        if (typeof c.heading === 'string') headings[d] = c.heading
      }
      list.push({ id: folder, title, date: folder, folder, outline: b.outline || null, headings })
      return { id: folder }
    })
  },
}

async function body(req) {
  let s = ''
  for await (const c of req) { s += c; if (s.length > 200_000) throw new Bad('内容太大', 413) }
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
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'" })
      return res.end(await fsp.readFile(path.join(HERE, 'index.html')))
    }
    if (url.pathname === '/media' && ['GET', 'HEAD'].includes(req.method)) return await sendFile(req, res, url.searchParams.get('path'))
    const fn = api[`${req.method} ${url.pathname}`]
    if (!fn) throw new Bad('没有这个页面', 404)
    json(200, await fn(url.searchParams, req.method === 'POST' ? await body(req) : null))
  } catch (e) {
    if (!(e instanceof Bad)) console.error(e)
    if (res.headersSent) res.destroy()
    else json(e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message })
  }
}).listen(PORT, '127.0.0.1', () => console.log(`视频工作台 http://localhost:${PORT}`))
