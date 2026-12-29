// 「对话」的全部检查：假 CLI、临时 HOME、独立端口，不开窗口。
// node cutable/tests/chat.mjs [组名…]      先 ./cutable/build-app.sh 或 cargo build --release
import assert from 'node:assert/strict'
import {spawn, spawnSync, execFileSync} from 'node:child_process'
import {randomUUID as uid} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {fakeAgents} from './fake-agents.mjs'

const exe = process.env.CUTABLE_EXE || fileURLToPath(new URL('../target/release/cutable',import.meta.url))
const KEY = 'test-key-'+uid(), OPUS = {agent:'claude',model:'opus'}, GPT = {agent:'codex',model:'gpt-6.3-astra',effort:'low'}
const until = async (fn, label, ms=15000) => {
  for (const end=Date.now()+ms; Date.now()<end; await wait(40)) {const x=await fn(); if (x) return x}
  throw Error('等不到：'+label)
}
const alive = pid => {try {process.kill(pid,0); return true} catch {return false}}
// 收拾之前核对：是这次测试之后启动的，命令也对得上。
const mine = pid => {
  let line = ''
  try {line = execFileSync('/bin/ps',['-o','lstart=,command=','-p',String(pid)],{env:{LC_ALL:'C'}}).toString()} catch {return false}
  return Date.parse(line.slice(0,24))>=began-1000 && /fake-agents\.mjs|sleep 61\d|setInterval\(\(\)=>\{\},1e6\)/.test(line)
}
const freePort = async () => {const s=net.createServer().listen(0,'127.0.0.1'); await once(s,'listening'); const {port}=s.address(); s.close(); await once(s,'close'); return port>4500 ? port : freePort()}
const all = [], began = Date.now()

async function desk(name, {pace=.12, only, env={}, shell='export PATH=/fake/bin:/usr/bin:/bin https_proxy=http://127.0.0.1:9 no_proxy=localhost\n'}={}) {
  const home = fs.mkdtempSync('/private/tmp/cutable-chat-'+name+'-'), root = home+'/root', bin = home+'/bin'
  for (const p of ['分章/1-开场/原片','分章/2-展示/原片','分章/3-结尾/原片','单支/原片']) fs.mkdirSync(root+'/'+p,{recursive:true})
  fs.writeFileSync(home+'/videos.json',JSON.stringify([{id:'many',title:'分章',folder:'分章'},{id:'one',title:'单支',folder:'单支'}]))
  const fake = fakeAgents(home,{bin,pace,only})
  // 像从访达打开那样：环境光秃秃的，PATH 和代理要去问登录 shell。
  fs.writeFileSync(home+'/shell','#!/bin/sh\necho 欢迎回来\n'+shell+'shift\neval "$1"\n',{mode:0o755})
  fs.writeFileSync(bin+'/trash','#!/bin/sh\nexit 1\n',{mode:0o755})
  const port = await freePort(), origin = 'http://127.0.0.1:'+port
  const vars = {HOME:home,USER:'someone',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',SHELL:home+'/shell',TMPDIR:home,
    DESK_ROOT:root,DESK_DATA:home+'/videos.json',DESK_BIN:bin,DESK_CHAT_KEY:KEY,DESK_CHAT_GRACE:'250',PORT:String(port),
    CLAUDECODE:'1',CLAUDE_CODE_ENTRYPOINT:'x',CODEX_HOME:'/nowhere',T3_X:'1',...env}
  const t = {home,root,fake,origin,vars,child:null,noise:''}
  t.up = async () => {
    t.child = spawn(exe,['--headless'],{env:vars,cwd:home,stdio:['ignore','pipe','pipe']})
    for (const s of [t.child.stdout,t.child.stderr]) s.on('data',d=>t.noise+=d)
    await until(()=>fetch(origin+'/api/app').then(r=>r.ok,()=>false),'启动 '+t.noise)
    return t
  }
  t.raw = (url,{body,key=KEY,headers={}}={}) => fetch(origin+url,{method:body ? 'POST' : 'GET',headers:{origin,'content-type':'application/json',...(key && {'x-cutable-key':key}),...headers},body:body && JSON.stringify(body)})
  t.api = async (url,body,status=200) => {const r=await t.raw(url,{body}), j=await r.json(); assert.equal(r.status,status,url+' '+JSON.stringify(j)); if (status!==200) assert.match(j.error,/[\u4e00-\u9fff]/); return j}
  t.ready = () => until(async()=>{const l=await t.api('/api/chat/link'); return l.state==='ready' && l},'能用的 Agent')
  t.look = (unit='1-开场',id='many',more='') => t.api('/api/chat?id='+id+'&unit='+encodeURIComponent(unit)+more)
  t.say = async (text,{unit='1-开场',id='many',who=OPUS,key=uid(),status=200,...more}={}) => {
    await t.api('/api/chat/send',{id,unit,requestId:key,prompt:text,show:{text},...who,...more},status)
    return key
  }
  t.done = (unit,id) => until(async()=>{const c=await t.look(unit,id); return !['starting','running'].includes(c.state) && c},'剪完')
  t.when = (state,unit,id) => until(async()=>{const c=await t.look(unit,id); return c.state===state && c},state)
  t.stop = (unit='1-开场',id='many') => t.api('/api/chat/stop',{id,unit})
  t.path = (unit='1-开场') => root+'/分章/'+unit
  t.chapters = async () => (await t.api('/api/video?id=many')).chapters
  t.edit = async (b,status=200) => t.api('/api/chapter/edit',{id:'many',rev:(await t.api('/api/video?id=many')).chapterRev,...b},status)
  all.push(t)
  return t
}
const kinds = c => c.messages.map(m=>m.kind)
const words = c => c.messages.filter(m=>m.kind==='agent').map(m=>m.text)

