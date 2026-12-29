// 两端只读同一份合成媒体，额外校验 Node 测试中没有的端口和文件边界。
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import net from 'node:net'
import path from 'node:path'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
const tmp=execFileSync(process.execPath,[path.join(import.meta.dirname,'fixture.mjs')],{encoding:'utf8'}).trim()
assert.match(tmp,/^\/private\/tmp\/desk-demo-[a-zA-Z0-9]+$/)
const root=tmp+'/root', children=[]
const bin=process.env.CUTABLE_EXE||path.resolve(import.meta.dirname,'../target/release/cutable')
const free=async()=>{
 const sock=net.createServer().listen(0,'127.0.0.1')
 await once(sock,'listening')
 const port=sock.address().port
 await new Promise(r=>sock.close(r))
 assert.ok(port>4500)
 return port
}
async function start(cmd,port,guard){
 const env={...process.env,PORT:String(port),HOME:tmp,TMPDIR:tmp,DESK_DATA:tmp+'/videos.json',DESK_ROOT:root,DESK_BIN:tmp}
 if(guard)env.DESK_GUARD_PORT=String(guard)
 const child=spawn(cmd[0],cmd.slice(1),{env,stdio:['ignore','pipe','inherit']})
 children.push(child)
 await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
 return 'http://127.0.0.1:'+port
}
try{
const guard=await free()
let a=await start([process.execPath,path.resolve(import.meta.dirname,'../../server.mjs')],guard)
const b=await start([bin,'--headless'],await free(),guard)
const app=async()=> (await (await fetch(b+'/api/app')).json()).state
assert.equal(await app(),'web')
assert.equal((await fetch(b+'/api/videos')).status,503)
assert.equal((await fetch(b+'/')).status,200)
// 界面语言不用等素材库，网页版正开着也能记。
const speak=async(lang,status=200,origin=b)=>assert.equal((await fetch(b+'/api/app/lang',{method:'POST',headers:{origin},body:JSON.stringify({lang})})).status,status)
const spoken=async()=>JSON.parse(await fs.readFile(tmp+'/Library/Application Support/cutable/lang.json','utf8')).lang
await speak('en'); assert.equal(await spoken(),'en')
await speak('fr',400); await speak('zh',403,'http://example.com'); assert.equal(await spoken(),'en')
await speak('zh'); assert.equal(await spoken(),'zh')
console.log('PASS language')
const enc=encodeURIComponent
const setup=root+'/分章/2-展示/原片/'
for(const name of ['样片2','样片10','中','爱','测试','测量','café'])await fs.writeFile(setup+name+'.mp4','x')
const vfr=root+'/vfr.mp4'
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=3','-vf','select=if(lt(n\\,30)\\,1\\,not(mod(n\\,3)))','-fps_mode','vfr','-c:v','libx264','-bf','0',vfr])
const file=root+'/big.mp4', size5=5*2**30
const f=await fs.open(file,'wx');await f.write(Buffer.from('tail'),0,4,size5-4);await f.close()
await fs.symlink(tmp+'/videos.json',root+'/outside.mp4')
await fs.mkdir(root+'/.secret')
await fs.writeFile(root+'/.secret/test.mp4','x')
await fs.mkdir(root+'/folder.mp4')
const nodeFetch=globalThis.fetch
// 先做一轮互斥演练，再用另一组端口对照两端的只读响应。
children[0].kill();await once(children[0],'exit')
assert.equal(await app(),'ready')
assert.equal((await nodeFetch(a+'/api/videos')).status,503)
const node=await start([process.execPath,path.resolve(import.meta.dirname,'../../server.mjs')],await free())
console.log('PASS guard web → ready, old tab 503')
a=node
const project=enc('单支有版本/剪辑工程'), mp='单支原片/原片/A001_开箱口播.mp4'
const urls=['videos',...['raw','cut','chapters','mixed','empty','missing'].map(n=>'video?id='+n),'raw?id=raw&unit=.','raw?id=chapters&unit=1-开场','folder','folder?name=单支原片','folder?name=音乐库','folder?name=../','folder?name=工作台','folder?name=café','versions?project='+project,'version?project='+project+'&v=v1','comments?project='+project,'imported?project='+project,'frames?path='+enc('单支有版本/剪辑工程/out/final.mp4')]
urls.push('raw?id=chapters&unit=2-展示','folder?name=cafe\u0301','frames?path=vfr.mp4')
const read=async(base,p)=>{let r=await fetch(base+'/api/'+p);const json=await r.json();if('free' in json){assert.equal(typeof json.free,'number');json.free=0}return [r.status,json]}
for(const p of urls){const n=await read(a,p),r=await read(b,p);assert.deepEqual(n,r,p);console.log('json',p.split('?')[0],n[0])}
const paths=['/','/player.js','/raw.js','/chat.js','/words.js','/en.json','/icons.svg']
for (const p of paths){
 const get=async base=>{let r=await fetch(base+p);return [r.status,r.headers.get('content-type'),r.headers.get('content-security-policy'),Buffer.from(await r.arrayBuffer())]}
 assert.deepEqual(await get(a),await get(b));console.log('static',p)
}
const logo=await fetch(b+'/logo.png')
assert.equal(logo.headers.get('content-type'),'image/png')
assert.deepEqual(Buffer.from(await logo.arrayBuffer()),await fs.readFile(path.resolve(import.meta.dirname,'../../logo/cutable-icon/mark.png')))
const src='/media?path='+enc(mp)
const size=(await fs.stat(root+'/'+mp)).size
const bytes=async(base,p,method,range)=>{let r=await fetch(base+p,{method,headers:range?{range}:{}});return [r.status,...['content-type','content-range','content-length','accept-ranges','cache-control','x-content-type-options'].map(h=>r.headers.get(h)),Buffer.from(await r.arrayBuffer())]}
for(const [method,range] of [['HEAD',''],['HEAD','bytes=0-1'],['GET','bytes=0-1'],['GET','bytes=1024-1123'],['GET','bytes=-88'],['GET','bytes='+(size-9)+'-'],['GET','bytes='+(size-9)+'-'+(size+1)],['GET','bytes='+size+'-'],['GET','bytes=20-3'],['GET','bytes=-0'],['HEAD','bytes=2-8,10-20'],['HEAD','bytes=oops']]){
 let n=await bytes(a,src,method,range),r=await bytes(b,src,method,range)
 if(n[0]===416){assert.equal(r[0],416);assert.equal(n[2],r[2]);assert.equal(r.at(-1).length,0)}else assert.deepEqual(r,n,method+' '+range)
 console.log('media',method,range,n[0],n[2],n.at(-1).length)
}
for(const site of ['same-site','cross-site']){let r=await fetch(b+src,{headers:{'sec-fetch-site':site,range:'bytes=1-5'}});assert.equal(r.status,403)}
const fake='单支原片/原片/音频.aifc'
const rec=tmp+'/sample.wav'
execFileSync('ffmpeg',['-y','-loglevel','error','-i',rec,'-c:a','pcm_s16le','-f','aiff',root+'/'+fake])
const p='/media?path='+enc(fake)
const audio=await Promise.all(Array.from({length:4},()=>bytes(b,p,'GET','bytes=0-31')))
assert.equal(audio[0][0],206);assert.equal(audio[0][1],'audio/mp4')
for(const r of audio)assert.deepEqual(r,audio[0])
assert.deepEqual(await bytes(a,p,'GET','bytes=0-31'),audio[0]);console.log('aifc 4 concurrent ranges',audio[0][2])
const thumb='/thumb?big=1&path='+enc(mp)
const t=await bytes(b,thumb,'GET');assert.equal(t[0],200);assert.equal(t[1],'image/jpeg');assert.deepEqual(t,await bytes(a,thumb,'GET'));console.log('thumb',t.at(-1).length)
console.log('PASS',urls.length,'json',paths.length,'static, 12 media, 2 site, aifc, thumb')
const timing=(await read(b,'frames?path=vfr.mp4'))[1]
assert.ok(Object.values(timing).some(x=>Array.isArray(x)&&x.length>1))
for (const url of [a,b]){
 const big=await bytes(url,'/media?path=big.mp4','GET','bytes='+(size5-4)+'-')
 assert.equal(big[0],206);assert.equal(big[2],'bytes '+(size5-4)+'-'+(size5-1)+'/'+size5)
 assert.equal(big.at(-1).toString(),'tail')
 for(const p of ['.secret/test.mp4','outside.mp4'])assert.ok((await fetch(url+'/media?path='+enc(p))).status>=400,p)
}
assert.equal((await fetch(b+'/media?path=folder.mp4')).status,400)
const post=async(p,body)=>fetch(b+'/api/'+p,{method:'POST',headers:{origin:b},body:JSON.stringify(body)})
assert.equal((await fetch(b+'/api/app/tools',{method:'POST',headers:{origin:'https://outside.invalid'}})).status,403)
for(const [tool,script] of Object.entries({
 open:'printf "%s" "$1" > "$HOME/open-called"',
 trash:'test "$1" = -s && test "$2" = "$HOME/root/单支原片/原片/B001_补录.wav" && mv "$2" "$HOME/trashed.wav"',
 v2:'case "$1" in people) echo https://v2.video/test/demo ;; sync) test "$PWD" != "$HOME/root/单支有版本/剪辑工程" && echo "already up to date: v3 is the newest version on v2.video" ;; *) exit 1 ;; esac'
}))await fs.writeFile(tmp+'/'+tool,'#!/bin/sh\n'+script+'\n',{mode:0o755})
assert.equal((await (await post('app/tools',{})).json()).trash,true)
assert.equal((await post('reveal',{id:'raw',unit:'.'})).status,200)
assert.equal(await fs.readFile(tmp+'/open-called','utf8'),root+'/单支原片/原片')
const rawInfo=(await read(b,'video?id=raw'))[1].chapters[0]
const sample=rawInfo.raws.find(f=>f.name==='B001_补录.wav')
assert.equal((await post('trash',{...sample,id:'raw',size:-1})).status,409)
assert.equal((await post('trash',{...sample,id:'raw'})).status,200)
assert.equal((await fs.stat(tmp+'/trashed.wav')).size,sample.size)
const proj=root+'/单支有版本/剪辑工程'
await fs.appendFile(proj+'/.git/config','\n[v2]\n\tvideo = fixture\n')
assert.deepEqual(await read(b,'review?project='+project),[200,{link:'https://v2.video/test/demo'}])
const fileData=async()=>JSON.parse(await fs.readFile(tmp+'/videos.json','utf8')).find(v=>v.id==='cut')
assert.equal((await fileData()).links['单支有版本/剪辑工程'],'https://v2.video/test/demo')
await read(b,'video?id=cut')
for(let i=0;i<100&&!(await fileData()).pushed;i++)await new Promise(r=>setTimeout(r,40))
assert.equal((await fileData()).pushed['单支有版本/剪辑工程'],'v3')
console.log('PASS stubbed open, trash, v2 people, disposable sync clone, tools and Origin')
const command={project:'单支有版本/剪辑工程',action:'delete',id:'c1'}
const {token}=await (await post('comments',command)).json()
assert.ok(token)
const undo=()=>post('comments',{...command,action:'undo',token}).then(r=>r.status)
assert.deepEqual((await Promise.all([undo(),undo()])).sort(),[200,404])
assert.equal((await read(b,'comments?project='+project))[1].notes.length,1)
console.log('PASS concurrent comment undo')
const data=tmp+'/videos.json'
await fs.writeFile(data,'[{"broken":')
for (const url of [a,b]){
 const r=await fetch(url+'/api/title',{method:'POST',headers:{origin:url},body:JSON.stringify({id:'cut',title:'不能写'})})
 assert.equal(r.status,500);assert.equal(await fs.readFile(data,'utf8'),'[{"broken":')
}
console.log('PASS VFR, Chinese, NFC/NFD, >4 GiB Range, media guards, bad archive')
}finally{
 for(const child of children)if(child.exitCode==null&&!child.signalCode){child.kill();await once(child,'exit')}
 await fs.rm(tmp,{recursive:true,force:true})
}
