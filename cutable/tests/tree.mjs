// node cutable/tests/chat.mjs tree。用假 CLI 自己的启动参数和本轮口令发 MCP 请求。
// 套接字只在这一份临时 HOME 里用，口令不落盘。每一轮等测试安排收尾，不靠猜时间控制并发。
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import readline from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {saveVersion} from './fake-agents.mjs'

export function controller(t,rounds) {
  return net.createServer(socket=>{
    const replies = new Map()
    const run = cmd => new Promise((resolve,reject)=>{
      const id = randomUUID()
      const timer = setTimeout(()=>{replies.delete(id); reject(Error('假 CLI 没应答'))},12000)
      replies.set(id,r=>{
        clearTimeout(timer)
        replies.delete(id)
        if (r.error) reject(Error(r.error))
        else resolve(r)
      })
      socket.write(JSON.stringify({...cmd,id})+'\n')
    })
    const rpc = async (method,params={})=>{
      const id = randomUUID()
      const {status,data} = await run({rpc:{jsonrpc:'2.0',id,method,params}})
      assert.equal(status,200,method)
      assert.equal(data.id,id)
      assert.equal(data.jsonrpc,'2.0')
      return data
    }
    const call = async (name,args={},fail=false)=>{
      const {result,error} = await rpc('tools/call',{name,arguments:args})
      const text = error?.message ?? result.content.map(x=>x.text).join('\n')
      assert.equal(!!(error || result.isError),fail,name+' '+text)
      return text
    }
    const lines = readline.createInterface({input:socket})
    lines.on('line',line=>{
      const msg = JSON.parse(line)
      if (msg.id) return replies.get(msg.id)?.(msg)
      rounds.push({...msg,run,rpc,call,socket,finish:finish=>run({finish}),crash:()=>run({crash:true})})
    })
    socket.on('error',()=>{})
    socket.on('close',()=>{for (const reply of replies.values()) reply({error:'假 CLI 已退出'})})
  }).listen(t.fake.dir+'/tree.sock')
}

