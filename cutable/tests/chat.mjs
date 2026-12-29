// 「对话」的全部检查：假 CLI、临时 HOME、独立端口，不开窗口。
// node cutable/tests/chat.mjs [组名…]      先 ./cutable/build-app.sh 或 cargo build --release
import assert from 'node:assert/strict'
import {spawn, spawnSync, execFileSync} from 'node:child_process'
import {createHash, randomBytes, randomUUID as uid} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {crc32, deflateSync} from 'node:zlib'
import {fakeAgents,PRIVATE} from './fake-agents.mjs'
import {tree,reports} from './tree.mjs'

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
  t.crash = async () => {
    const child = t.child
    if (!child?.pid || child.exitCode!==null || child.signalCode!==null) return
    const cmd = execFileSync('/bin/ps',['-ww','-p',String(child.pid),'-o','command='],{encoding:'utf8'}).trim()
    assert.ok(cmd===exe+' --headless' || cmd===fs.realpathSync(exe)+' --headless','进程不对，不能停 '+child.pid)
    const exited = once(child,'exit')
    child.kill('SIGKILL')
    await exited
  }
  t.raw = (url,{body,key=KEY,headers={}}={}) => fetch(origin+url,{method:body ? 'POST' : 'GET',headers:{origin,'content-type':'application/json',...(key && {'x-cutable-key':key}),...headers},body:body && JSON.stringify(body)})
  t.api = async (url,body,status=200) => {const r=await t.raw(url,{body}), j=await r.json(); assert.equal(r.status,status,url+' '+JSON.stringify(j)); if (status!==200) assert.match(j.error,/[\u4e00-\u9fff]/); return j}
  t.ready = () => until(async()=>{const l=await t.api('/api/chat/link'); return l.state==='ready' && l},'能用的 Agent')
  t.look = (unit='1-开场',id='many',more='') => t.api('/api/chat?id='+id+'&unit='+encodeURIComponent(unit)+more)
  t.say = async (text,{unit='1-开场',id='many',who=OPUS,key=uid(),status=200,...more}={}) => {
    await t.api('/api/chat/send',{id,unit,requestId:key,prompt:text,show:{text},...who,...more},status)
    return key
  }
  t.at = (unit,more='',id='many') => '/api/chat/image?id='+id+'&unit='+encodeURIComponent(unit)+more
  // 贴一张。返回后端说的，附上原图的指纹
  t.paste = async (raw, unit='1-开场', {status=200,type='image/png',id='many'}={}) => {
    const r = await fetch(origin+t.at(unit,'',id),{method:'POST',headers:{origin,'content-type':type,'x-cutable-key':KEY},body:raw}), j = await r.json()
    assert.equal(r.status,status,JSON.stringify(j))
    if (status!==200) {assert.match(j.error,/[\u4e00-\u9fff]/); return j}
    return {...j,sha:sha(raw)}
  }
  t.pic = async (name, unit='1-开场', status=200) => {
    const r = await t.raw(t.at(unit,'&image='+encodeURIComponent(name)))
    assert.equal(r.status,status,name)
    return status===200 ? {type:r.headers.get('content-type'),sha:sha(Buffer.from(await r.arrayBuffer()))} : r.json()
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
const sha = raw => createHash('sha256').update(raw).digest('hex')
// 画一张图。每张都不一样，好认有没有串。
function png(w, h, pixels=randomBytes(3).toString('latin1').repeat(w)) {
  const chunk = (name,data) => {const b=Buffer.alloc(data.length+12); b.writeUInt32BE(data.length); b.write(name,4,'latin1'); data.copy(b,8); b.writeUInt32BE(crc32(b.subarray(4,-4)),data.length+8); return b}
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h,4); head.set([8,2],8)
  const line = Buffer.concat([Buffer.from([0]),Buffer.from(pixels,'latin1')])
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n','latin1'),chunk('IHDR',head),chunk('IDAT',deflateSync(Buffer.concat(Array(h).fill(line)))),chunk('IEND',Buffer.alloc(0))])
}
function jpeg(t, w, h) {
  const f = t.home+'/'+uid()
  fs.writeFileSync(f+'.png',png(w,h))
  execFileSync('/usr/bin/sips',['-s','format','jpeg',f+'.png','--out',f+'.jpg'],{stdio:'ignore'})
  return fs.readFileSync(f+'.jpg')
}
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
    for (const p of [other.pid,...aside,...under]) if (mine(p)) try {process.kill(p,'SIGKILL')} catch {}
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
  tree: () => tree({desk,until,alive,KEY,OPUS,GPT}),
  回报: () => reports({desk,until,OPUS,GPT}),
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
      assert.equal(run.env.https_proxy,'http://127.0.0.1:9')
      for (const proxy of ['NO_PROXY','no_proxy']) {
        const list = run.env[proxy]?.split(',')
        assert.ok(list?.includes('localhost') && list.includes('127.0.0.1'),proxy)
      }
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
    assert.deepEqual((await t.api('/api/chat/link')).last,{...GPT,fast:false})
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
      assert.deepEqual(c.messages[0],{key,kind:'me',at:c.messages[0].at,agent:who.agent,model:who.model,show:{text:'剪吧',notes:[{at:1.5,text:'这里剪掉',file:'A.mp4'}]},status:'sent'})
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
      if (who===GPT) {
        assert.ok(room.steps.some(m=>m.kind==='step' && m.text?.startsWith('正在渲染')))
        assert.ok(!room.msgs.some(m=>m.text?.startsWith('正在渲染')))
      } else assert.ok(room.msgs.some(m=>m.hide && m.text?.startsWith('正在渲染')))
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
    // 只看这一章真正说的话，别把同文的步骤或别章的话也算进来。
    const replied = unit=>{
      const book = JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8'))
      const c = book.chats.find(c=>c.chapter===fs.statSync(t.path(unit)).ino)
      return c && [...c.msgs,...(c.steps || [])].some(m=>(m.kind==='agent' || m.speech) && m.text.includes('在后台渲染'))
    }
    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      await t.say('演后台 '+t.path(unit),{unit,who})
      await until(()=>replied(unit),'先回的那句')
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
    await until(()=>replied('3-结尾'),'先回的那句')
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
    assert.deepEqual((await t.api('/api/chat/link')).last,{agent:'codex',model:'gpt-6.3-astra',effort:'medium',fast:false})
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
    await t.crash()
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
    // 并发启动时 CLI 回执可能乱序，按各章第一句核对进程。
    const starts=t.fake.starts(), heard=t.fake.heard()
    assert.equal(starts.length,3)
    const runs=['演停不下','演子进程','演扣住'].map(text=>starts.find(r=>heard.some(m=>m.pid===r.pid && m.heard.startsWith(text))))
    assert.ok(runs.every(Boolean))
    const kids = await until(()=>{const k=runs.map(r=>t.fake.log().filter(e=>e.kids && e.pid===r.pid).at(-1)?.kids); return k[0]?.length===3 && k[1]?.length===3 && k.flat().filter(Boolean)},'子进程')
    await wait(1500)
    await t.crash()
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
      if (who===GPT) {
        assert.equal((await fail('演联网超时','network')).c.error.text,'连不上网络')
        await fail('演命令超时','other')
      }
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

  async 版本和套餐() {
    const t = await desk('plan'), file = t.home+'/Library/Application Support/cutable/chat-agents.json'
    const link = async body => (await t.api('/api/chat/link',body)).agents
    const show = list => list.map(a=>[a.st,a.version,a.plan]), saved = () => JSON.parse(fs.readFileSync(file,'utf8')).agents
    const kept = () => {const a=saved(); return [a.claude,a.codex].map(x=>[x.st,x.version,x.plan])}
    const when = (want,label) => until(async()=>JSON.stringify(show(await link()))===JSON.stringify(want),label).catch(async e=>{throw Error(e.message+'，现在是 '+JSON.stringify(show(await link())))})
    // 哪儿都不能带出账号里的东西：返回、日志、存下的每个文件
    const clean = async () => {
      const files = fs.readdirSync(t.home,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>e.parentPath+'/'+e.name).filter(p=>!p.startsWith(t.fake.dir))
      assert.ok(files.includes(file))
      const all = [JSON.stringify(await t.api('/api/chat/link')),t.noise,...files.map(p=>fs.readFileSync(p,'utf8'))]
      for (const [k,v] of Object.entries(PRIVATE)) assert.ok(!all.some(x=>x.includes(v)),'带出了 '+k)
    }
    const now = [['ready','2.1.358','Claude Max'],['ready','0.180.0','ChatGPT Pro 200']]
    await t.up(); await t.ready(); await when(now,'版本和套餐')
    assert.deepEqual(kept(),now)
    // 还是原来那一次查询：每家各问一次版本、一次账号
    assert.deepEqual(t.fake.log().filter(e=>e.ask).map(e=>e.name+' '+e.ask).sort(),['claude account','claude version','codex account','codex version'])
    await clean(); await t.crash()

    // 旧文件没有这两样：照常能用，查完补上。登录 shell 拖一会儿，好看清先给的是什么
    const slow = '#!/bin/sh\nsleep 1.5\n', v = JSON.parse(fs.readFileSync(file,'utf8'))
    for (const a of Object.values(v.agents)) {delete a.version; delete a.plan}
    fs.writeFileSync(file,JSON.stringify(v)); fs.writeFileSync(t.home+'/shell',slow,{mode:0o755})
    await t.up()
    const first = await link()
    assert.deepEqual(show(first),[['ready',undefined,undefined],['ready',undefined,undefined]]); assert.ok(first.every(a=>a.models.length && !('version' in a) && !('plan' in a)))
    await when(now,'补上'); await until(()=>JSON.stringify(kept())===JSON.stringify(now),'存下'); await t.crash()

    // 升级、换套餐：一打开先给上次的，查完就换
    t.fake.set({version:{claude:'2.2.0 (Claude Code)'},plan:{codex:'team'}})
    await t.up()
    assert.deepEqual(show(await link()),now)
    await when([['ready','2.2.0','Claude Max'],['ready','0.180.0','ChatGPT Business']],'升级以后')

    // 没登录了就没有套餐，版本还在；换个账号登录，跟着变
    for (const [who,unit,i,plan,name] of [[OPUS,'1-开场',0,'pro','Claude Pro'],[GPT,'2-展示',1,'plus','ChatGPT Plus']]) {
      t.fake.signOut(who.agent)
      await t.say('你好',{unit,who}); assert.equal((await t.done(unit)).error.code,'auth')
      const out = (await link())[i]
      assert.deepEqual([out.st,out.version,'plan' in out],['login',i ? '0.180.0' : '2.2.0',false]); assert.equal(kept()[i][2],null)
      t.fake.set({plan:{[who.agent]:plan}})
      const signing = (await link({action:'login',agent:who.agent}))[i]
      assert.deepEqual([signing.st,'plan' in signing],['signing',false])
      await until(async()=>(await link())[i].plan===name,'换了账号')
    }
    await clean(); await t.crash()

    // API 密钥登录的、不认识的套餐：能用，不给套餐
    t.fake.set({plan:{claude:'max',codex:PRIVATE.email},key:{claude:true}})
    await t.up(); await when([['ready','2.2.0',undefined],['ready','0.180.0',undefined]],'认不出的'); await clean(); await t.crash()
    t.fake.set({version:{claude:'2.2.1',codex:'codex-cli 0.181.0'},plan:{claude:PRIVATE.orgName},key:{codex:true}})
    await t.up(); await when([['ready','2.2.1',undefined],['ready','0.181.0',undefined]],'反过来'); await clean()
  },

  async 快速() {
    const t = await desk('fast')
    const again = async tier => {if (t.child) {await t.crash()} t.fake.set({tier}); await t.up(); return t.ready()}
    const last = async () => (await t.api('/api/chat/link')).last.fast
    // 真的递给 Codex 的是哪一档。没提就是 undefined
    const cut = async (more={},unit='2-展示',text='演没新版') => {
      await t.say(text,{unit,who:GPT,...more})
      const c = await t.done(unit), p = t.fake.log().filter(e=>e.params).at(-1).params
      assert.equal(c.state,'idle',JSON.stringify(c.error))
      return ['serviceTier' in p ? p.serviceTier : undefined,c.fast]
    }
    let l = await again('priority')
    assert.deepEqual(l.agents[1].models.map(m=>[m.id,m.fast]),[['gpt-6.3-astra',true],['gpt-6.1-terra',undefined],['gpt-6-luna',true]])
    assert.equal(l.agents[1].fast,true)
    assert.ok(!JSON.stringify(l.agents[0]).includes('fast'),'Claude 没有快速')
    assert.equal((await t.look('2-展示')).fast,null)
    // 没选过照它自己的设置；选了就记住；开和关都明说
    assert.deepEqual(await cut(),['priority',true]); assert.equal(await last(),true)
    assert.deepEqual(await cut({fast:false}),['default',false]); assert.equal(await last(),false)
    assert.deepEqual(await cut(),['default',false])
    // 插话不带，也不改这一轮
    await t.say('演慢',{unit:'2-展示',who:GPT}); await t.when('running','2-展示')
    const n = t.fake.log().filter(e=>e.params).length, key = await t.say('再短一点',{unit:'2-展示',who:GPT,fast:true})
    await until(async()=>(await t.look('2-展示')).messages.find(m=>m.key===key)?.status==='sent','插话收下')
    const steer = t.fake.log().filter(e=>e.steer)
    assert.equal(steer.length,1); assert.ok(!('serviceTier' in steer[0].steer)); assert.equal(t.fake.log().filter(e=>e.params).length,n)
    assert.equal((await t.look('2-展示')).fast,false)
    await t.stop('2-展示')
    // 没有快速的模型不提；换到它、换到 Claude，上次选的都还留着
    assert.deepEqual(await cut({who:{agent:'codex',model:'gpt-6.1-terra'},fast:true}),[undefined,false]); assert.equal(await last(),false)
    await t.say('演没新版',{unit:'2-展示',fast:true}); assert.equal((await t.done('2-展示')).fast,false); assert.equal(await last(),false)
    assert.deepEqual(await cut(),['default',false])
    assert.deepEqual(await cut({fast:true}),['priority',true])
    await t.say('你好',{unit:'2-展示',who:GPT,fast:'yes',status:400})
    // 重开还记得。它自己的设置改成关，只影响没选过的章
    l = await again(null)
    await until(async()=>(await t.api('/api/chat/link')).agents[1].fast===false,'重新查')
    assert.deepEqual(await cut(),['priority',true])
    assert.deepEqual(await cut({},'1-开场'),['default',false])
    // 老版本答不出来：沿用上次查到的；从没查到过就不提，让它自己定
    l = await again('old')
    assert.equal(l.agents[1].fast,false)
    const old = await desk('fast-old')
    old.fake.set({tier:'old'}); await old.up()
    l = await old.ready()
    assert.ok(l.agents[1].models[0].fast && !('fast' in l.agents[1]))
    await old.say('演没新版',{who:GPT})
    assert.equal((await old.done()).fast,null); assert.ok(!('serviceTier' in old.fake.log().find(e=>e.params).params))
  },

  async 换模型() {
    const t = await (await desk('swap',{env:{DESK_CHAT_OFFLINE:'1200'}})).up()
    await t.ready()
    const mine = async () => (await t.look()).messages.filter(m=>m.kind==='me').map(m=>[m.show.text,m.agent,m.model])
    const haiku = {agent:'claude',model:'haiku'}
    await t.say('演慢',{show:{text:'先剪着'}}); await t.when('running')
    const added = await t.say('插一句')
    await until(async()=>(await t.look()).messages.find(m=>m.key===added)?.status==='sent','插话收下')
    await t.stop()
    await t.say('演没新版',{who:haiku}); await t.done()
    await t.say('演没新版',{who:GPT}); await t.done()
    const all = [['先剪着','claude','opus'],['插一句','claude','opus'],['演没新版','claude','haiku'],['演没新版','codex','gpt-6.3-astra']]
    assert.deepEqual(await mine(),all)
    // 没发出去的，换个模型重发：记新的
    const key = await t.say('演断网'), lost = (await t.done()).messages.find(m=>m.key===key)
    assert.deepEqual([lost.status,lost.model],['failed','opus'])
    await t.say('演没新版',{key,who:haiku}); await t.done()
    assert.deepEqual(await mine(),[...all,['演没新版','claude','haiku']])
    // 以前存下的没有这两样：不给，也不猜
    await t.crash()
    const file = t.home+'/chats.json', saved = JSON.parse(fs.readFileSync(file,'utf8'))
    const first = saved.chats[0].msgs.find(m=>m.kind==='me')
    delete first.agent; delete first.model
    fs.writeFileSync(file,JSON.stringify(saved))
    for (const f of fs.readdirSync(t.fake.dir+'/sessions')) fs.unlinkSync(t.fake.dir+'/sessions/'+f)
    await t.up(); await t.ready()
    const old = (await t.look()).messages[0]
    assert.ok(old.kind==='me' && !('agent' in old) && !('model' in old))
    // 交接给它看的话里没有这些
    await t.say('还在吗 演没新版',{who:haiku}); await t.done()
    const h = t.fake.heard().at(-1).heard
    assert.ok(h.startsWith('接着剪这一章：') && h.includes('我：插一句') && !/opus|haiku|gpt/i.test(h),h)
  },

  async 贴图() {
    const t = await (await desk('image',{env:{DESK_CHAT_OFFLINE:'1200'}})).up()
    await t.ready()
    const unit = '1-开场', shelf = t.home+'/chat-images', clean = ({sha,...x}) => x
    const saw = key => t.fake.heard().findLast(h=>h.images && h.heard.includes(key))
    // 存：自己量宽高，不信页面说的；不进素材文件夹
    const files = () => execFileSync('/usr/bin/find',[t.root],{encoding:'utf8'})
    const before = files()
    const [a,b] = [await t.paste(png(320,200),unit,{type:'image/jpeg'}),await t.paste(jpeg(t,90,140),unit,{type:'text/html'})]
    assert.match(a.id,/^[0-9a-f-]{36}\.png$/); assert.match(b.id,/^[0-9a-f-]{36}\.jpg$/)
    assert.deepEqual([a.w,a.h,b.w,b.h],[320,200,90,140])
    for (const x of [a,b]) {assert.ok(x.path.startsWith(shelf+'/') && x.path.endsWith('/'+x.id)); assert.equal(sha(fs.readFileSync(x.path)),x.sha); assert.equal(fs.statSync(x.path).mode & 0o777,0o600)}
    assert.deepEqual(await t.pic(a.id),{type:'image/png',sha:a.sha}); assert.deepEqual(await t.pic(b.id),{type:'image/jpeg',sha:b.sha})
    assert.equal(files(),before)
    // 不收的：别的格式、坏的、太大的、没口令的、别的网站来的
    const whole = png(50,50)
    for (const raw of ['GIF89a..........','<svg xmlns="http://www.w3.org/2000/svg"/>','',whole.subarray(0,-5),jpeg(t,60,60).subarray(0,-40)]) await t.paste(raw,unit,{status:400})
    await t.paste(png(2001,4),unit,{status:400}); await t.paste(png(4,2001),unit,{status:400}); await t.paste(png(2000,2000))
    await t.paste(Buffer.concat([whole,Buffer.alloc((4<<20)+1-whole.length)]),unit,{status:413}); await t.paste(Buffer.concat([whole,Buffer.alloc((4<<20)-whole.length)]))
    await t.paste(whole,'没有这章',{status:404})
    for (const headers of [{origin:t.origin},{origin:'http://evil.example','x-cutable-key':KEY}]) assert.equal((await fetch(t.origin+t.at(unit),{method:'POST',headers,body:whole})).status,403)
    assert.equal((await t.raw(t.at(unit,'&image='+a.id),{key:''})).status,403)
    // 取：只认自己起的名字，借不到别的文件
    const room = a.path.slice(0,-a.id.length), link = uid()+'.png', deep = uid()+'.png', secret = t.home+'/secret.png'
    fs.writeFileSync(secret,whole); fs.symlinkSync(secret,room+link); fs.mkdirSync(room+deep); fs.writeFileSync(room+'note.png',whole)
    const wrong = ['','.','..','../../videos.json','../../secret.png',secret,'note.png',link,deep,uid()+'.png',a.id+'/',a.id+'\0','./'+a.id,'../'+room.split('/').at(-2)+'/'+a.id,a.id.toUpperCase(),a.id.slice(0,-4),a.id.replace('.png','.jpg'),'%2e%2e%2f%2e%2e%2fsecret.png']
    for (const name of wrong) {await t.pic(name,unit,404); await t.say('看',{show:{text:'看',images:[name]},status:400})}
    // 整个文件夹被换成替身，也不跟过去
    const other = await t.paste(whole,'3-结尾'), theirs = other.path.slice(0,-other.id.length-1)
    await t.pic(other.id,'3-结尾'); fs.renameSync(theirs,theirs+'-real'); fs.symlinkSync(theirs+'-real',theirs)
    await t.pic(other.id,'3-结尾',404); await t.paste(whole,'3-结尾',{status:500}); fs.unlinkSync(theirs); fs.renameSync(theirs+'-real',theirs); await t.pic(other.id,'3-结尾')
    // 别的章的图拿不到，也发不出去
    await t.pic(a.id,'2-展示',404); await t.say('看',{unit:'2-展示',show:{text:'',images:[a.id]},status:400})
    for (const images of [[a.id,a.id,a.id,a.id,a.id],'x',[1],[{id:a.id}]]) await t.say('看',{show:{text:'看',images},status:400})
    assert.equal(t.fake.starts().length,0)

    for (const [who,unit] of [[OPUS,'1-开场'],[GPT,'2-展示']]) {
      const pics = who===OPUS ? [b,a] : [await t.paste(jpeg(t,30,40),unit),await t.paste(png(70,20),unit)]
      const want = l => l.map(x=>who===OPUS ? {type:x.id.endsWith('png') ? 'image/png' : 'image/jpeg',sha:x.sha} : {path:x.path,sha:x.sha})
      const note = l => l.map(x=>'「'+x.path+'」').join('')
      // 两张一起，按贴的先后；话后面写着图在哪
      await t.say('照这个来 演没新版',{unit,who,show:{text:'照这个来',images:pics.map(x=>x.id)}})
      const c = await t.done(unit), h = saw('照这个来')
      assert.equal(c.state,'idle',JSON.stringify(c.error)); assert.deepEqual(h.images,want(pics))
      assert.ok(h.heard.startsWith('照这个来 演没新版\n\n') && h.heard.includes(note(pics)) && h.heard.includes('复制进工程') && h.heard.includes('不要改动或移走原图'),h.heard)
      assert.deepEqual(c.messages[0].show,{text:'照这个来',images:pics.map(clean)})
      // 只贴图不写字。什么都没有还是不行
      await t.say('',{unit,who,show:{text:'',images:[]},status:400})
      await t.say('',{unit,who,show:{text:'',images:[pics[0].id]}}); await t.done(unit)
      const only = t.fake.heard().at(-1)
      assert.ok(only.heard.startsWith('贴的图在：'+note([pics[0]]))); assert.deepEqual(only.images,want([pics[0]]))
      // 插话带图；没收下的停下后退回来，图还在，能再发
      await t.say('演慢',{unit,who,show:{text:'先剪着'}}); await t.when('running',unit)
      const cut = await t.paste(png(11,12),unit), key = await t.say('插一张',{unit,who,show:{text:'插一张',images:[cut.id]}})
      await until(async()=>(await t.look(unit)).messages.find(m=>m.key===key)?.status==='sent','插话收下')
      assert.deepEqual(saw('插一张').images,want([cut])); await t.stop(unit)
      await t.say('演扣住',{unit,who,show:{text:'先剪着'}}); await t.when('running',unit); await wait(900)
      const [torn,back] = [await t.paste(png(19,20),unit),await t.paste(png(21,22),unit)], old = Date.now()/1000-8*86400
      const held = await t.say('没收下',{unit,who,show:{text:'没收下',images:[torn.id,back.id]}})
      fs.utimesSync(back.path,old,old); fs.unlinkSync(torn.path) // 丢了一张，另一张不受连累
      assert.deepEqual((await t.stop(unit)).held,[{key:held,show:{text:'没收下',images:[torn,back].map(clean)}}])
      assert.ok(fs.statSync(back.path).mtimeMs>Date.now()-60e3,'退回来的没有重新算天数')
      assert.deepEqual((await t.pic(back.id,unit)).sha,back.sha)
      await t.say('再发 演没新版',{unit,who,key:held,show:{text:'再发',images:[back.id]}}); await t.done(unit)
      assert.deepEqual(saw('再发').images,want([back]))
      // 改了名，图还是它的
      const [num] = unit.split('-'), to = num+'-改名'+num
      await t.edit({action:'rename',unit,newName:'改名'+num})
      assert.equal((await t.pic(pics[0].id,to)).sha,pics[0].sha)
      assert.deepEqual((await t.look(to)).messages[0].show.images,pics.map(clean))
      // 会话找不到了：前面贴过的图也告诉新会话在哪
      for (const f of fs.readdirSync(t.fake.dir+'/sessions')) fs.unlinkSync(t.fake.dir+'/sessions/'+f)
      await t.say('还记得吗 演没新版',{unit:to,who,show:{text:'还记得吗',images:[cut.id]}}); await t.done(to)
      const fresh = saw('还记得吗')
      assert.ok(fresh.heard.startsWith('接着剪这一章') && pics.every(x=>fresh.heard.includes(x.path))); assert.deepEqual(fresh.images,want([cut]))
    }
    // 没连上的重发：不带图和话，照上次的递；图没了就不发
    const lost = await t.paste(png(31,32),'1-改名1'), key = await t.say('演断网',{unit:'1-改名1',show:{text:'断网',images:[lost.id]}})
    const failed = (await t.done('1-改名1')).messages.find(m=>m.key===key)
    assert.deepEqual([failed.status,failed.show],['failed',{text:'断网',images:[clean(lost)]}])
    const again = () => t.raw('/api/chat/send',{body:{id:'many',unit:'1-改名1',requestId:key,...OPUS}})
    fs.renameSync(lost.path,lost.path+'.x')
    const no = await again()
    assert.equal(no.status,400); assert.equal((await no.json()).error,'图片找不到了，重新贴一下')
    assert.deepEqual((await t.look('1-改名1')).messages.find(m=>m.key===key).show.images,[clean(lost)]) // 丢了也照样列着
    fs.renameSync(lost.path+'.x',lost.path)
    const got = () => t.fake.log().filter(e=>e.got?.includes('演断网')), whole2 = fs.readFileSync(lost.path)
    assert.equal(got().length,1)
    assert.equal((await again()).status,200)
    assert.equal((await t.done('1-改名1')).state,'failed')
    assert.equal(got().length,2); assert.deepEqual(got()[1].images,[{type:'image/png',sha:lost.sha}])
    for (const g of got()) assert.ok(g.got.split('演断网\n\n贴的图在：「'+lost.path+'」').length===2 && g.got.split('贴的图在').length===2,g.got)
    // 文件还在、里面坏了：不递，标成没发出去，不能少了图还说发出去了
    fs.writeFileSync(lost.path,''); assert.equal((await again()).status,200)
    const bad = await t.done('1-改名1')
    assert.deepEqual([bad.state,bad.messages.find(m=>m.key===key).status,got().length],['idle','failed',2])
    const turns = () => t.fake.log().filter(e=>e.params).length, n = turns()
    await t.api('/api/chat/send',{id:'many',unit:'1-改名1',requestId:key,...GPT})
    const worse = await t.done('1-改名1')
    assert.deepEqual([worse.state,worse.messages.find(m=>m.key===key).status,turns()],['idle','failed',n])
    fs.writeFileSync(lost.path,whole2)
    await t.say('通了 演没新版',{unit:'1-改名1',key,show:{text:'通了',images:[lost.id]}}); await t.done('1-改名1')
    assert.equal(saw('通了').images[0].sha,lost.sha)
    // 已经收下的又来一遍（网络重试），图不在了也不算错
    fs.renameSync(lost.path,lost.path+'.x')
    await t.say('通了 演没新版',{unit:'1-改名1',key,show:{text:'通了',images:[lost.id]}})
    fs.renameSync(lost.path+'.x',lost.path)
    // 删掉这一章再撤销，图都在
    fs.mkdirSync(t.home+'/废纸篓')
    fs.writeFileSync(t.home+'/bin/trash','#!/bin/sh\nmv "$3" "$HOME/废纸篓/x" && printf \'{"path":"%s"}\\n\' "$HOME/废纸篓/x"\n',{mode:0o755})
    const {undoToken:token} = await t.edit({action:'delete',unit:'1-改名1',confirm:true})
    assert.ok(token && fs.existsSync(a.path)); await t.pic(a.id,'1-改名1',404); await t.pic(a.id,'2-改名2',404)
    await t.edit({action:'undo',token})
    assert.equal((await t.pic(a.id,'1-改名1')).sha,a.sha)
    // 记录里只有名字和宽高
    const raw = fs.readFileSync(t.home+'/chats.json','utf8')
    assert.ok(raw.includes(a.id) && !raw.includes('chat-images') && raw.length<20000,'记录变大了 '+raw.length)
    assert.deepEqual(JSON.parse(raw).chats[0].msgs.find(m=>m.show?.images).show.images,[b,a].map(({id,w,h})=>({id,w,h})))
    for (const s of [a.id,'chat-images']) assert.ok(!t.noise.includes(s))
  },

  async 丢会话又断网() {
    const t = await (await desk('recap',{env:{DESK_CHAT_OFFLINE:'1200'}})).up()
    await t.ready()
    const ref = await t.paste(png(16,18))
    await t.say('第一条 演没新版',{show:{text:'原来的要求',images:[ref.id]}})
    await t.done()
    for (const f of fs.readdirSync(t.fake.dir+'/sessions')) fs.unlinkSync(t.fake.dir+'/sessions/'+f)
    const key = await t.say('第一次重开 演断网',{show:{text:'继续改'}})
    assert.equal((await t.done()).state,'failed')
    await t.crash(); await t.up(); await t.ready()
    await t.say('重新递 演没新版',{key,show:{text:'继续改'}})
    assert.equal((await t.done()).state,'idle')
    const last = t.fake.heard().at(-1).heard
    assert.ok(last.includes('原来的要求') && last.includes(ref.path) && last.includes('重新递'),last)
    await t.say('再说一句 演没新版'); await t.done()
    assert.ok(!t.fake.heard().at(-1).heard.includes(ref.path))
  },
  async 清旧图() {
    const t = await (await desk('tidy')).up()
    await t.ready()
    const [used,left,recent,again] = [await t.paste(png(8,8)),await t.paste(png(9,9)),await t.paste(png(10,10)),await t.paste(png(11,11))]
    await t.say('看 演没新版',{show:{text:'看',images:[used.id]}}); await t.done()
    const age = (f,days) => {const s=Date.now()/1000-days*86400; fs.lutimesSync(f,s,s)}, room = used.path.slice(0,-used.id.length)
    const reopen = async change => {t.child.kill('SIGKILL'); await once(t.child,'exit'); change(); await t.up(); await t.ready(); await wait(300)}
    // 另一个库：有自己的记录，图被它自己的记录提到
    const libs = t.home+'/Library/Application Support/cutable/libraries', lib = name => {fs.mkdirSync(libs+'/'+name+'/chat-images/1-2',{recursive:true}); return libs+'/'+name+'/'}
    const copy = (dir,days,name=uid()+'.png') => {const f=dir+'chat-images/1-2/'+name; fs.writeFileSync(f,png(5,5)); age(f,days); return f}
    const [one,none] = [lib('one'),lib('none')]
    const kept = copy(one,30), gone = copy(one,30), alone = copy(none,30)
    const odd = [copy(one,30,'自己放的.png'),copy(one,30,uid()+'.gif'),copy(one,30,uid()+'.png.bak')], link = one+'chat-images/1-2/'+uid()+'.png'
    fs.symlinkSync(kept,link); age(link,30); fs.writeFileSync(libs+'/.DS_Store','x')
    const mention = JSON.stringify({version:1,chats:[{msgs:[],pics:[kept.split('/').at(-1)]}]})
    // 指到外面去的库、不是章节的文件夹：里面的不碰
    const far = t.home+'/外面/'; fs.mkdirSync(far+'chat-images/1-2',{recursive:true}); fs.writeFileSync(far+'chats.json',JSON.stringify({version:1,chats:[]})); fs.symlinkSync(far,libs+'/far')
    const dirs = ['未分类','a-b','1-','-2','+1-2','1-2-3','1-原图备份']
    const safe = [copy(far,30),...dirs.map(d=>{fs.mkdirSync(one+'chat-images/'+d); const f=one+'chat-images/'+d+'/'+uid()+'.png'; fs.writeFileSync(f,png(5,5)); age(f,30); return f})]
    // 有一份记录读不懂：一张都不动
    for (const x of [used,left,again]) age(x.path,8)
    age(recent.path,6)
    for (const bad of ['{坏的','{"version":1,"chats":null}','{"version":1,"chats":[{"msgs":null}]}','{"version":9,"chats":[]}']) {
      await reopen(()=>fs.writeFileSync(one+'chats.json',bad))
      for (const f of [used.path,left.path,again.path,recent.path,kept,gone,alone,...safe]) assert.ok(fs.existsSync(f),bad+' '+f)
    }
    // 都读得出来：只清掉存了超过七天、哪里都没提到的
    await reopen(()=>{fs.writeFileSync(one+'chats.json',mention); age(again.path,6.9)})
    await until(()=>!fs.existsSync(left.path) && !fs.existsSync(gone),'清掉')
    for (const f of [used.path,recent.path,again.path,kept,alone,...odd,...safe]) assert.ok(fs.existsSync(f),f)
    assert.ok(fs.lstatSync(link).isSymbolicLink())
    assert.equal((await t.pic(used.id)).sha,used.sha)
    await t.pic(left.id,undefined,404)
    assert.ok(fs.existsSync(room))
    // 所有库都挪到别处、这里只剩替身：也不清
    const moved = copy(one,30)
    await reopen(()=>{fs.renameSync(libs,t.home+'/搬走'); fs.symlinkSync(t.home+'/搬走',libs)})
    assert.ok(fs.existsSync(moved))
    // 换 Agent 时能看完整记录，超过 3000 条后最早的图和话仍在
    await reopen(()=>{
      const f = t.home+'/chats.json', v = JSON.parse(fs.readFileSync(f,'utf8')), list = v.chats[0].msgs, at = list.at(-1).at
      for (let i=1; list.length<3000; i++) list.push({key:'k'+i,kind:'agent',at:at+i,text:'嗯',agent:'claude',hide:true})
      fs.writeFileSync(f,JSON.stringify(v))
    })
    await t.say('再看 演没新版'); await t.done()
    const msgs = () => JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8')).chats[0]
    assert.ok(msgs().msgs.length>3000 && JSON.stringify(msgs().msgs).includes(used.id))
    assert.ok(fs.readFileSync((await t.look()).log,'utf8').includes('  贴的图「'+used.path+'」'))
    const extra = await t.paste(png(12,12))
    await reopen(()=>{age(used.path,30); age(extra.path,30)})
    await until(()=>!fs.existsSync(extra.path),'清掉')
    assert.ok(fs.existsSync(used.path))
  },

  async 打开速度() {
    const t = await desk('open')
    t.fake.signOut('codex')
    await t.up()
    let l = await t.ready()
    assert.deepEqual(l.agents.map(a=>a.st),['ready','login']); assert.equal(l.agents[1].models,undefined)
    await t.say('演没新版'); await t.done()
    await t.crash()
    // 第二次打开：登录 shell 卡住，也马上给出上次的结果，页面照常
    fs.writeFileSync(t.home+'/shell','#!/bin/sh\ntrap "" TERM\nsleep 71\nsleep 72\n',{mode:0o755})
    t.fake.signIn('codex'); t.fake.signOut('claude')
    await t.up()
    const from = Date.now()
    l = await t.api('/api/chat/link')
    assert.deepEqual([l.state,...l.agents.map(a=>a.st)],['ready','ready','login']); assert.deepEqual(l.last,{...OPUS,effort:null,fast:null})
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
  await t.crash()
  for (const p of t.fake.log().flatMap(e=>[e.turn && e.pid,...(e.kids||[])]).filter(Boolean)) if (alive(p) && mine(p)) {if (!failed) console.log('留下了进程 '+p); try {process.kill(p,'SIGKILL')} catch {}}
  if (!failed) fs.rmSync(t.home,{recursive:true,force:true,maxRetries:5,retryDelay:200})
}
if (failed) {console.log(all.map(t=>t.home).join('\n')); process.exit(1)}
