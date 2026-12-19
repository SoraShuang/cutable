// node cutable/recover-comments.mjs 工程目录 [--confirm 预览中的确认码 ...]
// 只从当前分支更早版本的工作台交接全文提取。提示词里的文件路径只作文本校验，绝不打开。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { keyOf, readHistory, readRegular, storeHistory } from './history.mjs'

function parse(text, dir, branch, prior) {
  if (typeof text !== 'string') return []
  const lines = text.replaceAll('\r\n','\n').split('\n')
  if (lines[0] !== '我在工作台给这支视频留了评论，请在最新版本上改。各条时间对应标明的版本。' ||
      lines[1] !== '' || lines[2] !== '工程：'+dir || lines[3] !== '分支：'+branch || lines[4] !== '') return []
  const end = /^改完重新渲染，再用 v2 save 存一版，.*--resolves/
  const heading = /^V\d+$/
  const comment = /^(c\d+)  (\d+):(\d{2})\.(\d{3})  (.*)$/
  const rows = [], ids = new Set()
  let i = 5
  while (i < lines.length && heading.test(lines[i])) {
    const version = lines[i++].toLowerCase(), oid = prior.get(version)
    if (!oid || !comment.test(lines[i])) return []
    while (comment.test(lines[i])) {
      const [,id,min,sec,ms,first] = comment.exec(lines[i++])
      const at = (+min * 60 + +sec) * 1000 + +ms
      if (ids.has(id) || id[1] === '0' || !Number.isSafeInteger(+id.slice(1)) || +sec >= 60 || at >= 86400000) return []
      ids.add(id)
      // 先认行首的模板标记，再去掉续行缩进。复制时缩进可能消失，空行也可能属于正文。
      const parts = first.trim() ? [first] : []
      while (i < lines.length && !comment.test(lines[i]) && !heading.test(lines[i]) && !end.test(lines[i])) {
        const extra = lines[i++].replace(/^    /,'')
        if (/^标记图：.+\/\.v2\/comments\/c[1-9]\d*\.png$/.test(extra)) continue
        if (parts.length || extra.trim()) parts.push(extra)
      }
      while (parts.length && !parts.at(-1).trim()) parts.pop()
      if (!parts.length) return []
      const body = parts.join('\n')
      rows.push({key:keyOf(['prompt',branch,oid,id,at,body]),branch,version,oid,id,at:at/1000,text:body,
        source:'prompt',hasDrawing:false,seenIn:[]})
    }
    if (end.test(lines[i])) return rows
  }
  return [] // 截断的交接不采信
}

async function recover(input, option, ...tokens) {
  if (!input || option !== undefined && (option !== '--confirm' || !tokens.length))
    throw Error('用法：node cutable/recover-comments.mjs 工程目录 [--confirm 确认码 ...]')
  const dir = await fs.realpath(input)
  if (path.resolve(input) !== dir) throw Error('请传入工程的真实路径')
  for (const name of ['.git','.v2']) if (!(await fs.lstat(path.join(dir,name))).isDirectory()) throw Error('工程目录不对')
  const git = (...args) => execFileSync('git',['--no-optional-locks','--no-lazy-fetch','--no-replace-objects',
    '-c','gc.auto=0',...args],{cwd:dir,encoding:'utf8',maxBuffer:16<<20,timeout:15000}).trim()
  const head = git('symbolic-ref','--short','HEAD')
  const branch = head === 'main' || !git('for-each-ref','--format=%(refname)','refs/heads/main') ? 'main' : head
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(branch)) throw Error('不支持这个分支')
  const prefix = branch === 'main' ? 'refs/tags/' : 'refs/v2/branch/'+branch+'/'
  const refs = git('for-each-ref','--format=%(refname) %(objectname)',prefix).split('\n')
    .filter(s=>s.startsWith(prefix)).map(s=>s.slice(prefix.length).split(' '))
    .filter(([v,oid])=>/^v[1-9]\d*$/.test(v) && /^[0-9a-f]{40,64}$/.test(oid))
    .sort(([a],[b])=>a.slice(1)-b.slice(1))
  const before = await readHistory(dir) // 同时校验 comments 各级目录
  const file = path.join(dir,'.v2/comments/comments.json')
  const read = () => readRegular(file).then(data=>JSON.parse(data) ?? []).catch(e=>{if (e.code==='ENOENT') return []; throw e})
  const live = await read()
  if (!Array.isArray(live) || live.some(n=>typeof n?.id !== 'string')) throw Error('评论文件读不出来')
  const point = n => JSON.stringify([n.version,n.id,Math.round(n.at*1000)])
  const known = new Set([...live,...before.entries].filter(n=>(n.branch||'main') === branch).map(point))
  const prior = new Map(), rows = new Map(), clashes = new Set()
  for (const [v,oid] of refs) {
    const info = JSON.parse(git('cat-file','blob',oid+':.v2/commit.json'))
    if (info.version !== v) throw Error('版本记录不一致，已停在 '+v)
    if (!info.from) for (const prompt of Array.isArray(info.prompts) ? info.prompts : [info.prompt]) {
      for (const n of parse(prompt,dir,branch,prior)) {
        const p = point(n)
        if (known.has(p)) continue // 含工作台主动删除的记录
        if (!rows.has(p)) rows.set(p,n)
        const old = rows.get(p)
        if (old.key !== n.key) clashes.add(p)
        if (!old.seenIn.includes(v)) old.seenIn.push(v)
      }
    }
    prior.set(v,oid)
  }
  const stamp = keyOf([dir,branch,refs,live,before])
  const candidates = [...rows.values()].filter(n=>!clashes.has(point(n)))
  const confirm = n => keyOf([stamp,n.key])
  if (!option) return {project:dir,branch,conflicts:clashes.size,candidates:candidates.map(n=>({...n,confirm:confirm(n)}))}
  const chosen = candidates.filter(n=>tokens.includes(confirm(n)))
  if (chosen.length !== tokens.length || git('symbolic-ref','--short','HEAD') !== head ||
      keyOf(await read()) !== keyOf(live)) throw Error('确认码不符或记录已变化，请重新预览')
  await storeHistory(dir,before,{...before,entries:[...before.entries,...chosen]})
  return {project:dir,branch,imported:chosen.map(n=>n.key)}
}

try { console.log(JSON.stringify(await recover(...process.argv.slice(2)),null,2)) }
catch(e) { console.error(e.message); process.exitCode = 1 }
