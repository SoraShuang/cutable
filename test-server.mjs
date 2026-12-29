import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { uploadJob, uploadProgress } from './cutable/upload-progress.mjs'

// 和 Rust 单测共用一份 v2 输出，覆盖每一种二段切法。无需启动 v2。
{
  const trace = JSON.parse(await fs.readFile(path.join(import.meta.dirname,'cutable/tests/upload-progress.json')))
  const at = 1797700000123, running = {state:'running',text:'',at}
  let progress
  for (const [chunk, step] of trace) {
    const expected = step ? {...running,step} : running
    for (let i=0;i<=chunk.length;i++) {
      const part = uploadProgress(progress,chunk.slice(0,i))
      const next = uploadProgress(part,chunk.slice(i))
      assert.deepEqual(uploadJob({...running,progress:next}),expected)
    }
    progress = uploadProgress(progress,chunk)
  }
  const long = 'making a 1080p copy\n'+'x'.repeat(100000)+'\rmaking a 1080p copy\n'+'x'.repeat(20000)
  progress = uploadProgress(undefined,long)
  assert.ok(progress.tail.length<=128)
  assert.deepEqual(progress.step,{phase:'prep',n:2})
  assert.deepEqual(uploadJob({state:'ok',at,progress,version:'v7'}),{state:'ok',text:'',version:'v7'})
  assert.deepEqual(uploadJob({state:'failed',at,progress,text:'err'}),{state:'failed',text:'err'})
  console.log('通过：上传阶段、跨块、百分比、批次、长日志和结束状态')
}

