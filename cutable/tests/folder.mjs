// 「打开文件夹」的全部检查：假工程、临时 HOME、独立端口、小磁盘映像，不开窗口。各组同时跑。
// node cutable/tests/folder.mjs [组名…]      先 cargo build --release
import assert from 'node:assert/strict'
import {spawn, execFile, execFileSync} from 'node:child_process'
import {createHash, randomBytes, randomInt, randomUUID} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {fakeAgents} from './fake-agents.mjs'

const exe = process.env.CUTABLE_EXE || fileURLToPath(new URL('../target/release/cutable',import.meta.url))
const sh = promisify(execFile), MB = 1<<20
const until = async (fn, label, ms=20000) => {
  for (const end=Date.now()+ms; Date.now()<end; await wait(30)) {const x=await fn(); if (x) return x}
  throw Error('等不到：'+label)
}
const freePort = async () => {const s=net.createServer().listen(0,'127.0.0.1'); await once(s,'listening'); const {port}=s.address(); s.close(); await once(s,'close'); return port>4500 ? port : freePort()}
const OLD = new Date('2026-03-04T05:06:07.891Z')
const put = (file, data='x', {mode,at=OLD}={}) => {
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,data)
  if (mode) fs.chmodSync(file,mode)
  fs.utimesSync(file,at,at)
}
// 名字、大小、日期、权限、内容、快捷方式指哪，都算进来。原来的那份连编号和改动时间也要一样。
const print = (dir, strict) => {
  const out = {}
  const walk = at => {
    for (const name of fs.readdirSync(dir+at).sort()) {
      const p = at+'/'+name, s = fs.lstatSync(dir+p,{bigint:true}), kind = Number(s.mode)&0o170000
      const row = out[p] = [kind,...(strict ? [s.ino,s.ctimeNs,s.mode,s.mtimeNs,s.flags] : [])].map(String)
      if (s.isSymbolicLink()) row.push(fs.readlinkSync(dir+p))
      if (s.isFile()) {
        row.push(String(s.size),String(s.mtimeNs),String(s.mode))
        try {row.push(createHash('sha1').update(fs.readFileSync(dir+p)).digest('hex'))} catch (e) {row.push(e.code)}
      }
      if (s.isDirectory()) try {walk(p)} catch (e) {row.push(e.code)}
    }
  }
  walk('')
  return out
}
const parts = dir => Object.keys(print(dir)).filter(p=>/\/\.cutable-.*\.part$/.test(p))

