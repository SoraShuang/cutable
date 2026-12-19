// 新用户引导验收。仅 --live 下载固定清单中的真实文件，也只装进临时 HOME。
// node cutable/tests/setup.mjs [--demo missing|v2|git|ready|old | --live]
import assert from 'node:assert/strict'
import {spawn, execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import {createServer, request} from 'node:http'
import {createServer as httpsServer} from 'node:https'
import {homedir} from 'node:os'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../',import.meta.url))
const [mode, scenario] = process.argv.slice(2)
const demo = mode === '--demo', live = mode === '--live'
assert.ok(!mode || live || (demo && ['missing','git','v2','ready','old'].includes(scenario)))
const base = fs.mkdtempSync('/private/tmp/cutable-setup-')
console.log('验收目录',base)
const cargo = process.env.CARGO_HOME || homedir()+'/.cargo'
const env = {...process.env, HOME:base, TMPDIR:base, CARGO_HOME:cargo,
  RUSTUP_HOME:process.env.RUSTUP_HOME || homedir()+'/.rustup', CARGO_TARGET_DIR:root+'target', PATH:cargo+'/bin:'+process.env.PATH}
for (const k of Object.keys(env)) if (/^(DESK_|CUTABLE_|CFFIXED_USER_HOME)/.test(k)) delete env[k]
execFileSync('cargo',['build','--locked','--features','setup-test'],{cwd:root,env,stdio:'inherit'})
const app = base+'/setup.app', exe = app+'/Contents/MacOS/cutable'
fs.mkdirSync(app+'/Contents/MacOS',{recursive:true})
fs.copyFileSync(root+'target/debug/cutable',exe,fs.constants.COPYFILE_FICLONE)
fs.writeFileSync(app+'/Contents/Info.plist',fs.readFileSync(root+'Info.plist','utf8').replace('local.cutable','local.cutable.setup.'+process.pid))
execFileSync('/usr/bin/codesign',['--force','--sign','-',app],{env})
const versions = {ffmpeg:'9.1',ffprobe:'9.1',git:'2.43.1',v2:'v0.12.6'}
const tools = Object.keys(versions)
const script = id => '#!/bin/sh\necho "'+id+' version '+versions[id]+'"\n'
const put = (file,data) => fs.writeFileSync(file,data,{mode:0o755})
const sha = buf => createHash('sha256').update(buf).digest('hex')
function fixture(which) {
  const home = fs.mkdtempSync(base+'/home-')
  for (const d of ['support','fixtures','bin','root/12-19/原片','root/剪辑标准']) fs.mkdirSync(home+'/'+d,{recursive:true})
  fs.writeFileSync(home+'/root/剪辑标准/SKILL.md','模拟剪辑规范')
  if (which==='old') fs.writeFileSync(home+'/support/settings.json',JSON.stringify({root:home+'/unplugged',id:'old'}))
  for (const id of tools) {
    if (which==='ready' || (['v2','git','ffprobe'].includes(which) && id!==which) || live && id==='git')
      put(home+'/bin/'+id,script(id))
    if (id==='git' || live) continue
    put(home+'/fixtures/'+id,script(id))
    execFileSync('/usr/bin/zip',['-q','-X',id+'.zip',id],{cwd:home+'/fixtures',env})
  }
  return home
}
async function listen(handler,tls=false) {
  let server
  if(tls){
    const key=base+'/test.key',cert=base+'/test.crt'
    execFileSync('/usr/bin/openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-keyout',key,'-out',cert],{env,stdio:'ignore'})
    server=httpsServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},handler)
  }else server=createServer(handler)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  assert.ok(server.address().port>4500)
  return server
}
async function run(home, body) {
  const remote = {fault:'', requests:[], delay:demo?1450:270}
  const mock = await listen((req,res)=>{
    const id=req.url.match(/^\/(ffmpeg|ffprobe|v2)\.zip$/)?.[1]
    assert.ok(id && !live)
    remote.requests.push(id)
    const buf=fs.readFileSync(home+'/fixtures/'+id+'.zip')
    switch(remote.fault) {
      case 'redirect': res.writeHead(302,{location:'/blocked'});return res.end()
      case 'large':res.writeHead(200,{'content-length':buf.length+10});return res.end(Buffer.concat([buf,Buffer.alloc(10)]))
      case 'network':res.writeHead(503);return res.end()
      case 'corrupt':buf[4]^=1;break
      case 'drop':res.write(buf.subarray(0,10));return setTimeout(()=>res.destroy(),40)
    }
    res.writeHead(200,{'content-length':buf.length})
    res.write(buf.subarray(0,60))
    setTimeout(()=>res.end(buf.subarray(60)),remote.delay).unref()
  },fs.existsSync(home+'/tls'))
  const a = await listen(), b = await listen()
  const port=a.address().port, guard=b.address().port
  a.close(); b.close()
  const origin = 'http://127.0.0.1:'+port
  console.log('HOME',home,'端口',port,guard)
  const vars={...env, HOME:home, TMPDIR:home, CFFIXED_USER_HOME:home, DESK_BIN:home+'/bin', DESK_APP_DATA:home+'/support',
    CUTABLE_SETUP_TEST:live?'live':'fake', CUTABLE_FAKE_PORT:String(mock.address().port),PORT:String(port), DESK_GUARD_PORT:String(guard)}
  if (demo) vars.CUTABLE_SETUP_INTERACTIVE='1'
  if (live || fs.existsSync(home+'/modal')) vars.CUTABLE_TEST_MODAL='1'
  if (fs.existsSync(home+'/tls')) vars.CUTABLE_TEST_TLS='1'
  const child=spawn(exe,[],{env:vars,cwd:home,stdio:'inherit'})
  const exit=once(child,'exit')
  async function until(fn,label='等待窗口',timeout=12000){
    for (const end=Date.now()+timeout; Date.now()<end;){
      if (child.exitCode!==null || child.signalCode) throw Error('窗口已退出')
      const result=await fn()
      if (result) return result
      await wait(70)
    }
    throw Error('超时 '+label)
  }
  const api = async(path,data,status=200,headers={})=>{
    const res=await fetch(origin+path,{method:data?'POST':'GET',headers:{origin,'content-type':'application/json',...headers},
      body:JSON.stringify(data),signal:AbortSignal.timeout(20000)})
    const text=await res.text()
    assert.equal(res.status,status,path+' '+text)
    return JSON.parse(text)
  }
  const setup=(...args)=>api('/api/app/setup',...args)
  const drive=obj=>api('/api/app/test',obj)
  const js=async code=>(await drive({eval:code})).result
  const visible=selector=>until(()=>js('!!document.querySelector('+JSON.stringify(selector)+')'),selector)
  const click=async selector=>{await visible(selector);await js('document.querySelector('+JSON.stringify(selector)+').click()')}
  async function finish(){
    let last=''
    return until(async()=>{
      const s=await setup()
      const key=s.items.map(i=>i.id+'='+i.status+(i.total?' '+Math.floor(100*i.bytes/i.total)+'%':'')).join(' ')
      if(live && last!==key){console.log(new Date().toISOString(),key);last=key}
      return s.state!=='running' && s
    },'安装完成',live?1800000:15000)
  }
  try {
    const initial=await until(async()=>{const s=await setup().catch(()=>null);return s && s.state!=="checking" && s})
    console.log('初始', JSON.stringify(initial))
    if(demo) {
      console.log('请使用测试窗口，示例素材目录',home+'/root','。Git 按钮只模拟安装请求。关闭窗口即结束。')
      await exit
    } else await body({home,remote,origin,api,setup,drive,js,until,visible,click,finish,initial,child,exit})
  } finally {
    if (child.exitCode===null && !child.signalCode) {
      try {
        const s=await setup()
        if(s.state==='running') {await setup({action:'cancel',task:s.task}); await finish()}
        await api('/api/app/quit',{})
      } catch {}
      const timer=setTimeout(()=>child.kill('SIGKILL'),4000)
      await exit
      clearTimeout(timer)
    }
    mock.closeAllConnections();mock.close()
  }
}
const batch={action:'install',tools:['ffmpeg','v2']}
const item=(s,id)=>s.items.find(i=>i.id===id)
async function real({home,setup,visible,click,until,finish}) {
  const manifest=JSON.parse(fs.readFileSync(root+'tools.json'))
  for(const [id,p] of Object.entries(manifest)) console.log(id,p.url,'zip SHA256',p.sha256,p.archiveBytes)
  await visible('[data-app-screen=setup] [data-setup-primary]')
  await click('[data-setup-primary]')
  await until(async()=>!!(await setup()).task,'点击全部安装')
  console.log('WKWebView 全部安装 → NSAlert 确认')
  const result=await finish()
  console.log('完成',JSON.stringify(result))
  for(const [id,p] of Object.entries(manifest)){
    const f=home+'/.local/bin/'+id
    if(!fs.existsSync(f)) continue
    const hash=sha(fs.readFileSync(f))
    assert.equal(hash,p.memberSHA256)
    const output=execFileSync(f,[id==='v2'?'--version':'-version'],{cwd:home,env:{HOME:home,TMPDIR:home,PATH:home+'/.local/bin:/usr/bin:/bin'},encoding:'utf8'})
    console.log(f,'SHA256',hash,output.split('\n')[0])
  }
  assert.equal(result.state,'done')
  for(const id of Object.keys(manifest)) assert.equal(item(result,id).status,'ready')
  assert.ok(!fs.existsSync(home+'/.zshrc'))
  console.log('官方固定下载、双重摘要、版本检查通过')
}
if(live) await import('./release.mjs')
if(live || demo) await run(fixture(scenario),real)

