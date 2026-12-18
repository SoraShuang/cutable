import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'desk-test-'))
const root = path.join(tmp, 'root'), data = path.join(tmp, 'videos.json'), trash = path.join(tmp, '已删除.json')
const read = async (file = data) => JSON.parse(await fs.readFile(file))
const file = name => path.join(root, name)
let child
try {
  for (const d of ['12-01/1-开头','12-01/完整版/.v2','12-01/完整版/out','12-02','.private','Graphics_library/js/graphics','Graphics_library/fonts','Graphics_library/dev','Music_rep/tracks','Music_rep/data/waves']) await fs.mkdir(file(d), {recursive:true})
  await fs.writeFile(path.join(tmp,'v2'), '#!/bin/sh\ntouch "$HOME/v2-called"\nexit 1\n', {mode:0o755})
  const rows = [{id:'a',note:'原样',finished:true,links:{x:'y'}},{id:'b',folder:'已搬走'},{id:'c',title:'本机',folder:'12-01'},{id:'d'}]
  await fs.writeFile(data, JSON.stringify(rows))
  for (const [name,size] of [['wide.mp4','320x180'],['tall.mp4','180x320'],['short.mp4','64x64'],['pic.png','80x60']])
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s='+size,'-frames:v',name.startsWith('short') || name.endsWith('png')?'1':'30',file(name)])
  await fs.copyFile(file('wide.mp4'), file('12-01/完整版/out/final.mp4'))
  await fs.copyFile(file('pic.png'), file('.private/pic.png'))
  await fs.writeFile(file('bad.mp4'),'bad')
  await fs.writeFile(file('12-01/完整版/.v2/commit.json'),JSON.stringify({version:'v2',message:'成片'}))
  for (const [name,text] of [['Graphics_library/js/library.js','export{}'],['Graphics_library/js/.secret.js','x'],['Graphics_library/render.html','<p>'],['Graphics_library/fonts/a.ttf','font'],['Graphics_library/fonts/a.txt','x'],['Graphics_library/dev/a.js','x'],
    ['Music_rep/library.json',JSON.stringify({tracks:[{id:'0001',title:'歌',file:'tracks/a.mp3',sha256:'s',original_path:'/x',audio:{duration:1}},{id:'0002',title:'丢了',file:'tracks/b.mp3'}]})],['Music_rep/data/waves/0001.json','{"db":[-1,-2]}'],['Music_rep/tracks/a.mp3','mp3']]) await fs.writeFile(file(name),text)
  await fs.symlink(path.join(tmp,'v2'),file('Graphics_library/js/out.js'))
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
  child = spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,stdio:['ignore','pipe','inherit'],env:{
    ...process.env,HOME:tmp,TMPDIR:tmp,DESK_ROOT:root,DESK_DATA:data,DESK_BIN:tmp,PORT:String(port)
  }})
  await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
  const post = async (name,ids,status=200,finished=true,origin=base) => {
    const r = await fetch(base+'/api/'+name,{method:'POST',headers:{origin},body:JSON.stringify({ids,finished})})
    const obj = await r.json()
    assert.equal(r.status,status,JSON.stringify(obj))
    return obj
  }
  const get = async name => (await fetch(base+'/api/'+name)).json()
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
  // 素材库：只放行图形库的代码、样式、字体，曲库只读
  const gl = async (p,status,headers) => { const r = await fetch(base+'/gl/'+p,{headers}); assert.equal(r.status,status,p); return r }
  const js = await gl('js/library.js',200)
  assert.match(js.headers.get('content-type'),/javascript/)
  await gl('js/library.js',304,{'if-none-match':js.headers.get('etag')})
  assert.equal((await gl('fonts/a.ttf',200)).headers.get('content-type'),'font/ttf')
  assert.match((await gl('render.html',200)).headers.get('content-security-policy'),/frame-ancestors 'none'/)
  for (const p of ['js/.secret.js','fonts/a.txt','dev/a.js','js/none.js','js','js/graphics','..%2fvideos.json','js/..%2f..%2fvideos.js','js/%00.js','']) await gl(p,404)
  await gl('js/out.js',403)
  const songs = await get('music')
  assert.deepEqual(songs.tracks.map(t=>[t.title,t.path,t.exists,t.wave]),[['歌','Music_rep/tracks/a.mp3',true,[-1,-2]],['丢了','Music_rep/tracks/b.mp3',false,[]]])
  assert.ok(!('sha256' in songs.tracks[0]) && !('original_path' in songs.tracks[0]))
  for (const p of ['/kit.js','/music.js','/markdown.js','/outline.js','/editor.js','/vendor/codemirror.js','/icons.svg','/logo.png']) assert.equal((await fetch(base+p)).status,200)
  const cache = await fs.readdir(path.join(tmp,'Library/Caches/视频工作台'))
  assert.equal(cache.length,4)
  assert.deepEqual(await snapshot(),before)
  const send = async (body, status=200, api='outline') => {
    const res = await fetch(base+'/api/'+api,{method:'POST',headers:{origin:base},body:JSON.stringify(body)})
    const obj = await res.json()
    assert.equal(res.status,status,JSON.stringify(obj))
    return obj
  }
  const id = '12-04', detail = () => get('video?id='+id)
  await send({folder:id},200,'new')
  await send({folder:id},400,'new')
  await send({folder:'12-04/../外面'},400,'new')
  const original = '\uFEFF---\r\ntitle: 大纲\r\n# 属性\r\n---\r\n# 测试\r\n\r\n## 一、开始\r\n正文\r\n\r\n---\r\n\r\n## 二、结尾\r\n```js\r\n# 假标题\r\n## 假标题\r\n```\r\n\r\n'
  const target = file(id+'/12-4.md')
  await fs.writeFile(file(id+'/其他.md'),'备注')
  assert.deepEqual((await detail()).candidates,['其他.md'])
  for (const name of ['../其他.md','子目录/其他.md','/tmp/其他.md','其他.txt']) await send({id,action:'choose',file:name},400)
  await fs.symlink(file(id+'/其他.md'),file(id+'/12-04.md'))
  await send({id,action:'choose',file:'12-04.md'},400)
  await send({id,action:'create',text:'不能覆盖'},409)
  await fs.unlink(file(id+'/12-04.md'))
  await fs.writeFile(target,original)
  await send({id,action:'create',text:'不能覆盖'},409)
  const {outline:o,title} = await detail()
  assert.equal(title,'测试')
  assert.equal(o.parts.length,3)
  assert.equal(o.parts[1].raw,'## 一、开始\r\n正文')
  const build = (doc,parts) => ({id,action:'build',file:doc.file,version:doc.version,rows:parts.map(p=>({at:p.at,name:p.name}))})
  await send(build(o,[{...o.parts[0],name:'../越界'}]),400)
  await send(build(o,[o.parts[0],{...o.parts[1],name:'自定义'}]))
  await send(build(o,[o.parts[0]]),409)
  await fs.mkdir(file(id+'/7-别的'))
  await send(build(o,[o.parts[2]]))
  assert.deepEqual((await detail()).chapters.map(c=>c.name),['0-开场','1-自定义','7-别的','8-结尾'])
  const edit = {id,action:'edit',version:o.version,file:o.file,at:o.parts[1].at,before:o.parts[1].raw,text:'## 新标题\r\n新正文'}
  await send({...edit,file:'../其他.md'},409)
  await send({...edit,before:'不同'},409)
  await send(edit)
  assert.equal((await detail()).chapters[1].outline.heading,'新标题')
  assert.deepEqual(await fs.readFile(target),Buffer.from(original.replace(edit.before,edit.text)))
  await send(edit,409)
  const cut = await send({...edit,before:edit.text,text:''})
  await send({id,action:'undo',at:cut.at,raw:cut.raw,file:o.file,version:cut.version})
  assert.equal(await fs.readFile(target,'utf8'),original.replace(edit.before,edit.text))
  await send({id,action:'add',file:o.file})
  assert.equal((await detail()).outline.parts.at(-1).heading,'新一节')
  await fs.writeFile(target,(await fs.readFile(target,'utf8')).replace('## 新标题','## 在别处改的标题')) // 标题在别处改了，自己接上
  const {outline:far,chapters:lone} = await detail(), part = far.parts[1], link = {id,action:'link',file:far.file,version:far.version,at:part.at,chapter:'1-自定义'}
  assert.deepEqual([part.chapter,lone[1].outline],[undefined,undefined])
  await send({...link,chapter:'0-开场'},409)
  await send({...link,chapter:'没有'},409)
  await send({...link,at:1},409)
  await send(link)
  assert.equal((await detail()).chapters[1].outline.heading,'在别处改的标题')
  await send(link,409)
  await send({id:'12-02',action:'create',filename:'脚本.md',text:'# 主题'})
  assert.equal((await get('video?id=12-02')).title,'脚本')
  // 改标题：去掉多余空白，留空回到默认，起过名的不被导入的文件名盖掉
  const retitle = (id,title,status) => send({id,title},status,'title')
  for (const t of [null,1,'字'.repeat(101)]) await retitle('b',t,400)
  await retitle('missing','x',404)
  await retitle(' ','x',400)
  assert.deepEqual(await retitle(id,' 我起的\n 名字 '),{title:'我起的 名字',was:id})
  assert.equal((await detail()).title,'我起的 名字')
  assert.deepEqual(await retitle(id,id),{title:'测试',was:'我起的 名字'})
  assert.deepEqual(await retitle('b','有名'),{title:'有名',was:''})
  assert.deepEqual(await retitle('b',''),{title:'已搬走',was:'有名'})
  assert.deepEqual((await read()).find(v=>v.id==='b'),rows[1])
  await fs.mkdir(file('12-05'))
  await retitle('12-05','先起名')
  await send({id:'12-05',action:'create',filename:'脚本.md',text:'# 主题'})
  assert.equal((await get('video?id=12-05')).title,'先起名')
  // 从视频库拿掉卡片：文件夹还在也能删，文件不动，重新扫描和重启都不再出现
  const start = async () => {
    child = spawn(process.execPath,['server.mjs'],{cwd:import.meta.dirname,stdio:['ignore','pipe','inherit'],env:{...process.env,HOME:tmp,TMPDIR:tmp,DESK_ROOT:root,DESK_DATA:data,DESK_BIN:tmp,PORT:String(port)}})
    await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
  }
  const restart = async () => { child.kill(); await once(child,'exit'); await start() }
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
  // 新建撞上删过的：放回原来的卡片，已有的大纲不盖
  await send({folder:'12-01'},400,'new')
  assert.deepEqual(await send({folder:'12-07',text:'# 别的',filename:'别的.md'},200,'new'),{id:'12-07',back:true,kept:true})
  assert.deepEqual((await read()).find(v=>v.id==='12-07'),records.find(v=>v.id==='12-07'))
  assert.equal(await fs.readFile(file('12-07/12-07.md'),'utf8'),'# 主题\n\n## 一、甲')
  assert.deepEqual(await send({folder:'12-08',text:'# 新的'},200,'new'),{id:'12-08',back:true,kept:false})
  assert.equal(await fs.readFile(file('12-08/12-08.md'),'utf8'),'# 新的')
  assert.ok((await ids()).includes('12-08'))
  // 删素材：只认列出来的单个文件，移到（假的）废纸篓
  await fs.mkdir(path.join(tmp,'bin-out'))
  await fs.writeFile(path.join(tmp,'trash'),'#!/bin/sh\n[ "$1" = -s ] && mv "$2" "$HOME/bin-out/"\n',{mode:0o755})
  for (const d of ['12-06/1-章/原片/子','12-06/1-章/素材','12-06/1-章/工程/.v2','12-06/1-章/工程/out','12-06/1-章/散的']) await fs.mkdir(file(d),{recursive:true})
  for (const n of ['原片/a.mp4','原片/子/b.mp4','素材/c.png','工程/out/final.mp4','d.mp4']) await fs.writeFile(file('12-06/1-章/'+n),'x')
  await fs.writeFile(file('12-06/12-06.md'),'# 主题'); await fs.writeFile(file('12-06/e.mp4'),'x')
  const bin = async (p,status=200,more) => { const s = await fs.stat(file(p)).catch(()=>({size:1,mtimeMs:1})); return send({id:'12-06',path:p,size:s.size,mtime:s.mtimeMs,...more},status,'trash') }
  for (const p of ['12-06/1-章/工程','12-06/1-章/工程/out/final.mp4','12-06/12-06.md','12-06/1-章','12-06','12-06/1-章/原片/../原片/a.mp4','12-06/1-章/原片/子','12-01/完整版/out/final.mp4','../videos.json','',null]) await bin(p ?? '',404)
  await bin('12-06/1-章/散的',400)
  await bin('12-06/1-章/原片/a.mp4',409,{size:9})
  await bin('12-06/1-章/原片/a.mp4',404,{id:'c'})
  await fs.mkdir(file('12-06/2-章')); await fs.mkdir(path.join(tmp,'外面')); await fs.writeFile(path.join(tmp,'外面/f.mp4'),'x')
  await fs.symlink(path.join(tmp,'外面'),file('12-06/2-章/原片'))
  await bin('12-06/2-章/原片/f.mp4',403)
  for (const p of ['1-章/原片/a.mp4','1-章/原片/子/b.mp4','1-章/素材/c.png','1-章/d.mp4','e.mp4']) await bin('12-06/'+p)
  assert.deepEqual((await fs.readdir(path.join(tmp,'bin-out'))).sort(),['a.mp4','b.mp4','c.png','d.mp4','e.mp4'])
  assert.ok((await fs.stat(file('12-06/1-章/工程/out/final.mp4'))).isFile())
  await fs.writeFile(path.join(tmp,'trash'),'#!/bin/sh\nexit 1\n'); await fs.writeFile(file('12-06/e.mp4'),'x')
  await bin('12-06/e.mp4',500)
  await fs.writeFile(file('12-01/选中é.md'),'# 你好')
  await send({id:'c',action:'choose',file:'选中é.md'})
  assert.equal((await read()).find(v=>v.id==='c').outlineFile.normalize(),'选中é.md')
  await fs.writeFile(file('12-02/12-02.md'),'# Intro\n\n你好\n\n## 一、甲\n\n## 二、乙') // 文件夹叫 Intro 还是开场都认得
  await fs.mkdir(file('12-02/0-Intro'))
  assert.equal((await get('video?id=12-02')).chapters[0].outline.name,'开场')
  await fs.writeFile(file('12-02/12-02.md'),'# 主题')
  await fs.rename(file('12-02'),file('旧目录'))
  await fs.symlink(file('旧目录'),file('12-02'))
  await send({id:'12-02',action:'create',text:'坏'},403)
  assert.equal(await fs.readFile(file('旧目录/12-02.md'),'utf8'),'# 主题')
  console.log('通过：大纲导入、选用、日期和文字归一、越界、软链接、冲突、逐字节、改标题、增删撤销、建章和补建、改视频标题、删素材、从视频库拿掉卡片')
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
  for (const bad of ['[{"id":','{}','[1]']) {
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
    const make = async (v, name, hash) => {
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
      git('tag',v)
      return {obj, oid:git('rev-parse','HEAD')}
    }
    const a = await make('v1','wide.mp4'), b = await make('v2','tall.mp4')
    await make('v3','tall.mp4')
    await make('v10','wide.mp4','a'.repeat(64))
    await make('v11','wide.mp4','../../bad')
    const q = new URLSearchParams({project, branch:'main'}), qs = (v,oid) => q+'&v='+v+(oid?'&oid='+oid:'')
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
    git('update-ref','refs/v2/branch/demo/v1',b.oid)
    git('switch','-qc','demo')
    assert.deepEqual((await versions()).map(x=>[x.v,x.oid]),[['v1',b.oid]])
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
    await make('v12','tall.mp4')
    await make('v13','tall.mp4')
    assert.equal((await notes()).find(n=>n.id===id).version,'v12')
    assert.equal((await versions()).find(x=>x.v==='v12').notes,1)
    assert.equal((await versions()).find(x=>x.v==='v13').notes,0)
    assert.equal((await read(commentFile)).find(n=>n.id===id).version,'unsaved') // 读评论不回写
    console.log('通过：版本排序、独立分支、旧版评论、空表、改动与切口、历史媒体 Range、帧表、同成片跨版本和跨工程、未存后连存两版、软链接和缺片')
  }
  assert.ok(!(await fs.readdir(tmp)).includes('v2-called'))
  console.log('通过：批量校验、跨站拒绝、完成与取消、并发写入、删除与恢复、章节、缩略图、素材库、素材目录不变')
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) { child.kill(); await once(child,'exit') }
  await fs.rm(tmp,{recursive:true,force:true})
}