const all = []
async function desk(name, env={}) {
  const home = fs.mkdtempSync('/private/tmp/cutable-folder-'+name+'-'), root = home+'/root', bin = home+'/bin', from = home+'/外面'
  for (const p of [root+'/12-01 旧的/1-开头/原片',bin,from,home+'/废纸篓']) fs.mkdirSync(p,{recursive:true})
  fs.writeFileSync(home+'/videos.json',JSON.stringify([{id:'old',title:'旧的',folder:'12-01 旧的'}]))
  fs.writeFileSync(bin+'/trash','#!/bin/sh\n[ "$1" = -s ] || exit 1\nshift\nfor f; do mv "$f" "$HOME/废纸篓/" || exit 1; done\n',{mode:0o755})
  const port = await freePort(), origin = 'http://127.0.0.1:'+port
  const t = {home,root,from,origin,child:null,noise:'',disks:[],env:{DESK_TEST_RESERVE:'0',DESK_TEST_HOLD:home+'/hold',...env}}
  t.up = async (more={}) => {
    t.child = spawn(exe,['--headless'],{cwd:home,stdio:['ignore','pipe','pipe'],env:{HOME:home,TMPDIR:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',
      DESK_ROOT:root,DESK_DATA:home+'/videos.json',DESK_BIN:bin,PORT:String(port),...t.env,...more}})
    for (const s of [t.child.stdout,t.child.stderr]) s.on('data',d=>t.noise+=d)
    await until(()=>fetch(origin+'/api/app').then(r=>r.ok,()=>false),'启动 '+t.noise)
  }
  t.crash = async () => {
    const child = t.child
    if (!child?.pid || child.exitCode!==null || child.signalCode!==null) return
    const gone = once(child,'exit')
    child.kill('SIGKILL')
    await gone
  }
  t.api = async (url, body, status=200) => {
    const r = await fetch(origin+url,{method:body ? 'POST' : 'GET',headers:{origin,'content-type':'application/json'},body:body && JSON.stringify(body)}), j = await r.json()
    assert.equal(r.status,status,url+' '+JSON.stringify(j))
    return status===200 ? j : j.error
  }
  t.drop = (...paths) => t.api('/api/app/test',{drag:'drop',paths})
  t.look = async (dir, status) => t.api('/api/app/folder',{ticket:(await t.drop(dir)).ticket},status)
  t.copy = async dir => {
    const seen = await t.look(dir)
    assert.equal(seen.kind,'copy',JSON.stringify(seen)); assert.ok(seen.enough)
    return {...seen,...await t.api('/api/app/folder/copy',{ticket:seen.ticket})}
  }
  t.all = async () => (await t.api('/api/app/folder/copy')).items
  t.one = async id => (await t.all()).find(x=>x.id===id)
  t.act = (id, action, status) => t.api('/api/app/folder/copy',{id,action},status)
  // 没有剩下没带进来的，好了就从单子上消失。
  t.done = id => until(async()=>{const x=await t.one(id); if (['full','error','stopped'].includes(x?.state)) throw Error(JSON.stringify(x)); return !x || x.state==='done' && x},'复制完 '+t.noise)
  // 停在第几兆，等着。t.free() 才接着抄。
  t.hold = mb => fs.writeFileSync(home+'/hold',String(mb*MB))
  t.free = () => fs.rmSync(home+'/hold',{force:true})
  t.mid = (id, mb) => until(async()=>{const x=await t.one(id); return x?.state==='copy' && x.bytes>=mb*MB && x},'抄到一半 '+t.noise)
  t.disk = async (name, size) => {
    const file = home+'/'+name+'.sparseimage', at = home+'/'+name
    fs.mkdirSync(at,{recursive:true})
    await sh('hdiutil',['create','-quiet','-size',size,'-type','SPARSE','-fs','APFS','-volname','CuTable'+name,file.replace(/\.sparseimage$/,'')])
    const k = {at,on:async()=>{await sh('hdiutil',['attach','-quiet','-nobrowse','-noautoopen','-mountpoint',k.at,file]); k.up=true},
      off:async()=>{await sh('hdiutil',['detach','-quiet','-force',k.at]); k.up=false}}
    t.disks.push(k); await k.on()
    return k
  }
  t.end = async () => {
    await t.crash()
    for (const k of t.disks) if (k.up) await k.off()
    // 没权限的进不去，上锁的改不了权限，两样轮着来。
    for (const cmd of [['/bin/chmod','-R','u+rwX'],['/usr/bin/chflags','-R','nouchg'],['/bin/chmod','-R','u+rwX']]) {
      try {execFileSync(cmd[0],[...cmd.slice(1),home],{stdio:'ignore'})} catch {}
    }
    fs.rmSync(home,{recursive:true,force:true})
  }
  all.push(t)
  return t
}
// 一支分章的视频，什么都有一点。大文件放在第 2 章。
function video(dir, big=0) {
  put(dir+'/讲稿.md','# 稿子'); put(dir+'/.raw-comments.json','{"schema":1,"notes":[]}'); put(dir+'/.DS_Store')
  for (const n of [1,2,3]) put(dir+`/1-出发/原片/C000${n}.MP4`,randomBytes(9000+n))
  const cut = dir+'/1-出发/剪辑工程'
  put(cut+'/.git/config','[v2]\n\tvideo = fixture\n'); put(cut+'/.git/objects/ab/cd','git',{mode:0o444})
  put(cut+'/.v2/objects/00/11',randomBytes(700)); put(cut+'/render.sh','#!/bin/sh\n',{mode:0o755})
  put(cut+'/.v2/comments/comments.json','[{"id":"c1","version":"v1","at":1,"text":"留着"}]')
  fs.symlinkSync('../原片',cut+'/raw')
  for (let n=0; n<big; n++) put(dir+`/2-伏见/原片/机位 A/大 ${n}.MP4`,randomBytes(8<<20))
  put(dir+'/2-伏见/原片/cafe\u0301 早.MP4','NFD'); put(dir+'/2-伏见/原片/空.MP4','')
  fs.mkdirSync(dir+'/3-结尾/原片',{recursive:true})
  put(dir+'/BGM/曲.mp3',randomBytes(5000)); put(dir+'/封面/封面.png','png')
  return dir
}
// 应该带进来的都在，一字不差，也没有多出来的。
const same = (a, b, but=()=>false) => {
  const want = Object.entries(print(a)).filter(([p])=>!p.endsWith('/.DS_Store') && !but(p))
  assert.deepEqual(print(b),Object.fromEntries(want))
}