export async function tree({desk,until,alive,KEY,OPUS,GPT}) {
  const t = await desk('tree',{shell:'export NO_PROXY=upper.test no_proxy=lower.test\n'})
  const rounds = [], server = controller(t,rounds)
  await once(server,'listening')
  t.fake.set({tree:t.origin})
  const main = {id:'many',room:'main'}, chapter = unit=>({id:'many',unit}), helper = id=>({id:'many',room:id})
  const [a,b,c] = ['1-开场','2-展示','3-结尾'].map(chapter)
  const look = (addr,steps=false)=>t.api('/api/chat?'+new URLSearchParams(addr)+(steps?'&steps=1':''))
  const when = (addr,state)=>until(async()=>{const x=await look(addr); return x.state===state && x},JSON.stringify(addr)+' '+state)
  const say = (addr,text,who={},status=200)=>t.api('/api/chat/send',{...addr,...who,requestId:randomUUID(),show:{text},...(addr.unit && {prompt:text})},status)
  const stop = addr=>t.api('/api/chat/stop',addr)
  const board = ()=>t.api('/api/chat/board')
  const after = async action=>{
    const n = rounds.length
    await action()
    return until(()=>rounds[n],'第 '+(n+1)+' 个假 CLI 启动')
  }
  const heard = (r,part)=>until(()=>t.fake.heard().find(x=>x.pid===r.pid && x.heard.includes(part))?.heard,'收到 '+part)
  const helpers = async addr=>(await look(addr)).helpers
  const me = x=>x.messages.filter(m=>m.kind==='me').map(m=>m.show.text)
  const denied = async token=>{
    const r = await fetch(t.origin+'/agent/mcp',{method:'POST',headers:{'content-type':'application/json',...(token && {authorization:'Bearer '+token})},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})})
    assert.ok([401,403].includes(r.status),'无权调用工具，实际 '+r.status)
  }
  const checkTools = async (r,names)=>{
    if (!names.length && !r.token) return
    assert.equal(r.url,t.origin+'/agent/mcp')
    assert.ok(r.token && r.token!==KEY)
    assert.equal(rounds.filter(x=>x.token===r.token).length,1,'每轮口令不同')
    const start = t.fake.starts().find(x=>x.pid===r.pid)
    assert.equal(start.leaked,false,'口令不能进命令行')
    for (const [k,v] of [['NO_PROXY','upper.test'],['no_proxy','lower.test']]) {
      const list = start.env[k].split(',')
      for (const item of [v,'localhost','127.0.0.1']) assert.ok(list.includes(item),k+' 缺 '+item)
    }
    for (const key of [null,r.token]) assert.equal((await t.raw('/api/chat/board',{key,headers:{authorization:'Bearer '+r.token}})).status,403)
    const init = await r.rpc('initialize',{protocolVersion:'2025-06-18'})
    const rule = '用户让你叫别的 Agent 或模型帮忙，只用 call_agent，不用自带的子 Agent。用户要能看见它、直接跟它说话。'
    assert.equal(init.result.instructions,rule)
    const {result} = await r.rpc('tools/list')
    const call = result.tools.find(x=>x.name==='call_agent')
    const dir = names.includes('cut_chapter') ? '视频文件夹下' : '这一章'
    assert.ok(call.description.includes(rule))
    assert.ok(call.description.includes('帮手只往'+dir+'的 素材/ 放新文件，不要让它写进剪辑工程。要用的话，你自己从素材里拿。'))
    assert.deepEqual(result.tools.map(x=>x.name).sort(),names)
    if (names.includes('cut_chapter')) assert.match(JSON.stringify(result.tools.find(x=>x.name==='cut_chapter')),/persistent/i)
    else await r.call('chapters',{},true)
  }
  const edit = (addr,status=409)=>t.edit({action:'rename',unit:addr.unit,newName:'新开场',preview:true},status)
  const order = (status=409)=>t.edit({action:'reorder',order:[c.unit,b.unit,a.unit],preview:true},status)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const imageAt = (addr,id)=>'/api/chat/image?'+new URLSearchParams({...addr,...(id && {image:id})})
  const paste = async addr=>{
    const r = await fetch(t.origin+imageAt(addr),{method:'POST',headers:{origin:t.origin,'x-cutable-key':KEY,'content-type':'image/png'},body:png})
    const data = await r.json()
    assert.equal(r.status,200,JSON.stringify(data))
    assert.deepEqual(Buffer.from(await (await t.raw(imageAt(addr,data.id))).arrayBuffer()),png)
    return data
  }
  const showPic = (addr,text,pic,who={},status=200,lang)=>t.api('/api/chat/send',{...addr,...who,requestId:randomUUID(),show:{text,images:[pic.id],lang}},status)
  const image = (dir,name)=>{fs.mkdirSync(dir+'/素材',{recursive:true});fs.writeFileSync(dir+'/素材/'+name,png)}
  try {
    await t.up()
    const l = await t.ready()
    assert.equal(l.lead.agent,OPUS.agent)
    assert.equal(l.lead.model,OPUS.model)
    await t.api('/api/chat?id=one&room=main',undefined,404)
    await t.api('/api/chat?id=many&room=unknown',undefined,404)
    await say(main,'不能选这个',{...GPT,effort:'persistent'},400)
    await denied(KEY)
    await denied(null)
    const old = await board()
    assert.deepEqual(await t.api('/api/chat/board?rev='+encodeURIComponent(old.rev)),{rev:old.rev,same:true})
    const ref = await paste(main)
    assert.ok(ref.path.endsWith('-main/'+ref.id))
    await showPic(main,'先查章节',ref,OPUS,400,'fr')
    const lead = await after(()=>showPic(main,'先查章节',ref,OPUS,200,'en')) // 只点按钮时带界面语言，叫醒时也照它
    assert.equal((await look(main)).messages[0].show.lang,'en')
    assert.equal(lead.text.split(ref.path).length,2)
    assert.deepEqual((await look(main)).messages[0].show.images,[ref])
    await when(main,'running')
    assert.ok(lead.text.includes(t.root+'/分章') && lead.text.includes('先查章节'))
    await checkTools(lead,['call_agent','chapters','cut_chapter'])
    for (const more of [{origin:t.origin},{origin:'https://example.com'},{'sec-fetch-site':'same-origin'},{'sec-fetch-site':'cross-site'}]) {
      const r = await fetch(t.origin+'/agent/mcp',{method:'POST',headers:{...more,authorization:'Bearer '+lead.token},body:'{}'})
      assert.equal(r.status,403)
    }
    const cannotRemove = async ()=>assert.match((await t.api('/api/remove',{ids:['many']},409)).error,/正在剪/)
    await cannotRemove()
    const snapshot = await board()
    assert.notEqual(snapshot.rev,old.rev)
    assert.equal(snapshot.videos.many.main,'running')
    assert.equal(snapshot.videos.many.running,0)
    await edit(a,200)
    await order(200)
    const list = JSON.parse(await lead.call('chapters'))
    const wrong = await lead.call('cut_chapter',{chapter:'不存在',words:'试试'},true)
    for (const {unit} of [a,b,c]) {
      assert.ok(JSON.stringify(list).includes(unit))
      assert.ok(wrong.includes(unit))
    }

    // 主对话叫 Codex，直接跟帮手说的话在叫醒主对话时也要带上。
    image(t.root+'/分章','旧图.png')
    const artist = await after(()=>lead.call('call_agent',{name:'画师',task:'画张桌子'}))
    assert.equal(artist.name,'codex')
    assert.ok(artist.text.includes('画张桌子') && artist.text.includes(t.root+'/分章/素材'))
    await checkTools(artist,[])
    const [info] = await helpers(main), h = helper(info.id)
    assert.equal(info.name,'画师')
    assert.equal(info.state,'running')
    const pane = await when(h,'running')
    assert.equal(pane.kind,'helper')
    assert.equal(pane.parent.kind,'main')
    await t.api('/api/chat?id=one&room='+h.room,undefined,404)
    await edit(a,200)
    await order()
    assert.equal((await board()).videos.many.running,0)
    await lead.finish('已经派给画师。')
    await when(main,'idle')
    await denied(lead.token)
    await cannotRemove()
    await say(h,'帮手不能换模型',OPUS,409)
    const alt = await paste(h)
    assert.ok(alt.path.endsWith('-'+h.room+'/'+alt.id))
    for (const [addr,pic] of [[main,alt],[h,ref],[a,alt],[b,ref]]) {
      assert.equal((await t.raw(imageAt(addr,pic.id))).status,404)
    }
    await showPic(h,'不属于这个帮手',ref,{},400)
    await showPic(main,'不属于主对话',alt,OPUS,400)
    const notes=[{at:12,text:'改桌脚'}]
    await t.api('/api/chat/send',{...main,requestId:randomUUID(),show:{text:'照评论改',notes}},400)
    await t.api('/api/chat/send',{...h,requestId:randomUUID(),show:{text:'照评论改',notes}})
    await heard(artist,'  0:12  改桌脚')
    await showPic(h,'桌腿改成 0.04',alt)
    assert.equal((await heard(artist,alt.path)).split(alt.path).length,2)
    assert.deepEqual((await look(h)).messages.filter(m=>m.kind==='me').at(-1).show.images,[alt])
    await heard(artist,'桌腿改成 0.04')
    await artist.run({steps:3})
    image(t.root+'/分章','新桌子.png')
    const wake = await after(()=>artist.finish('桌子画好了。'))
    assert.equal(wake.session,lead.session)
    for (const x of [lead,wake]) assert.ok(x.text.includes('用英文回，命令的说明也用英文。') && !x.text.includes('我最近写的话'))
    assert.ok(artist.text.includes('用中文回，命令的说明也用中文。') && !artist.text.includes('最近一句要求'))
    assert.ok(lead.text.includes('收到后先用一句话应一声。'))
    assert.ok(wake.text.includes('不用先应一声，直接说结果。'))
    assert.ok(!wake.text.includes('收到后先用一句话应一声。'))
    assert.ok(wake.text.includes('  贴的图「'+alt.path+'」') && wake.text.includes('  0:12  改桌脚'))
    for (const text of ['画师','桌腿改成 0.04','桌子画好了','新桌子.png']) assert.ok(wake.text.includes(text),'叫醒时缺 '+text)
    assert.deepEqual(me(await look(main)),['先查章节'])
    assert.equal((await helpers(main))[0].state,'done')
    const detail = (await look(h,true)).messages
    assert.ok(detail.some(x=>x.kind==='step' && x.text==='检查素材 2'))
    assert.ok(detail.some(x=>x.kind==='image' && x.path.endsWith('新桌子.png')))
    assert.ok(!JSON.stringify(detail).match(/旧图|hidden_command|子任务的话/))
    assert.ok(!(await look(h)).messages.some(x=>['step','image'].includes(x.kind)))
    const again = await after(()=>say(h,'再补凳子'))
    assert.equal(again.session,artist.session)
    await again.finish('凳子也好了。')
    assert.ok((await heard(wake,'凳子也好了')).includes('再补凳子'))
    assert.deepEqual(me(await look(main)),['先查章节'])
    await wake.finish('两样都好。')
    await when(main,'idle')

    // 三章都开着。正在剪的章沿用原模型，重新派活只收到一句插话。
    const example = await paste(main)
    const chief = await after(()=>showPic(main,'三章一起剪',example,GPT))
    assert.ok(chief.text.includes('用中文回，命令的说明也用中文。'))
    assert.ok(chief.text.includes('  贴的图「'+ref.path+'」'))
    assert.equal(chief.text.split(example.path).length,2)
    await checkTools(chief,['call_agent','chapters','cut_chapter'])
    const cut = (chapter,words,who)=>chief.call('cut_chapter',{chapter,words,...who})
    for (const [name,args] of [['cut_chapter',{chapter:c.unit,words:'保留最后一句'}],['call_agent',{name:'画师',task:'画图'}]]) {
      assert.match(await chief.call(name,{...args,...GPT,effort:'persistent'},true),/用户自己选/)
    }
    await say(main,'第三章用 PeRsIsTeNt',GPT)
    await heard(chief,'第三章用 PeRsIsTeNt')
    const one = await after(()=>cut(a.unit,'开场快一点',OPUS))
    await checkTools(one,['call_agent'])
    assert.equal(one.text.split(example.path).length,2,'主对话派给章节的话里要有图的完整路径，且只有一次')
    assert.equal(t.fake.heard().find(x=>x.pid===one.pid).images,undefined,'主对话的图只给路径')
    await one.call('cut_chapter',{chapter:b.unit,words:'越权派活'},true)
    const two = await after(()=>cut(2,'字幕大一点',GPT))
    const three = await after(()=>cut(c.unit,'保留最后一句',{...GPT,effort:'persistent'}))
    for (const addr of [a,b,c]) assert.equal((await when(addr,'running')).messages[0].by,'main')
    assert.equal((await look(c)).effort,'persistent')
    assert.equal((await board()).videos.many.running,3)
    assert.deepEqual((await t.chapters()).map(x=>x.chat),['running','running','running'])
    const cards = (await look(main)).messages.filter(x=>x.kind==='cut')
    assert.equal(cards.length,1)
    assert.deepEqual(cards[0].items.map(x=>x.unit).sort(),[a.unit,b.unit,c.unit])
    assert.ok(cards[0].items.every(x=>x.state==='running' && x.since))
    assert.match(await cut(a.unit,'再快两秒',GPT),/插话|正在剪|正在用|递给|转告|转达/)
    await heard(one,'再快两秒')
    assert.equal((await look(a)).agent,'claude')
    assert.deepEqual(me(await look(a)),['开场快一点','再快两秒'])
    assert.ok(rounds.at(-1)===three,'插话不应该另起一个 CLI')
    await say(b,'展示留足八秒',GPT)
    await heard(two,'展示留足八秒')
    await one.run({steps:66})
    await until(async()=>(await look(a,true)).messages.some(m=>m.kind==='step' && m.icon==='edit'),'读改文件步骤')
    const steps = (await look(a,true)).messages.filter(m=>m.kind==='step')
    assert.equal(steps.length,60)
    for (const [icon,text] of [['run','检查素材 66'],['look','看了 脚本.md'],['edit','改了 脚本.md']])
      assert.ok(steps.some(x=>x.icon===icon && x.text===text),text)
    assert.ok(!JSON.stringify(steps).includes('hidden_command'))
    assert.ok(!(await look(a)).messages.some(x=>x.kind==='step'))

    // 某章的帮手仍在工作，即使这一章说完了仍有锁。
    const assistant = await after(()=>one.call('call_agent',{name:'看图',task:'查色差'}))
    const sub = helper((await helpers(a))[0].id)
    assert.ok(assistant.text.includes(t.path(a.unit)+'/素材'))
    assert.deepEqual((await look(sub)).parent,{kind:'chapter',unit:a.unit})
    const subPic = await paste(sub)
    assert.ok(subPic.path.endsWith('-'+sub.room+'/'+subPic.id))
    await showPic(sub,'',subPic)
    await heard(assistant,subPic.path)
    assert.equal((await t.raw(imageAt(a,subPic.id))).status,404)
    await one.finish('开场完成。')
    await when(a,'idle')
    assert.equal((await t.chapters())[0].chat,'running')
    await edit(a)
    await t.edit({action:'delete',unit:a.unit,preview:true},409)
    await order()
    await denied(one.token)
    await stop(a)
    assert.equal((await look(sub)).state,'stopped')
    assert.equal((await t.chapters())[0].chat,null)
    assert.equal((await look(main)).messages.find(m=>m.kind==='cut').items.find(x=>x.unit===a.unit).state,'stopped')
    assert.ok(!alive(assistant.pid))
    assert.match(await chief.call('cut_chapter',{chapter:a.unit,words:'自动重派'},true),/停下/)
    await edit(a,200)

    // 存版后 board 的“等你看”只清本章，章节工具应给出完整成片路径。
    saveVersion(t.path(b.unit)+'/剪辑工程')
    await two.finish('展示已完成。')
    await when(b,'idle')
    const report = await heard(chief,'展示已完成')
    assert.ok(report.includes('展示留足八秒') && /v1/i.test(report))
    const fresh = await board(), latest = fresh.videos.many.chapters[b.unit]
    assert.equal(latest.v,'v1')
    assert.equal(latest.line,'展示已完成。')
    assert.equal(latest.agent,'codex')
    assert.equal(fresh.videos.many.running,1)
    const data = JSON.parse(await chief.call('chapters'))
    assert.ok(JSON.stringify(data).includes(t.path(b.unit)+'/剪辑工程/out/final.mp4'))
    await t.api('/api/chat/seen',b)
    const seen = await board()
    assert.notEqual(seen.rev,fresh.rev)
    assert.ok(!seen.videos.many.chapters[b.unit].v)
    assert.deepEqual(me(await look(main)),['先查章节','三章一起剪','第三章用 PeRsIsTeNt'])

    // 单停帮手会通知主对话；停主对话不影响仍在剪的那一章。
    const first = await after(()=>chief.call('call_agent',{name:'甲助理',task:'检查字幕',...OPUS}))
    const second = await after(()=>chief.call('call_agent',{name:'乙助理',task:'检查图片',...GPT}))
    const pair = await helpers(main)
    assert.deepEqual(pair.slice(0,2).map(x=>x.name),['乙助理','甲助理'])
    await stop(helper(pair[1].id))
    await heard(chief,'甲助理')
    assert.ok(!alive(first.pid) && alive(second.pid))
    await stop(main)
    assert.ok(!alive(second.pid) && !alive(chief.pid))
    assert.equal((await look(c)).state,'running')
    await denied(chief.token)
    await cannotRemove()
    const count = rounds.length
    await three.finish('结尾也好了。')
    await when(c,'idle')
    await wait(1000)
    assert.equal(rounds.length,count,'停下的主对话不能因章节完成自动醒来')
    assert.equal((await look(main)).state,'stopped')
    assert.equal((await board()).videos.many.running,0)

    // 改名以后卡片和工具都跟着走，主对话停止后用户可以重新发话。
    await t.edit({action:'rename',unit:b.unit,newName:'演示',confirm:true})
    const renamed = chapter('2-演示')
    assert.ok((await look(main)).messages.some(m=>m.kind==='cut' && m.items.some(x=>x.unit===renamed.unit)))
    const next = await after(()=>say(main,'继续检查',OPUS))
    assert.ok((await next.call('chapters')).includes(renamed.unit))
    const stale = await after(()=>next.call('cut_chapter',{chapter:renamed.unit,words:'再剪一次'}))
    assert.equal(stale.name,'codex','沿用本章上次用的 Agent')
    await when(renamed,'running')
    const doomed = await after(()=>next.call('call_agent',{name:'临时帮手',task:'对稿',...OPUS}))
    const orphan = helper((await helpers(main))[0].id)
    await when(orphan,'running')
    const before = rounds.length
    await t.crash()
    await t.up()
    await t.ready()
    for (const addr of [main,renamed,orphan]) assert.equal((await look(addr)).state,'stopped')
    await until(()=>[next,stale,doomed].every(x=>!alive(x.pid)),'旧进程清干净')
    assert.equal(rounds.length,before)
    await denied(next.token)
    assert.equal((await board()).videos.many.running,0)
    assert.ok(!(await board()).videos.many.chapters[renamed.unit].v,'看过的版本重开后不再提示')
    const final = await after(()=>say(main,'重开后继续',OPUS))
    assert.equal(final.session,next.session)
    assert.match(final.text,/临时帮手.*断了，没做完/)
    assert.match(final.text,/2-演示.*断了，没做完/)
    // 同时叫来的两位帮手一起做完，给正在跑的主对话合成一句。
    const left = await after(()=>final.call('call_agent',{name:'左声道',task:'检查左边',...GPT}))
    const right = await after(()=>final.call('call_agent',{name:'右声道',task:'检查右边',...GPT}))
    const folder=t.root+'/分章/素材'
    for (const d of ['node_modules','.隐藏','帧']) {
      fs.mkdirSync(folder+'/'+d,{recursive:true})
      for (let i=0;i<35;i++) fs.writeFileSync(folder+'/'+d+'/'+i+'.png',png)
    }
    await Promise.all([left.finish('左侧正常'),right.finish('右侧正常')])
    assert.ok((await heard(final,'左侧正常')).includes('右侧正常'),'同时做完的回报应合并')
    const both=await heard(final,'右侧正常')
    assert.match(both,/这段时间 素材.*新多了/)
    assert.ok(!both.includes('node_modules') && !both.includes('.隐藏') && both.includes('里还有 23 个'))
    const images=(await look(helper((await helpers(main))[0].id),true)).messages
    assert.equal(images.filter(m=>m.kind==='image').length,12)
    assert.ok(images.some(m=>m.kind==='agent'))
    await final.finish('收工。')
    await when(main,'idle')
    // 失败状态和最近一句，换行不带到首页，完整交接文件还保留原话。
    const broken = await after(()=>say(a,'查失败',OPUS))
    await when(a,'running')
    await broken.run({crash:true})
    await when(a,'failed')
    assert.equal((await board()).videos.many.chapters[a.unit].state,'failed')
    const retry = await after(()=>say(a,'重试一次',OPUS))
    await retry.finish('重试完成\n'+'测试'.repeat(50))
    const done = await when(a,'idle')
    const line = (await board()).videos.many.chapters[a.unit].line
    assert.ok(line.startsWith('重试完成') && !line.includes('\n') && [...line].length<=80)
    assert.ok(done.log.startsWith(t.home+'/') && !done.log.startsWith(t.root+'/'))
    assert.ok(fs.readFileSync(done.log,'utf8').includes('重试一次'))
    // 章节先退出，帮手晚一些做完。三路话挤在一起，收件的 CLI 始终只有一个。
    const boss = await after(()=>say(main,'再派开场',OPUS))
    const editor = await after(()=>boss.call('cut_chapter',{chapter:a.unit,words:'先看素材',...OPUS}))
    const late = await after(()=>editor.call('call_agent',{name:'看颜色',task:'检查颜色',...GPT}))
    await editor.finish('已叫帮手')
    await when(a,'idle')
    const n = rounds.length
    await late.finish('颜色检查完毕')
    await when(helper((await helpers(a))[0].id),'idle')
    await wait(330)
    await Promise.all([say(a,'用户直接说的',OPUS),boss.call('cut_chapter',{chapter:a.unit,words:'主对话派的',...OPUS})])
    const merged = await until(()=>rounds[n],'汇合在一轮')
    await Promise.all(['用户直接说的','主对话派的','颜色检查完毕'].map(text=>heard(merged,text)))
    assert.equal(rounds.length,n+1)
    await merged.finish('三句都收到了')
    assert.ok((await heard(boss,'三句都收到了')).includes('颜色检查完毕'))
    await boss.finish('开场好了')
    await when(main,'idle')
    // 主对话换一家也不能停掉自己叫的帮手。新 Agent 收到原始要求和插话。
    const prior = await after(()=>say(main,'叫人后换模型',OPUS))
    const independent = await after(()=>prior.call('call_agent',{name:'检查',task:'审阅画面',...GPT}))
    await prior.finish('派好了')
    await when(main,'idle')
    const swapped = await after(()=>say(main,'换 Codex',GPT))
    await independent.finish('画面没问题')
    await heard(swapped,'画面没问题')
    await swapped.finish('收到')
    await when(main,'idle')
    // 多轮相互叫醒有尽头。直接说话才重置计数，不限制同时派给多少章。
    const loop = await after(()=>say(main,'测回报上限',OPUS))
    const ask = fail=>loop.call('call_agent',{name:'听音',task:'核对声音',...GPT},fail)
    for (let i=0;i<4;i++){
      const kid=await after(()=>ask(false))
      await kid.finish('听音完成'+i)
      await heard(loop,'听音完成'+i)
    }
    assert.match(await ask(true),/用户/)
    await say(main,'我再说一句',OPUS)
    const reset=await after(()=>ask(false))
    await reset.finish('准备回报')
    await when(helper((await helpers(main))[0].id),'idle')
    await stop(main)
    await wait(600)
    assert.equal((await look(main)).state,'stopped')
    const chats=JSON.parse(fs.readFileSync(t.home+'/chats.json','utf8')).chats
    assert.ok(chats.every(c=>!c.msgs.some(m=>['step','image'].includes(m.kind))))
    // 主对话、章节和帮手都不能私下再起一个内置帮手。只有前两者拿到 CuTable 工具。
    for (const {name,argv} of t.fake.starts()) {
      if (name==='claude') {
        const at=argv.indexOf('--disallowedTools')
        assert.deepEqual(argv.slice(at+1,at+4),['AskUserQuestion','Agent','Task'])
        const mcp=argv.indexOf('--mcp-config')
        if (mcp>=0) assert.equal(JSON.parse(argv[mcp+1]).mcpServers.cutable.alwaysLoad,true)
      } else {
        for (const flag of ['features.multi_agent=false','features.multi_agent_v2=false'])
          assert.equal(argv[argv.indexOf(flag)-1],'-c',flag)
      }
    }
    const saved = fs.readFileSync(t.home+'/chats.json','utf8')+fs.readFileSync(t.fake.dir+'/log.jsonl','utf8')+t.noise
    for (const {token} of rounds) if (token) assert.ok(!saved.includes(token),'轮次口令落盘或进入日志')
  } finally {
    for (const {socket} of rounds) socket.destroy()
    server.close()
  }
}

