// 前台换页验收。用假工程；--browsers 另在本机 Chrome 和 Safari 各跑一遍。
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {spawn, execFileSync} from 'node:child_process'
import {setTimeout as sleep} from 'node:timers/promises'
import path from 'node:path'

const desk = path.resolve(import.meta.dirname, '../..')
const routes = ['lib','chapters','raw','cut']
const out = fs.mkdtempSync('/private/tmp/cutable-switch-')
console.log('结果目录',out)
async function free() {
  const s = createServer().listen(0,'127.0.0.1')
  await once(s,'listening')
  const port = s.address().port
  await new Promise(resolve => s.close(resolve))
  assert.ok(port > 4500)
  return String(port)
}
async function until(probe) {
  for (let n=0; n<180; n++) {
    if (await probe()) return
    await sleep(80)
  }
  throw Error('等待测试窗口超时')
}

// 这一段在页面内运行，换页期间不截屏、不轮询 DOM。浏览器使用 replace 以便结束时关掉临时标签页。
async function sequence(routes, replace) {
  const hops = [], origin = performance.timeOrigin
  for (const page of routes) {
    const hash = '#/'+page
    hops.push({hash, at:performance.now()})
    if (replace) location.replace(hash)
    else location.hash=hash
    await new Promise(resolve=>setTimeout(resolve,990))
  }
  return {hops, ua:navigator.userAgent, originAtStart:origin, end:performance.timeOrigin, size:[innerWidth,innerHeight]}
}

function report(name, data) {
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify(data))
  const {frames,animations,hops,timeOrigin,end,originAtStart,origin} = data
  assert.equal(timeOrigin,originAtStart)
  assert.equal(end,timeOrigin)
  assert.equal(hops.length,4)
  assert.ok(frames.length>0)
  assert.ok(!data.changes.some(c=>['pagehide','error','unhandledrejection'].includes(c.type)))
  const blank = frames.filter(f => !f.bar || !f.main || !f.content ||
    f.layers && (!f.layers.bar || !(f.layers.old || f.layers.next)))
  console.log(name,frames.length,'帧，',animations.length,'次动画事件，空白',blank.length)
  assert.deepEqual(blank.slice(0,1),[])
  assert.ok(frames.every(f=>f.visible==='visible' && f.focus),'录制中窗口失焦，请重跑')
  for (const [i,{hash,at}] of hops.entries()) {
    const slice = frames.filter(f=>f.ms>=at-origin && f.ms<(hops[i+1]?.at??Infinity)-origin)
    const fresh = slice.find(f=>f.hash===hash && '#/'+f.page===hash)
    assert.ok(fresh,'目标页未出现 '+hash)
    assert.ok(slice.filter(f=>f.ms>=fresh.ms).every(f=>f.page===fresh.page && f.hash===hash),'旧页回跳 '+hash)
    assert.equal(slice.at(-1).vt,false,'过渡未结束 '+hash)
    const gap = Math.max(...slice.slice(1).map((f,j)=>f.ms-slice[j].ms))
    console.log(hash,Math.round(fresh.ms+origin-at),'ms，帧间隔最大',gap,'ms，动画峰值',
      Math.max(...slice.map(f=>f.count)),'最长', Math.max(...slice.map(f=>f.duration)),'ms')
  }
}

// 只检查假工程的默认窗口。避开左上角的原生按钮，防止仅剩红绿灯的白图通过。
function checkShots() {
  for (const page of routes) for (let i=0;i<8;i++) {
    const file = path.join(out,page+'-'+i+'.png')
    // 1280×820 缩到四分之一。顶栏占前 11 行，避开最下面的分隔线和左侧红绿灯。
    const pixels = execFileSync('ffmpeg',['-v','error','-i',file,'-vf','scale=320:205',
      '-pix_fmt','gray','-f','rawvideo','-'])
    const top = pixels.subarray(320,320*10).filter((_,i)=>i%320>=20)
    const body = pixels.subarray(320*12)
    assert.ok(Math.max(...top)-Math.min(...top)>40,'顶栏缺失 '+file)
    assert.ok(Math.max(...body)-Math.min(...body)>40,'内容空白 '+file)
  }
  console.log('32 张快照均有顶栏和内容')
}

