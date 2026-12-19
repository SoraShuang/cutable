// 和 src/versions/history.rs 共用磁盘格式。只读时也合并现场记录，写盘只由 POST 和确认后的恢复命令触发。
import fs from 'node:fs/promises'
import { constants as flags } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const validKey = /^[a-f0-9]{32}$/
const validOID = /^[a-f0-9]{40,64}$/
const png = /^[\w-]{1,80}\.png$/
export class HistoryError extends Error {}
const bad = (code, message) => Object.assign(new HistoryError(message), {code})
const unsafe = () => bad(403, '评论历史的位置不对，没有动它')
const broken = () => bad(500, '评论历史读不出来，没有动它')
const stat = file => fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
const directory = dir => path.join(dir, '.v2/comments/cutable-history')
const picture = (dir,key) => path.join(directory(dir), key + '.png')
const idOf = n => Number(/^c(\d+)$/.exec(n.id)?.[1] || 0)
export const highWater = entries => entries.reduce((m,n) => Math.max(m,idOf(n)),0)
export const keyOf = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,32)

export function checkPNG(b) {
  if (b.length > 16_000_000) throw bad(413,'图片太大')
  if (b.length < 57 || b.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n' || b.toString('latin1', 12, 16) !== 'IHDR' || b.toString('latin1', b.length - 8, b.length - 4) !== 'IEND') throw bad(415,'只收 PNG 图片')
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20)
  if (!w || !h || w > 4096 || h > 4096) throw bad(415,'图片尺寸不对')
  return b
}

async function fileStat(file) {
  const s = await stat(file)
  if (s && (!s.isFile() || s.nlink !== 1)) throw unsafe()
  return s
}
export async function readRegular(file, limit = Infinity) {
  // v2 原子替换后，已打开的旧文件 nlink 可能变成 0。重读新文件，不能误报为硬链接。
  for (let i=0; i<8; i++) {
    const f = await fs.open(file, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK)
    try {
      const s = await f.stat()
      if (!s.isFile() || s.nlink > 1) throw unsafe()
      if (!s.nlink) continue
      if (s.size > limit) throw bad(413,'图片太大')
      const bytes = await f.readFile()
      if ((await f.stat()).nlink) return bytes
    } finally { await f.close() }
  }
  throw bad(409,'文件正在变化，请重试')
}
async function historyPath(dir, create) {
  const base = directory(dir)
  for (const d of [path.join(dir,'.v2'), path.dirname(base), base]) {
    let s = await stat(d)
    if (!s && !create) return null
    if (!s && d !== path.join(dir,'.v2')) {
      await fs.mkdir(d,{mode:0o700}).catch(e => { if (e.code !== 'EEXIST') throw e })
      s = await stat(d)
    }
    if (!s?.isDirectory()) throw unsafe()
  }
  const ignore = path.join(base,'.gitignore')
  if (create) {
    if (await fileStat(ignore)) {
      if ((await readRegular(ignore,64)).toString().trim() !== '*') throw unsafe()
    } else await fs.writeFile(ignore,'*\n',{flag:'wx',mode:0o600,flush:true})
  }
  return path.join(base,'index.json')
}
export async function readHistory(dir) {
  const file = await historyPath(dir,false)
  if (!file || !(await fileStat(file))) return {schema:1, entries:[]}
  const bytes = await readRegular(file)
  let book
  try { book = JSON.parse(bytes) } catch { throw broken() }
  if (book?.schema !== 1 || !Array.isArray(book.entries)) throw broken()
  const seen = new Set()
  for (const n of book.entries) {
    if (typeof n?.key !== 'string' || !validKey.test(n.key) || seen.has(n.key) || typeof n.id !== 'string' || typeof n.branch !== 'string' ||
        typeof n.version !== 'string' || n.oid != null && (typeof n.oid !== 'string' || !validOID.test(n.oid)) || !Number.isFinite(n.at) ||
        n.deleted != null && typeof n.deleted !== 'boolean' ||
        (!n.deleted && (typeof n.text !== 'string' || !['archive','prompt'].includes(n.source) || typeof n.hasDrawing !== 'boolean'))) throw broken()
    seen.add(n.key)
  }
  return book
}

