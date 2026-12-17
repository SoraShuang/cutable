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
  await fs.mkdir(path.join(tmp,'outlines'))
  await fs.writeFile(path.join(tmp,'v2'), '#!/bin/sh\ntouch "$HOME/v2-called"\nexit 1\n', {mode:0o755})
  const rows = [{id:'a',note:'原样',hidden:true,links:{x:'y'}},{id:'b',folder:'已搬走'},{id:'c',title:'本机',folder:'12-01'},{id:'d'}]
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
    ...process.env,HOME:tmp,TMPDIR:tmp,DESK_ROOT:root,DESK_DATA:data,DESK_OUTLINES:path.join(tmp,'outlines'),DESK_BIN:tmp,PORT:String(port)
  }})
  await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
  const post = async (name,ids,status=200,hidden=true,origin=base) => {
    const r = await fetch(base+'/api/'+name,{method:'POST',headers:{origin},body:JSON.stringify({ids,hidden})})
    const obj = await r.json()
    assert.equal(r.status,status,JSON.stringify(obj))
    return obj
  }
  const get = async name => (await fetch(base+'/api/'+name)).json()
  for (const name of ['hide','remove','restore']) {
    for (const ids of [[],['a','a'],[' '],[1],null,Array.from({length:201},(_,i)=>String(i))]) await post(name,ids,400)
    await post(name,['a'],403,true,'https://example.org')
  }
  await post('hide',['a'],400,'false')
  await post('hide',['c','missing'],404)
  await post('remove',['a','missing'],404)
  assert.match((await post('remove',['a','c'],400)).error,/本机.*只能隐藏/)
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
  await Promise.all(['b','c','d','12-02'].map(id=>post('hide',[id])))
  assert.equal((await read()).filter(v=>v.hidden).length,5)
  assert.equal((await get('video?id=12-02')).hidden,true)
  const c = (await get('videos')).videos.find(v=>v.id==='c')
  assert.equal(c.hidden,true)
  assert.equal(c.chapters.find(x=>x.name==='1-开头').project,null)
  const full = c.chapters.find(x=>x.name==='完整版')
  assert.equal(full.project,'12-01/完整版')
  assert.equal(full.version,'v2')
  assert.equal(full.final.path,'12-01/完整版/out/final.mp4')
  await post('hide',['b','c','d','12-02'],200,false)
  assert.deepEqual((await read()).slice(0,4),rows)
  assert.equal((await get('video?id=c')).hidden,false)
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
  for (const p of ['/kit.js','/music.js']) assert.equal((await fetch(base+p)).status,200)
  const cache = await fs.readdir(path.join(tmp,'Library/Caches/视频工作台'))
  assert.equal(cache.length,4)
  assert.deepEqual(await snapshot(),before)
  assert.ok(!(await fs.readdir(tmp)).includes('v2-called'))
  console.log('通过：批量校验、跨站拒绝、隐藏与取消、并发写入、删除与恢复、章节、缩略图、素材库、素材目录不变')
} finally {
  if (child?.pid && child.exitCode === null && !child.signalCode) { child.kill(); await once(child,'exit') }
  await fs.rm(tmp,{recursive:true,force:true})
}