async function runApp() {
  const PORT = await free(), origin = 'http://127.0.0.1:'+PORT
  const proc = spawn('./cutable/demo.sh',[],{cwd:desk,env:{...process.env, PORT, DESK_GUARD_PORT:await free()}})
  const exited = once(proc,'exit')
  let logs = ''
  for (const s of [proc.stdout,proc.stderr]) s.on('data',buf => {logs+=buf})
  const call = async (b, name='test') => {
    const r=await fetch(origin+'/api/app/'+name,{method:'POST',headers:{origin,'content-type':'application/json'},
      body:JSON.stringify(b),signal:AbortSignal.timeout(22000)})
    const data=await r.json()
    if (!r.ok) throw Error(r.status+' '+data.error)
    return data
  }
  const js = async code => (await call({eval:code})).result
  try {
    await until(()=> {
      if (proc.exitCode!=null) throw Error(logs)
      return logs.includes('CuTable loaded') && logs.includes('CuTable '+origin+' ')
    })
    await until(()=>js('!!document.querySelector(".project[data-id=raw] .open") && !loading && !moving'))
    assert.deepEqual(await call({front:true}),{visibilityState:'visible',hasFocus:true})
    await assert.rejects(js('document.getAnimations()'), /400 .*trace/)
    // 视频库是首页。两轮都从单支原片开始，保留原来的四次换页。
    const rawReady = () => js('!!document.querySelector(".raw-player") && !loading && !moving')
    await js('document.querySelector(".project[data-id=raw] .open").click()')
    await until(()=>js('!!document.querySelector("a.unit-row[href*=raw]")'))
    await js('document.querySelector("a.unit-row[href*=raw]").click()')
    await until(rawReady)
    await sleep(300)
    await call({trace:'start'})
    await sleep(60)
    const info = await js('('+sequence+')('+JSON.stringify(routes)+', false)')
    const data = await call({trace:'stop'})
    report('cutable',{...data,...info})
    assert.equal(logs.split('CuTable loaded').length,2,'WebContent 意外重载')
    if (process.argv.includes('--shots')) {
      await js('location.hash="#/raw"')
      await until(rawReady)
      await call({shot:'起点'})
      await call({trace:'start'})
      const hops = []
      for(const page of routes) {
        const hash = '#/'+page
        hops.push({hash, at:await js('location.hash="'+hash+'"; return performance.now()')})
        for(let i=0;i<8;i++) {
          const snap = await call({shot:page+'-'+i})
          fs.copyFileSync(snap.path,path.join(out,page+'-'+i+'.png'))
        }
        const last=(await call({trace:'read'})).frames.at(-1)
        assert.equal(last.page,page)
        assert.equal(last.hash,hash)
      }
      const continuous=await call({trace:'stop'})
      report('shots',{...continuous,...info,hops,end:await js('performance.timeOrigin')})
    }
  } finally {
    if (logs.includes('CuTable '+origin+' ')) await call({},'quit').catch(()=>{})
    await Promise.race([exited,sleep(2000,undefined,{ref:false})])
    if(proc.exitCode==null) proc.kill()
  }
}

await runApp()
if (process.argv.includes('--shots')) checkShots()

// 浏览器没有驱动口。临时副本加载同一段采样代码，只向临时服务回传 JSON。
async function browsers() {
  const home = execFileSync(process.execPath,[path.join(import.meta.dirname,'fixture.mjs')],{encoding:'utf8'}).trim()
  assert.match(home,/^\/private\/tmp\/desk-demo-[a-zA-Z0-9]+$/)
  const web = path.join(home,'web')
  fs.mkdirSync(web)
  for (const file of ['icons.svg','player.js','raw.js','chat.js','words.js','en.json','logo/mark.png','cutable/history.mjs','cutable/upload-progress.mjs']) {
    fs.mkdirSync(path.dirname(path.join(web,file)),{recursive:true})
    fs.copyFileSync(path.join(desk,file),path.join(web,file))
  }
  const recorder = fs.readFileSync(path.join(import.meta.dirname,'trace.js'),'utf8')
  const page = fs.readFileSync(path.join(desk,'index.html'),'utf8')
  const sample = async (trace,run,routes) => {
    const delay = ms => new Promise(resolve=>setTimeout(resolve,ms))
    const name = new URL(location.href).searchParams.get('test')
    try {
      for(let i=0;i<100 && !(document.querySelector('.raw-player') && document.hasFocus() && !document.hidden);i++) await delay(50)
      await delay(300)
      trace('start')
      await delay(60)
      const info = await run(routes,true)
      await fetch('/api/'+name+'Result',{method:'POST',body:JSON.stringify({...trace('stop'),...info})})
    } finally {
      window.close()
    }
  }
  fs.writeFileSync(web+'/index.html',page+'\n<script>('+sample+')('+recorder+', '+sequence+', '+JSON.stringify(routes)+')</script>')
  const node = fs.readFileSync(path.join(desk,'server.mjs'),'utf8')
  const marker = "    const fn = api["
  assert.ok(node.includes(marker))
  fs.writeFileSync(web+'/server.mjs', node.replace(marker,`    if (req.method === 'POST') {
      if (!/^[/]api[/](chrome|safari)Result$/.test(url.pathname)) throw new Bad('测试只读',403)
      const file = path.join(HERE,url.pathname.slice(5))
      await fsp.writeFile(file+'.tmp',JSON.stringify(await body(req)))
      await fsp.rename(file+'.tmp',file)
      return json(200,{})
    }
` + marker))
  const PORT = await free()
  const proc = spawn(process.execPath,['server.mjs'],{cwd:web,env:{...process.env,
    PORT,HOME:home,TMPDIR:home,DESK_BIN:home,DESK_ROOT:home+'/root',DESK_DATA:home+'/videos.json'}})
  const exited = once(proc,'exit')
  try {
    await once(proc.stdout,'data',{signal:AbortSignal.timeout(5000)})
    for (const [app,tag] of [['Google Chrome','chrome'],['Safari','safari']]) {
      execFileSync('/usr/bin/open',['-a',app,'http://127.0.0.1:'+PORT+'/?test='+tag+'#/raw'])
      // pagehide 时的网络请求可能被浏览器丢弃，以完整收到轨迹为准。
      await until(()=>fs.existsSync(web+'/'+tag+'Result'))
      await sleep(300)
      report(tag,JSON.parse(fs.readFileSync(web+'/'+tag+'Result','utf8')))
    }
  } finally {
    proc.kill()
    await exited
  }
}
if (process.argv.includes('--browsers')) await browsers()
