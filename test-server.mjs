import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { once } from 'node:events'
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
  assert.match((await post('remove',['a','c'],400)).error,/本机.*不能删记录/)
  await post('remove',['12-02'],400)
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
  for (const p of ['/kit.js','/music.js','/outline.js','/icons.svg','/logo.png']) assert.equal((await fetch(base+p)).status,200)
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
  console.log('通过：大纲导入、选用、日期和文字归一、越界、软链接、冲突、逐字节、改标题、增删撤销、建章和补建')
  assert.ok(!(await fs.readdir(tmp)).includes('v2-called'))
  console.log('通过：批量校验、跨站拒绝、完成与取消、并发写入、删除与恢复、章节、缩略图、素材库、素材目录不变')
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) { child.kill(); await once(child,'exit') }
  await fs.rm(tmp,{recursive:true,force:true})
}
