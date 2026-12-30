// 「对话」的真窗口检查：口令注入、退出确认。会弹窗口，退出框要人来点，照终端里说的点。
// 先 ./cutable/build-app.sh，再 node cutable/tests/chat-window.mjs
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import {createServer} from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'

const reserve = async () => {const s=createServer().listen(0,'127.0.0.1'); await once(s,'listening'); return s}
const alive = pid => {try {process.kill(pid,0); return true} catch {return false}}
async function until(fn, label, ms=15000) {
  for (const end=Date.now()+ms; Date.now()<end; await sleep(80)) {const x=await fn(); if (x) return x}
  throw Error('等待超时 '+label)
}
async function open() {
  const [a,b] = [await reserve(),await reserve()], [port,guard] = [a.address().port,b.address().port]
  assert.ok(port>4500 && guard>4500); a.close(); b.close()
  const origin = 'http://127.0.0.1:'+port
  const proc = spawn('./demo.sh',['--chat','-AppleLanguages','(zh-Hans)'],{cwd:new URL('../',import.meta.url),env:{...process.env,DESK_CHAT_KEY:'',PORT:String(port),DESK_GUARD_PORT:String(guard)},stdio:['ignore','pipe','inherit']})
  let text = ''
  proc.stdout.on('data',d=>{text+=d})
  const api = async (path,data) => {
    const r = await fetch(origin+path,data ? {method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(data)} : {}), v = await r.json()
    assert.equal(r.status,200,path+' '+JSON.stringify(v)); return v
  }
  const js = async code => (await api('/api/app/test',{eval:code})).result
  await until(()=>js('location.protocol==="http:"&&document.readyState==="complete"').catch(()=>false),'窗口',30000)
  const home = text.match(/临时样例\s+(\S+)/)[1]
  const log = () => fs.existsSync(home+'/.fake-agents/log.jsonl') ? fs.readFileSync(home+'/.fake-agents/log.jsonl','utf8').trim().split('\n').map(l=>JSON.parse(l)) : []
  const chat = (path,data) => js(`fetch('/api/chat${path}',{method:${data ? "'POST'" : "'GET'"},headers:{'x-cutable-key':window.__cutableKey,'content-type':'application/json'}${data ? ',body:'+JSON.stringify(JSON.stringify(data)) : ''}}).then(r=>r.json())`)
  return {proc,origin,api,js,home,log,chat,quit:()=>api('/api/app/quit',{}).catch(()=>{})}
}

// 一、没有章节在剪：退出不问
let w = await open()
const key = await w.js('window.__cutableKey')
assert.match(key,/^[0-9a-f]{64}$/)
assert.ok(!(await (await fetch(w.origin+'/')).text()).includes(key),'口令写进了 HTML')
assert.equal((await fetch(w.origin+'/api/chat/link')).status,403)
await until(async()=>(await w.chat('/link')).state==='ready','Agent')
let gone = once(w.proc,'exit')
await w.quit()
await Promise.race([gone,sleep(6000,null,{ref:false}).then(()=>{throw Error('没有在剪，却没有马上退出')})])
console.log('好  口令；没在剪时直接退出')

// 二、正在剪：先「接着剪」，再「停下并退出」
w = await open()
try {
  assert.notEqual(await w.js('window.__cutableKey'),key,'两次启动口令一样')
  await until(async()=>(await w.chat('/link')).state==='ready','Agent')
  const at = {id:'chapters',unit:'1-开场'}, look = () => w.chat('?id=chapters&unit='+encodeURIComponent('1-开场'))
  await w.chat('/send',{...at,requestId:'w1',prompt:'演慢 演子进程',show:{text:'剪吧'},agent:'claude',model:'opus'})
  await until(async()=>(await look()).state==='running','开剪')
  const kids = await until(()=>{const k=w.log().filter(e=>e.kids).at(-1)?.kids; return k?.length===3 && k},'子进程')
  const pids = [w.log().find(e=>e.turn).pid,...kids]
  await sleep(1000)
  console.log('\n>> 窗口弹出「正在剪，退出会停下」。请点「接着剪」（蓝色那个，也是回车）')
  await w.quit()
  await sleep(800)
  await until(()=>w.js('1').catch(()=>0),'点「接着剪」',120000) // 框开着的时候窗口不回话
  await sleep(1000)
  assert.equal(w.proc.exitCode,null); assert.equal((await look()).state,'running')
  for (const p of pids) assert.ok(alive(p),'点了「接着剪」却停了 '+p)
  console.log('好  接着剪')
  console.log('\n>> 又弹出来了。这次请点「停下并退出」')
  gone = once(w.proc,'exit')
  await w.quit()
  await Promise.race([gone,sleep(120000,null,{ref:false}).then(()=>{throw Error('没有退出')})])
  for (const p of pids) assert.ok(!alive(p),'退出后还活着 '+p)
  const [room] = JSON.parse(fs.readFileSync(w.home+'/chats.json','utf8')).chats
  assert.equal(room.state,'stopped')
  console.log('好  停干净再退出')
} finally {if (w.proc.exitCode===null) w.proc.kill()}