async function stopping(who, unit) {
    const t = await (await desk('stop-'+who.agent)).up()
    await t.ready()
    // 旁边开着一个同名的 claude，带着同名的子进程，不归 CuTable 管
    const other = spawn(t.home+'/bin/claude',['-p','--input-format','stream-json'],{cwd:t.home,env:{...process.env,HOME:t.home},stdio:['pipe','ignore','ignore']})
    other.stdin.write(JSON.stringify({type:'user',uuid:uid(),message:{role:'user',content:[{type:'text',text:'演子进程'}]}})+'\n')
    const kidsOf = pid => t.fake.log().filter(e=>e.kids && e.pid===pid).at(-1)?.kids
    const aside = await until(()=>{const k=kidsOf(other.pid); return k?.length===3 && k},'旁边那个')
    {
      // 插话：收下的变 sent，还是同一轮
      await t.say('演慢',{unit,who}); await t.when('running',unit)
      const added = await t.say('再短一点',{unit,who})
      await until(async()=>(await t.look(unit)).messages.find(m=>m.key===added)?.status==='sent','插话收下')
      assert.equal(t.fake.starts(who.agent).filter(e=>e.pid!==other.pid).length,1)
      await t.say('换一个',{unit,who:who===OPUS ? GPT : OPUS,status:409})
      await t.say('换一个',{unit,who:{...who,model:who===OPUS ? 'haiku' : 'gpt-6-luna',effort:undefined},status:409})
      const r = await t.stop(unit)
      assert.deepEqual(r.held,[])
      assert.equal((await t.look(unit)).state,'stopped')
      // 扣住的插话：停下后退回来，不会自己接着跑
      await t.say('演扣住 演子进程',{unit,who}); await t.when('running',unit)
      const pid = t.fake.starts(who.agent).at(-1).pid
      const kids = await until(()=>{const k=kidsOf(pid); return k?.length===3 && k},'子进程')
      await wait(900)
      const key = await t.say('这句不收',{unit,who}), runs = t.fake.starts().length, heard = t.fake.heard().length
      const c = await t.look(unit)
      assert.equal(c.messages.find(m=>m.key===key).status,'sending')
      const [s,twice] = await Promise.all([t.stop(unit),t.stop(unit)])
      assert.deepEqual(s.held,[{key,show:{text:'这句不收'}}]); assert.ok(twice.rev)
      for (const p of [pid,...kids]) assert.ok(!alive(p),'还活着 '+p)
      const after = await t.look(unit)
      assert.equal(after.state,'stopped'); assert.ok(!after.messages.some(m=>m.key===key)); assert.equal(after.rev,s.rev)
      // 不肯停的也停得下来
      await t.say('演停不下',{unit,who}); await t.when('running',unit)
      const hard = t.fake.starts(who.agent).at(-1).pid, more = await until(()=>{const k=kidsOf(hard); return k?.length===3 && k},'子进程')
      await wait(900)
      const from = Date.now()
      await t.stop(unit)
      assert.ok(Date.now()-from<9000)
      for (const p of [hard,...more]) assert.ok(!alive(p),'还活着 '+p)
      await wait(600)
      assert.equal(t.fake.starts().length,runs+1); assert.equal(t.fake.heard().length,heard+1)
      assert.deepEqual((await t.stop(unit)).held,[])
      // 停下以后还能接着说
      await t.say('演没新版',{unit,who})
      assert.equal((await t.done(unit)).state,'idle')
    }
    for (const p of [other.pid,...aside]) assert.ok(alive(p),'误停了旁边的 '+p)
    const under = aside.flatMap(p=>spawnSync('/usr/bin/pgrep',['-P',p],{encoding:'utf8'}).stdout.split('\n').filter(Boolean).map(Number))
    other.kill('SIGKILL'); for (const p of [...aside,...under]) try {process.kill(p,'SIGKILL')} catch {}
  }