const groups = {
  async 认一认() {
    const t = await desk('look'); await t.up()
    const {root,from} = t, kyoto = video(from+'/京都旅行'), before = print(from,true)
    // 拖进来的先分清是文件夹还是原片。
    let d = await t.drop(kyoto)
    assert.deepEqual([d.items.length,d.items[0].folder,d.items[0].ok],[1,true,false])
    assert.equal((await t.drop(kyoto+'/BGM/曲.mp3')).items[0].folder,false)
    d = await t.drop(kyoto,kyoto+'/讲稿.md')
    assert.equal(await t.api('/api/app/folder',{ticket:d.ticket},400),'一次只能拖一个文件夹')
    assert.equal(await t.api('/api/app/folder',{ticket:d.ticket},409),'请重新拖入或选择')
    // 素材库里的直接打开，拖的是哪一章就说哪一章，连点两次还是同一支。
    assert.equal(await t.look(root,400),'这就是现在的素材库')
    assert.deepEqual(await t.look(root+'/12-01 旧的'),{kind:'open',id:'old'})
    assert.deepEqual(await t.look(root+'/12-01 旧的/1-开头/原片'),{kind:'open',id:'old',unit:'1-开头'})
    fs.mkdirSync(root+'/新来的/原片',{recursive:true})
    const {id} = await t.look(root+'/新来的')
    assert.equal((await t.look(root+'/新来的')).id,id)
    fs.mkdirSync(root+'/工作台')
    assert.equal(await t.look(root+'/工作台',400),'这个文件夹不是一支视频')
    // 别处的
    put(from+'/另一个库/12-09 片子/原片/a.mp4'); put(from+'/杂物/a.mp4')
    assert.deepEqual(await t.look(from+'/杂物'),{kind:'unknown',name:'杂物'})
    const other = await t.look(from+'/另一个库')
    assert.deepEqual([other.kind,other.name],['library','另一个库']); assert.ok(other.ticket)
    assert.equal(await t.look(kyoto+'/1-出发/剪辑工程',400),'请拖它外面那一层文件夹')
    assert.equal(await t.look(t.home,400),'范围太大，换一个')
    fs.mkdirSync(from+'/锁着/原片',{recursive:true}); fs.chmodSync(from+'/锁着',0)
    assert.equal(await t.look(from+'/锁着',403),'没有权限读这个文件夹')
    fs.chmodSync(from+'/锁着',0o755)
    const seen = await t.look(kyoto)
    assert.deepEqual([seen.kind,seen.folder,seen.clone,seen.need,seen.enough],['copy','京都旅行',true,0,true])
    assert.deepEqual(await t.all(),[]); assert.ok(!fs.existsSync(root+'/京都旅行'))
    // 太多的
    fs.mkdirSync(from+'/太多/原片',{recursive:true})
    for (let i=0; i<20001; i++) fs.writeFileSync(from+'/太多/原片/'+i,'')
    assert.equal(await t.look(from+'/太多',400),'里面太多，选其中一个文件夹')
    for (const p of ['另一个库','杂物','锁着','太多']) fs.rmSync(from+'/'+p,{recursive:true})
    assert.deepEqual(print(from,true),before)
  },

  async 同一块盘() {
    const t = await desk('clone'); await t.up()
    const {root,from} = t, src = video(from+'/京都旅行',2), raw = src+'/2-伏见/原片'
    put(raw+'/锁.MP4','上了锁'); execFileSync('/usr/bin/chflags',['uchg',raw+'/锁.MP4'])
    execFileSync('/usr/bin/xattr',['-w','com.apple.quarantine','0081;1;x;y',raw+'/空.MP4'])
    put(raw+'/看不了.MP4','x',{mode:0o200}); fs.chmodSync(raw+'/看不了.MP4',0)
    put(raw+'/进不去/a.MP4'); fs.chmodSync(raw+'/进不去',0)
    put(from+'/外人.mp4','外人'); fs.symlinkSync(from+'/外人.mp4',raw+'/外人.MP4'); fs.symlinkSync('../../../../外人.mp4',raw+'/也是外人.MP4')
    fs.symlinkSync('空.MP4',raw+'/里面的.MP4')
    fs.symlinkSync(src+'/1-出发/原片',src+'/1-出发/剪辑工程/旧的')
    execFileSync('/usr/bin/mkfifo',[raw+'/管子'])
    const before = print(from,true)
    // 重名的加个 2，不碰原来那支。
    fs.mkdirSync(root+'/京都旅行'); put(root+'/京都旅行/别动.txt','别动')
    const c = await t.copy(src)
    assert.equal(c.folder,'京都旅行 2')
    const x = await t.done(c.id), at = root+'/京都旅行 2'
    assert.equal(x.badCount,6)
    assert.deepEqual(Object.fromEntries(x.bad.map(b=>[b.path.replace('2-伏见/原片/',''),b.why])),{
      '1-出发/剪辑工程/旧的':'快捷方式还指着原来的文件夹','也是外人.MP4':'快捷方式指向外面，没带','外人.MP4':'快捷方式指向外面，没带',
      '进不去':'没有权限读','看不了.MP4':'没有权限读','管子':'不是普通文件，没带'})
    same(src,at,p=>/看不了|进不去|外人|管子/.test(p))
    assert.equal(fs.lstatSync(at+'/2-伏见/原片/锁.MP4',{bigint:true}).flags??0n,0n)
    fs.appendFileSync(at+'/2-伏见/原片/锁.MP4','能改') // 新的这份没上锁
    assert.equal(execFileSync('/usr/bin/xattr',['-p','com.apple.quarantine',at+'/2-伏见/原片/空.MP4'],{encoding:'utf8'}).trim(),'0081;1;x;y')
    assert.equal(fs.readFileSync(root+'/京都旅行/别动.txt','utf8'),'别动')
    assert.deepEqual(print(from,true),before)
    // 视频库里就是一支平常的视频，评论也在。
    const v = await t.api('/api/video?id='+encodeURIComponent(c.id))
    assert.deepEqual(v.chapters.map(c=>c.name).filter(n=>n!=='.'),['1-出发','2-伏见','3-结尾'])
    // 给了权限再「接着」，只补那几个。「知道了」以后不再列。
    fs.chmodSync(raw+'/看不了.MP4',0o644)
    await t.act(c.id,'go'); await wait(50)
    assert.equal((await t.done(c.id)).badCount,5); assert.ok(fs.existsSync(at+'/2-伏见/原片/看不了.MP4'))
    await t.crash(); await t.up()
    assert.equal((await t.one(c.id)).badCount,5)
    await t.act(c.id,'clear'); assert.deepEqual(await t.all(),[])
    assert.equal(await t.act(c.id,'go',404),'没有在复制的文件夹')
    assert.deepEqual(fs.readdirSync(t.home+'/folders'),[]); assert.deepEqual(parts(root),[])
    // 复制完再删，和平时一样，文件留着。
    const gone = await t.api('/api/remove',{ids:[c.id]})
    assert.equal(gone.copied,undefined); assert.ok(fs.existsSync(at+'/讲稿.md'))
  },

  // 跨盘抄，一次次断电。
  async 断电() {
    const t = await desk('power'), k = await t.disk('盘','400m'); await t.up(); t.hold(5)
    const src = video(k.at+'/京都旅行',12)
    execFileSync('/usr/bin/chflags',['uchg',src+'/1-出发/原片/C0001.MP4'])
    const before = print(src,true), c = await t.copy(src)
    assert.deepEqual([c.clone,c.need],[false,c.bytes])
    const at = t.root+'/京都旅行/1-出发/原片/C0002.MP4'
    let first
    for (const [mb,next] of [[5,12],[12,30],[30,1e6]]) {
      const x = await t.mid(c.id,mb)
      assert.equal(x.chapters.find(c=>c.unit==='1-出发').ready,true)
      await t.crash()
      assert.ok(parts(t.root).length) // 抄了一半的，还有抄完没记账的
      first ??= fs.statSync(at).ino; assert.equal(fs.statSync(at).ino,first,'抄好的不重抄')
      t.hold(next); await t.up()
    }
    // 再随便挑几个时候断。
    for (let i=0; i<4 && await t.one(c.id); i++) {await wait(randomInt(60)); await t.crash(); await t.up()}
    assert.equal(await t.done(c.id),true)
    same(src,t.root+'/京都旅行')
    assert.equal(fs.statSync(t.root+'/京都旅行/1-出发/原片/C0002.MP4').ino,first)
    fs.appendFileSync(t.root+'/京都旅行/1-出发/原片/C0001.MP4','能改')
    assert.deepEqual(print(src,true),before)
    assert.deepEqual(fs.readdirSync(t.home+'/folders'),[])
  },

  async 拔盘() {
    const t = await desk('unplug'), k = await t.disk('盘','200m'); await t.up(); t.hold(20)
    const src = video(k.at+'/京都旅行',8), before = print(src,true), c = await t.copy(src)
    await t.mid(c.id,20); await k.off(); t.free()
    let x = await until(async()=>{const x=await t.one(c.id); return x.state==='away' && x},'发现盘没了')
    assert.deepEqual([x.why,x.badCount],['硬盘不在，插回来就接着',0])
    assert.deepEqual(parts(t.root),[])
    // 同一个位置有别的文件夹，不能当成它。
    video(src); await wait(1300)
    assert.equal((await t.one(c.id)).state,'away'); fs.rmSync(src,{recursive:true})
    // 退出再开也还在等。插回来换了位置也找得到。
    await t.crash(); await t.up()
    await until(async()=>(await t.one(c.id)).state==='away','重开以后接着等')
    k.at = t.home+'/换了名字'; fs.mkdirSync(k.at); await k.on()
    assert.equal(await t.done(c.id),true)
    same(k.at+'/京都旅行',t.root+'/京都旅行')
    assert.deepEqual(print(k.at+'/京都旅行',true),before)
  },

  async 放不下() {
    const t = await desk('full'), k = await t.disk('root','90m')
    fs.mkdirSync(t.root+'/12-01 旧的/1-开头/原片',{recursive:true}); await t.up()
    const src = video(t.from+'/京都旅行',6), before = print(t.from,true)
    // 一开始就放不下的，不动手。
    const huge = video(t.from+'/太大',12), no = await t.look(huge)
    assert.deepEqual([no.enough,no.clone],[false,false]); assert.ok(no.free<no.need)
    assert.equal(await t.api('/api/app/folder/copy',{ticket:no.ticket},409),'磁盘放不下')
    assert.ok(!fs.existsSync(t.root+'/太大')); fs.rmSync(huge,{recursive:true})
    // 抄到一半被别的东西占满了。
    t.hold(9); const c = await t.copy(src); await t.mid(c.id,9)
    const {bavail,bsize} = fs.statfsSync(t.root)
    fs.writeFileSync(t.root+'/占地方',randomBytes(bavail*bsize-16*MB)); t.free()
    const full = () => until(async()=>{const x=await t.one(c.id); return x.state==='full' && x},'发现放不下')
    await full(); await t.act(c.id,'go'); await wait(50); const x = await full()
    assert.equal(x.why,'磁盘放不下'); assert.ok(x.need>0 && x.free<x.need); assert.deepEqual(parts(t.root),[])
    await t.crash(); await t.up(); assert.equal((await t.one(c.id)).state,'full')
    fs.rmSync(t.root+'/占地方'); await t.act(c.id,'go')
    assert.equal(await t.done(c.id),true)
    same(src,t.root+'/京都旅行'); assert.deepEqual(print(t.from,true),before)
  },

  // 抄的时候，素材库自己那块盘拔了。不算出错，插回来再打开就接着。
  async 素材库拔了() {
    const t = await desk('gone'), k = await t.disk('root','400m')
    fs.mkdirSync(t.root+'/12-01 旧的/1-开头/原片',{recursive:true}); await t.up(); t.hold(9)
    const src = video(t.from+'/京都旅行',8), before = print(t.from,true), c = await t.copy(src)
    await t.mid(c.id,9); await k.off(); t.free()
    await until(async()=>(await t.api('/api/app')).state==='pick','素材库不见了')
    await t.crash(); await k.on(); await t.up()
    assert.equal(await t.done(c.id),true)
    same(src,t.root+'/京都旅行'); assert.deepEqual(print(t.from,true),before)
    // 随便挑个时候拔，正在落盘、换名时也一样。
    for (let i=2; i<5; i++) {
      const c = await t.copy(src); assert.equal(c.folder,'京都旅行 '+i)
      await wait(randomInt(150)); await k.off(); await wait(100); await t.crash(); await k.on(); await t.up()
      assert.equal(await t.done(c.id),true); same(src,t.root+'/'+c.folder)
    }
  },

  async 换素材库() {
    const t = await desk('switch',{DESK_ROOT:undefined,DESK_DATA:undefined}), k = await t.disk('盘','200m')
    t.env.DESK_APP_DATA = t.home+'/support'; await t.up()
    fs.mkdirSync(t.home+'/库 B/12-02 别的/原片',{recursive:true})
    const pick = async (dir, status) => t.api('/api/app/pick',{ticket:(await t.drop(dir)).ticket},status)
    await pick(t.root); t.hold(9)
    const src = video(k.at+'/京都旅行',6), before = print(src,true), c = await t.copy(src)
    await t.mid(c.id,9)
    assert.equal(await pick(t.home+'/库 B',409),'正在上传或导入，请稍后再换')
    await t.act(c.id,'stop'); await pick(t.home+'/库 B'); assert.deepEqual(await t.all(),[])
    // 盘拔了，在等的时候可以换。换回来自己接着等。
    await pick(t.root); assert.equal((await t.one(c.id)).state,'stopped')
    t.hold(17); await t.act(c.id,'go'); await t.mid(c.id,17); await k.off(); t.free()
    await until(async()=>(await t.one(c.id)).state==='away','发现盘没了')
    await pick(t.home+'/库 B'); await pick(t.root); await k.on()
    assert.equal(await t.done(c.id),true)
    same(src,t.root+'/京都旅行'); assert.deepEqual(print(src,true),before)
  },

  // 正在录、正在拷的文件，等它停下来。撞上别人放的同名文件，不盖。
  async 还在变() {
    const t = await desk('busy'), k = await t.disk('盘','200m'); await t.up()
    const src = video(k.at+'/京都旅行',3), raw = src+'/2-伏见/原片'
    put(raw+'/刚放进来.MP4','刚放进来',{at:new Date()})
    put(raw+'/日期不对.MP4','相机时间错了',{at:new Date('2031-01-01')})
    const rec = raw+'/正在录.MP4'; put(rec,'开头')
    const busy = setInterval(()=>fs.appendFileSync(rec,'更多'),100)
    try {
      const c = await t.copy(src), at = t.root+'/京都旅行'
      put(at+'/2-伏见/原片/空.MP4','我自己放的')
      const x = await t.done(c.id)
      assert.deepEqual(x.bad.map(b=>[path.basename(b.path),b.why]).sort(),[['正在录.MP4','还在变，没带'],['空.MP4','已有同名文件']].sort())
      assert.equal(fs.readFileSync(at+'/2-伏见/原片/空.MP4','utf8'),'我自己放的')
      const own = '/2-伏见/原片/空.MP4', {[own]:_, ...rest} = print(at), want = print(src)
      for (const p of [own,'/2-伏见/原片/正在录.MP4','/.DS_Store']) delete want[p]
      assert.deepEqual(rest,want)
    } finally {clearInterval(busy)}
    // 停下来以后「接着」，就带上了。
    const before = print(src,true), [{id}] = await t.all()
    await wait(5200); await t.act(id,'go'); await wait(50)
    const x = await t.done(id)
    assert.deepEqual(x.bad.map(b=>b.why),['已有同名文件'])
    assert.deepEqual(fs.readFileSync(t.root+'/京都旅行/2-伏见/原片/正在录.MP4'),fs.readFileSync(rec))
    assert.deepEqual(print(src,true),before)
  },

  // 没放好的那几章先别动，放好的照常用。
  async 先别动() {
    const t = await desk('guard'), k = await t.disk('盘','300m'), key = 'test-key-'+randomUUID()
    const fake = fakeAgents(t.home,{bin:t.home+'/bin',pace:.05})
    fs.writeFileSync(t.home+'/shell','#!/bin/sh\nexport PATH=/fake/bin:/usr/bin:/bin\nshift\neval "$1"\n',{mode:0o755})
    Object.assign(t.env,{USER:'someone',SHELL:t.home+'/shell',DESK_CHAT_KEY:key,DESK_CHAT_GRACE:'250',...fake?.env}); await t.up()
    t.hold(9)
    const src = video(k.at+'/京都旅行',4), before = print(src,true), c = await t.copy(src), id = c.id; await t.mid(id,9)
    put(src+'/../另一支/原片/a.mp4'); const two = await t.copy(path.resolve(src,'../另一支'))
    assert.equal((await t.one(two.id)).state,'wait')
    assert.deepEqual((await t.look(src)).id,id) // 又拖一遍，打开正在抄的
    assert.deepEqual((await t.one(id)).chapters.map(c=>[c.unit,c.ready]),[['.',false],['1-出发',true],['2-伏见',false]])
    const raw = unit => ({id,unit,action:'brief',brief:'说明',before:''}), busy = '还在复制，好了再改'
    assert.equal(await t.api('/api/raw',raw('2-伏见'),409),busy)
    await t.api('/api/raw',raw('1-出发'))
    // 剪这一章也一样。
    const chat = async (url, body) => (await fetch(t.origin+url,{method:body ? 'POST' : 'GET',headers:{origin:t.origin,'content-type':'application/json','x-cutable-key':key},body:body && JSON.stringify(body)})).json()
    await until(async()=>(await chat('/api/chat/link')).state==='ready','能用的 Agent')
    const say = unit => chat('/api/chat/send',{id,unit,requestId:randomUUID(),prompt:'剪一下',show:{text:'剪一下'},agent:'claude',model:'opus'})
    assert.equal((await say('2-伏见')).error,'这一章还在复制，好了再剪')
    const edit = async (action, more, status) => {
      const {chapterRev:rev} = await t.api('/api/video?id='+encodeURIComponent(id))
      return t.api('/api/chapter/edit',{id,action,rev,...more},status)
    }
    assert.equal(await edit('rename',{unit:'2-伏见',newName:'清水寺'},409),busy)
    assert.equal(await edit('delete',{unit:'2-伏见',confirm:true},409),busy)
    await edit('rename',{unit:'1-出发',newName:'启程'})
    const at = t.root+'/京都旅行'
    assert.ok(fs.existsSync(at+'/1-启程/原片/C0001.MP4'))
    // 停、接着。改过名的那章不会又冒出一个旧名字。
    const s = await t.act(id,'stop'); assert.equal(s.state,'stopped'); assert.deepEqual(parts(at),[])
    assert.equal(await t.act(id,'clear',409),'还没复制完')
    t.free(); await t.done(two.id)
    await t.crash(); await t.up(); assert.equal((await t.one(id)).state,'stopped')
    await t.act(id,'go'); assert.equal(await t.done(id),true)
    assert.deepEqual(fs.readdirSync(at).filter(n=>/^\d/.test(n)),['1-启程','2-伏见','3-结尾'])
    fs.renameSync(at+'/1-启程',at+'/1-出发'); fs.rmSync(at+'/1-出发/.raw-comments.json')
    same(src,at); assert.deepEqual(print(src,true),before)
  },

  // 抄到一半不要了：自己抄进来的收走，别人放的、改过的留着。
  async 不要了() {
    const t = await desk('drop'), k = await t.disk('盘','200m'); await t.up()
    const src = video(k.at+'/京都旅行',8), before = print(src,true)
    t.hold(9); let c = await t.copy(src), at = t.root+'/京都旅行'
    await t.mid(c.id,9)
    assert.deepEqual((await t.api('/api/remove',{ids:[c.id]})).copied,{[c.id]:'trashed'})
    assert.ok(!fs.existsSync(at)); assert.deepEqual(await t.all(),[]); assert.deepEqual(fs.readdirSync(t.home+'/folders'),[])
    assert.ok(fs.existsSync(t.home+'/废纸篓/京都旅行/1-出发/原片/C0001.MP4'))
    assert.deepEqual(JSON.parse(fs.readFileSync(t.home+'/已删除.json','utf8')),[])
    assert.equal((await t.api('/api/videos')).filter?.(v=>v.id===c.id).length??0,0)
    fs.rmSync(t.home+'/废纸篓/京都旅行',{recursive:true})
    // 自己放进去的、改过的，都不收。
    c = await t.copy(src); await t.mid(c.id,9)
    put(at+'/1-出发/笔记.txt','我写的'); fs.appendFileSync(at+'/讲稿.md','改过')
    assert.deepEqual((await t.api('/api/remove',{ids:[c.id,'old']})).copied,{[c.id]:'trashed'})
    assert.deepEqual(Object.keys(print(at)),['/1-出发','/1-出发/笔记.txt','/讲稿.md'])
    assert.ok(fs.existsSync(t.root+'/12-01 旧的/1-开头/原片'))
    fs.rmSync(at,{recursive:true}); fs.rmSync(t.home+'/废纸篓',{recursive:true}); fs.mkdirSync(t.home+'/废纸篓')
    // 视频文件夹被挪走了：停下来说清楚，不在原地又建一个，删的时候也不去别处找。
    c = await t.copy(src); await t.mid(c.id,9); fs.renameSync(at,t.root+'/挪走了'); t.free()
    const x = await until(async()=>{const x=await t.one(c.id); return x.state==='error' && x},'发现挪走了')
    assert.equal(x.why,'视频文件夹改名或移走了'); assert.ok(!fs.existsSync(at))
    assert.deepEqual((await t.api('/api/remove',{ids:[c.id]})).copied,{[c.id]:'left'})
    assert.ok(fs.existsSync(t.root+'/挪走了/1-出发/原片/C0001.MP4'))
    assert.deepEqual(print(src,true),before)
  }
}

const names = process.argv.slice(2), run = names.length ? names : Object.keys(groups)
for (const n of run) assert.ok(groups[n],'没有这一组 '+n)
const began = Date.now(), failed = []
try {
  await Promise.all(run.map(async n => {
    try {await groups[n](); console.log('PASS',n,((Date.now()-began)/1000).toFixed(1)+' 秒')}
    catch (e) {failed.push(n); console.error('FAIL',n,e.message.slice(0,1500),e.stack.match(/folder\.mjs:\d+/g)?.join(' '))}
  }))
} finally {
  for (const t of all) await t.end().catch(e=>console.error('没收拾干净，留着 '+t.home,e.message))
}
for (const t of all) if (/panicked/.test(t.noise)) {failed.push('崩过'); console.error(t.noise)}
process.exitCode = failed.length ? 1 : 0
