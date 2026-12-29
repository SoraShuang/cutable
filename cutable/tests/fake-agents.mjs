// 假的 claude 和 codex，只供测试。消息格式照 Claude Code 2.1.358、Codex 0.180.0 录下来的写。
//
//   import {fakeAgents} from './fake-agents.mjs'
//   const fake = fakeAgents(home, {bin: home+'/bin', pace: 1})   // 往 bin（测试时的 DESK_BIN）里放 claude 和 codex
//   node cutable/tests/fake-agents.mjs install <home> [bin]      // 同上，给脚本用
//
// 话里写上这几个词，就演那一种情形（可以写几个）：
//   演慢      一直剪，每 2 秒看一次插话。停得下来
//   演扣住    一直剪，插话始终不收
//   演没新版  只说话，不存新版本
//   演额度  演没登录  演断网  演崩溃  演联网超时、演命令超时（Codex）
//   演停不下  不理会中断，也不理会 SIGTERM
//   演子进程  带着几个子进程，其中一个自成一组，一个已经脱离父进程
//   演后台    先说一句，渲染留在后台。Claude 跑完自己接着说，Codex 跑完不再说话
//   演挂着    先存一版，说完话，留一个不会自己结束的命令，还有一个连 CLI 自己都不知道的
//   演占用    同上，不过后台那个一直用 CPU，约 5 秒后自己结束
//   演不回执  话照听，但不说收下了（以后的版本可能这样）
//   演没赶上  插话时说这一段已经完了，只有 Codex 有
//   演子没完  主 Agent 说完了，子 Agent 晚 12 秒才完，只有 Codex 有
//   子 Agent 的话每一轮都会混进来，不用另写
// 思考强度选 persistent（照真的录的）：存一版，专门跟人说一句，睡 50 秒，醒了再存一版才结束。
// 睡的时候插话会马上叫醒它，答完接着睡。话里写「演一直睡」就一直不醒。
// 都不写：应一声，说两句途中的话，约 5 秒后存出新版本，再说一句结果。
//
// 状态都在 <home>/.fake-agents：log.jsonl 记下每次启动的参数、环境和收到的原话；
// claude.out、codex.out 存在就是没登录；config.json 里 pace 越小越快，login:'wait' 是登录一直不完成，
// tier 是 Codex 自己设置里的速度（priority 就是快速），tier:'old' 是老版本，不会答这个。
// mcp 是用户在 Codex 里自己配的 MCP 名字；loose:true 是不听话的版本，说好只读却还带着别的工具。
// version、plan 按 {claude,codex} 给：--version 说什么，是哪种套餐；key:{claude:true} 是用 API 密钥登录。
import {execFileSync, spawn} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import net from 'node:net'
import {fileURLToPath} from 'node:url'

const self = fileURLToPath(import.meta.url)
const isDir = p => {try {return fs.lstatSync(p).isDirectory()} catch {return false}}
const readJson = (p, or) => {try {return JSON.parse(fs.readFileSync(p,'utf8'))} catch {return or}}
const sha = raw => createHash('sha256').update(raw).digest('hex')
const temporary = p => /^(\/private)?\/(tmp|var\/folders)\/./.test(p)

// 真的查登录状态时会带出来的私人信息，哪儿都不该出现。
export const PRIVATE = {email:'fake@example.com',orgId:'0f0f0f0f-1111-4222-8333-444444444444',orgName:'某某的组织',userId:'user-fake-5678',workspaceName:'某某的工作区'}