// 说完话以后，后台还留着命令。安静时间调到 1.2 秒。
async function hanging(who) {
  const t = await (await desk('hang-'+who.agent,{env:{DESK_CHAT_QUIET:'1200'}})).up()
  await t.ready()
  const say = (unit,text) => t.say(text+' 去剪「'+t.path(unit)+'」',{unit,who})
  const kids = async unit => { // 这一章那个进程留下的两个
    const c = JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8')).chats.find(c=>c.msgs[0].prompt===undefined && c.msgs[0].show.text.includes(unit))
    const pid = t.fake.log().find(e=>e.heard && e.heard.includes(unit) && e.name===who.agent)?.pid
    return c && until(()=>{const k=t.fake.log().filter(e=>e.kids && e.pid===pid).at(-1)?.kids; return k?.length===2 && [...k,pid]},'后台的命令')
  }
  const rest = async (unit,ms) => {for (const end=Date.now()+ms; Date.now()<end; await wait(100)) {const c=await t.look(unit); assert.equal(c.state,'running',unit+' 还没完就收尾了'); assert.ok(!kinds(c).includes('version'),'别的档要等结束才说版本')}}
  const saved = unit => until(()=>fs.existsSync(t.path(unit)+'/剪辑工程/.git/refs/tags/v1'),'存版 '+unit)
  await Promise.all([
    // 挂着不动，这一轮也存了版：收尾，一个进程都不剩
    (async()=>{
      const unit = '1-开场'
      await say(unit,'演挂着'); await saved(unit)
      const list = await kids(unit)
      const c = await until(async()=>{const c=await t.look(unit); return c.state!=='running' && c.state!=='starting' && c},'收尾',20000)
      assert.equal(c.state,'idle'); assert.equal(c.messages.at(-1).v,'v1')
      for (const p of list) assert.ok(!alive(p),'收尾后还活着 '+p)
    })(),
    // 一直在用 CPU：最后一句之后存过版、安静再久也等着，等它自己跑完
    (async()=>{
      const unit = '2-展示'
      await say(unit,'演占用'); await saved(unit)
      const list = await kids(unit)
      await rest(unit,3600)
      assert.ok(alive(list[0]),'渲染被停掉了')
      const c = await t.done(unit)
      assert.equal(c.state,'idle')
      assert.equal(words(c).at(-1),who===OPUS ? '渲染好了。' : '先存了一版，还在渲染。')
      for (const p of list) assert.ok(!alive(p),'收尾后还活着 '+p)
    })(),
    // 存过版以后又插了话：那一版不算，接着等
    (async()=>{
      const unit = '3-结尾'
      await say(unit,'演挂着'); await saved(unit)
      const list = await kids(unit), key = await t.say('演没新版',{unit,who})
      await until(async()=>(await t.look(unit)).messages.find(m=>m.key===key)?.status==='sent','插话收下')
      await rest(unit,4500)
      await t.stop(unit)
      for (const p of list) assert.ok(!alive(p),'停下后还活着 '+p)
    })(),
  ])
  assert.equal(fs.readFileSync(t.home+'/Library/Application Support/cutable/chat-procs.json','utf8').trim(),'{}')
}