// 新图先独立落盘，再发布索引。索引绝不存用户可指定的文件路径。
async function atomic(file, bytes, ready) {
  const tmp = path.join(path.dirname(file),'.'+randomUUID()+'.tmp')
  try {
    await fs.writeFile(tmp,bytes,{flag:'wx',mode:0o600,flush:true})
    if (ready && !await ready()) return false
    await fs.rename(tmp,file)
    return true
  } finally { await fs.rm(tmp,{force:true}) }
}
export async function storeHistory(dir, before, book, publish = () => true) {
  const file = await historyPath(dir,true)
  // 先写好历史临时文件，磁盘满或不可写时不能先动原件。
  return atomic(file,JSON.stringify(book,null,2)+'\n',async () => {
    if (!isDeepStrictEqual(before,await readHistory(dir))) throw bad(409,'评论历史已变化，请重试')
    return publish()
  })
}
function matches(n,branch) { return (n.branch || 'main') === branch }
function identity(branch,n) { return [branch,n.id,n.created_at || '',Math.round(n.at * 1000)] }
function samePoint(n) { return JSON.stringify([n.version,n.id,Math.round(n.at*1000)]) }

// before 中仅有自己这次明确删除的条目才可打删除标记。v2 清理或漏读时仍保留原文。
export async function reconcile(dir, branch, refs, book, list, removed, write, saved) {
  const deleted = []
  let missingCopy = false
  const entries = new Map(book.entries.map(x=>[x.key,x])), active = new Set(), points = new Set(), images = new Map()
  for (const n of [...list,...removed]) {
    if (!matches(n,branch) || typeof n.text !== 'string' || typeof n.version !== 'string' || !Number.isFinite(n.at)) continue
    const ident = identity(branch,n)
    let key = keyOf([...ident,n.version])
    const first = keyOf([...ident,'unsaved'])
    const prior = entries.get(first)
    if (!entries.has(key) && prior && (prior.version === 'unsaved' || prior.version === n.version)) key = first
    const old = entries.get(key)
    const version = n.version === 'unsaved' && old?.oid ? old.version : n.version
    const oid = refs.get(version) || null
    if (old?.oid && oid && old.oid !== oid) continue // 分支重建，不挪用旧记录
    const row = {key,branch,id:n.id,version,oid:old?.oid || oid,at:n.at,created_at:n.created_at || ''}
    if (removed.includes(n)) {
      if (await fileStat(picture(dir,key))) deleted.push(key)
      entries.set(key,{...row,deleted:true})
      continue
    }
    if (!n.done_in) active.add(key)
    if (n.done_in) row.done_in = n.done_in
    const doneOid = n.done_in && (old?.done_in === n.done_in && old.doneOid || refs.get(n.done_in))
    if (doneOid) row.doneOid = doneOid
    const file = picture(dir,key)
    let hasDrawing = !!(old?.hasDrawing && await fileStat(file))
    if (!hasDrawing && typeof n.drawing === 'string' && png.test(n.drawing)) {
      const from = path.join(dir,'.v2/comments',n.drawing)
      if (await fileStat(from)) {
        missingCopy = true
        if (write) {
          const data = await readRegular(from,16_000_000)
          checkPNG(data)
          await historyPath(dir,true)
          await fileStat(file)
          await atomic(file,data)
        }
        images.set(key,from)
        hasDrawing = true
      }
    }
    entries.set(key,{...row,text:n.text,source:'archive',hasDrawing})
  }
  const history = []
  for (const n of entries.values()) {
    if (n.branch !== branch || n.source === 'prompt') continue
    if (n.version === 'unsaved' && !n.deleted && !active.has(n.key)) {
      const version = await saved(n)
      if (version) entries.set(n.key,{...n,version,oid:refs.get(version)})
    }
    points.add(samePoint(entries.get(n.key)))
  }
  for (const n of entries.values()) {
    if (n.branch !== branch || n.deleted || active.has(n.key) || n.source === 'prompt' && points.has(samePoint(n))) continue
    if (n.oid && refs.size && refs.get(n.version) !== n.oid) continue
    const {key,id,oid,at,text,source} = n
    // 原件已被清理而且没有匹配到已存版本，不能把点画到下一份未存成片上。
    const version = n.version === 'unsaved' && !list.some(x=>matches(x,branch) && x.id===id && x.created_at===n.created_at)
      ? 'detached' : n.version
    const done = n.doneOid && refs.size && refs.get(n.done_in) !== n.doneOid ? null : n.done_in
    const state = done === 'you' ? 'manual' : /^v\d+$/.test(done) ? 'resolved' : 'unknown'
    const hasDrawing = !!(n.hasDrawing && (images.has(key) || await fileStat(picture(dir,key))))
    if (hasDrawing && !images.has(key)) images.set(key,picture(dir,key))
    history.push({key,id,version,oid,at,text,source,state,...(state !== 'unknown' && {done_in:done}),hasDrawing})
  }
  const next = {...book,entries:[...entries.values()]}
  const historyPending = missingCopy || !isDeepStrictEqual(next,book)
  return {history,historyPending,images,async commit(publish = () => true) {
    if (!historyPending) return publish()
    if (!await storeHistory(dir,book,next,publish)) return false
    for (const key of deleted) await fs.rm(picture(dir,key),{force:true})
    return true
  }}
}