const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'desk-test-')))
const root = path.join(tmp, 'root'), data = path.join(tmp, 'videos.json'), trash = path.join(tmp, '已删除.json')
const read = async (file = data) => JSON.parse(await fs.readFile(file))
const file = name => path.join(root, name)
// 直接传命令和参数，路径含空格时可传 JSON 数组，始终不用 shell。
const spec = process.env.DESK_TEST_COMMAND?.trim()
const command = !spec ? [process.execPath, 'server.mjs'] : spec.startsWith('[') ? JSON.parse(spec) : spec.split(/\s+/)
assert.ok(Array.isArray(command) && command.length > 0 && command.every(v => typeof v === 'string'))
let child
try {
  for (const d of ['12-01/1-开头','12-01/完整版/.v2','12-01/完整版/out','12-02','.private','Graphics_library','Music_rep']) await fs.mkdir(file(d), {recursive:true})
  await fs.writeFile(path.join(tmp,'v2'), '#!/bin/sh\ntouch "$HOME/v2-called"\nexit 1\n', {mode:0o755})
  const rows = [{id:'a',note:'原样',finished:true,links:{x:'y'}},{id:'b',folder:'已搬走'},{id:'c',title:'本机',folder:'12-01',outlineFile:'旧稿.md',outline:'旧路径',headings:{a:1},unknown:2},{id:'d'}]
  await fs.writeFile(data, JSON.stringify(rows))
  for (const [name,size] of [['wide.mp4','320x180'],['tall.mp4','180x320'],['short.mp4','64x64'],['square.mp4','150x150'],['pic.png','80x60']])
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s='+size,'-frames:v',name.startsWith('short') || name.endsWith('png')?'1':'30',file(name)])
  await fs.copyFile(file('wide.mp4'), file('12-01/完整版/out/final.mp4'))
  await fs.copyFile(file('pic.png'), file('.private/pic.png'))
  await fs.writeFile(file('bad.mp4'),'bad')
  await fs.writeFile(file('12-01/完整版/.v2/commit.json'),JSON.stringify({version:'v2',message:'成片'}))
  const snapshot = async () => Promise.all((await fs.readdir(root,{recursive:true})).sort().map(async n => {
    const s = await fs.stat(file(n))
    return [n,s.mtimeMs,s.isFile() && await fs.readFile(file(n))]
  }))
  const before = await snapshot()
  const sock = net.createServer().listen(0,'127.0.0.1')
  await once(sock,'listening')
  const port = sock.address().port
  await new Promise(resolve => sock.close(resolve))
  const base = 'http://127.0.0.1:'+port
  const start = async (cmd=command) => {
    child = spawn(cmd[0], cmd.slice(1), {cwd:import.meta.dirname,stdio:['ignore','pipe','inherit'],env:{
      ...process.env,HOME:tmp,TMPDIR:tmp,DESK_ROOT:root,DESK_DATA:data,DESK_BIN:tmp,PORT:String(port)
    }})
    await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
  }
  const restart = async cmd => { child.kill(); await once(child,'exit'); await start(cmd) }
  await start()
  const post = async (name,ids,status=200,finished=true,origin=base) => {
    const r = await fetch(base+'/api/'+name,{method:'POST',headers:{origin},body:JSON.stringify({ids,finished})})
    const obj = await r.json()
    assert.equal(r.status,status,JSON.stringify(obj))
    return obj
  }
  const get = async name => (await fetch(base+'/api/'+name)).json()
  const latest = p => new URLSearchParams({project:p.path,branch:p.branch,v:'latest',
    rev:JSON.stringify([p.version,p.savedAt,p.thumbRev,p.final?.path,p.final?.size,p.final?.mtime])}).toString()
  const versionThumb = async (query,status=200) => {
    const res = await fetch(base+'/version/thumb?'+query)
    assert.equal(res.status,status,String(query))
    const jpg = Buffer.from(await res.arrayBuffer())
    if (status===204) {
      assert.equal(jpg.length,0)
      assert.equal(res.headers.get('cache-control'),'no-store')
    }
    if (status!==200) return
    assert.match(res.headers.get('content-type'),/^image\/jpeg/)
    assert.equal(jpg.readUInt16BE(),0xffd8)
    return jpg
  }
  // Node 和无窗口 Rust 均没有安装入口，在临时档案也不能调用。
  for (const method of ['GET','POST']) {
    const r = await fetch(base+'/api/app/setup',{method,headers:{origin:base,'content-type':'application/json'},
      body:method==='POST'?JSON.stringify({action:'install',tools:['v2']}):undefined})
    assert.equal(r.status,404)
  }
  const handoff = await get('video?id=c')
  assert.deepEqual(handoff.jobs,{})
  const blocked = await fetch(base+'/api/push',{method:'POST',headers:{origin:base},body:JSON.stringify({project:'12-01/完整版'})})
  assert.equal(blocked.status,403)
  assert.deepEqual((await get('video?id=c')).jobs,{})
  assert.equal(handoff.canThumb,true)
  assert.equal(handoff.skillPath,null)
  assert.equal(handoff.trashAvailable,false)
  assert.ok(Array.isArray(handoff.toolDirs) && handoff.toolDirs.every(p=>path.isAbsolute(p)))
  assert.deepEqual([...new Set(handoff.toolDirs)],handoff.toolDirs)
  await fs.mkdir(file('剪辑标准'))
  await fs.writeFile(file('剪辑标准/SKILL.md'),'只读')
  assert.equal((await get('video?id=c')).skillPath,file('剪辑标准/SKILL.md'))
  await fs.unlink(file('剪辑标准/SKILL.md'))
  await fs.symlink(data,file('剪辑标准/SKILL.md'))
  assert.equal((await get('video?id=c')).skillPath,null)
  await fs.unlink(file('剪辑标准/SKILL.md'))
  await fs.rmdir(file('剪辑标准'))
  for (const name of ['finish','remove','restore']) {
    for (const ids of [[],['a','a'],[' '],[1],null,Array.from({length:201},(_,i)=>String(i))]) await post(name,ids,400)
    await post(name,['a'],403,true,'https://example.org')
  }
  await post('finish',['a'],400,'false')
  await post('finish',['c','missing'],404)
  await post('remove',['a','missing'],404)
  assert.deepEqual(await read(),rows)
  assert.deepEqual((await post('remove',['b','a','d'])).removed,['b','a','d'])
  assert.deepEqual(await read(),[rows[2]])
  assert.equal((await read(trash)).length,3)
  await post('restore',['a','missing'],404)
  await post('restore',['c'],409)
  await post('restore',['d','b','a'])
  assert.deepEqual(await read(),rows)
  assert.deepEqual(await read(trash),[])
  await Promise.all(['b','c','d','12-02'].map(id=>post('finish',[id])))
  assert.equal((await read()).filter(v=>v.finished).length,5)
  const row = async id => (await get('videos')).videos.find(v=>v.id===id)
  assert.equal((await row('12-02')).finished,true)
  const c = await row('c')
  assert.equal(c.finished,true)
  assert.equal(c.chapters.find(x=>x.name==='1-开头').project,null)
  const full = c.chapters.find(x=>x.name==='完整版')
  assert.equal(full.project,'12-01/完整版')
  assert.equal(full.version,'v2')
  assert.equal(full.final.path,'12-01/完整版/out/final.mp4')
  await post('finish',['b','c','d','12-02'],200,false)
  assert.deepEqual((await read()).slice(0,4),rows)
  assert.equal((await row('c')).finished,false)
  const thumb = async (name,status=200) => {
    const r = await fetch(base+'/thumb?path='+encodeURIComponent(name)+'&t=1')
    assert.equal(r.status,status,name+' '+(r.ok?'':await r.clone().text()))
    if (!r.ok) return assert.ok((await r.json()).error)
    assert.equal(r.headers.get('content-type'),'image/jpeg')
    assert.equal(r.headers.get('x-content-type-options'),'nosniff')
    const input = Buffer.from(await r.arrayBuffer())
    assert.equal(input.readUInt16BE(),0xffd8)
    return execFileSync('ffprobe',['-v','error','-show_entries','stream=width,height','-of','csv=p=0','-i','pipe:0'],{input}).toString().trim()
  }
  assert.deepEqual(await Promise.all(['wide.mp4','tall.mp4','short.mp4','pic.png','wide.mp4'].map(n=>thumb(n))),['640,360','640,1138','640,640','640,480','640,360'])
  await thumb('bad.mp4',422)
  await thumb('../videos.json',403)
  await thumb('.private/pic.png',403)
  for (const p of ['/player.js','/raw.js','/chat.js','/words.js','/en.json','/icons.svg','/logo.png']) assert.equal((await fetch(base+p)).status,200)
  for (const [p,type] of [['/words.js','text/javascript'],['/en.json','application/json']]) {
    const r = await fetch(base+p)
    assert.deepEqual(['content-type','cache-control','x-content-type-options'].map(h=>r.headers.get(h)),[type+'; charset=utf-8','no-cache','nosniff'])
    assert.equal(await r.text(),await fs.readFile(new URL('.'+p,import.meta.url),'utf8'))
  }
  const cache = await fs.readdir(path.join(tmp,'Library/Caches/视频工作台'))
  assert.equal(cache.length,4)
  const p = handoff.chapters.find(x=>x.name==='完整版').projects[0]
  if (process.platform==='darwin') {
    // 仅对临时子进程隐藏本机的 ffmpeg，不能改 PATH 就假定已卸载（还会查 Homebrew）。
    await restart(['/usr/bin/sandbox-exec','-p','(version 1)(allow default)(deny file-read* process-exec (regex #"/ffmpeg$"))',...command])
    assert.equal((await get('video?id=c')).canThumb,false)
    await versionThumb(latest(p),204)
    await restart()
  }
  const unsaved = new URLSearchParams({project:p.path,branch:p.branch,v:'unsaved',mtime:p.final.mtime})
  assert.deepEqual(await versionThumb(latest(p)),await versionThumb(unsaved))
  assert.deepEqual(await snapshot(),before)
  const send = async (body, status=200, api) => {
    const res = await fetch(base+'/api/'+api,{method:'POST',headers:{origin:base},body:JSON.stringify(body)})
    const obj = await res.json()
    assert.equal(res.status,status,JSON.stringify(obj))
    return obj
  }
  const id = '12-04', detail = () => get('video?id='+id)
  await send({folder:id},200,'new')
  assert.deepEqual(await fs.readdir(file(id)),[]) // 新建只建视频文件夹，「原片」等用到再建
  assert.equal((await detail()).mode,'single')
  const original='# 原有稿件'
  await fs.writeFile(file(id+'/原有.md'),original)
  await send({folder:id},409,'new')
  for (const folder of ['12-04/../外面','工作台','music_REP','.private','Graphics_library','剪辑标准','shots','小吉','小双-3D','名字 ','名字:']) await send({folder},400,'new')
  for (const p of ['/markdown.js','/outline.js','/editor.js','/vendor/codemirror.js']) assert.equal((await fetch(base+p)).status,404)
  // 对话只在桌面版有：网页版没有这个页面，桌面版没带口令就拒绝。
  for (const p of ['','/link']) assert.equal((await fetch(base+'/api/chat'+p)).status,spec ? 403 : 404)
  assert.equal((await fetch(base+'/api/chat/send',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:'{}'})).status,spec ? 403 : 404)
  await send({id},404,'outline')
  await send({folder:'12-04 另一支'},200,'new')
  // 改标题：去掉多余空白，留空回到默认
  const retitle = (id,title,status) => send({id,title},status,'title')
  for (const t of [null,1,'字'.repeat(101)]) await retitle('b',t,400)
  await retitle('missing','x',404)
  await retitle(' ','x',400)
  assert.deepEqual(await retitle(id,' 我起的\n 名字 '),{title:'我起的 名字',was:id})
  assert.equal((await detail()).title,'我起的 名字')
  assert.deepEqual(await retitle(id,id),{title:id,was:'我起的 名字'})
  assert.deepEqual(await retitle('b','有名'),{title:'有名',was:''})
  assert.deepEqual(await retitle('b',''),{title:'已搬走',was:'有名'})
  assert.deepEqual((await read()).find(v=>v.id==='b'),rows[1])
  await fs.mkdir(file('12-05'))
  await retitle('12-05','先起名')
  assert.equal((await get('video?id=12-05')).title,'先起名')
  // 从视频库拿掉卡片：文件夹还在也能删，文件不动，重新扫描和重启都不再出现
  const ids = async () => (await get('videos')).videos.map(v=>v.id)
  for (const d of ['12-07/1-甲/原片','12-07/1-甲/工程/.v2','12-07/1-甲/工程/out','12-08/1-乙']) await fs.mkdir(file(d),{recursive:true})
  for (const n of ['1-甲/原片/a.mp4','1-甲/工程/out/final.mp4']) await fs.writeFile(file('12-07/'+n),'x')
  await fs.writeFile(file('12-07/12-07.md'),'# 主题\n\n## 一、甲')
  await retitle('12-07','有名字的'); await post('finish',['12-07','12-08'])
  await send({id:'12-07',pick:{chapter:'1-甲',project:'12-07/1-甲/工程'}},200,'video')
  await fs.mkdir(file('12-09'))
  const records = await read(), shown = await ids(), disk = await snapshot()
  await post('remove',['12-07','12-08','12-09']) // 12-09 从没登记过
  for (const again of [false,true]) {
    if (again) await restart()
    assert.deepEqual(await ids(),shown.filter(x=>!['12-07','12-08','12-09'].includes(x)))
    assert.equal((await fetch(base+'/api/video?id=12-07')).status,404)
    await post('finish',['12-08'],404)
  }
  assert.deepEqual(await snapshot(),disk)
  await post('restore',['12-09','12-07','12-08'])
  assert.deepEqual((await read()).filter(v=>v.id!=='12-09'),records)
  assert.deepEqual(await ids(),shown)
  assert.deepEqual(await read(trash),[])
  // 一时读不到不算移走；真移走再建同名的，照常出现
  await post('remove',['12-07','12-08'])
  await fs.chmod(root,0o000)
  try { await fetch(base+'/api/videos') } finally { await fs.chmod(root,0o755) }
  assert.ok(!(await ids()).includes('12-07'))
  await fs.rename(file('12-08'),path.join(tmp,'移动硬盘'))
  assert.ok(!(await ids()).includes('12-08'))
  await fs.mkdir(file('12-08'))
  assert.equal((await row('12-08')).finished,false)
  await post('finish',['12-08'])
  await post('remove',['12-08']); assert.ok(!(await ids()).includes('12-08')) // 新的这支也能再删
  // 登记被移除的旧目录，恢复档案，文件不动
  await send({folder:'12-01'},409,'new')
  assert.deepEqual(await send({folder:'12-07',mode:'register'},200,'new'),{id:'12-07',back:true})
  assert.deepEqual((await read()).find(v=>v.id==='12-07'),records.find(v=>v.id==='12-07'))
  assert.equal(await fs.readFile(file('12-07/12-07.md'),'utf8'),'# 主题\n\n## 一、甲')
  assert.deepEqual(await send({folder:'12-08',mode:'register'},200,'new'),{id:'12-08',back:true})
  assert.deepEqual(await fs.readdir(file('12-08')),[])
  assert.ok((await ids()).includes('12-08'))
  // 删素材：只认列出来的单个文件，移到（假的）废纸篓
  await fs.mkdir(path.join(tmp,'bin-out'))
  await fs.writeFile(path.join(tmp,'trash'),'#!/bin/sh\n[ "$1" = -s ] && mv "$2" "$HOME/bin-out/"\n',{mode:0o755})
  for (const d of ['12-06/1-章/原片/子','12-06/1-章/素材','12-06/1-章/工程/.v2','12-06/1-章/工程/out','12-06/1-章/散的']) await fs.mkdir(file(d),{recursive:true})
  for (const n of ['原片/a.mp4','原片/子/b.mp4','素材/c.png','工程/out/final.mp4','d.mp4']) await fs.writeFile(file('12-06/1-章/'+n),'x')
  // 首页拿每章第一个原片视频当画面。录音不算，没有就没有这一项。
  for (const n of ['1-章/原片/0.wav','2-只有录音/原片/a.wav']) { await fs.mkdir(path.dirname(file('12-06/'+n)),{recursive:true}); await fs.writeFile(file('12-06/'+n),'x') }
  const pics = (await row('12-06')).chapters, pic = (await get('video?id=12-06')).chapters.find(c=>c.name==='1-章').raws.find(f=>f.kind==='video')
  assert.deepEqual(pics.find(c=>c.name==='1-章').raw,{path:pic.path,mtime:pic.mtime})
  assert.equal(pic.mtime,(await fs.stat(file(pic.path))).mtimeMs)
  assert.ok(!('raw' in pics.find(c=>c.name==='2-只有录音')))
  await fs.rm(file('12-06/1-章/原片/0.wav')); await fs.rm(file('12-06/2-只有录音'),{recursive:true})
  await fs.writeFile(file('12-06/12-06.md'),'# 主题'); await fs.writeFile(file('12-06/e.mp4'),'x')
  const bin = async (p,status=200,more) => { const s = await fs.stat(file(p)).catch(()=>({size:1,mtimeMs:1})); return send({id:'12-06',path:p,size:s.size,mtime:s.mtimeMs,...more},status,'trash') }
  for (const p of ['12-06/1-章/工程','12-06/1-章/工程/out/final.mp4','12-06/12-06.md','12-06/1-章','12-06','12-06/1-章/原片/../原片/a.mp4','12-06/1-章/原片/子','12-01/完整版/out/final.mp4','../videos.json','',null]) await bin(p ?? '',404)
  assert.equal((await get('video?id=12-06')).trashAvailable,true)
  await fs.rename(path.join(tmp,'trash'),path.join(tmp,'off'))
  await bin('12-06/1-章/原片/a.mp4',503)
  assert.equal(await fs.readFile(file('12-06/1-章/原片/a.mp4'),'utf8'),'x')
  await fs.rename(path.join(tmp,'off'),path.join(tmp,'trash'))
  await bin('12-06/1-章/散的',400)
  await bin('12-06/1-章/原片/a.mp4',409,{size:9})
  await bin('12-06/1-章/原片/a.mp4',404,{id:'c'})
  await fs.mkdir(file('12-06/2-章')); await fs.mkdir(path.join(tmp,'外面')); await fs.writeFile(path.join(tmp,'外面/f.mp4'),'x')
  await fs.symlink(path.join(tmp,'外面'),file('12-06/2-章/原片'))
  await bin('12-06/2-章/原片/f.mp4',404)
  for (const p of ['1-章/原片/a.mp4','1-章/原片/子/b.mp4','1-章/素材/c.png','1-章/d.mp4','e.mp4']) await bin('12-06/'+p)
  assert.deepEqual((await fs.readdir(path.join(tmp,'bin-out'))).sort(),['a.mp4','b.mp4','c.png','d.mp4','e.mp4'])
  assert.ok((await fs.stat(file('12-06/1-章/工程/out/final.mp4'))).isFile())
  await fs.writeFile(path.join(tmp,'trash'),'#!/bin/sh\nexit 1\n'); await fs.writeFile(file('12-06/e.mp4'),'x')
  await bin('12-06/e.mp4',500)
  // 自定义文件夹只在明确登记后出现。已有目录不会自动建「原片」。
  const folder = 'café 视频'
  await fs.mkdir(file(folder))
  await fs.writeFile(file(folder+'/讲稿.md'),'# 保留')
  assert.equal((await get('folder?name='+encodeURIComponent(folder))).exists,true)
  assert.ok(!(await get('videos')).videos.some(v=>v.folder===folder))
  await send({folder},409,'new')
  const reg = await send({folder,mode:'register'},200,'new')
  assert.deepEqual(await fs.readdir(file(folder)),['讲稿.md'])
  assert.deepEqual(await send({folder:folder.normalize('NFD'),mode:'register'},200,'new'),reg)
  assert.equal((await get('raw?id='+reg.id+'&unit=.')).md.length,1)
  await send({folder:'不存在',mode:'register'},404,'new')
  await fs.symlink(file(folder),file('软链'))
  await send({folder:'软链',mode:'register'},400,'new')
  const addChapter = (name,status=200) => send({id:reg.id,name},status,'chapter')
  for (const name of ['','../x','x/y',' .','x\\y','.v2','a:']) await addChapter(name,400)
  await fs.symlink(file(folder),file(folder+'/1-冲突'))
  await addChapter('冲突',409)
  assert.equal((await addChapter('开头')).name,'1-开头')
  await addChapter('开头',409)
  await fs.mkdir(file(folder+'/5-跳号'))
  const added = await Promise.all(['甲','乙'].map(name=>addChapter(name)))
  assert.deepEqual(added.map(x=>x.name[0]).sort(),['6','7'])
  assert.deepEqual(await fs.readdir(file(folder+'/1-开头')),['原片'])
  assert.equal((await row(reg.id)).mode,'chapters')
  await post('raw',['c'],403,true,'https://example.org')
  await post('chapter',['c'],403,true,'https://example.org')
  const raw = (action,fields={},status=200) => send({id,unit:'.',action,...fields},status,'raw')
  const info = () => get('raw?id='+id+'&unit=.')
  const notePath=file(id+'/.raw-comments.json'), src=file(id+'/原片/片子.mp4')
  await fs.mkdir(path.dirname(src))
  await fs.copyFile(file('wide.mp4'),src)
  for (const n of ['讲稿.MD','README.md','剪辑回报.md','节目剪辑交接.md']) await fs.writeFile(file(id+'/'+n),'# 初稿')
  await fs.symlink(file(id+'/讲稿.MD'),file(id+'/假.md'))
  const md = await info(), first=md.files[0]
  assert.deepEqual(md.md.map(x=>path.basename(x)).sort(),['原有.md','讲稿.MD'])
  assert.equal(md.project,file(id+'/剪辑工程'))
  await fs.mkdir(file(id+'/剪辑工程'))
  await fs.writeFile(file(id+'/剪辑工程/占用'),'x')
  assert.equal((await info()).project,file(id+'/剪辑工程-2'))
  for(const name of ['剪辑工程','剪辑工程-2']) await fs.mkdir(file(id+'/'+name+'/.v2'),{recursive:true})
  assert.equal((await detail()).chapters[0].projects.length,2)
  assert.equal((await detail()).mode,'single')
  const addRaw = {file:first.name,fileId:first.fileId,mtimeMs:first.mtimeMs,size:first.size,at:0,text:'开头'}
  await raw('add',{...addRaw,at:.1},400)
  await raw('add',{...addRaw,file:'../片子.mp4'},409)
  await raw('add',{...addRaw,unit:'..'},404)
  const note=(await raw('add',addRaw)).id
  await raw('edit',{note,before:'旧文字',text:'x'},409)
  await raw('edit',{note,before:'开头',text:'改过'})
  const deleted=await raw('delete',{note,before:'改过'})
  await Promise.all(Array.from({length:10},(_,i)=>raw('add',{...addRaw,text:'并发'+i})))
  await raw('undo',deleted); await raw('undo',deleted,404)
  await raw('brief',{before:'',brief:'要求'})
  await raw('brief',{before:'',brief:'冲突'},409)
  assert.equal((await info()).notes.length,11)
  await raw('brief',{before:'要求',brief:''})
  assert.equal((await info()).brief,'')
  await fs.rename(src,src+'新.mp4')
  assert.equal((await info()).notes[0].file,'片子.mp4新.mp4')
  await fs.link(src+'新.mp4',src+'同.mp4')
  assert.equal((await info()).notes[0].missing,true)
  await fs.unlink(src+'同.mp4')
  await fs.rename(src+'新.mp4',file('暂存'))
  await fs.copyFile(file('wide.mp4'),src)
  assert.equal((await info()).notes[0].missing,true)
  await raw('add',addRaw,409)
  await raw('edit',{note,before:'改过',text:'x'},409)
  await raw('delete',{note,before:'改过'})
  await fs.rename(file('暂存'),src)
  assert.equal((await info()).notes[0].missing,false)
  assert.ok(!(await detail()).chapters[0].loose.some(f=>f.name.endsWith('.json')||/\.md$/i.test(f.name)))
  await send({id,path:id+'/.raw-comments.json'},404,'trash')
  await send({id,path:id+'/讲稿.MD'},404,'trash')
  await send({id,name:'开场'},200,'chapter')
  assert.equal((await row(id)).mode,'mixed')
  await fs.writeFile(file(id+'/1-开场/章稿.md'),'# 章')
  const page=await get('raw?id='+id+'&unit='+encodeURIComponent('1-开场'))
  assert.deepEqual(page.md.map(x=>path.basename(x)),['讲稿.MD','原有.md','章稿.md'])
  assert.equal(page.notes.length,0)
  await fs.writeFile(notePath,'坏')
  await raw('add',addRaw,409)
  assert.equal(await fs.readFile(notePath,'utf8'),'坏')
  await fs.unlink(notePath);await fs.symlink(file(id+'/原有.md'),notePath)
  await raw('add',addRaw,409)
  assert.equal(await fs.readFile(file(id+'/原有.md'),'utf8'),original)
  // 删掉混合根目录最后一条失联评论后，「原有内容」暂时消失，撤销必须仍能找回。
  const lost = {id:reg.id,unit:'.',note:'r0',before:'失联'}
  await fs.writeFile(file(folder+'/.raw-comments.json'), JSON.stringify({schema:1,brief:'',notes:[
    {id:'r0',file:'没了.mp4',fileId:'0:0',size:10,mtimeMs:1,at:0,text:'失联'},
  ]}))
  assert.equal((await row(reg.id)).mode,'mixed')
  const undoLost = await send({...lost,action:'delete'},200,'raw')
  assert.equal((await row(reg.id)).mode,'chapters')
  await send({...lost,action:'undo',token:undoLost.token},200,'raw')
  assert.equal((await row(reg.id)).mode,'mixed')
  await fs.writeFile(file('12-01/完整版/脚本.js'),'保留')
  await send({id:'c',path:'12-01/完整版/脚本.js'},404,'trash')
  assert.deepEqual((await read()).find(v=>v.id==='c'),rows[2])
  assert.deepEqual([(await row('c')).total,(await row('c')).full],[1,true])
  console.log('通过：自定义目录、章节、登记、原片评论、说明、改名、并发、冲突、MD 保护、旧字段、完整版、改标题、删除和恢复')
  { // ---- 评论：读写 v2 的 comments.json
  const dir = file('12-09/1-甲/工程'), P = '12-09/1-甲/工程', notesFile = path.join(dir,'.v2/comments/comments.json')
  await fs.mkdir(path.join(dir,'.v2'),{recursive:true}); await fs.mkdir(path.join(dir,'out'))
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30000/1001:d=1',path.join(dir,'out/final.mp4')])
  const ask = async (body,status=200,origin=base) => {
    const r = await fetch(base+'/api/comments',{method:'POST',headers:{origin},body:JSON.stringify({project:P,...body})}), o = await r.json()
    assert.equal(r.status,status,JSON.stringify(o)); return o
  }
  const notes = async () => JSON.parse(await fs.readFile(notesFile,'utf8'))
  const see = async () => get('comments?project='+encodeURIComponent(P))
  const version = async v => {
    const b = await fs.readFile(path.join(dir,'out/final.mp4'))
    await fs.writeFile(path.join(dir,'.v2/assets.json'),JSON.stringify({'out/final.mp4':{size:b.length,sha256:createHash('sha256').update(b).digest('hex')}}))
    await fs.writeFile(path.join(dir,'.v2/commit.json'),JSON.stringify({version:v,saved_at:'2026-01-01T00:00:00Z'})) // 时间对不上也不要紧，看的是内容
  }
  assert.equal((await see()).final.version,'unsaved')
  await version('v1')
  let now = await see(), mtime = now.final.mtime
  assert.deepEqual([now.final.version,now.notes],['v1',[]])
  await assert.rejects(fs.stat(path.dirname(notesFile))) // 只看不写，不建文件夹
  assert.deepEqual(await get('frames?path='+encodeURIComponent(P+'/out/final.mp4')).then(f => [f.count,Math.round(f.fps*100),f.start]),[30,2997,0])
  // MP4 缺少 edit list 时浏览器可能跳过关键帧前的画面。成片和帧表用同一个从 0 开始的副本，素材预览仍用原片。
  {
    const src = file('offset.mp4'), play = base+'/media?path=offset.mp4'
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=60:d=3','-c:v','libx264','-bf','3','-g','120','-use_editlist','0',src])
    const original = await fs.readFile(src)
    const start = buf => Number(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=start_time','-of','csv=p=0','pipe:0'],{input:buf}))
    assert.ok(start(original)>0)
    const [f,clip] = await Promise.all([get('frames?path=offset.mp4'),fetch(play+'&player=1')])
    assert.deepEqual([f.start,f.count,f.fps,f.media],[0,180,60,undefined])
    const aligned = Buffer.from(await clip.arrayBuffer())
    assert.equal(start(aligned),0)
    const chunk = await fetch(play+'&player=1',{headers:{Range:'bytes=8-39'}})
    assert.equal(chunk.status,206)
    assert.deepEqual(Buffer.from(await chunk.arrayBuffer()),aligned.subarray(8,40))
    assert.deepEqual(Buffer.from(await (await fetch(play)).arrayBuffer()),original)
    assert.deepEqual(await fs.readFile(src),original)
  }
  const png = (await fs.readFile(file('pic.png'))).toString('base64')
  assert.deepEqual(await ask({action:'add',at:.033366,text:' 第一条 ',mtime}),{id:'c1'})
  assert.deepEqual(await ask({action:'add',at:.5,text:'',mtime,drawing:png}),{id:'c2'})
  let l = await notes()
  assert.deepEqual([l[0].version,l[0].at,l[0].text,l[1].text,l[1].drawing,await fs.readFile(path.join(dir,'.v2/comments/.gitignore'),'utf8')],['v1',.033,'第一条','看图上的标记','c2.png','*\n'])
  assert.match(l[0].created_at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  // 坏输入一条都不写
  const big = Buffer.from(await fs.readFile(file('pic.png'))); big.writeUInt32BE(9000,16)
  for (const [b,code] of [[{action:'add',at:1,text:' ',mtime},400],[{action:'add',at:-1,text:'x',mtime},400],[{action:'add',at:'1',text:'x',mtime},400],[{action:'add',at:1,text:'x',mtime:1},409],
    [{action:'add',at:1,text:'x',mtime,drawing:Buffer.from('<svg/>'.repeat(20)).toString('base64')},415],[{action:'add',at:1,text:'x',mtime,drawing:big.toString('base64')},415],[{action:'add',at:1,text:'x',mtime,drawing:'A'.repeat(22_500_000)},413],[{action:'add',at:1,text:'x'.repeat(4001),mtime},400],
    [{action:'edit',id:'c9',text:'x'},404],[{action:'edit',id:'c1',text:' '},400],[{action:'delete',id:'c9'},404],[{action:'undo',token:'../../x'},404],[{action:'constructor'},400],[{action:'add',project:'12-09',at:1,text:'x',mtime},400],[{action:'add',project:'../..',at:1,text:'x',mtime},403]]) await ask(b,code)
  await ask({action:'add',at:1,text:'x',mtime},403,'https://example.org')
  assert.deepEqual(await notes(),l)
  const img = (name,small='') => fetch(base+'/drawing?project='+encodeURIComponent(P)+'&name='+encodeURIComponent(name)+small)
  assert.deepEqual(Buffer.from(await (await img('c2.png')).arrayBuffer()).toString('base64'),png)
  assert.equal((await img('c2.png','&small=1')).headers.get('content-type'),'image/jpeg')
  for (const n of ['../commit.json','comments.json','c9.png','..%2fx.png','']) assert.equal((await img(n)).status,404)
  // 改、解决、放回、删、撤销；不认识的字段原样留着
  l[0].extra = {a:1}; await fs.writeFile(notesFile,JSON.stringify(l))
  await ask({action:'edit',id:'c1',text:'改过'}); await ask({action:'done',id:'c1'})
  assert.deepEqual((await notes())[0],{...l[0],text:'改过',done_in:'you'})
  assert.equal((await get('video?id=12-09')).chapters[0].projects[0].notes,1)
  await ask({action:'reopen',id:'c1'}); assert.equal('done_in' in (await notes())[0],false)
  const {token} = await ask({action:'delete',id:'c2'})
  assert.equal((await img('c2.png')).status,404)
  assert.deepEqual(await ask({action:'add',at:.1,text:'第三条',mtime}),{id:'c3'}) // 删掉的编号不再用
  await ask({action:'undo',token}); await ask({action:'undo',token},404)
  assert.deepEqual((await notes()).map(n => n.id),['c1','c3','c2']); assert.equal((await img('c2.png')).status,200)
  // 同时写二十条，另一边还有人直接改文件：一条不少
  const others = (async () => { for (let i=0;i<15;i++) { const t = await notes(); t.push({id:'x'+i,version:'v1',at:0,text:'别人'+i,created_at:'2026-01-01T00:00:00Z'}); await fs.writeFile(notesFile+'.o',JSON.stringify(t)); await fs.rename(notesFile+'.o',notesFile); await new Promise(r => setTimeout(r,90)) } })()
  const many = await Promise.all(Array.from({length:20},(_,i) => ask({action:'add',at:i/30,text:'同时'+i,mtime})))
  await others
  l = await notes()
  assert.equal(new Set(many.map(x => x.id)).size,20); assert.equal(new Set(l.map(n => n.id)).size,l.length)
  for (let i=0;i<20;i++) assert.equal(l.filter(n => n.text === '同时'+i).length,1)
  // 换了新成片：先记 unsaved，存成 v2 以后归到 v2；旧版的还是 v1
  await fs.rm(path.join(dir,'out/final.mp4')); execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=1',path.join(dir,'out/final.mp4')])
  await ask({action:'add',at:.1,text:'旧画面',mtime},409)
  now = await see(); mtime = now.final.mtime
  assert.deepEqual([now.final.version,now.notes.some(n => n.here)],['unsaved',false])
  const {id} = await ask({action:'add',at:.1,text:'新画面',mtime}), mine = list => list.find(n => n.id === id)
  assert.equal(mine(await notes()).version,'unsaved')
  // 之前没存版本的成片也可能已被替换，不能把它的评论当成现在这版的。
  const out = path.join(dir,'out/final.mp4'), times = await fs.stat(out)
  await fs.utimes(out,times.atime,(times.mtimeMs+5000)/1000)
  assert.equal(mine((await see()).notes).here,false)
  await fs.utimes(out,times.atime,times.mtimeMs/1000)
  await version('v2')
  now = await see(); assert.deepEqual([now.final.version,mine(now.notes).here,now.notes.filter(n => n.here).length],['v2',true,1])
  await ask({action:'edit',id,text:'新画面2'}); assert.equal(mine(await notes()).version,'v2'); assert.equal((await notes())[0].version,'v1')
  // v2 分支：只看、只写当前分支的，主线的不写 branch
  execFileSync('git',['init','-q','-b','main',dir]); execFileSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@t','commit','-q','--allow-empty','-m','x']); await fs.writeFile(path.join(dir,'.git/HEAD'),'ref: refs/heads/new-open\n'); await fs.copyFile(path.join(dir,'.git/refs/heads/main'),path.join(dir,'.git/refs/heads/new-open'))
  now = await see(); mtime = now.final.mtime; assert.equal(now.notes.some(n => n.id === id),false)
  const mainNotes = await notes()
  for (const action of ['edit','done','reopen','delete']) await ask({action,id,text:'主线的不能改'},404)
  assert.deepEqual(await notes(),mainNotes)
  const side = await ask({action:'add',at:.2,text:'分支上的',mtime})
  assert.equal((await notes()).find(n => n.id === side.id).branch,'new-open'); assert.deepEqual((await see()).notes.map(n => n.id),[side.id])
  await fs.writeFile(path.join(dir,'.git/HEAD'),'ref: refs/heads/main\n')
  now = await see(); assert.deepEqual([now.notes.some(n => n.id === id),now.notes.some(n => n.id === side.id)],[true,false])
  await fs.rm(path.join(dir,'.git'),{recursive:true})
  // 文件坏了、位置不对：报错，不覆盖
  for (const bad of ['', '[{"id":','{}','[1]']) {
    await fs.writeFile(notesFile,bad)
    await ask({action:'add',at:1,text:'x',mtime},500); assert.equal(await fs.readFile(notesFile,'utf8'),bad)
  }
  assert.equal((await get('video?id=12-09')).chapters[0].projects[0].notes,null)
  await fs.rename(path.dirname(notesFile),path.join(tmp,'别处')); await fs.symlink(path.join(tmp,'别处'),path.dirname(notesFile))
  await ask({action:'add',at:1,text:'x',mtime},403); assert.equal((await img('c2.png')).status,403)
  assert.equal((await fetch(base+'/player.js')).status,200)
  assert.equal((await fetch(base+'/comments.js')).status,404)
  console.log('通过：播放时间校正、评论增改删撤销、画、版本归属、分支隔离、同时写、坏输入、坏文件')
  }
  { // ---- 按版本看片：真实的 git ref 和无扩展名对象，全部是临时生成的色块
    const project = '12-10/1-甲/工程', dir = file(project), rootV = path.join(dir,'.v2')
    const git = (...args) => execFileSync('git', ['-c','user.name=test','-c','user.email=test@local',...args], {cwd:dir, encoding:'utf8'}).trim()
    await fs.mkdir(path.join(rootV,'comments'), {recursive:true})
    git('init','-q','-b','main')
    const commentFile = path.join(rootV,'comments/comments.json')
    await fs.writeFile(commentFile, 'null\n')
    const make = async (v, name, hash, beforeTag) => {
      const data = await fs.readFile(file(name)), sha256 = hash || createHash('sha256').update(data).digest('hex')
      const obj = path.join(rootV,'objects',sha256.slice(0,2),sha256.slice(2))
      if (!hash) { await fs.mkdir(path.dirname(obj),{recursive:true}); await fs.writeFile(obj,data) }
      const render = 'out/'+name
      const info = {version:v, render, message:'版本说明'+v, model:'模型', saved_at:'2026-01-01T00:00:00Z',
        prompts:['先改','再改'], changes:[{from:0,to:.25,text:'全景'},{text:'无时间'}], cuts:[{at:.1,removed:.15,text:'删'}]}
      await fs.writeFile(path.join(rootV,'commit.json'),JSON.stringify(info))
      await fs.writeFile(path.join(rootV,'assets.json'),JSON.stringify({[render]:{sha256,size:data.length}}))
      git('add','.v2/commit.json','.v2/assets.json')
      git('commit','-qm',v)
      if (beforeTag) await beforeTag()
      git('tag',v)
      return {obj, oid:git('rev-parse','HEAD')}
    }
    const a = await make('v1','wide.mp4'), b = await make('v2','tall.mp4')
    await make('v3','tall.mp4')
    await make('v10','wide.mp4','a'.repeat(64))
    await make('v11','wide.mp4','../../bad')
    const q = new URLSearchParams({project, branch:'main'}), qs = (v,oid) => q+'&v='+v+(oid?'&oid='+oid:'')
    const info = async (rel=project) => (await get('video?id=12-10')).chapters[0].projects.find(p=>p.path===rel)
    // 主线详情轮询只读元数据。即使不执行 Git 也能拿到稳定的版本时间标记。
    const probe = path.join(tmp,'git')
    await fs.writeFile(probe,'#!/bin/sh\ntouch "$HOME/git-called"\nexit 1\n',{mode:0o755})
    try {
      const {thumbRev} = await info()
      assert.ok(thumbRev[0])
      assert.deepEqual((await info()).thumbRev,thumbRev)
      await assert.rejects(fs.stat(path.join(tmp,'git-called')),{code:'ENOENT'})
    } finally { await fs.unlink(probe) }
    await versionThumb('project='+encodeURIComponent(project)+'&v=latest',400)
    await versionThumb('project=../videos.json&branch=main&v=latest',403)
    await versionThumb(qs('latest').replace('main','demo'),409)
    await versionThumb(latest(await info()),204) // 最高版本 v11 缺片，不用 v3
    const versions = async () => (await get('versions?'+q)).versions
    const notes = async () => (await get('comments?'+q)).notes
    const add = async (version,oid,code=200,branch='main') => {
      const res = await fetch(base+'/api/comments',{method:'POST',headers:{origin:base},body:JSON.stringify({action:'add',project,version,oid,branch,text:'留给'+version,at:.123})})
      const body=await res.json();assert.equal(res.status,code,JSON.stringify(body));return body.id
    }
    assert.deepEqual(await notes(),[])
    assert.deepEqual((await versions()).map(x=>[x.v,x.video]),[['v11','missing'],['v10','missing'],['v3','ok'],['v2','ok'],['v1','ok']])
    const detail = await get('version?'+qs('v1',a.oid))
    assert.deepEqual(detail.prompts,['先改','再改'])
    assert.deepEqual(detail.changes.map(x=>[x.from,x.to]),[[.1,.1],[0,.25],[undefined,undefined]])
    const media = base+'/version/media?'+qs('v1',a.oid)
    const head = await fetch(media,{method:'HEAD'}), bytes = await fetch(media,{headers:{range:'bytes=17-31'}})
    assert.equal(head.headers.get('content-type'),'video/mp4');assert.equal(head.headers.get('accept-ranges'),'bytes')
    assert.equal(bytes.status,206);assert.deepEqual(Buffer.from(await bytes.arrayBuffer()),(await fs.readFile(file('wide.mp4'))).subarray(17,32))
    assert.equal((await fetch(media,{headers:{range:'bytes=999999-'}})).status,416)
    const frames = async v => (await fetch(base+'/version/frames?'+qs(v))).json()
    assert.equal((await frames('v1')).ratio,320/180);assert.equal((await frames('v2')).ratio,180/320)
    for (const [query,status] of [[qs('v1',b.oid),409],[qs('v1').replace('main','other'),409],[qs('v12'),404],[qs('v10'),404],[qs('v11'),404],[qs('..'),400],[qs('--help'),400]]) {
      for (const endpoint of ['media','frames']) assert.equal((await fetch(base+'/version/'+endpoint+'?'+query)).status,status)
    }
    assert.equal((await fetch(media,{headers:{'sec-fetch-site':'cross-site'}})).status,403)
    await add('v1',b.oid,409);await add('v1',a.oid,409,'other')
    await add('v1',a.oid);await add('v2',b.oid)
    assert.deepEqual((await notes()).map(x=>[x.version,x.at]),[['v1',.123],['v2',.123]])
    assert.deepEqual((await versions()).map(x=>x.notes),[0,0,0,1,1])
    const doc = await read(commentFile);doc[0].done_in='v3'
    await fs.writeFile(commentFile,JSON.stringify(doc))
    assert.deepEqual((await versions()).map(x=>x.notes),[0,0,0,1,0])
    const recover = (folder,...args) => JSON.parse(execFileSync(process.execPath,
      [path.join(import.meta.dirname,'cutable/recover-comments.mjs'),folder,...args],{stdio:'pipe'}))
    { // 交接粘贴后续行可能不带缩进。单独用一个从未留档的工程，模拟 v2 已清掉原件。
      const project = 'history-paragraphs', folder = file(project), comments = folder+'/.v2/comments'
      await fs.mkdir(comments,{recursive:true})
      await fs.cp(dir+'/.git',folder+'/.git',{recursive:true})
      await fs.writeFile(comments+'/comments.json','null\n')
      const first = '这两个字消音，前面的话保留。', second = '说完以后再恢复声音。'
      const footer = '改完重新渲染，再用 v2 save 存一版，每改好一条就加一个 --resolves，比如 --resolves c1。没改的不要加，告诉我原因。'
      const prompt = ['我在工作台给这支视频留了评论，请在最新版本上改。各条时间对应标明的版本。','',
        '工程：'+folder,'分支：main','','V1','c1  1:17.766  '+first,'',second,'',footer,
        '本次命令先把 ~/.local/bin 加进 PATH，以便找到工具。','','额外补充','V1','c8  0:00.200  结尾以后的内容',footer].join('\n')
      const invalid = prompt.replace('c1  ','c7  ')
      const prompts = [prompt,invalid.split(footer)[0],invalid.replace(second,'c7  0:00.001  编号重复'),
        invalid.replace('分支：main','分支：trial'),invalid.replace('1:17.766','1:77.766')]
      const tag = async (version, prompts) => {
        await fs.writeFile(folder+'/.v2/commit.json',JSON.stringify({version,prompts}))
        const git = (...args) => execFileSync('git',['-c','user.name=test','-c','user.email=test@local',...args],{cwd:folder})
        git('add','.v2/commit.json')
        git('commit','-qm',version)
        git('tag',version)
      }
      await tag('v12',prompts)
      const index = comments+'/cutable-history/index.json'
      const {candidates} = recover(folder)
      const body = first+'\n\n'+second
      assert.deepEqual(candidates.map(n=>[n.id,n.version,n.at,n.text,n.seenIn]),[['c1','v1',77.766,body,['v12']]])
      await assert.rejects(fs.stat(index),{code:'ENOENT'})
      assert.deepEqual(recover(folder,'--confirm',candidates[0].confirm).imported,[candidates[0].key])
      const view = await get('comments?project='+project)
      assert.deepEqual(view.notes,[])
      assert.equal(view.historyPending,false)
      assert.deepEqual(view.history,[{key:candidates[0].key,id:'c1',version:'v1',oid:a.oid,at:77.766,
        text:body,source:'prompt',state:'unknown',hasDrawing:false}])
      assert.deepEqual((await read(index)).entries[0].seenIn,['v12'])
      assert.equal(await fs.readFile(comments+'/comments.json','utf8'),'null\n')
      const multi = prompt.replace('c1  1:17.766  '+first+'\n\n'+second,[
        'c2  0:00.001  ','','    续行','','    第二段','标记图：'+comments+'/c2.png','',
        'c3  0:00.002  同版下一条','V2','c4  0:00.003  新版第一条','    标记图：'+comments+'/c4.png'].join('\n'))
      await tag('v13',[multi])
      assert.deepEqual(recover(folder).candidates.map(n=>[n.id,n.version,n.text]),[
        ['c2','v1','续行\n\n第二段'],['c3','v1','同版下一条'],['c4','v2','新版第一条']])
    }
    { // 同一套历史、图和提示词找回，Node 与 Rust 分别跑
      const project = 'history-test', pathH = file(project), at = pathH+'/.v2/comments'
      await fs.cp(dir,pathH,{recursive:true})
      const localGit = (...args) => execFileSync('git',['-c','user.name=test','-c','user.email=test@local',...args],{cwd:pathH,encoding:'utf8'}).trim()
      await fs.rm(at,{recursive:true})
      await fs.mkdir(at)
      const history = at+'/cutable-history', index = history+'/index.json', live = at+'/comments.json'
      const png = await fs.readFile(file('pic.png'))
      const rows = [
        {id:'c1',version:'v1',text:'已改\n第二行',at:77.766,created_at:'2026-01-01T00:00:00Z',drawing:'c1.png',done_in:'v2'},
        {id:'c2',version:'v2',text:'手动',at:0,done_in:'you'},
        {id:'c3',version:'v1',text:'还没改',at:1.5,extra:'保留'},
        {id:'c4',version:'v1',text:'另一分支',at:1,branch:'demo',done_in:'you'}
      ]
      await fs.symlink(pathH,file('history-alias'))
      await send({action:'sync',project:'history-alias'},403,'comments')
      await fs.unlink(file('history-alias'))
      const orig = JSON.stringify(rows)
      await fs.writeFile(live,orig)
      await fs.writeFile(at+'/c1.png',png)
      const view = () => get('comments?project='+project)
      const op = (action,fields={},status=200) => send({project,action,...fields},status,'comments')
      const sync = () => op('sync',{branch:'main'})
      const image = (key,more='') => fetch(base+'/drawing?project='+project+'&history='+encodeURIComponent(key)+more)
      let h = await view()
      assert.equal(h.historyPending,true)
      assert.deepEqual(h.notes.map(x=>x.id),['c1','c2','c3'])
      assert.deepEqual(h.history.map(n=>[n.id,n.version,n.oid,n.state,n.done_in,n.hasDrawing]),
        [['c1','v1',a.oid,'resolved','v2',true],['c2','v2',b.oid,'manual','you',false]])
      const key = h.history[0].key
      assert.match(key,/^[a-f0-9]{32}$/)
      assert.deepEqual(Buffer.from(await (await image(key)).arrayBuffer()),png)
      await assert.rejects(fs.stat(history),{code:'ENOENT'})
      await op('sync',{branch:'demo'},409)
      assert.equal((await fetch(base+'/api/comments',{method:'POST',headers:{origin:'https://example.org'},body:JSON.stringify({action:'sync',project})})).status,403)
      assert.deepEqual(await sync(),{ok:true})
      assert.equal(await fs.readFile(live,'utf8'),orig)
      assert.equal((await fs.readFile(history+'/.gitignore','utf8')).trim(),'*')
      assert.deepEqual((await view()).history,h.history)
      assert.equal((await view()).historyPending,false)
      const firstTime = (await fs.stat(index,{bigint:true})).mtimeNs
      await sync()
      assert.equal((await fs.stat(index,{bigint:true})).mtimeNs,firstTime)
      assert.equal(localGit('ls-files','--others','--exclude-standard','.v2/comments/cutable-history'),'')
      localGit('update-ref','refs/v2/branch/demo/v1',b.oid)
      localGit('switch','-qc','demo')
      assert.deepEqual((await view()).history.map(n=>n.id),['c4'])
      assert.equal((await image(key)).status,404)
      await op('sync',{branch:'demo'})
      localGit('switch','-q','main')
      await op('edit',{id:'c3',text:'改过了'})
      assert.equal((await read(index)).entries.find(n=>n.id==='c3').text,'改过了')
      await op('done',{id:'c3'})
      assert.equal((await view()).history.find(n=>n.id==='c3').state,'manual')
      await op('reopen',{id:'c3'})
      assert.ok(!(await view()).history.some(n=>n.id==='c3'))
      const {token} = await op('delete',{id:'c3'})
      assert.ok(!(await view()).history.some(n=>n.id==='c3'))
      assert.ok(!(await fs.readFile(index,'utf8')).includes('改过了'))
      await op('undo',{token})
      assert.equal((await read(live)).find(n=>n.id==='c3').extra,'保留')
      await fs.writeFile(live,'null\n'); await fs.unlink(at+'/c1.png')
      h = await view()
      assert.equal(h.notes.length,0)
      assert.equal(h.history[0].key,key)
      assert.deepEqual(h.history.map(n=>n.state),['resolved','manual','unknown'])
      assert.ok(!('done_in' in h.history[2]))
      assert.deepEqual(Buffer.from(await (await image(key)).arrayBuffer()),png)
      assert.equal((await image(key,'&small=1')).headers.get('content-type'),'image/jpeg')
      for (const bad of ['','../c1.png','a'.repeat(32)]) assert.equal((await image(bad)).status,404)
      assert.equal((await image(key,'&name=c1.png')).status,404)
      assert.equal((await fetch(base+'/drawing?project='+encodeURIComponent('12-10/1-甲/工程')+'&history='+key)).status,404)
      const sendNew = () => op('add',{branch:'main',version:'v1',oid:a.oid,text:'后来发的',at:0,drawing:png.toString('base64')})
      await restart()
      assert.equal((await sendNew()).id,'c5')
      const added = (await read(index)).entries.find(n=>n.id==='c5')
      assert.deepEqual(await fs.readFile(history+'/'+added.key+'.png'),png)
      await op('delete',{id:'c5'})
      await assert.rejects(fs.stat(history+'/'+added.key+'.png'),{code:'ENOENT'})
      assert.ok(!(await view()).history.some(n=>n.id==='c5'))
      // 外部程序可以重新用 c1，但旧图不能被它替换
      await fs.writeFile(live,JSON.stringify([{...rows[0],at:.1,created_at:'2026-01-02T00:00:00Z',text:'新 c1',done_in:undefined,drawing:undefined}]))
      await sync()
      assert.equal((await view()).history.filter(n=>n.id==='c1').length,1)
      assert.equal((await view()).history[0].text,rows[0].text)
      const intact = await fs.readFile(index), liveBefore = await fs.readFile(live)
      const ignore = history+'/.gitignore'
      await fs.writeFile(ignore,'!index.json')
      await op('edit',{id:'c1',text:'不能在忽略失效时改写'},403)
      assert.deepEqual(await fs.readFile(live),liveBefore)
      await fs.writeFile(ignore,'*\n')
      await fs.writeFile(index,'{')
      await op('sync',{},500)
      await op('edit',{id:'c1',text:'不能覆盖'},500)
      assert.equal(await fs.readFile(index,'utf8'),'{')
      assert.deepEqual(await fs.readFile(live),liveBefore)
      await fs.writeFile(index,intact)
      await fs.writeFile(live,'{')
      await op('sync',{},500)
      assert.deepEqual(await fs.readFile(index),intact)
      await fs.writeFile(live,liveBefore)
      for (const target of [index,history+'/'+key+'.png',history]) {
        await fs.rename(target,target+'.old'); await fs.symlink(target+'.old',target)
        assert.equal((await image(key)).status,403)
        await fs.unlink(target); await fs.rename(target+'.old',target)
      }
      // 只取完整模板。截断、跨工程、跨分支、已删和已存条目均不找回，图路径永不跟随。
      const prompt = ['我在工作台给这支视频留了评论，请在最新版本上改。各条时间对应标明的版本。','',
        '工程：'+pathH,'分支：main','','V1','c1  1:17.766  旧字','c5  0:00.000  已主动删除','c9  0:01.234  找回我',
        '    c11  0:00.600  续行','    标记图：'+at+'/c9.png','','改完重新渲染，再用 v2 save 存一版，每改好一条就加一个 --resolves。'].join('\n')
      const otherPrompt = prompt.replace('c9  ','c18  ')
      for (const version of ['v12','v13']) {
        const record = {version,prompts:[prompt,otherPrompt.replace(pathH,'别的工程'),otherPrompt.replace('main','trial'),otherPrompt.split('改完重新')[0]]}
        await fs.writeFile(pathH+'/.v2/commit.json',JSON.stringify(record))
        localGit('add','.v2/commit.json'); localGit('commit','-qm',version); localGit('tag',version)
      }
      const cli = (...args) => recover(pathH,...args)
      const {candidates} = cli()
      assert.deepEqual(candidates.map(n=>[n.id,n.text,n.at,n.seenIn]),[['c9','找回我\nc11  0:00.600  续行',1.234,['v12','v13']]])
      assert.deepEqual(await fs.readFile(index),intact)
      await fs.writeFile(live,'[]')
      assert.throws(()=>cli('--confirm',candidates[0].confirm))
      await fs.writeFile(live,liveBefore)
      assert.equal(cli('--confirm',candidates[0].confirm).imported.length,1)
      assert.deepEqual(cli().candidates,[])
      assert.deepEqual(await fs.readFile(live),liveBefore)
      const restored = (await view()).history.find(n=>n.source==='prompt')
      assert.equal(restored.state,'unknown'); assert.equal(restored.hasDrawing,false)
      assert.ok(!('done_in' in restored))
      await restart()
      assert.equal((await sendNew()).id,'c10')
      console.log('通过：评论历史、只读补录、图片留档、外部清理、编号、改删撤销、分支、坏档与软链、交接预览和确认')
    }
    git('update-ref','refs/v2/branch/demo/v1',b.oid)
    git('switch','-qc','demo')
    assert.deepEqual((await versions()).map(x=>[x.v,x.oid]),[['v1',b.oid]])
    const demo = await info()
    assert.equal(demo.branch,'demo')
    assert.deepEqual(await versionThumb(latest(demo)),await versionThumb(qs('v1',b.oid).replace('main','demo')))
    await versionThumb(qs('latest'),409)
    await add('v1',a.oid,409);await add('v1',b.oid,200,'demo')
    assert.deepEqual((await notes()).map(x=>x.branch),['demo'])
    git('switch','-q','main')
    // 两个工程能有同一份成片。移走第一个工程的对象，另一个工程仍应使用自己的文件。
    const other = '12-10/1-甲/备用'
    await fs.cp(dir,file(other),{recursive:true})
    await fs.rm(a.obj)
    const second = new URL(media)
    second.searchParams.set('project',other)
    const secondBytes = await fetch(second,{headers:{range:'bytes=17-31'}})
    assert.equal(secondBytes.status,206)
    assert.deepEqual(Buffer.from(await secondBytes.arrayBuffer()),(await fs.readFile(file('wide.mp4'))).subarray(17,32))
    await fs.symlink(file('wide.mp4'),a.obj)
    assert.equal((await fetch(media)).status,404);await add('v1',a.oid,404)
    assert.equal((await versions()).at(-1).video,'missing')
    assert.equal((await get('version?'+qs('v1'))).text,'版本说明v1')
    // 未存成片连存两次，即使中间没有再打开工作台，也只认第一次存下来的版本。
    await fs.mkdir(path.join(dir,'out'),{recursive:true})
    await fs.copyFile(file('tall.mp4'),path.join(dir,'out/final.mp4'))
    const current = (await get('comments?'+q)).final
    assert.equal(current.version,'unsaved')
    const request = {action:'add',project,branch:'main',version:'unsaved',mtime:current.mtime,at:.2,text:'连存'}
    const res = await fetch(base+'/api/comments',{method:'POST',headers:{origin:base},body:JSON.stringify(request)})
    assert.equal(res.status,200)
    const {id} = await res.json()
    const vanished = await send({...request,at:3.045,text:'未存时写，清理后补录'},200,'comments')
    await fs.writeFile(commentFile,JSON.stringify((await read(commentFile)).filter(n=>n.id!==vanished.id)))
    const lost = async () => (await get('comments?'+q)).history.find(n=>n.id===vanished.id)
    assert.equal((await lost()).version,'detached') // 没有原件，也没有存档，不能当成当前的未存版
    await make('v12','tall.mp4')
    await make('v13','tall.mp4')
    assert.equal((await notes()).find(n=>n.id===id).version,'v12')
    assert.equal((await versions()).find(x=>x.v==='v12').notes,1)
    assert.equal((await versions()).find(x=>x.v==='v13').notes,0)
    assert.equal((await read(commentFile)).find(n=>n.id===id).version,'unsaved') // 读评论不回写
    const currentHistory = path.join(rootV,'comments/cutable-history/index.json')
    const entry = async () => (await read(currentHistory)).entries.filter(n=>n.id===id)
    const recent = await lost()
    assert.deepEqual([recent.version,recent.oid,recent.state],['v12',git('rev-parse','v12'),'unknown'])
    const keyBefore = (await entry())[0].key
    await send({action:'sync',project,branch:'main'},200,'comments')
    assert.deepEqual((await entry()).map(n=>[n.key,n.version,n.oid]),[[keyBefore,'v12',git('rev-parse','v12')]])
    assert.equal((await read(commentFile)).find(n=>n.id===id).version,'unsaved')
    console.log('通过：版本排序、独立分支、旧版评论、空表、改动与切口、历史媒体 Range、帧表、同成片跨版本和跨工程、未存后连存两版、软链接和缺片')
    { // 备用工程的 v1 对象仍在，原工程的同一对象已换成软链。工作成片另用竖版。
      const thumb = versionThumb
      const old = second.searchParams
      await thumb(qs('v1'),400)
      const wide = await thumb(old)
      assert.deepEqual(await thumb(old),wide)
      await thumb(qs('v1',a.oid),404)
      await thumb(qs('v2',a.oid),409)
      await thumb(qs('v10',(await versions()).find(x=>x.v==='v10').oid),404)
      await fs.mkdir(file(other+'/out'))
      await fs.copyFile(file('tall.mp4'),file(other+'/out/final.mp4'))
      const work = new URLSearchParams({project:other,branch:'main'})
      const pic = (await get('comments?'+work)).final
      assert.equal(pic.version,'unsaved')
      const live = work+'&v=unsaved&mtime='
      assert.notDeepEqual(await thumb(live+pic.mtime),wide)
      await thumb(live+(pic.mtime+1000),409)
      await thumb(latest(await info(other)),204) // v11 缺片，即使另有未存成片
      await fs.rm(path.join(file(other),path.relative(dir,a.obj)))
      await thumb(old,404) // 缓存命中也重验对象

      // save 先写 commit.json 再建标签。两次扫描之间只有 thumbRev 能标记这次变化。
      const prev = await info(), tall = await thumb(qs('v2',b.oid))
      assert.deepEqual(await thumb(latest(prev)),tall)
      let mid
      const saved = await make('v14','square.mp4',null,async () => {
        mid = await info()
        assert.equal(mid.version,'v14')
        assert.notEqual(latest(mid),latest(prev))
        assert.deepEqual(await thumb(latest(mid)),tall)
      })
      const done = await info(), url = latest(done)
      assert.notEqual(url,latest(mid))
      assert.equal(latest({...done,thumbRev:mid.thumbRev}),latest(mid))
      // 同一对象的章节图和版本图并发冷取，临时工具只应接到一次转码。
      const wrapper = path.join(tmp,'ffmpeg')
      await fs.writeFile(wrapper,'#!/bin/sh\necho hit >> "$HOME/encodes"\nPATH="${PATH#*:}" exec ffmpeg "$@"\n',{mode:0o755})
      let square
      try {
        const images = await Promise.all([thumb(url),thumb(qs('v14',saved.oid)),thumb(url)])
        square = images[0]
        assert.notDeepEqual(square,tall)
        assert.deepEqual(images,[square,square,square])
        assert.equal(await fs.readFile(path.join(tmp,'encodes'),'utf8'),'hit\n')
      } finally { await fs.unlink(wrapper) }
      await fs.unlink(saved.obj)
      await thumb(url,204)
      await fs.copyFile(file('square.mp4'),saved.obj)
      assert.deepEqual(await thumb(url),square)
      git('pack-refs','--all')
      const packedProject = await info(), packed = latest(packedProject)
      assert.ok(packedProject.thumbRev[1])
      assert.notEqual(packed,url)
      assert.deepEqual(await thumb(packed),square)

      // 路径迁移不改评论原文。连续两版同一画面，旧指纹仍须识别到第一版。
      const before = await fs.readFile(commentFile)
      const video = await get('video?id=12-10')
      const body = {id:'12-10',action:'rename',unit:'1-甲',newName:'新甲',rev:video.chapterRev}
      await send(body,200,'chapter/edit')
      const updated = project.replace('1-甲','1-新甲')
      await thumb(packed,204)
      assert.deepEqual(await thumb(latest(await info(updated))),square)
      const after = file(updated+'/.v2/comments/comments.json')
      assert.deepEqual(await fs.readFile(after),before)
      const renewed = new URLSearchParams({project:updated,branch:'main'})
      const movedNotes = await get('comments?'+renewed)
      assert.equal(movedNotes.notes.find(n=>n.id===id).version,'v12')
      await thumb(renewed+'&v=v2&oid='+b.oid)
      // 写评论时会把已匹配的未存条目正式记作 v12。撤销凭据也得跟着改名走。
      const deleted = await send({project:updated,action:'delete',id:doc[1].id},200,'comments')
      await send({...body,unit:'1-新甲',newName:'甲',rev:(await get('video?id=12-10')).chapterRev},200,'chapter/edit')
      await send({project,action:'undo',token:deleted.token},200,'comments')
      assert.deepEqual(await read(commentFile),JSON.parse(before).map(n=>n.id===id?{...n,version:'v12'}:n))
    }
  }
  {
    for (const icon of ['gpt','claude','gemini']) {
      const url = '/logo/models/'+icon+'.svg', res = await fetch(base+url)
      assert.equal(res.status,200)
      assert.match(res.headers.get('content-type'),/^image\/svg\+xml/)
      assert.deepEqual(Buffer.from(await res.arrayBuffer()),await fs.readFile(path.join(import.meta.dirname,url)))
    }
    for (const p of ['preview.png','other.svg','gpt.svg.bak']) assert.equal((await fetch(base+'/logo/models/'+p)).status,404)

    // 访达图标从系统里读
    const finder = async () => {
      const res = await fetch(base+'/logo/finder.png')
      if (res.status!==200) return [res.status,(await res.json()).error]
      assert.equal(res.headers.get('content-type'),'image/png')
      const png = Buffer.from(await res.arrayBuffer())
      assert.equal(png.toString('latin1',0,8),'\x89PNG\r\n\x1a\n')
      assert.ok(png.readUInt32BE(16)>=64 && png.readUInt32BE(20)>=64,'图太小'); assert.equal(png[25],6,'要带透明')
      return [200,png]
    }
    assert.equal((await finder())[0],200)
    // 只转一次：同时要五张都一样，源文件没了也照给；重开以后才是 404
    const icns = path.join(tmp,'Finder.icns')
    await fs.copyFile('/System/Library/CoreServices/Finder.app/Contents/Resources/Finder.icns',icns)
    process.env.DESK_FINDER_ICON = icns
    try {
      await restart()
      const five = await Promise.all(Array.from({length:5},finder))
      assert.ok(five.every(x=>x[0]===200 && x[1].equals(five[0][1])))
      await fs.unlink(icns)
      assert.deepEqual(await finder(),five[0])
      await restart()
      assert.deepEqual(await finder(),[404,'没有访达图标']); assert.equal((await finder())[0],404)
      await fs.writeFile(icns,'坏的'); await restart()
      assert.equal((await finder())[0],404)
    } finally { delete process.env.DESK_FINDER_ICON; await fs.rm(icns,{force:true}) }
    assert.ok(!(await fs.readdir(tmp)).some(n=>/finder/i.test(n)),'临时图没清')
    await restart()

    const id = '12-19', at = p => file(id+'/'+p), first = '1-Intro', next = '4-Café', full = '7-完整版'
    for (const p of ['原片',first+'/工程/.v2',first+'/工程/.git',next+'/工程/.v2',next+'/工程/scripts',full])
      await fs.mkdir(at(p),{recursive:true})
    await fs.copyFile(file('wide.mp4'),at('原片/a.mp4'))
    const inode = async unit => (await fs.stat(at(unit))).ino
    const identity = await inode(first), fixed = await inode(full), secondId = await inode(next)
    const archive = unit => {
      const rel = id+'/'+unit+'/工程', key = JSON.stringify([rel,'edit/a'])
      return {id,folder:id,finished:true,extra:first,picks:unit?{[unit]:rel}:{},
        links:{[id+'/'+first+'2/工程']:'keep',...unit && {[rel]:'review',[key]:'branch'}},
        pushed:unit?{[rel]:'v2',[key]:'v8'}:{}}
    }
    await fs.writeFile(data,JSON.stringify([...(await read()),archive(first)]))
    const check = async unit => {
      const saved = (await read()).find(x=>x.id===id)
      if (!unit) { saved.picks ??= {}; saved.pushed ??= {} }
      assert.deepEqual(saved,archive(unit))
      if (unit) assert.equal(await inode(unit),identity)
      assert.equal(await inode(full),fixed)
    }
    const view = () => get('video?id='+id)
    const edit = async (body,status=200) => send({id,...body.action!=='undo' && {rev:(await view()).chapterRev},...body},status,'chapter/edit')
    const rename = (newName,status,unit=first) => edit({action:'rename',unit,newName},status)
    const rev = (await view()).chapterRev
    assert.ok(rev)
    for (const unit of ['.',full]) {
      await rename('禁止',403,unit)
      await edit({action:'delete',unit,confirm:true},403)
    }
    await rename('../非法',400)
    await rename('新完整版',400)
    await rename('CAFÉ'.normalize('NFD'),409)
    await rename('Café'.normalize('NFD'),200,next)
    assert.ok((await fs.readdir(at(''))).includes(next))
    for (const order of [[first],[first,first]]) await edit({action:'reorder',order},400)
    await fs.symlink(at(full),at('1-Link'))
    await rename('Link',409)
    await rename('Other',403,'1-Link')
    assert.ok((await fs.lstat(at('1-Link'))).isSymbolicLink())
    await fs.unlink(at('1-Link'))
    const busy = at(first+'/工程/.git/index.lock')
    await fs.writeFile(busy,'')
    await rename('Busy',409)
    await fs.unlink(busy)
    await fs.mkdir(at(first+'/工程/out'))
    const writer = await fs.open(at(first+'/工程/out/render.mp4'),'w')
    try { await rename('Busy',409) } finally { await writer.close() }
    await check(first)
    const imageURL = async name => latest((await view()).chapters.find(c=>c.name===name).projects[0])
    await fs.rmdir(at(first+'/工程/.git'))
    const final = at(first+'/工程/out/final.mp4')
    const empty = await imageURL(first)
    await versionThumb(empty,204)
    await fs.copyFile(file('bad.mp4'),final)
    await versionThumb(await imageURL(first),204)
    await fs.copyFile(file('wide.mp4'),final)
    const originalURL = await imageURL(first), image = await versionThumb(originalURL)
    assert.notEqual(originalURL,empty)
    const script = at(next+'/工程/scripts/edit.py'), ref = 'clip = "../../1-Intro/out/a.mp4"'
    await fs.writeFile(script,'title = "1-Intro" # ../../1-Intro2/ 不属于它')
    assert.deepEqual((await edit({action:'rename',unit:first,newName:'INTRO',preview:true})).references,[])
    await fs.writeFile(script,ref)
    assert.deepEqual((await edit({action:'delete',unit:first,preview:true})).references,[{from:next,to:first}])

    const change = {action:'rename',unit:first,newName:'INTRO'}
    const preview = await edit({...change,preview:true})
    assert.deepEqual(preview.references,[{from:next,to:first}])
    assert.deepEqual(preview.renamed,[{from:first,to:'1-INTRO'}])
    await edit(change,409)
    await check(first)
    await edit({...change,confirm:true})
    assert.equal(await fs.readFile(script,'utf8'),ref)
    await check('1-INTRO')
    await edit({...change,rev,confirm:true},409)
    await fs.unlink(script)
    const reorder = {action:'reorder',order:[next,'1-INTRO']}
    const fail = path.join(tmp,'.chapter-fail'), before = await fs.readdir(at(''))
    for (const step of [1,2,3,4]) {
      await fs.writeFile(fail,String(step))
      try { await edit(reorder,500) } finally { await fs.rm(fail,{force:true}) }
      assert.deepEqual(await fs.readdir(at('')),before)
      await check('1-INTRO')
    }
    // 模拟断电后，一个目录已经落在新位置，另一个还在暂名。第一次扫描必须先回滚。
    const log = path.join(tmp,'.chapter-edit.json')
    const key = async f => { const s=await fs.stat(f,{bigint:true}); return s.dev+':'+s.ino }
    const journalMoves = await Promise.all([[next,'1-Café'],['1-INTRO','4-INTRO']].map(async ([from,to]) =>
      ({from,to,tmp:'.chapter-'+crypto.randomUUID(),identity:await key(at(from))})))
    const digest = createHash('sha256').update(await fs.readFile(data)).digest('hex')
    const record = {version:1,root,folder:id,baseId:await key(at('')),moves:journalMoves,
      action:'reorder',before:digest,after:digest,committed:false}
    await fs.writeFile(log,JSON.stringify(record))
    await fs.rename(at(next),at(journalMoves[0].to))
    await fs.rename(at('1-INTRO'),at(journalMoves[1].tmp))
    assert.equal((await view()).chapters.length,4)
    await assert.rejects(fs.stat(log),{code:'ENOENT'})
    assert.deepEqual(await fs.readdir(at('')),before)
    assert.equal(await inode(next),secondId)
    await check('1-INTRO')
    await edit(reorder)
    const unit = '4-INTRO'
    assert.deepEqual((await view()).chapters.map(c=>c.name),['.','1-Café',unit,full])
    assert.equal(await inode('1-Café'),secondId)
    await check(unit)
    const reordered = await imageURL(unit)
    assert.notEqual(reordered,originalURL)
    assert.deepEqual(await versionThumb(reordered),image)

    await fs.unlink(path.join(tmp,'trash'))
    await edit({action:'delete',unit,confirm:true},503)
    assert.equal(await inode(unit),identity)
    await fs.mkdir(path.join(tmp,'mock/trash'),{recursive:true})
    await fs.writeFile(path.join(tmp,'trash'),`#!/bin/sh
set -eu
[ "$#" = 3 ] && [ "$1" = -v ] && [ "$2" = -s ] && [ "$3" = "$DESK_ROOT/12-19/4-INTRO" ] || exit 2
dest="$HOME/mock/trash/recycled"
mv "$3" "$dest"
printf '{"path":"%s"}\\n' "$dest"
`,{mode:0o755})
    await edit({action:'delete',unit},409)
    await edit({action:'delete',unit:next,confirm:true},400)
    const {undoToken} = await edit({action:'delete',unit,confirm:true})
    assert.ok(undoToken)
    await versionThumb(reordered,204)
    assert.equal((await fs.stat(path.join(tmp,'mock/trash/recycled'))).ino,identity)
    await check(null)
    const undo = {action:'undo',token:undoToken}
    await fs.mkdir(at(unit))
    const blocker = await inode(unit)
    await edit(undo,409)
    assert.equal(await inode(unit),blocker)
    await fs.rmdir(at(unit))
    await edit(undo)
    await edit(undo,409)
    await check(unit)
    assert.deepEqual(await versionThumb(await imageURL(unit)),image)
    await fs.mkdir(at('旧工程/.v2'),{recursive:true})
    await rename('原片',400,'旧工程')
    await rename('老工程',200,'旧工程')
    await edit({action:'reorder',order:['老工程','1-Café',unit]})
    assert.deepEqual((await view()).chapters.map(c=>c.name),['.','1-老工程','4-Café','5-INTRO',full])
    await check('5-INTRO')
    console.log('通过：版本与章节小图、存版时序、同图合并、模型图标、访达图标、章节保护、改名、跨章引用、重排回滚、档案迁移、删除撤销冲突')

  }
  assert.ok(!(await fs.readdir(tmp)).includes('v2-called'))
  console.log('通过：批量校验、跨站拒绝、完成与取消、并发写入、删除与恢复、章节、缩略图、素材目录不变')
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) { child.kill(); await once(child,'exit') }
  await fs.rm(tmp,{recursive:true,force:true})
}