// 回报收据要能跨进程、跨重启。两个回报在不同轮次里各带一句用户的插话。
export async function reports({desk,until,OPUS,GPT}) {
  const t=await desk('reports',{env:{DESK_CHAT_OFFLINE:'800'}})
  const rounds=[], server=controller(t,rounds)
  await once(server,'listening')
  t.fake.set({tree:t.origin})
  const main={id:'many',room:'main'}
  const say=(a,text,opts={})=>t.api('/api/chat/send',{...a,requestId:randomUUID(),show:{text},...opts})
  const look=a=>t.api('/api/chat?'+new URLSearchParams(a))
  const when=(a,state)=>until(async()=>{const c=await look(a);return c.state===state && c},state)
  const after=async f=>{const n=rounds.length;await f();return until(()=>rounds[n],'新一轮')}
  const heard=(r,text)=>until(()=>t.fake.heard().find(x=>x.pid===r.pid && x.heard.includes(text)),text)
  const inbox=()=>JSON.parse(fs.readFileSync(t.home+'/chats.json')).chats.find(c=>c.kind==='main').inbox
  try {
    await t.up();await t.ready()
    const lead=await after(()=>say(main,'请帮手用持久模式',OPUS))
    const kid=await after(()=>lead.call('call_agent',{name:'核对',task:'核对图纸',...GPT,effort:'persistent'}))
    const h={id:'many',room:(await look(main)).helpers[0].id}
    assert.equal((await look(h)).effort,'persistent')
    await lead.finish('已派出');await when(main,'idle')
    t.fake.set({offline:'claude'})
    await say(h,'第一句改蓝色');await heard(kid,'第一句改蓝色')
    await kid.finish('蓝色好了');await when(main,'failed')
    assert.equal(inbox().length,1)
    const again=await after(()=>say(h,'第二句加边框'))
    await again.finish('边框好了');await when(h,'idle')
    await until(()=>inbox().length===2,'两份回报存下')
    await t.crash();t.fake.set({offline:null});await t.up();await t.ready()
    const n=rounds.length
    await wait(700);assert.equal(rounds.length,n)
    const resumed=await after(()=>say(main,'继续',OPUS))
    for(const s of ['第一句改蓝色','蓝色好了','第二句加边框','边框好了'])assert.ok(resumed.text.includes(s),s)
    await until(()=>inbox().length===0,'回执后才清理')
    await resumed.finish('收到');await when(main,'idle')
    const check=await after(()=>say(main,'继续核对',OPUS))
    assert.ok(!check.text.includes('蓝色好了'))
    await check.finish('完毕');await when(main,'idle')

    // 自动叫醒仍按最近一句用户要求派活。再次开口后，旧授权失效。
    const long={...GPT,effort:'persistent',words:'剪短'}
    const boss=await after(()=>say(main,'每章都用 persistent，按顺序剪',OPUS))
    const one=await after(()=>boss.call('cut_chapter',{chapter:1,...long}))
    await boss.finish('第一章已派'); await when(main,'idle')
    const wake=await after(()=>one.finish('第一章好了'))
    assert.ok(wake.text.includes('不是用户的新指令'))
    const two=await after(()=>wake.call('cut_chapter',{chapter:2,...long}))
    assert.equal((await t.look('2-展示')).effort,'persistent')
    await say(main,'剩下的按默认强度',OPUS)
    await heard(wake,'剩下的按默认强度')
    await until(async()=>(await look(main)).messages.some(m=>m.show?.text==='剩下的按默认强度' && m.status==='sent'),'新要求已收下')
    assert.match(await wake.call('cut_chapter',{chapter:3,...long},true),/用户自己选/)
    await two.finish('第二章好了'); await heard(wake,'第二章好了')
    await wake.finish('已剪两章'); await when(main,'idle')

    // 章节崩溃时有一句没收下。帮手还在做，用户重打后做完，卡片应恢复为完成。
    const parent=await after(()=>say(main,'再剪开场',OPUS))
    const edit=await after(()=>parent.call('cut_chapter',{chapter:1,words:'开场快一点',...OPUS}))
    const helper=await after(()=>edit.call('call_agent',{name:'检查',task:'查颜色',...GPT}))
    await t.say('字幕大点 演不回执'); await heard(edit,'字幕大点 演不回执')
    await edit.run({crash:true})
    const failed=await t.when('failed')
    assert.ok(failed.messages.some(m=>m.show?.text==='字幕大点 演不回执' && m.status==='failed'))
    await heard(parent,'没收下的话：字幕大点 演不回执')
    const retry=await after(()=>t.say('字幕大点'))
    await helper.finish('颜色查完了'); await heard(retry,'颜色查完了')
    await retry.finish('字幕改完了')
    const report=await heard(parent,'字幕改完了')
    assert.ok(report.heard.includes('用户直接说：字幕大点') && !report.heard.includes('没收下的话'))
    const cards=(await look(main)).messages.filter(m=>m.kind==='cut')
    assert.equal(cards.at(-1).items[0].state,'done')

    // 崩溃后只能读，主对话和章节都能打开。恢复写权限后，补存一次，不重复通知。
    const file=t.home+'/chats.json', last='3-结尾'
    await after(()=>parent.call('cut_chapter',{chapter:3,words:'保留结尾',...OPUS}))
    await until(()=>JSON.parse(fs.readFileSync(file)).chats.some(c=>c.work==='保留结尾' && c.msgs[0].status==='sent'),'第三章已收下')
    await t.crash()
    const before=fs.readFileSync(file)
    fs.chmodSync(t.home,0o500)
    try {
      await t.up()
      const old=await look(main), chapter=await t.look(last)
      assert.equal(old.state,'stopped')
      assert.ok(old.messages.some(m=>m.show?.text==='再剪开场'))
      assert.equal(chapter.state,'stopped')
      assert.equal(chapter.messages[0].show.text,'保留结尾')
      assert.ok(!chapter.log)
      assert.deepEqual(fs.readFileSync(file),before)
    } finally {fs.chmodSync(t.home,0o700)}
    await look(main)
    const interrupted=()=>inbox().filter(m=>m.text.includes('保留结尾'))
    assert.equal(interrupted().length,1)
    assert.ok(fs.readFileSync((await t.look(last)).log,'utf8').includes('保留结尾'))
    await t.crash(); await t.up(); await look(main)
    assert.equal(interrupted().length,1)
  } finally {
    for (const {socket} of rounds) socket.destroy()
    server.close()
  }
}