const groups = {
  async 口令和环境() {
    const t = await (await desk('key')).up()
    for (const key of ['', 'wrong', KEY+'x']) for (const [url,body] of [['/api/chat/link'],['/api/chat?id=many&unit=1-开场'],['/api/chat/link',{action:'login',agent:'claude'}],['/api/chat/send',{id:'many'}],['/api/chat/stop',{id:'many',unit:'1-开场'}],['/api/chat/其他']])
      assert.equal((await t.raw(url,{body,key})).status,403,url)
    assert.equal((await t.raw('/api/chat/stop',{body:{id:'many',unit:'1-开场'},headers:{origin:'http://evil.example'}})).status,403)
    assert.ok(!(await (await t.raw('/')).text()).includes(KEY))
    const l = await t.ready()
    assert.deepEqual(l.agents.map(a=>[a.id,a.name,a.icon,a.st]),[['claude','Claude','claude','ready'],['codex','Codex','gpt','ready']])
    assert.deepEqual(l.agents[0].models.map(m=>m.id),['opus','fable','sonnet','haiku']) // 没有 default，没有旧型号，Opus 在最前
    assert.deepEqual(l.agents[0].models[0].efforts.map(e=>e.name),['Low','Medium','High','Extra High','Max'])
    assert.equal(l.agents[0].models[3].efforts,undefined)
    // 后来才有的档排在 Max 后面，不认识的也留着
    const [astra,,luna] = l.agents[1].models
    assert.deepEqual(astra.efforts.map(e=>e.id+' '+e.name),['low Low','medium Medium','high High','xhigh Extra High','max Max','ultra Ultra','persistent Persistent'])
    assert.deepEqual(luna.efforts.map(e=>e.id+' '+e.name),['low Low','medium Medium','high High','swift swift'])
    assert.deepEqual(l.agents[1].models.map(m=>[m.id,m.effort]),[['gpt-6.3-astra','medium'],['gpt-6.1-terra','low'],['gpt-6-luna','medium']])
    assert.equal(l.last,null)
    // 引号、换行、$()、- 开头，原样传到；命令行里没有
    const odd = '--help -p "双" \'单\' `x` $(touch '+t.home+'/pwned) \\n\n第二行\t; rm -rf $HOME & 演没新版'
    for (const who of [OPUS,GPT]) {
      const unit = who===OPUS ? '1-开场' : '2-展示'
      await t.say(odd,{unit,who,cwd:'/',dir:'/',command:'/bin/rm',args:['x'],session:'abc',sessionId:'abc',permissionMode:'plan',env:{X:1},bin:'/bin/sh'})
      const c = await t.done(unit)
      assert.equal(c.state,'idle',JSON.stringify(c))
      assert.equal(t.fake.heard().at(-1).heard,odd)
      const run = t.fake.starts(who.agent).at(-1)
      assert.equal(run.cwd,t.root)
      assert.ok(!JSON.stringify(run.argv).includes('第二行') && !JSON.stringify(run.argv).includes('abc'))
      assert.equal(run.env.https_proxy,'http://127.0.0.1:9'); assert.equal(run.env.no_proxy,'localhost')
      const path = run.env.PATH.split(':')
      for (const p of ['/fake/bin',t.home+'/.local/bin','/opt/homebrew/bin','/usr/bin']) assert.ok(path.includes(p),p)
      assert.equal(run.env.USER,'someone')
      for (const k of Object.keys(run.env)) assert.ok(!/^(CLAUDE|CODEX|T3|DESK_)/.test(k),k)
    }
    const [c,x] = [t.fake.starts('claude').at(-1),t.fake.log().filter(e=>e.params).at(-1)]
    for (const a of ['--dangerously-skip-permissions','--replay-user-messages']) assert.ok(c.argv.includes(a))
    assert.equal(c.argv[c.argv.indexOf('--disallowedTools')+1],'AskUserQuestion')
    assert.ok(!c.argv.includes('--effort'))
    assert.deepEqual([x.params.model,x.params.effort],['gpt-6.3-astra','low'])
    assert.ok(!fs.existsSync(t.home+'/pwned'))
    for (const bad of [{who:{agent:'gemini',model:'x'}},{who:{agent:'claude',model:'claude-opus-5-5'}},{who:{agent:'claude',model:'--resume'}},{who:{...OPUS,effort:'ultra'}},{who:{agent:'claude',model:'haiku',effort:'low'}},{key:'a b'},{show:{text:1}},{show:{text:'',notes:[{at:'x',text:''}]}}])
      await t.say('你好',{...bad,status:400})
    await t.say('你好',{unit:'没有这章',status:404})
    assert.equal(t.fake.starts().length,2)
    assert.deepEqual((await t.api('/api/chat/link')).last,GPT)
    for (const s of ['第二行','https_proxy','127.0.0.1:9',KEY]) assert.ok(!t.noise.includes(s),'日志里有 '+s)
  },

  async 一轮() {
    const t = await (await desk('round')).up()
    await t.ready()
    const empty = await t.look()
    assert.deepEqual([empty.bound,empty.state,empty.messages,empty.agent],[false,'idle',[],null])
    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      const key = uid(), text = '去剪「'+t.path(unit)+'」'
      const revs = await Promise.all([1,2,3].map(()=>t.api('/api/chat/send',{id:'many',unit,requestId:key,prompt:text,show:{text:'剪吧',notes:[{at:1.5,text:'这里剪掉',file:'A.mp4',junk:1}]},...who})))
      assert.ok(revs.every(r=>r.rev))
      await t.when('running',unit)
      const c = await t.done(unit)
      assert.deepEqual(kinds(c),['me','agent','agent','version'],JSON.stringify(c.messages))
      assert.deepEqual(c.messages[0],{key,kind:'me',at:c.messages[0].at,show:{text:'剪吧',notes:[{at:1.5,text:'这里剪掉',file:'A.mp4'}]},status:'sent'})
      assert.deepEqual(words(c),['收到，马上改。','改好了，存成 V1。开头紧了 3 秒，字幕也对上了。'])
      assert.equal(c.messages[1].agent,who.agent)
      assert.deepEqual([c.messages[3].v,c.messages[3].project],['v1','分章/'+unit+'/剪辑工程'])
      assert.ok(c.bound && c.since===null && c.state==='idle' && !c.error)
      assert.ok(c.messages.every((m,i,l)=>!i || m.at>=l[i-1].at))
      assert.deepEqual(await t.look(unit,'many','&rev='+c.rev),{rev:c.rev,same:true})
      const other = await t.look(unit,'many','&agent='+(who===OPUS ? 'codex' : 'claude'))
      assert.equal(other.bound,false); assert.equal(other.messages.length,4)
      assert.equal(t.fake.starts(who.agent).length,1,'同一个 requestId 跑了两次')
      await t.api('/api/chat/send',{id:'many',unit,requestId:key,prompt:text,show:{text:'剪吧'},...who})
      await t.say(text,{unit:'3-结尾',key,who,status:409})
      // 主 Agent 说过的话都存着，页面只拿到那两种短的
      const saved = JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8')), room = saved.chats.find(r=>r.agent===who.agent)
      const dir = fs.statSync(t.path(unit))
      assert.deepEqual([saved.version,room.kind,room.parent,room.video,room.chapter],[1,'chapter',null,fs.statSync(t.root+'/分章').ino,dir.ino]); assert.match(room.id,/^[0-9a-f-]{36}$/)
      assert.ok(room.msgs.some(m=>m.hide && m.text?.startsWith('正在渲染')))
      assert.ok(!JSON.stringify(saved).includes('子任务的话'))
      assert.ok(!JSON.stringify(saved).includes(text),'收下以后还留着整段说明')
      // 只说话、没存新版本：没有版本气泡
      await t.say('演没新版',{unit,who})
      const d = await t.done(unit)
      assert.deepEqual(kinds(d).slice(4),['me','agent','agent'])
      assert.equal(words(d).at(-1),'看完了，这次不用改。')
    }
    assert.deepEqual((await t.look('3-结尾')).messages,[])
    // 改了名，接着上次的会话聊，新版本存在改名后的目录里
    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      const [num] = unit.split('-'), to = num+'-新名字'+num
      await t.edit({action:'rename',unit,newName:'新名字'+num})
      const before = await t.look(to)
      assert.equal(before.messages.length,7); assert.ok(before.bound)
      assert.equal(before.messages[3].project,'分章/'+to+'/剪辑工程')
      await t.say('接着改',{unit:to,who})
      const c = await t.done(to)
      assert.deepEqual([c.messages.at(-1).v,c.messages.at(-1).project],['v2','分章/'+to+'/剪辑工程'])
      const heard = t.fake.heard().filter(h=>h.name===who.agent)
      assert.ok(heard.at(-1).heard.endsWith('\n\n接着改') && heard.at(-1).heard.includes(t.path(to)))
      assert.equal(new Set(heard.map(h=>h.session)).size,1)
      await t.say('再改',{unit:to,who}); await t.done(to)
      assert.equal(t.fake.heard().at(-1).heard,'再改')
    }
    // 会话找不到了：开新的，把在哪、聊过什么带上
    for (const f of fs.readdirSync(t.fake.dir+'/sessions')) fs.unlinkSync(t.fake.dir+'/sessions/'+f)
    for (const [who,to] of [[OPUS,'1-新名字1'],[GPT,'2-新名字2']]) {
      await t.say('还在吗 演没新版',{unit:to,who})
      const c = await t.done(to)
      assert.equal(c.state,'idle',JSON.stringify(c.error))
      const h = t.fake.heard().at(-1).heard
      assert.ok(h.startsWith('接着剪这一章：'+t.path(to)) && h.includes('我：剪吧') && h.includes('这里剪掉') && h.endsWith('\n\n还在吗 演没新版'),h)
    }
    // 没有分章的那种
    await t.say('去剪「'+t.root+'/单支」',{id:'one',unit:'.'})
    const s = await t.done('.','one')
    assert.deepEqual([s.messages.at(-1).v,s.messages.at(-1).project],['v1','单支/剪辑工程'])
  },

  停Claude: () => stopping(OPUS,'1-开场'),
  停Codex: () => stopping(GPT,'2-展示'),

  async 后台() {
    const t = await (await desk('back',{pace:.4})).up()
    await t.ready()
    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      await t.say('演后台 '+t.path(unit),{unit,who})
      const saved = () => JSON.stringify(JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8')))
      await until(()=>saved().includes('在后台渲染') && (who===OPUS || saved().split('在后台渲染').length===3),'先回的那句')
      await wait(600) // 已经说完，渲染还在后台
      const mid = await t.look(unit)
      assert.equal(mid.state,'running'); assert.deepEqual(kinds(mid),['me','agent'])
      await t.edit({action:'rename',unit,newName:'改不了'},409)
      assert.ok(alive(t.fake.starts(who.agent).at(-1).pid))
      const c = await t.done(unit)
      assert.equal(c.state,'idle')
      assert.deepEqual(words(c),['收到，马上改。',who===OPUS ? '改好了，存成 V1。开头紧了 3 秒，字幕也对上了。' : '在后台渲染，好了告诉你。'])
      assert.equal(c.messages.at(-1).v,'v1')
      assert.equal(kinds(c).filter(k=>k==='version').length,1)
    }
    // 后台还有活时插话：照样收下，还是同一个进程
    await t.say('演后台 演没新版',{unit:'3-结尾'})
    await until(()=>fs.readFileSync(t.home+'/chats.json','utf8').split('在后台渲染').length>=4,'先回的那句')
    const pid = t.fake.starts('claude').at(-1).pid, key = await t.say('演没新版',{unit:'3-结尾'})
    const c = await t.done('3-结尾')
    assert.equal(c.messages.find(m=>m.key===key).status,'sent')
    assert.equal(t.fake.starts('claude').at(-1).pid,pid)
  },

  挂着Claude: () => hanging(OPUS),
  挂着Codex: () => hanging(GPT),

  async 长剪() {
    const t = await (await desk('long',{env:{DESK_CHAT_QUIET:'600'}})).up()
    await t.ready()
    const LONG = {...GPT,effort:'persistent'}, unit = '2-展示', brief = c => c.messages.map(m=>m.text||m.v||m.show.text)
    await t.say('剪「'+t.path(unit)+'」',{unit,who:LONG})
    const task = '剪「'+t.path(unit)+'」'
    // 这一章记着 persistent，别的章的默认不跟着变
    assert.equal((await t.look(unit)).effort,'persistent')
    assert.deepEqual((await t.api('/api/chat/link')).last,{agent:'codex',model:'gpt-6.3-astra',effort:'medium'})
    // 途中专门说的话、存出的版本，马上就有；自言自语照旧藏着
    const has = v => until(async()=>{const c=await t.look(unit); return c.messages.some(m=>m.v===v) && c},v)
    let c = await has('v1')
    assert.equal(c.state,'running')
    assert.deepEqual(brief(c).filter(x=>x!=='v1'),[task,'我先看一眼素材。','先出了第一版，接着修字幕。'])
    // 睡着的时候插话：马上收下、马上答，还在剪
    await wait(500)
    await t.say('到哪了',{unit,who:LONG})
    c = await until(async()=>{const c=await t.look(unit); return brief(c).includes('看到了：到哪了') && c},'回话')
    assert.equal(c.state,'running')
    await wait(900); assert.equal((await t.look(unit)).state,'running','睡着了就当成剪完了')
    c = await t.done(unit)
    assert.equal(c.state,'idle')
    assert.deepEqual(kinds(c).filter(k=>k==='version').length,2,'版本多说或少说了')
    assert.ok(brief(c).includes('都好了，一共两版。') && !JSON.stringify(brief(c)).includes('自言自语'),JSON.stringify(brief(c)))
    // 下一句换回 High 就用 High；没说哪一档就用默认的，不沿用
    const efforts = () => t.fake.log().filter(e=>e.params).map(e=>e.params.effort)
    await t.say('演没新版',{unit,who:{...GPT,effort:'high'}}); await t.done(unit)
    await t.say('演没新版',{unit,who:{...GPT,effort:undefined}}); c = await t.done(unit)
    assert.deepEqual(efforts(),['persistent','high','medium']); assert.equal(c.effort,'medium')
    // 睡着的时候停下
    const sleep = async unit => {await t.say('演一直睡 '+t.path(unit),{unit,who:LONG}); const c=await until(async()=>{const c=await t.look(unit); return c.messages.some(m=>m.v) && c},'存版'); await wait(600); return c}
    await sleep('1-开场')
    const pid = t.fake.starts('codex').at(-1).pid
    await t.stop('1-开场')
    c = await t.look('1-开场')
    assert.equal(c.state,'stopped'); assert.equal(kinds(c).filter(k=>k==='version').length,1); assert.ok(!alive(pid))
    // 睡着的时候 CuTable 被强杀：重开后停干净，说过的版本不再说一次
    await sleep('3-结尾')
    const last = t.fake.starts('codex').at(-1).pid
    t.child.kill('SIGKILL'); await once(t.child,'exit')
    await t.up()
    await until(()=>fs.readFileSync(t.home+'/Library/Application Support/cutable/chat-procs.json','utf8').trim()==='{}','清理')
    c = await t.look('3-结尾')
    assert.equal(c.state,'stopped'); assert.equal(kinds(c).filter(k=>k==='version').length,1); assert.ok(!alive(last))
  },

  async 只递一次() {
    const t = await (await desk('once')).up()
    await t.ready()
    const mine = async unit => (await t.look(unit)).messages.filter(m=>m.kind==='me').map(m=>m.status)
    const each = async (who,unit) => {
      const heard = () => t.fake.log().filter(e=>e.heard && e.name===who.agent)
      // 没有回执：正常说完就算收下。插话说不准，标成没发出去，不自己重来
      const a = '演不回执 去剪「'+t.path(unit)+'」'
      await t.say(a,{unit,who})
      await until(()=>heard().length===1,'开剪')
      const key = await t.say('演不回执 再短一点',{unit,who})
      const c = await t.done(unit)
      assert.equal(c.state,'idle'); assert.deepEqual(await mine(unit),['sent','failed'])
      assert.equal(c.messages.at(-1).v,'v1')
      await wait(1200)
      assert.deepEqual(heard().map(e=>e.heard),[a,'演不回执 再短一点']); assert.equal(t.fake.starts(who.agent).length,1)
      // 人点重发，才再递
      await t.api('/api/chat/send',{id:'many',unit,requestId:key,...who})
      assert.equal((await t.done(unit)).state,'idle')
      assert.deepEqual(await mine(unit),['sent','sent']); assert.equal(heard().length,3)
    }
    await Promise.all([each(OPUS,'1-开场'),each(GPT,'2-展示')])
    // 插话没赶上：说完以后自动再递一次，还是同一个进程
    const n = t.fake.starts('codex').length
    await t.say('演没新版',{unit:'3-结尾',who:GPT}); await t.when('running','3-结尾')
    await t.say('演没新版 演没赶上',{unit:'3-结尾',who:GPT})
    await t.done('3-结尾')
    assert.deepEqual(await mine('3-结尾'),['sent','sent'])
    assert.equal(new Set(t.fake.starts('codex').slice(n).map(e=>e.pid)).size,1)
    // 主 Agent 说完了，子 Agent 还没完：接着等
    await t.say('演没新版 演子没完',{unit:'3-结尾',who:GPT})
    const at = (await until(()=>t.fake.log().find(e=>e.sub),'子 Agent')).at
    await t.done('3-结尾')
    assert.ok(Date.now()-at>=1400,'没等子 Agent 说完')
  },

  async 记不下() {
    const t = await desk('disk'), file = t.home+'/Library/Application Support/cutable/chat-procs.json'
    // 上次的名单读不懂：不放行，文件留着
    fs.mkdirSync(t.home+'/Library/Application Support/cutable',{recursive:true}); fs.writeFileSync(file,'{坏的')
    await t.up(); await t.ready()
    await t.say('剪吧',{status:503})
    await wait(1200)
    assert.equal(fs.readFileSync(file,'utf8'),'{坏的'); assert.equal(t.fake.starts().length,0)
    // 是这次开机以前的，就不用管了
    fs.utimesSync(file,1e9,1e9)
    await until(()=>fs.readFileSync(file,'utf8').trim()==='{}','放行')
    // 名单存不上：不开始，话没递出去
    fs.rmSync(file); fs.mkdirSync(file)
    const key = await t.say('去剪「'+t.path()+'」')
    const c = await t.done()
    assert.equal(c.state,'failed'); assert.equal(c.messages[0].status,'failed'); assert.match(c.error.text,/没有开始/)
    assert.equal(t.fake.heard().length,0); assert.equal(t.fake.starts().length,0)
    // 改了名再重发：存底的那份写着旧路径，要说一声现在在哪
    fs.rmdirSync(file)
    await t.edit({action:'rename',unit:'1-开场',newName:'新开场'})
    await t.api('/api/chat/send',{id:'many',unit:'1-新开场',requestId:key,...OPUS})
    assert.equal((await t.done('1-新开场')).state,'idle')
    assert.ok(t.fake.heard()[0].heard.startsWith('这一章的文件夹改名了，现在在：'+t.path('1-新开场')+'\n\n'),t.fake.heard()[0].heard)
  },

  async 章节锁() {
    const t = await (await desk('lock')).up()
    await t.ready()
    assert.deepEqual((await t.chapters()).map(c=>c.chat),[null,null,null])
    await t.say('演慢'); await t.when('running')
    assert.deepEqual((await t.chapters()).map(c=>c.chat),['running',null,null])
    await t.edit({action:'rename',unit:'1-开场',newName:'别的'},409)
    await t.edit({action:'delete',unit:'1-开场',confirm:true},409)
    await t.edit({action:'reorder',order:['2-展示','1-开场','3-结尾']},409)
    // 页面不停地问，改另一章的名字 20 次都要成功
    let asking = true, asked = 0
    const ask = (async()=>{while (asking) {await Promise.all([t.look(),t.look(),t.api('/api/chat/link')]); asked++}})()
    let unit = '2-展示'
    for (let i=0;i<20;i++) {
      const {chapterRev:rev} = await t.api('/api/video?id=many')
      await t.api('/api/chapter/edit',{id:'many',action:'rename',unit,newName:'展示'+i,rev})
      unit = '2-展示'+i
      if (i%5===0) await t.look(unit)
    }
    asking = false; await ask
    assert.ok(asked>40,'没有一直在问 '+asked)
    await t.stop()
    await t.edit({action:'rename',unit:'1-开场',newName:'别的'})
    assert.equal((await t.look('1-别的')).messages.length,2)
    await t.look('1-开场').then(()=>assert.fail('旧名字还认得'),e=>assert.match(e.message,/404/))
  },

  async 强行退出() {
    const t = await (await desk('kill')).up()
    await t.ready()
    for (const [who,unit,text] of [[OPUS,'1-开场','演停不下 '],[GPT,'2-展示','演子进程 '],[OPUS,'3-结尾','演扣住 ']]) await t.say(text+t.path(unit),{unit,who})
    for (const unit of ['1-开场','2-展示','3-结尾']) await t.when('running',unit)
    const late = await t.say('没来得及收',{unit:'3-结尾'})
    const runs = t.fake.starts()
    assert.equal(runs.length,3)
    const kids = await until(()=>{const k=runs.map(r=>t.fake.log().filter(e=>e.kids && e.pid===r.pid).at(-1)?.kids); return k[0]?.length===3 && k[1]?.length===3 && k.flat().filter(Boolean)},'子进程')
    await wait(1500)
    t.child.kill('SIGKILL'); await once(t.child,'exit')
    await wait(300)
    const left = [...runs.map(r=>r.pid),...kids].filter(alive)
    assert.ok(left.includes(runs[0].pid) && left.includes(runs[2].pid),'强行退出后，手上有活的 claude 应该还在')
    // 剪的途中自己存出了一版
    const {saveVersion} = await import('./fake-agents.mjs')
    saveVersion(t.path('3-结尾')+'/剪辑工程')
    await t.up()
    // 刚打开就发：旧的没停干净之前，新的不会动手
    const c = await t.look('3-结尾')
    assert.equal(c.state,'stopped'); assert.equal(c.messages.find(m=>m.key===late).status,'failed')
    await t.say('接着剪',{unit:'1-开场'})
    const next = await until(()=>t.fake.starts().find(r=>!runs.some(o=>o.pid===r.pid)),'新的一轮')
    for (const p of [...runs.map(r=>r.pid),...kids]) assert.ok(!alive(p),'两个同时在剪 '+p)
    assert.ok(next.argv.includes('--resume'))
    await t.done('1-开场')
    const v = await until(async()=>{const c=await t.look('3-结尾'); return c.messages.at(-1).kind==='version' && c},'补上那一版')
    assert.equal(v.messages.at(-1).v,'v1'); assert.equal(v.state,'stopped')
    // 没收下的那句，用同一个编号重发，不用再带原文
    await t.api('/api/chat/send',{id:'many',unit:'3-结尾',requestId:late,...OPUS})
    await t.done('3-结尾')
    assert.equal(t.fake.heard().at(-1).heard,'没来得及收')
    assert.deepEqual(JSON.parse(fs.readFileSync(t.home+'/Library/Application Support/cutable/chat-procs.json','utf8')),{})
  },

  async 出错和登录() {
    const t = await (await desk('fail',{env:{DESK_CHAT_OFFLINE:'1200'}})).up()
    await t.ready()
    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      const fail = async (word,code) => {
        const key = await t.say(word,{unit,who}), c = await t.done(unit)
        assert.equal(c.state,'failed',word); assert.equal(c.error.code,code,JSON.stringify(c.error)); assert.match(c.error.text,/^[\u4e00-\u9fffA-Za-z ，。]+$/)
        const pid = t.fake.starts(who.agent).at(-1).pid
        assert.ok(!alive(pid))
        return {c,me:c.messages.find(m=>m.key===key),key}
      }
      const q = await fail('演额度','quota')
      assert.ok(q.c.error.resetAt>Date.now()+3600e3 && q.me.status==='sent')
      await fail('演崩溃','crash')
      const n = await fail('演断网','network')
      if (who===OPUS) { // 没连上就没收下：同一个编号重发
        assert.equal(n.me.status,'failed')
        await t.say('这次通了 演没新版',{unit,who,key:n.key})
        const c = await t.done(unit)
        assert.deepEqual([c.state,c.error,c.messages.filter(m=>m.key===n.key).length],['idle',undefined,1])
      }
      const a = await fail('演没登录','auth')
      assert.equal(a.me.status,'sent')
      const st = async () => (await t.api('/api/chat/link')).agents.find(x=>x.id===who.agent).st
      assert.equal(await st(),'login')
      await t.say('你好',{unit,who,status:409})
      // 取消，再真的登录
      t.fake.set({login:'wait'})
      assert.equal((await t.api('/api/chat/link',{action:'login',agent:who.agent})).agents.find(x=>x.id===who.agent).st,'signing')
      await until(()=>t.fake.log().some(e=>e.login && e.name===who.agent),'登录进程')
      const pid = t.fake.log().filter(e=>e.login && e.name===who.agent).at(-1).pid
      assert.equal((await t.api('/api/chat/link',{action:'cancel',agent:who.agent})).agents.find(x=>x.id===who.agent).st,'login')
      assert.ok(!alive(pid))
      t.fake.set({login:null})
      await t.api('/api/chat/link',{action:'login',agent:who.agent})
      await until(async()=>await st()==='ready','登录好')
      await t.say('接着剪 演没新版',{unit,who})
      assert.equal((await t.done(unit)).state,'idle')
    }
    await t.api('/api/chat/link',{action:'install',agent:'claude'},400)
    await t.api('/api/chat/link',{action:'login',agent:'gemini'},400)
  },

  async 打开速度() {
    const t = await desk('open')
    t.fake.signOut('codex')
    await t.up()
    let l = await t.ready()
    assert.deepEqual(l.agents.map(a=>a.st),['ready','login']); assert.equal(l.agents[1].models,undefined)
    await t.say('演没新版'); await t.done()
    t.child.kill('SIGKILL'); await once(t.child,'exit')
    // 第二次打开：登录 shell 卡住，也马上给出上次的结果，页面照常
    fs.writeFileSync(t.home+'/shell','#!/bin/sh\ntrap "" TERM\nsleep 71\nsleep 72\n',{mode:0o755})
    t.fake.signIn('codex'); t.fake.signOut('claude')
    await t.up()
    const from = Date.now()
    l = await t.api('/api/chat/link')
    assert.deepEqual([l.state,...l.agents.map(a=>a.st)],['ready','ready','login']); assert.deepEqual(l.last,{...OPUS,effort:null})
    for (const p of ['/','/api/app','/api/videos','/api/video?id=many','/api/chat?id=many&unit=1-开场']) assert.equal((await t.raw(p)).status,200)
    assert.ok(Date.now()-from<1500,'打开被拖住了 '+(Date.now()-from))
    // 查完以后自己更新
    await until(async()=>(await t.api('/api/chat/link')).agents.map(a=>a.st).join()==='login,ready','重新查')
    const c = await desk('none',{only:[]})
    fs.writeFileSync(c.home+'/chats.json','{坏的')
    await c.up()
    assert.equal((await until(async()=>{const l=await c.api('/api/chat/link'); return l.state!=='checking' && l},'查完')).state,'missing')
    // 记录坏了：不覆盖
    await c.api('/api/chat?id=many&unit=1-开场',undefined,500)
    assert.equal(fs.readFileSync(c.home+'/chats.json','utf8'),'{坏的')
  },
}

const want = process.argv.slice(2)
let failed = 0
await Promise.all(Object.entries(groups).filter(([n])=>!want.length || want.includes(n)).map(async([name,fn])=>{
  try {await fn(); console.log('好  '+name+'  '+((Date.now()-began)/1000).toFixed(1)+'s')}
  catch (e) {failed++; console.log('错  '+name+'\n'+(e.stack||e))}
}))
// 只收拾这里自己起的那些
for (const t of all) {
  t.child?.kill('SIGKILL')
  for (const p of t.fake.log().flatMap(e=>[e.turn && e.pid,...(e.kids||[])]).filter(Boolean)) if (alive(p) && mine(p)) {if (!failed) console.log('留下了进程 '+p); try {process.kill(p,'SIGKILL')} catch {}}
  if (!failed) fs.rmSync(t.home,{recursive:true,force:true,maxRetries:5,retryDelay:200})
}
if (failed) {console.log(all.map(t=>t.home).join('\n')); process.exit(1)}