async function negative({home,remote,setup,origin,api,until,initial,finish}) {
  const host=await new Promise((resolve,reject)=>{
    request(origin+'/api/app/setup',{headers:{Host:'untrusted.invalid'}},res=>{res.resume();resolve(res.statusCode)}).on('error',reject).end()
  })
  assert.equal(host,403)
  assert.equal(initial.offer,true)
  assert.equal((await api('/api/app')).tools.git,false)
  assert.equal(item(initial,'git').status,'manual')
  assert.deepEqual(initial,await setup())
  const one={action:'install',tools:['v2']}
  await setup(undefined,403,{origin:'https://wrong.invalid'})
  for(const headers of [{origin:'https://wrong.invalid'},{'sec-fetch-site':'cross-site'},{'sec-fetch-site':'same-site'}])
    await setup(one,403,headers)
  await setup(one,400,{'content-type':'text/plain'})
  await api('/api/app/setup?url=x',one,400)
  for(const b of [{...one,url:origin},{...one,sha256:'bad'},{action:'install',tools:[]},{action:'install',tools:['git']},{action:'login'}])
    await setup(b,400)
  put(home+'/decline','')
  assert.ok((await setup(batch)).cancelled)
  fs.unlinkSync(home+'/decline')
  assert.deepEqual(remote.requests,[])
  assert.equal(fs.existsSync(home+'/.local'),false)
  const [a,b]=await Promise.all([setup(batch),setup(batch)])
  assert.equal(a.task,b.task);assert.equal(a.state,'running')
  await setup(one,409)
  await setup({action:'cancel',task:'old'},409)
  await until(async()=>item(await setup(),'ffmpeg').bytes>0,'部分下载')
  assert.equal((await setup({action:'check'})).state,'running')
  await setup({action:'cancel',task:a.task})
  assert.equal((await finish()).state,'cancelled')
  assert.deepEqual(fs.readdirSync(home+'/.local/bin'),[])
  console.log('PASS 读取不下载、来源校验、拒绝自定义清单、拒绝安装、并发去重、冲突、取消')
  for (const [fault,code] of Object.entries({corrupt:'VERIFY',large:'VERIFY',redirect:'SOURCE',network:'NETWORK',drop:'NETWORK'})){
    console.log('测试',fault);remote.fault=fault
    const n=remote.requests.length
    await setup(one)
    const s=await finish()
    assert.equal(item(s,'v2').code,code,JSON.stringify(s))
    assert.equal(remote.requests.length-n,code==='NETWORK'?3:1)
    assert.deepEqual(fs.readdirSync(home+'/.local/bin'),[])
  }
  remote.fault=''
  // 让测试清单包含一个合法摘要但 ZIP 结构损坏的文件。
  const name=home+'/fixtures/v2.zip', keep=fs.readFileSync(name)
  fs.writeFileSync(name,'not a zip')
  await setup(one)
  const failed=await finish()
  assert.equal(item(failed,'v2').code,'ZIP')
  fs.writeFileSync(name,keep)
  const retry=await setup({action:'retry',task:failed.task})
  assert.notEqual(retry.task,failed.task)
  assert.equal((await finish()).state,'done')
  await setup({action:'retry',task:failed.task},409)
  assert.equal(item(await setup(one),'v2').status,'ready')
  const v2=home+'/.local/bin/v2'
  assert.equal(fs.readFileSync(v2,'utf8'),script('v2'))
  console.log('PASS 断流、断网、重定向、超过清单大小、摘要错误、坏包、重试、已装跳过')
  await setup(batch)
  await until(async()=>item(await setup(),'ffprobe').status==='downloading')
  const clash=home+'/.local/bin/ffmpeg'
  fs.writeFileSync(clash,'later')
  const conflict=await finish()
  assert.equal(item(conflict,'ffmpeg').code,'CONFLICT')
  assert.equal(fs.readFileSync(clash,'utf8'),'later')
  assert.ok(!fs.existsSync(home+'/.local/bin/ffprobe'))
  fs.unlinkSync(clash)
  fs.symlinkSync(home+'/does-not-exist',clash)
  assert.equal(item(await setup({action:'check'}),'ffmpeg').code,'CONFLICT')
  fs.unlinkSync(clash)
  put(clash,Buffer.from('cffaedfe0700000100000000','hex'))
  assert.equal(item(await setup({action:'check'}),'ffmpeg').code,'UNUSABLE')
  put(clash,'#!/bin/sh\nexit 126\n')
  assert.equal(item(await setup({action:'check'}),'ffmpeg').code,'UNUSABLE')
  put(clash,'#!/bin/sh\necho "ffmpeg version 4.1"\n')
  assert.equal(item(await setup({action:'check'}),'ffmpeg').version,'4.1')
  await setup(batch)
  assert.equal((await finish()).state,'done')
  assert.equal(remote.requests.at(-1),'ffprobe')
  assert.ok(!fs.existsSync(home+'/.zshrc'))
  console.log('PASS 落盘冲突、软链、不可执行、旧版保留、只补 ffprobe')
}
async function screen({home,setup,until,remote,drive,js,click,visible,api,finish}){
  const screen='[data-app-screen=setup]'
  await visible(screen)
  assert.equal(await js('setupScreens[0]'),'setup')
  await drive({size:[780,560]})
  for(const appearance of ['light','dark']){
    await drive({appearance})
    await until(()=>js('document.documentElement.dataset.theme==='+JSON.stringify(appearance)),appearance)
    assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'))
    await drive({shot:'setup-'+appearance})
  }
  // 在临时窗口里激活现有减弱动态效果的规则，不碰系统偏好。
  const reduced=await js(`
    const rules=[...document.styleSheets].filter(s=>!s.href).flatMap(s=>[...s.cssRules])
      .filter(r=>r.media?.mediaText.includes('prefers-reduced-motion'))
    rules.forEach(r=>r.media.mediaText='all')
    return rules.length
  `)
  assert.ok(reduced>0)
  assert.ok(await js("[...document.querySelectorAll('[data-setup-tool] *')].every(e=>parseFloat(getComputedStyle(e).animationDuration)<=0.01)"))
  await click('[data-setup-git]')
  await until(()=>fs.existsSync(home+'/requested-git'))
  await until(()=>js('!setupBusy'))
  assert.equal(item(await setup(),'git').status,'manual')
  fs.unlinkSync(home+'/requested-git')
  remote.delay=1500
  await click('[data-setup-primary]')
  await visible('[data-setup-tool=ffmpeg][data-state=installing]')
  const active=await setup()
  assert.equal(active.state,'running')
  await click('[data-setup-primary]')
  await visible('[data-app-screen=pick] [data-setup-steps]')
  for (const drag of ['enter','drop']) await drive({drag,paths:[home+'/root'],x:350,y:250})
  await until(()=>js('document.documentElement.dataset.app==="ready"'),'选库')
  assert.equal((await setup()).offer,false)
  await js('setTimeout(()=>location.reload(),30)')
  await wait(500)
  await visible('[data-app-settings][data-installing]')
  assert.equal((await setup()).task,active.task)
  assert.ok(!await js('setupScreens.includes("setup")'))
  await drive({menu:'settings'})
  await visible('[data-tool-cancel]')
  // 没有 git 的情况下读取旧工程。既不回退系统 git，也不发出任何安装请求。
  const project=home+'/root/12-19/剪辑工程'
  fs.mkdirSync(project+'/.git',{recursive:true}); fs.mkdirSync(project+'/.v2')
  fs.writeFileSync(project+'/.git/HEAD','ref: refs/heads/main\n')
  fs.writeFileSync(project+'/.v2/commit.json','{"version":"v1"}')
  await api('/api/video?id=12-19')
  await api('/api/versions?project='+encodeURIComponent('12-19/剪辑工程'),undefined,503)
  assert.ok(!fs.existsSync(home+'/requested-git'))
  await drive({shot:'setup-background'})
  await click('[data-tool-cancel]')
  assert.equal((await finish()).state,'cancelled')
  await visible('[data-tool-install=v2]')
  remote.delay=250
  remote.fault='corrupt'
  await click('[data-tool-install=v2]')
  await visible('[data-tool-retry=v2]')
  await click('[data-tool-detail=v2]')
  remote.fault=''
  await click('[data-tool-retry=v2]')
  await visible('[data-app-tool=v2][data-ok]')
  assert.equal(item(await setup(),'v2').status,'ready')
  put(home+'/bin/git',script('git'))
  await click('[data-app-recheck-tools]')
  await visible('[data-app-tool=git][data-ok]')
  const info=await api('/api/video?id=12-19')
  assert.equal(info.skillPath,home+'/root/剪辑标准/SKILL.md')
  assert.ok(info.toolDirs.includes(home+'/.local/bin'))
  assert.equal(info.trashAvailable,false)
  console.log('PASS 780×560、两种外观、减弱动态规则、Git 模拟请求、后台安装、换库和刷新续接、设置取消与重试、交接字段')
}
async function tests(){
  await import('./release.mjs')
  const insecure=fixture('v2')
  put(insecure+'/tls','');put(insecure+'/modal','');put(insecure+'/decline','')
  await run(insecure,async({setup,finish,remote})=>{
    assert.equal((await setup(batch)).cancelled,true)
    fs.unlinkSync(insecure+'/decline')
    await setup(batch)
    assert.equal(item(await finish(),'v2').code,'SOURCE')
    assert.deepEqual(remote.requests,[])
    console.log('PASS NSAlert 实际取消和确认、自签下载证书被拒')
  })
  await run(fixture('missing'),negative)
  await run(fixture('missing'),screen)
  for(const scenario of ['ready','old','v2','git','ffprobe']){
    const home=fixture(scenario)
    await run(home,async({initial,visible,js,click,setup,remote,finish})=>{
      const silent=['ready','old'].includes(scenario)
      assert.equal(initial.offer,!silent)
      if(silent){
        await visible('[data-app-screen=pick]')
        assert.ok(!await js('!!document.querySelector("[data-setup-steps]")'))
        assert.deepEqual(await js('setupScreens'),['pick'])
      }else if(scenario==='v2'){
        await click('[data-setup-skip]')
        await visible('[data-app-screen=pick]')
        assert.equal((await setup()).offer,false)
      }else if(scenario==='git'){
        await visible('[data-setup-tool=git][data-state=manual]')
        assert.equal((await setup(batch)).state,'idle')
      }else{
        await visible('[data-setup-tool=ffmpeg][data-state=missing]')
        await setup(batch)
        assert.equal((await finish()).state,'done')
        assert.deepEqual(remote.requests,['ffprobe'])
      }
    })
    if(scenario==='v2') await run(home,async({visible,initial,js})=>{
      assert.equal(initial.offer,false)
      await visible('[data-app-screen=pick]')
      assert.deepEqual(await js('setupScreens'),['pick'])
    })
  }
  console.log('PASS 从首次 DOM 插入开始检查全齐、老用户硬盘拔掉、只缺 v2、跳过后重开、只缺 Git、只缺 ffprobe')
  const locked=fixture('v2')
  fs.mkdirSync(locked+'/other')
  fs.symlinkSync(locked+'/other',locked+'/.local')
  await run(locked,async({setup,finish,remote})=>{
    await setup(batch)
    assert.equal(item(await finish(),'v2').code,'PERMISSION')
    assert.deepEqual(remote.requests,[])
    assert.deepEqual(fs.readdirSync(locked+'/other'),[])
    console.log('PASS 安装目录为链接时拒绝写入')
  })
  const home=fixture('missing')
  await run(home,async({child,setup,until,remote,exit})=>{
    remote.delay=4000
    await setup(batch)
    await until(async()=>item(await setup(),'ffmpeg').bytes>0)
    child.kill('SIGKILL')
    await exit
  })
  const bin=home+'/.local/bin', items=fs.readdirSync(bin)
  assert.equal(items.length,1)
  assert.match(items[0],/^\.cutable-/)
  fs.mkdirSync(bin+'/.cutable-unrelated')
  await run(home,async({initial})=>assert.equal(initial.state,'idle'))
  assert.deepEqual(fs.readdirSync(bin),['.cutable-unrelated'])
  console.log('PASS 模拟下载中断电，重启只清理自己的暂存文件')
}
if(!demo && !live) await tests()
