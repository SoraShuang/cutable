import {spawn,execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs/promises'
import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
const dir=await fs.mkdtemp('/private/tmp/cutable-compare-'),root=dir+'/root',data=dir+'/videos.json',trash=dir+'/已删除.json',rdir=root+'/样例/原片',raw=rdir+'/a.mp4',book=root+'/样例/.raw-comments.json'
const addr=net.createServer().listen(0,'127.0.0.1')
await once(addr,'listening');const port=addr.address().port;assert.ok(port>4500);await new Promise(r=>addr.close(r))
const base='http://127.0.0.1:'+port
await fs.mkdir(rdir,{recursive:true});await fs.writeFile(raw,'fake');await fs.writeFile(dir+'/v2','#!/bin/sh\nexit 1\n',{mode:0o755})
// 两次运行沿用同一批目录，连目录身份和 chapterRev 也应相同。
for(const name of ['1-Intro','3-中段','4-完整版'])await fs.mkdir(root+'/样例/'+name+'/原片',{recursive:true})
const env={...process.env,DESK_ROOT:root,DESK_DATA:data,HOME:dir,TMPDIR:dir,PORT:String(port),DESK_BIN:dir}
// 仅保留历史对象，不留工作成片。改名、重排前后两端都应返回同一张图。
const project=root+'/样例/1-Intro/工程',render='out/final.mp4'
await fs.mkdir(project+'/.v2',{recursive:true})
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=320x180','-frames:v','5',dir+'/test.mp4'],{env})
const clip=await fs.readFile(dir+'/test.mp4'),sha256=createHash('sha256').update(clip).digest('hex')
const objects=project+'/.v2/objects/'+sha256.slice(0,2)
await fs.mkdir(objects,{recursive:true});await fs.writeFile(objects+'/'+sha256.slice(2),clip)
await fs.writeFile(project+'/.v2/commit.json',JSON.stringify({version:'v1',render,saved_at:'2026-01-01T00:00:00Z'}))
await fs.writeFile(project+'/.v2/assets.json',JSON.stringify({[render]:{sha256,size:clip.length}}))
const git=(...args)=>execFileSync('git',args,{cwd:project,env,encoding:'utf8'}).trim()
git('init','-q','-b','main');git('add','.v2/commit.json','.v2/assets.json')
git('update-ref','refs/tags/v1',git('write-tree'))
const old=[{id:'a',folder:'样例',title:'L',outline:'留着',future:{x:2}}]
const snapshot=async file=>{try{return JSON.parse(await fs.readFile(file))}catch(e){if(e.code==='ENOENT')return 'ABSENT';throw e}}
async function run(cmd){
 await fs.writeFile(data,JSON.stringify(old))
 for(const f of [trash,book])await fs.rm(f,{force:true})
 const child=spawn(cmd[0],cmd.slice(1),{env,stdio:['ignore','pipe','inherit']})
 const results=[],dyn=new Map()
 function stable(v){if(Array.isArray(v))return v.map(stable);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,k==='free'?(assert.equal(typeof x,'number'),'space'):k==='deletedAt'?'timestamp':stable(x)]));return dyn.get(v)??v}
 try{
 await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
 const call=async (p,obj)=>{
  let r=await fetch(base+'/api/'+p,obj?{method:'POST',headers:{origin:base},body:JSON.stringify(obj)}:{})
  let x=await r.json()
  if(p==='raw'&&obj?.action==='add'&&x.id)dyn.set(x.id,'r-first')
  if(x.token)dyn.set(x.token,'token')
  results.push(stable([p,r.status,x,await snapshot(data),await snapshot(trash),await snapshot(book)]))
  return x
 }
 await call('videos');await call('folder?name=样例')
 assert.deepEqual((await call('video?id=a')).jobs,{})
 assert.equal((await call('push',{project:path.relative(root,project)})).error,'测试模式下不能上传')
 assert.deepEqual((await call('video?id=a')).jobs,{})
 await call('title',{id:'a',title:'    测试  中文  '});await call('finish',{ids:['a'],finished:true})
 const u={id:'a',unit:'.'},notes=(action,p)=>call('raw',{...u,action,...p})
 const [f]=(await call('raw?id=a&unit=.')).files
 const {id}=await notes('add',{file:f.name,fileId:f.fileId,size:f.size,mtimeMs:f.mtimeMs,at:13,text:'原文'});assert.ok(id)
 await notes('edit',{note:id,before:'过期',text:'拒绝'})
 await notes('edit',{note:id,before:'原文',text:'改了'})
 const {token}=await notes('delete',{note:id,before:'改了'});assert.ok(token)
 await notes('undo',{token});await notes('brief',{before:'',brief:'要点'})
 await call('raw?id=a&unit=.');await call('remove',{ids:['a']});await call('restore',{ids:['a']});await call('video?id=a')
 let firstImage
 const edit=async payload=>{
   const {chapterRev:rev,chapters,canThumb}=await call('video?id=a')
   assert.equal(canThumb,true)
   const c=chapters.find(c=>c.projects.length),p=c.projects.find(p=>p.path===c.use)
   assert.ok(p.thumbRev[0])
   const query=new URLSearchParams({project:p.path,branch:p.branch,v:'latest',rev:JSON.stringify([p.version,p.savedAt,p.thumbRev,p.final?.path,p.final?.size,p.final?.mtime])})
   const r=await fetch(base+'/version/thumb?'+query)
   assert.equal(r.status,200)
   const hash=createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex')
   firstImage??=hash;assert.equal(hash,firstImage)
   results.push(['/version/thumb',r.status,p.path,hash])
   const x=await call('chapter/edit',{id:'a',rev,...payload})
   assert.equal(x.ok,true,JSON.stringify(x))
 }
 const rename={action:'rename',unit:'1-Intro',newName:'开头'}
 await edit({...rename,preview:true})
 await edit(rename)
 await edit({action:'reorder',order:['3-中段','1-开头']})
 await edit({action:'reorder',order:['3-开头','1-中段']})
 await edit({action:'rename',unit:'1-开头',newName:'Intro'})
 // 历史键、分支、毫秒、原版 OID 与落盘 JSON 必须互通。
 const folder=project+'/.v2/comments', rel=path.relative(root,project)
 await fs.mkdir(folder)
 try {
   const file=folder+'/comments.json', q='comments?project='+encodeURIComponent(rel)
   const row={id:'c6',version:'v1',at:0.127,text:'第一行\n第二行',created_at:'2026-01-01T00:00:00Z'}
   await fs.writeFile(file,JSON.stringify([row]))
   assert.equal((await call(q)).historyPending,true)
   const sync=()=>call('comments',{project:rel,branch:'main',action:'sync'})
   await sync()
   assert.deepEqual((await call(q)).history,[])
   await fs.writeFile(file,JSON.stringify([{...row,done_in:'v1'}]))
   const seen=await call(q)
   assert.equal(seen.history[0].state,'resolved')
   await sync()
   await fs.writeFile(file,'null\n')
   assert.deepEqual((await call(q)).history,seen.history)
   results.push(['history/index.json',200,await snapshot(folder+'/cutable-history/index.json')])
 } finally { await fs.rm(folder,{recursive:true}) }
 return results
 } finally{if(child.exitCode==null){child.kill();await once(child,'exit')}}
}
const a=await run([process.execPath,path.resolve(import.meta.dirname,'../../server.mjs')])
const b=await run(process.argv.length>2?process.argv.slice(2):[path.resolve(import.meta.dirname,'../target/release/cutable'),'--headless'])
for (let i=0;i<a.length;i++) {assert.deepEqual(b[i],a[i],a[i][0]);console.log('PASS',...a[i].slice(0,2))}
console.log('matched',a.length,'responses including chapter images, plus three disk snapshots per API call')
await fs.rm(dir,{recursive:true,force:true})