export function fakeAgents(home, {bin=home, pace=1, login, only=['claude','codex']}={}) {
  if (!temporary(home) || !temporary(bin)) throw Error('假 CLI 只放进临时目录')
  const dir = home+'/.fake-agents', q = s => "'"+s.replaceAll("'","'\\''")+"'"
  fs.mkdirSync(dir+'/sessions',{recursive:true})
  fs.mkdirSync(bin,{recursive:true})
  const set = o => fs.writeFileSync(dir+'/config.json',JSON.stringify({...readJson(dir+'/config.json',{}),...o}))
  set({pace,login})
  for (const name of only) fs.writeFileSync(bin+'/'+name,`#!/bin/sh\nexec ${q(process.execPath)} ${q(self)} ${name} "$@"\n`,{mode:0o755})
  const log = () => {try {return fs.readFileSync(dir+'/log.jsonl','utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l))} catch {return []}}
  return {
    dir, set, log,
    starts: name => log().filter(e=>e.argv && (!name || e.name===name) && e.turn),  // 真正开剪的进程
    heard: () => log().filter(e=>e.heard!=null),                                    // CLI 收到的原话
    signOut: name => fs.writeFileSync(dir+'/'+name+'.out',''),
    signIn: name => fs.rmSync(dir+'/'+name+'.out',{force:true}),
  }
}

// 和 v2 存版本的结果一样：.v2 里两份记录，加一个 refs/tags/vN。
export function saveVersion(project, text='改好了') {
  if (!temporary(fs.realpathSync(path.dirname(project)))) throw Error('只往临时目录里存版本')
  const git = (args,input) => execFileSync('git',args,{cwd:project,input,stdio:['pipe','pipe','ignore']}).toString().trim()
  const put = (rel,data) => {const f=path.join(project,rel); fs.mkdirSync(path.dirname(f),{recursive:true}); fs.writeFileSync(f,data)}
  fs.mkdirSync(path.join(project,'.v2'),{recursive:true})
  if (!isDir(path.join(project,'.git'))) git(['init','-q','-b','main'])
  const last = git(['for-each-ref','--format=%(refname:short)','refs/tags']).split('\n').map(x=>+x.slice(1)||0)
  const version = 'v'+(Math.max(0,...last)+1), render = 'out/final.mp4', film = path.join(project,render)
  if (!fs.existsSync(film)) put(render,'fake film')
  const raw = fs.readFileSync(film), sha256 = createHash('sha256').update(raw).digest('hex')
  put('.v2/objects/'+sha256.slice(0,2)+'/'+sha256.slice(2),raw)
  const files = {'commit.json':{version,render,message:text,model:'claude-opus-5-6',prompts:[],saved_at:new Date().toISOString(),changes:[]},
    'assets.json':{[render]:{sha256,size:raw.length}}}
  const lines = Object.entries(files).map(([name,value])=>{
    put('.v2/'+name,JSON.stringify(value))
    return '100644 blob '+git(['hash-object','-w','--stdin'],JSON.stringify(value))+'\t'+name+'\n'})
  const tree = git(['mktree'],'040000 tree '+git(['mktree'],lines.join(''))+'\t.v2\n')
  git(['update-ref','refs/tags/'+version,tree])
  return version
}

function play(name, argv) {
  const home = process.env.HOME || '', dir = home+'/.fake-agents'
  if (!temporary(home) || !isDir(dir)) {process.stderr.write('假 CLI 只能在临时 HOME 里跑\n'); process.exit(9)}
  const conf = readJson(dir+'/config.json',{}), pace = conf.pace ?? 1
  const log = o => fs.appendFileSync(dir+'/log.jsonl',JSON.stringify({at:Date.now(),pid:process.pid,name,...o})+'\n')
  const out = () => fs.existsSync(dir+'/'+name+'.out')
  const cmd = argv.slice(0,2).join(' ')

  if (argv[0]==='--version') {
    log({ask:'version'})
    return console.log(conf.version?.[name] || (name==='claude' ? '2.1.358 (Claude Code)' : 'codex-cli 0.180.0'))
  }
  if (cmd==='auth status') {
    const {email,orgId,orgName} = PRIVATE
    log({ask:'account'})
    console.log(JSON.stringify(out() ? {loggedIn:false,authMethod:'none',apiProvider:'firstParty'} : {loggedIn:true,authMethod:conf.key?.claude ? 'api_key' : 'claude.ai',apiProvider:'firstParty',email,orgId,orgName,subscriptionType:conf.plan?.claude ?? 'max',storedLoginOrganizationUuid:orgId},null,2))
    return process.exit(out() ? 1 : 0)
  }
  if (cmd==='login status') {
    console.error(out() ? 'Not logged in' : 'Logged in using ChatGPT')
    return process.exit(out() ? 1 : 0)
  }
  if (cmd==='auth login' || argv[0]==='login') {
    log({login:true})
    console.log(name==='claude' ? 'Opening browser to sign in…' : 'Starting local login server on http://localhost:1455.')
    return setTimeout(()=>{ // 就当在浏览器里点完了
      if (conf.login==='wait') return
      fs.rmSync(dir+'/'+name+'.out',{force:true})
      console.log(name==='claude' ? 'Login successful.' : 'Successfully logged in')
      process.exit(0)
    }, conf.login==='wait' ? 2**30 : 3000*pace)
  }

  // ---------- 演一轮 ----------
  const send = o => process.stdout.write(JSON.stringify(o)+'\n')
  const kids = []
  let queue = [], live = null, timers = [], session = null, deaf = false
  const sessionFile = id => dir+'/sessions/'+id+'.json'
  const later = (ms,fn) => timers.push(setTimeout(fn,ms*pace))
  const quiet = () => {timers.forEach(clearTimeout); timers = []}
  const known = () => session && readJson(sessionFile(session),{})
  const remember = o => fs.writeFileSync(sessionFile(session),JSON.stringify({...known(),...o}))
  function begin() {
    const {CUTABLE_TOKEN:token,...env} = process.env
    const leaked = !!token && argv.some(a=>a.includes(token))
    log({turn:true,argv:leaked ? [] : argv,leaked,cwd:process.cwd(),env,session})
  }
  function hear(m) { // 收下一句
    log({heard:m.text,id:m.id,session,...(m.images?.length && {images:m.images})})
    let best = ''
    for (const hit of m.text.matchAll(/\/[^\n「」]+/g)) {
      let p = hit[0].trim()
      while (p.length>1 && !isDir(p)) p = path.dirname(p)
      if (p.startsWith(process.cwd()+'/') && p.length>best.length) best = p
    }
    while (['原片','素材'].includes(path.basename(best))) best = path.dirname(best)
    const s = known()
    remember({turns:(s.turns||0)+1,...(best && {dir:best,ino:fs.statSync(best).ino})})
  }
  function project() { // 工程在哪，从话里提到的路径找。章节改过名就按编号认
    const s = known(), root = process.cwd()
    let at = isDir(s.dir||'') && fs.statSync(s.dir).ino===s.ino ? s.dir : ''
    const sub = d => fs.readdirSync(d).map(n=>path.join(d,n)).filter(isDir)
    if (!at && s.ino) at = sub(root).flatMap(d=>[d,...sub(d)]).find(d=>fs.statSync(d).ino===s.ino) || ''
    if (!at) return null
    return [at,...sub(at)].find(p=>isDir(path.join(p,'.v2'))) || path.join(at,'剪辑工程')
  }
  function family() { // 一个跟着我，一个自成一组，一个脱离出去、父进程已经没了
    const trap = deaf ? 'trap "" TERM; ' : ''
    const a = spawn('/bin/sh',['-c',trap+'sleep 611 & wait; sleep 611'],{stdio:'ignore'})
    const b = spawn('/bin/sh',['-c',trap+'sleep 612 & wait; sleep 612'],{stdio:'ignore',detached:true})
    kids.push(a.pid,b.pid)
    const c = spawn('/bin/sh',['-c','sleep 2; sleep 613 & echo $!; sleep 1.2'],{stdio:['ignore','pipe','ignore'],detached:true})
    c.stdout.once('data',d=>{kids.push(+d); log({kids})})
    log({kids})
  }
  const has = w => live.words.includes('演'+w)
  function turn(m, act) { // act：两种 CLI 各自怎么说话
    live = {words:m.text,act}
    if (conf.tree && conf.offline===name) return act.offline()
    if (conf.tree) return controlled(m,act)
    deaf ||= has('停不下')
    if (deaf) process.on('SIGTERM',()=>{})
    if (has('没登录')) {fs.writeFileSync(dir+'/'+name+'.out',''); return later(300,act.auth)}
    if (out()) return later(100,act.auth)
    if (has('断网')) return act.offline()
    act.accept(m)
    later(600,()=>{
      act.say('收到，马上改。')
      if (act.timeout && (has('联网超时') || has('命令超时'))) return act.timeout(has('联网超时'))
      if (has('额度')) return later(900,act.quota)
      if (has('崩溃')) return later(900,()=>{log({crash:true}); process.exit(1)})
      if (has('子进程') || has('停不下')) family()
      act.tool('npx remotion render')
      if (has('挂着') || has('占用')) return later(1500,()=>{
        take()
        const at = !has('没新版') && project(), busy = has('占用'), node = "'"+process.execPath+"'", nap = 'setInterval(()=>{},1e6)'
        if (at) saveVersion(at)
        act.background(true)
        const a = spawn(process.execPath,['-e',busy ? 'for(const end=Date.now()+5000;Date.now()<end;);' : nap],{detached:true,stdio:'ignore'})
        const b = spawn('/bin/sh',['-c',node+" -e '"+nap+"' >/dev/null 2>&1 & echo $!"],{detached:true,stdio:['ignore','pipe','ignore']})
        kids.push(a.pid); b.stdout.once('data',d=>{kids.push(+d); log({kids})})
        act.say('先存了一版，还在渲染。'); act.done()
        const job = live
        live = null
        if (busy) a.once('exit',()=>{
          act.background(false)
          if (!act.wake) return
          live = job; act.wake(); act.say('渲染好了。'); act.done()
        })
      })
      if (has('慢') || has('扣住') || has('子进程') || has('停不下')) {
        const look = () => {if (!has('扣住')) take(); later(2000,look)}
        return later(2000,look)
      }
      later(1000,()=>{take(); act.say('正在渲染，稍等。这一句特别长，专门用来检查途中的话不会跑到页面上去：'+'正在处理第三段的停顿和字幕，'.repeat(5)); act.tool('ffprobe out/final.mp4')})
      if (has('后台')) return later(2000,()=>{
        act.background(true); act.say('在后台渲染，好了告诉你。'); act.done()
        const job = live
        later(3000,()=>{
          live = job
          if (!act.wake) {const at=project(); if(at) saveVersion(at); live=null; return act.background(false)}
          act.background(false); act.wake(); finish()
        })
      })
      later(4300,finish)
    })
  }
  // tree 测试通过临时 HOME 里的套接字安排每一步。插话照常走 CLI，工具由假 CLI 真发请求。
  function controlled(m,act) {
    act.accept(m)
    const token = process.env.CUTABLE_TOKEN
    const url = argv.join(' ').match(/http:\/\/127\.0\.0\.1:\d+\/agent\/mcp/)?.[0]
    const socket = net.connect(dir+'/tree.sock')
    const reply = o => socket.write(JSON.stringify(o)+'\n')
    reply({pid:process.pid,url,token,session,text:m.text,name})
    const pump = setInterval(take,30)
    timers.push(pump)
    socket.on('error',()=>process.exit(1))
    socket.on('close',()=>clearInterval(pump))
    readline.createInterface({input:socket}).on('line',async line=>{
      const {id,rpc,steps,finish,crash} = JSON.parse(line)
      try {
        if (rpc) {
          if (!url || url!==conf.tree+'/agent/mcp' || !token) throw Error('CLI 没拿到预期工具地址或口令')
          const r = await fetch(url,{method:'POST',redirect:'error',headers:{authorization:'Bearer '+token,
            'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify(rpc)})
          return reply({id,status:r.status,data:await r.json()})
        }
        if (crash) return socket.end(JSON.stringify({id})+'\n',()=>process.exit(1))
        if (steps) {
          for (let i=1;i<=steps;i++) {
            if (act.files) act.tool('echo hidden_command','检查素材 '+i)
            else act.say('检查素材 '+i)
          }
          if (act.files) act.files()
          else act.tool('echo hidden_command')
        }
        if (finish) {
          clearInterval(pump)
          take()
          act.say(finish)
          act.done()
        }
        reply({id})
      } catch (e) {reply({id,error:e.message})}
    })
  }
  function finish() {
    take()
    const at = !has('没新版') && project(), v = at && saveVersion(at)
    live.act.say(v ? '改好了，存成 '+v.toUpperCase()+'。开头紧了 3 秒，字幕也对上了。' : '看完了，这次不用改。')
    const sub = has('子没完') && live.act.sub
    if (sub) {sub(true); log({sub:true}); later(12000,()=>sub(false))}
    live.act.done()
  }
  const take = () => {for (const m of queue.splice(0)) live.act.accept(m)}
  const io = {conf,pace,project,begin,hear,turn,quiet,later,log,send,kids,out,
    get queue() {return queue}, set queue(q) {queue=q}, get live() {return live}, set live(x) {live=x},
    get session() {return session}, set session(id) {session=id}, get deaf() {return deaf}, exists: id => fs.existsSync(sessionFile(id))}
  const lines = readline.createInterface({input:process.stdin})
  const on = (name==='claude' ? claude : codex)(argv, io)
  lines.on('line',l=>on(JSON.parse(l)))
  lines.on('close',()=>{if (!deaf) io.bye()})
}

// ---------- Claude Code ----------
function claude(argv, io) {
  const arg = k => {const i=argv.indexOf(k); return i<0 ? null : argv[i+1]}
  const model = arg('--model') || 'opus', uid = randomUUID
  const chat = argv.includes('--input-format')
  const E = ['low','medium','high','xhigh','max'], info = (value,displayName,resolvedModel,more) => ({value,resolvedModel,displayName,description:displayName,supportsEffort:true,supportedEffortLevels:E,...more})
  const models = [info('default','Default (recommended)','claude-opus-5-6'),info('opus','Opus 5.6','claude-opus-5-6'),info('fable','Fable 5.2','claude-fable-5-2'),
    info('sonnet','Sonnet 5.6','claude-sonnet-5-6'),{value:'haiku',resolvedModel:'claude-haiku-5-5',displayName:'Haiku 5.5',description:'Haiku 5.5'},info('claude-opus-5-5','Opus 5.5','claude-opus-5-5',{overflow:true})]
  if (!chat) {process.stderr.write('Error: 假 claude 只会 stream-json\n'); process.exit(1)}
  if (arg('--resume') && !io.exists(arg('--resume'))) {
    const why = 'No conversation found with session ID: '+arg('--resume')
    process.stderr.write(why+'\n')
    io.send({type:'result',subtype:'error_during_execution',is_error:true,num_turns:0,session_id:arg('--resume'),errors:[why]})
    process.exit(1)
  }
  io.session = arg('--resume') || arg('--session-id') || uid()
  const ev = o => io.send({...o,uuid:o.uuid||uid(),session_id:io.session})
  const life = (id,state) => ev({type:'command_lifecycle',command_uuid:id,state})
  const init = () => ev({type:'system',subtype:'init',cwd:process.cwd(),tools:argv.includes('--strict-mcp-config') && arg('--tools')==='' ? ['mcp__cutable__arrange_files','mcp__cutable__look_files',...(io.conf.loose ? ['Bash'] : [])] : ['Bash'],model:'claude-'+model,permissionMode:argv.includes('--dangerously-skip-permissions')?'bypassPermissions':'default',claude_code_version:'2.1.358',capabilities:['interrupt_receipt_v1','interrupt_cancel_queued_v1']})
  const assistant = (content,more) => ev({type:'assistant',message:{model:'claude-'+model,id:'msg_'+uid(),type:'message',role:'assistant',content:[content],stop_reason:null},parent_tool_use_id:null,...more})
  const result = o => ev({type:'result',subtype:'success',is_error:false,num_turns:1,result:'',terminal_reason:'completed',queued_turn_count:0,...o})
  let mine = [], last = '', begun = false, closed = false, task = null, woke = false
  const act = {
    accept(m) {mine.push(m.id); io.hear(m); if (!m.text.includes('演不回执')) ev({type:'user',message:{role:'user',content:[{type:'text',text:m.text}]},parent_tool_use_id:null,uuid:m.id,isReplay:true})},
    say(text) {last = text; assistant({type:'text',text})},
    files() {
      for (const name of ['Read','Edit']) assistant({type:'tool_use',id:'toolu_'+uid(),name,input:{file_path:process.cwd()+'/脚本.md'}})
    },
    tool(command,description=command) {
      const id = 'toolu_'+uid()
      assistant({type:'tool_use',id,name:'Bash',input:{command,description}})
      assistant({type:'text',text:'（子任务的话，不该出现）'},{parent_tool_use_id:id})
      ev({type:'rate_limit_event',rate_limit_info:{status:'allowed',resetsAt:Math.floor(Date.now()/1000)+7200,rateLimitType:'five_hour'}})
      ev({type:'system',subtype:'task_started',task_id:uid().slice(0,8),tool_use_id:id,description:command,is_backgrounded:false,task_type:'local_bash'})
    },
    background(on) {task = on ? uid().slice(0,9) : null; ev({type:'system',subtype:'background_tasks_changed',tasks:on ? [{task_id:task,task_type:'local_bash',description:'npx remotion render',start_time:Date.now()}] : []})},
    wake() {woke = true; init()},
    done() {result({result:last,...(woke && {origin:{kind:'task-notification',producer:'session-task'}})}); woke = false; ended('completed')},
    auth() {
      act.accept(first)
      assistant({type:'text',text:'Not logged in · Please run /login'},{error:'authentication_failed',is_api_error_message:true,api_error:'no_credential'})
      result({is_error:true,terminal_reason:'api_error',api_error:'no_credential',result:'Not logged in · Please run /login'}); ended('cancelled')
    },
    quota() {
      const at = Math.floor(Date.now()/1000)+7200
      ev({type:'rate_limit_event',rate_limit_info:{status:'rejected',resetsAt:at,rateLimitType:'five_hour'}})
      assistant({type:'text',text:"You've hit your limit · resets 5pm"},{error:'rate_limit',is_api_error_message:true})
      result({is_error:true,terminal_reason:'api_error',api_error_status:429,result:"You've hit your limit · resets 5pm"}); ended('cancelled')
    },
    offline() { // 连上之前不回放，所以这句还不算收下
      let n = 0
      const again = () => {ev({type:'system',subtype:'api_retry',attempt:++n,max_retries:10,retry_delay_ms:500*2**n,error_status:null,error:'unknown'}); io.later(500*2**n,again)}
      again()
    },
  }
  let first = null
  function start(m) {
    if (!begun) {begun = true; io.begin(); process.stderr.write('Your login expires in 3 days. Run /login to renew.\nError: 只是提醒\n')} // stderr 上的话不算出错
    first = m; mine = []; life(m.id,'started'); init(); io.turn(m,act)
  }
  function ended(state) {
    for (const id of mine) life(id,state)
    if (task) return
    io.live = null
    const m = io.queue.shift()
    if (m) return start(m)          // 还有排着的，自己接着跑下一轮
    if (closed) process.exit(0)
  }
  io.bye = () => {closed = true; if (!io.live && !task) setTimeout(()=>process.exit(0),100)} // 手上有活时，关掉 stdin 也会干完才走
  return e => {
    if (e.type==='user') {
      const list = e.message.content, pics = list.filter(c=>c.type==='image')
      if (list.at(-1).type!=='text' || pics.some(c=>c.source.type!=='base64')) throw Error('图片内容块不对')
      const m = {id:e.uuid,text:list.at(-1).text,images:pics.map(c=>({type:c.source.media_type,sha:sha(Buffer.from(c.source.data,'base64'))}))}
      io.log({got:m.text,images:m.images}) // 递到了，不一定收下
      life(m.id,'queued')
      if (io.live) io.queue.push(m); else start(m)
    } else if (e.type==='control_request') {
      const ok = response => io.send({type:'control_response',response:{subtype:'success',request_id:e.request_id,response}}), r = e.request
      if (r.subtype==='initialize') return ok({commands:[],agents:[],models,account:{},pid:process.pid})
      if (r.subtype!=='interrupt') return io.send({type:'control_response',response:{subtype:'error',request_id:e.request_id,error:'Unsupported control request subtype: '+r.subtype}})
      if (io.deaf) return
      const dropped = r.cancel_queued ? io.queue.splice(0).map(m=>m.id) : []
      for (const id of dropped) life(id,'cancelled')
      ok({still_queued:io.queue.map(m=>m.id),...(r.cancel_queued && {cancelled:dropped})})
      if (!io.live && !task) return
      io.quiet(); task = null
      ev({type:'user',message:{role:'user',content:[{type:'text',text:'[Request interrupted by user for tool use]'}]},parent_tool_use_id:null})
      result({subtype:'error_during_execution',is_error:true,result:undefined,terminal_reason:'aborted_tools',errors:['[ede_diagnostic]']})
      ended('cancelled')
    }
  }
}

// ---------- Codex app-server ----------
function codex(argv, io) {
  if (argv[0]!=='app-server') {process.stderr.write('假 codex 只会 app-server\n'); process.exit(1)}
  const uid = randomUUID, eff = (...l) => l.map(reasoningEffort=>({reasoningEffort,description:reasoningEffort}))
  const model = (id,displayName,def,more) => ({id,model:id,displayName,description:displayName,hidden:false,isDefault:false,supportedReasoningEfforts:eff('low','medium','high','xhigh','max','ultra'),defaultReasoningEffort:def,
    additionalSpeedTiers:['fast'],serviceTiers:[{id:'priority',name:'Fast',description:'Fastest responses'}],defaultServiceTier:null,...more})
  const data = [model('gpt-6.3-astra','GPT-6.3-Astra','medium',{isDefault:true,supportedReasoningEfforts:eff('low','medium','high','xhigh','max','ultra','persistent')}),model('gpt-6.1-terra','GPT-6.1 Terra','low',{additionalSpeedTiers:[],serviceTiers:[]}),model('gpt-6-luna','GPT-6-Luna','medium',{supportedReasoningEfforts:eff('low','medium','swift','high')}),model('codex-auto','Auto','low',{hidden:true})]
  const note = (method,params) => io.send({method,params,emittedAtMs:Date.now()})
  let turnId = null, first = null, last = null, task = null, side = null
  const ids = () => ({threadId:io.session,turnId})
  const item = o => {const x={id:uid(),startedAtMs:Date.now(),completedAtMs:null,...o}; note('item/started',{item:x,...ids()}); note('item/completed',{item:{...x,completedAtMs:Date.now()},...ids()})}
  const completed = (status,error=null) => {
    const id = turnId
    turnId = null; io.live = null; io.queue = []
    note('thread/status/changed',{threadId:io.session,status:{type:'idle'}})
    note('turn/completed',{threadId:io.session,turn:{id,items:[],status,error}})
  }
  const act = {
    accept(m) {io.hear(m); item({type:'userMessage',...(!m.text.includes('演不回执') && {clientId:m.id}),content:[{type:'text',text:m.text,text_elements:[]}]})},
    say(text) {item({type:'reasoning',summary:[],content:[]}); item({type:'agentMessage',text,phase:'commentary'})},
    background(on) { // 只开始、不结束的命令；等它跑完才补上结束
      if (on) task = uid()
      note('item/'+(on ? 'started' : 'completed'),{item:{type:'commandExecution',id:task,command:"/bin/zsh -lc 'npx remotion render'",status:on ? 'inProgress' : 'completed',exitCode:on ? null : 0},threadId:io.session,turnId:last})
    },
    tool(command) {
      const sub = uid() // 子 Agent 是另一个 thread，也发同样的消息
      note('item/completed',{item:{type:'agentMessage',id:uid(),text:'（子任务的话，不该出现）',phase:'final_answer'},threadId:sub,turnId:uid()})
      note('turn/completed',{threadId:sub,turn:{id:uid(),items:[],status:'completed',error:null}})
      item({type:'commandExecution',command:"/bin/zsh -lc '"+command+"'",status:'completed',exitCode:0})
      note('account/rateLimits/updated',{rateLimits:{limitId:'codex',primary:{usedPercent:12,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+7200}}})
    },
    timeout(network) {
      const message = network ? 'workspace routing discovery timed out' : 'command timed out after 30000 ms'
      completed('failed',{message,codexErrorInfo:'other',additionalDetails:null})
    },
    done() {completed('completed')},
    sub(on) { // 子 Agent 自己的那一段
      if (on) side = uid()
      note(on ? 'turn/started' : 'turn/completed',{threadId:side,turn:{id:side,items:[],status:on ? 'inProgress' : 'completed',error:null}})
    },
    auth() {
      act.accept(first)
      let n = 1
      const again = () => {
        if (++n>5) return completed('failed',{message:'unexpected status 401 Unauthorized',codexErrorInfo:{httpConnectionFailed:{httpStatusCode:401}},additionalDetails:null})
        note('error',{error:{message:'Reconnecting... '+n+'/5',codexErrorInfo:{responseStreamDisconnected:{httpStatusCode:401}},additionalDetails:'unexpected status 401 Unauthorized'},willRetry:true,...ids()})
        io.later(12000,again)
      }
      again()
    },
    quota() {
      const error = {message:"You've hit your usage limit.",codexErrorInfo:'usageLimitExceeded',additionalDetails:null}
      note('account/rateLimits/updated',{rateLimits:{limitId:'codex',primary:{usedPercent:100,windowDurationMins:300,resetsAt:Math.floor(Date.now()/1000)+7200}}})
      note('error',{error,willRetry:false,...ids()}); completed('failed',error)
    },
    offline() {
      act.accept(first)
      const again = () => {note('error',{error:{message:'Reconnecting... waiting for network',codexErrorInfo:{responseStreamDisconnected:{httpStatusCode:null}},additionalDetails:'Connection refused'},willRetry:true,...ids()}); io.later(3000,again)}
      again()
    },
  }
  // persistent 那一档。它一直在同一段里，睡着也算；专门跟人说的话带着 delivery:'async'。
  const tell = text => item({type:'agentMessage',text,phase:'final_answer',delivery:'async',questions:null})
  let nap = null
  function sleep(ms, then) {
    const x = {type:'sleep',id:'call_'+uid(),durationMs:Math.round(ms),startedAtMs:Date.now(),completedAtMs:null}
    note('item/started',{item:x,...ids()})
    nap = () => {
      io.quiet(); nap = null
      note('item/completed',{item:{...x,completedAtMs:Date.now()},...ids()})
      const left = ms-(Date.now()-x.startedAtMs)/io.pace
      if (!io.queue.length) return then()
      for (const m of io.queue.splice(0)) {act.accept(m); tell('看到了：'+m.text)}
      io.later(500,()=>sleep(Math.max(left,500),then))
    }
    io.later(ms,()=>nap())
  }
  function long(m) {
    const save = () => {const at=io.project(); if (at) saveVersion(at)}, done = text => {item({type:'agentMessage',text,phase:'final_answer',delivery:null}); completed('completed')}
    io.live = {words:m.text,act}
    act.accept(m)
    io.later(600,()=>{
      act.say('我先看一眼素材。'); act.say('（自言自语，不该马上出现）'); save(); act.tool('v2 save')
      tell('先出了第一版，接着修字幕。')
      io.later(2000,()=>sleep(m.text.includes('演一直睡') ? 36e5 : 50000,()=>{save(); act.tool('v2 save'); act.say('（又自言自语）'); io.later(300,()=>done('都好了，一共两版。'))}))
    })
  }
  let sandbox = null, opts = null
  const opened = p => {opts = p.config; sandbox = {type:p.sandbox==='read-only' ? 'readOnly' : 'dangerFullAccess'}; io.log({open:{sandbox:p.sandbox,approvalPolicy:p.approvalPolicy,config:p.config??null,resume:!!p.threadId}})}
  io.bye = () => process.exit(0) // 关掉 stdin，手上的活也一起停
  const err = (id,code,message) => io.send({error:{code,message},id})
  return ({id,method,params:p={}}) => {
    const ok = result => io.send({id,result})
    const text = () => p.input.filter(x=>x.type==='text').map(x=>x.text).join('')
    const images = () => p.input.filter(x=>x.type==='localImage').map(x=>({path:x.path,sha:sha(fs.readFileSync(x.path))}))
    switch (method) {
      case 'initialized': return
      case 'initialize': return ok({userAgent:'fake/0.180.0',codexHome:process.env.HOME+'/.codex',platformFamily:'unix',platformOs:'macos'})
      case 'account/read':
        io.log({ask:'account'})
        return ok({account:io.out() ? null : io.conf.key?.codex ? {type:'apiKey'} : {type:'chatgpt',email:PRIVATE.email,planType:io.conf.plan?.codex ?? 'pro',workspaceName:PRIVATE.workspaceName},userId:PRIVATE.userId,requiresOpenaiAuth:true})
      case 'model/list': return ok({data,nextCursor:null})
      case 'config/read':
        if (io.conf.tier==='old') return err(id,-32601,'method not found: '+method)
        return ok({config:{model:'gpt-6.3-astra',model_reasoning_effort:'high',profile:null,service_tier:io.conf.tier ?? null,mcp_servers:Object.fromEntries([...(io.conf.mcp||[]),'cutable'].map(k=>[k,{}]))},origins:{},layers:null})
      case 'thread/start':
        io.session = uid()
        opened(p)
        ok({thread:{id:io.session,cwd:p.cwd},model:p.model,cwd:p.cwd,sandbox})
        return note('thread/started',{thread:{id:io.session}})
      case 'thread/resume':
        if (!io.exists(p.threadId)) return err(id,-32600,'no rollout found for thread id '+p.threadId)
        io.session = p.threadId
        opened(p)
        return ok({thread:{id:io.session,cwd:p.cwd},model:p.model,cwd:p.cwd,sandbox})
      case 'mcpServerStatus/list':
        if (p.threadId!==io.session) return err(id,-32600,'thread not found')
        return ok({data:[...(io.conf.mcp||[]),'cutable'].map(name=>{
          const off = opts?.[`mcp_servers.${name}.enabled`]===false && !io.conf.loose
          return {name,runtimeStatus:off ? 'disabled' : 'connected',tools:off ? {} : {some:{}}}}),nextCursor:null})
      case 'turn/start':
        if (!io.session || p.threadId!==io.session) return err(id,-32600,'thread not found')
        last = turnId = uid(); first = {id:p.clientUserMessageId,text:text(),images:images()}
        io.log({params:{...p,input:undefined}}); io.begin()
        ok({turn:{id:turnId,items:[],status:'inProgress',error:null}})
        note('turn/started',{threadId:io.session,turn:{id:turnId,items:[],status:'inProgress',error:null}})
        return !io.conf.tree && p.effort==='persistent' ? long(first) : io.turn(first,act)
      case 'turn/steer':
        if (!turnId || text().includes('演没赶上')) return err(id,-32600,'no active turn to steer')
        if (p.expectedTurnId!==turnId) return err(id,-32600,'expected active turn id mismatch')
        io.log({steer:{...p,input:undefined}})
        io.queue.push({id:p.clientUserMessageId,text:text(),images:images()})
        ok({turnId})
        return nap?.()
      case 'turn/interrupt':
        if (io.deaf) return
        ok({})
        if (!turnId) return
        io.quiet(); nap = null
        return completed('interrupted') // 它带起来的命令还活着，真的也是这样
      default: return err(id,-32601,'method not found: '+method)
    }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1])===self) {
  const [name,...argv] = process.argv.slice(2)
  if (name==='install') console.log(fakeAgents(argv[0],{bin:argv[1]||argv[0]}).dir)
  else if (name==='claude' || name==='codex') play(name,argv)
  else {console.error('用法见文件开头'); process.exit(2)}
}
