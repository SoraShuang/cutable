// 真窗口验收。所有拖入、点击都通过 /api/app/test 进入 WKWebView，磁盘另行核对。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {spawn, execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'

async function reserve() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
const a = await reserve(), b = await reserve()
const port = a.address().port, guard = b.address().port
assert.ok(port > 4500 && guard > 4500)
a.close() // 留住 guard，先在测试端口模拟网页版已开启。
const origin = 'http://127.0.0.1:' + port
const proc = spawn('./demo.sh', ['--pick'], {
  cwd: new URL('../', import.meta.url),
  env: {...process.env, PORT: String(port), DESK_GUARD_PORT: String(guard)},
  stdio: ['ignore', 'pipe', 'inherit']
})
const exited = once(proc, 'exit')
let output = ''
proc.stdout.on('data', chunk => {output += chunk})
async function until(probe, label, interval = 40) {
  const end = Date.now() + 15000
  do {
    if (proc.exitCode != null) throw Error('窗口提前退出 ' + output)
    const value = await probe()
    if (value) return value
    await sleep(interval)
  } while (Date.now() < end)
  const page = await js('[location.hash,document.querySelector("#toast")?.innerText,document.querySelector("#dlg[open]")?.innerText,document.visibilityState,document.hasFocus(),toastEnd?.playState,toastEnd?.currentTime]').catch(()=>[])
  throw Error('等待超时 ' + label + JSON.stringify(page))
}
async function api(path, data, status = 200) {
  const opts = data ? {method:'POST', headers:{origin, 'content-type':'application/json'}, body:JSON.stringify(data)} : {}
  const response = await fetch(origin + path, {...opts, signal:AbortSignal.timeout(23000)})
  const value = await response.json()
  assert.equal(response.status, status, path + ' ' + JSON.stringify(value))
  return value
}
const drive = (data, status) => api('/api/app/test', data, status)
const js = async code => (await drive({eval:code})).result
const wait = code => until(() => js(code), code)
const click = selector => js('document.querySelector(' + JSON.stringify(selector) + ').click()')
const drag = (phase, ...paths) => drive({drag:phase, paths, x:380, y:240})
// 仅测容器边界会漏掉 WebKit 把 video 画到控件上方的情况。
async function checkPlayer(width = 780) {
  const view = await js(`
    const root = document.querySelector('.player')
    const bounds = selector => root.querySelector(selector).getBoundingClientRect()
    const controls = [...root.querySelectorAll('.p-row .p-btn, .p-say textarea')]
    const blocked = controls.filter(el => {
      const r = el.getBoundingClientRect()
      return r.width && r.height && !el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
    })
    return {
      bottom:root.getBoundingClientRect().bottom, width:innerWidth,
      over:document.documentElement.scrollWidth - document.documentElement.clientWidth, // 接了鼠标时系统常显滚动条，页面会窄 17px
      video:bounds('video').bottom, bar:bounds('.p-bar').top,
      blocked:blocked.map(el => el.title || el.placeholder)
    }
  `)
  assert.ok(view.bottom <= 560 && view.width === width && view.over === 0 && view.video <= view.bar+1, JSON.stringify(view))
  assert.deepEqual(view.blocked,[])
  return view.bottom
}
const shot = async name => {
  const {path, frame} = await drive({shot:name})
  assert.equal(path, home + '/shots/' + name + '.png')
  const png = fs.readFileSync(path)
  assert.equal(png.toString('ascii',1,4), 'PNG')
  const pixels = await js('[innerWidth*devicePixelRatio, innerHeight*devicePixelRatio]')
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], pixels)
  console.log('快照', path, frame ? '含窗口按钮' : '页面')
}
let home, mount
const disk = (...args) => execFileSync('/usr/bin/hdiutil', args, {stdio:'inherit'})
try {
  await until(() => output.includes('CuTable ' + origin + ' '), '启动')
  home = output.match(/临时样例\s+(\/private\/tmp\/desk-demo-[a-zA-Z0-9]+)/)[1]
  const root = home + '/root', raw = root + '/单支原片/原片'
  await until(async () => {
    const res = await drive({eval:'!!document.querySelector("[data-app-web-card]")'}).catch(() => ({}))
    return res.result
  }, '网页版占用提示')
  fs.symlinkSync('/private/tmp', home + '/shots')
  await drive({shot:'outside'},400)
  fs.unlinkSync(home + '/shots')
  await shot('00-网页版占用')
  assert.deepEqual(await js('[innerWidth,innerHeight]'), [1280,820])
  b.close()
  await click('[data-app-recheck]')
  await wait('!!document.querySelector("[data-app-pick-card]")')
  assert.equal(await js('const value = await Promise.resolve(42); return value'), 42)
  assert.equal(await js('document.querySelector("noscript")?.click()'), null)
  assert.deepEqual(await js('await new Promise(r=>setTimeout(()=>r([1,"异步",null]),30))'), [1,'异步',null])
  assert.match((await drive({eval:'Promise.reject(Error("校验异常"))'},400)).error, /校验异常/)
  await drive({shot:'../escape'},400)
  await drive({drag:'enter',paths:['/private/tmp']},400)
  fs.symlinkSync('/private/tmp', home + '/link')
  await drive({drag:'drop',paths:[home+'/link']},400)
  fs.unlinkSync(home + '/link')
  assert.equal((await fetch(origin + '/api/app/test', {method:'POST'})).status,403)
  await drive(null,404)
  assert.deepEqual(await drive({size:[1280,820]}), {width:1280,height:820})
  await shot('01-选库')
  const entered = await drag('enter',root)
  assert.equal(entered.ticket,'')
  assert.deepEqual((await drag('over')).items,entered.items)
  await wait('document.querySelector("[data-app-pick-card]").dataset.dragOver==="ok"')
  await drag('leave')
  await wait('!document.querySelector("[data-app-pick-card]").dataset.dragOver')
  await drag('enter',root)
  assert.ok((await drag('drop',root)).ticket)
  await wait('document.documentElement.dataset.app==="ready"')
  assert.equal((await api('/api/app')).root,root)
  await js('location.hash="#/raw"')
  await wait('document.querySelector(".raw-player video")?.duration===75 && !loading && !moving')
  await shot('02-工作台')
  const src = home + '/second.mp4', dst = raw + '/second.mp4', ino = fs.statSync(src).ino
  assert.equal((await drag('enter',src)).items[0].move,true)
  await wait('document.querySelector("[data-app-drop-pill]").innerText.includes("移到")')
  await shot('03-同卷拖入')
  await drag('drop',src)
  await wait('document.querySelector("#toast button")?.textContent==="撤销"')
  assert.equal(fs.statSync(dst).ino,ino)
  assert.ok(!fs.existsSync(src))
  await sleep(250)
  await shot('04-撤销按钮')
  await click('#toast button')
  await wait('document.querySelector("#toast").textContent.includes("已撤销")')
  assert.equal(fs.statSync(src).ino,ino)
  assert.ok(!fs.existsSync(dst))
  console.log('同卷移动和撤销通过')

  const volume = home + '/mount', image = home + '/copy'
  fs.mkdirSync(volume)
  disk('create','-quiet','-size','3g','-type','SPARSE','-fs','APFS','-volname','CuTableTest', image)
  disk('attach','-quiet','-nobrowse','-noautoopen','-mountpoint',volume,image+'.sparseimage')
  mount = volume
  const big = mount + '/跨卷.mov'
  fs.copyFileSync(src,big)
  fs.truncateSync(big, 2 * 1024 ** 3)
  const before = fs.statSync(big), files = fs.readdirSync(raw)
  const {chapterRev:rev} = await api('/api/video?id=chapters')
  assert.notEqual(before.dev,fs.statSync(raw).dev)
  assert.equal((await drag('enter',big)).items[0].move,false)
  await wait('document.querySelector("[data-app-drop-pill]").innerText.includes("复制到")')
  await drag('drop',big)
  const task = await wait('activeTask?.id')
  const busy = await api('/api/chapter/edit',{id:'chapters',rev,unit:'1-开场',action:'rename',newName:'测试',preview:true},409)
  assert.match(busy.error,/正在处理|导入/)
  const status = () => api('/api/app/import?task=' + task)
  await wait('!document.querySelector("[data-app-copy]").hidden')
  await until(async () => {
    const r = await status()
    assert.equal(r.state,'copying')
    return r.bytes >= r.bytesTotal * 0.49
  }, '跨卷复制进度', 8)
  await click('[data-app-copy-cancel]')
  await wait('document.querySelector("#toast").textContent.includes("已取消")')
  const done = await status()
  assert.equal(done.state,'cancelled')
  assert.ok(done.bytes > 0 && done.bytes < before.size)
  assert.deepEqual(fs.readdirSync(raw), files)
  const after = fs.statSync(big)
  for (const key of ['ino','size','mtimeMs']) assert.equal(after[key],before[key])
  console.log('跨卷已取消', done.bytes, '/', done.bytesTotal,'源文件没动，目标无残留')
  await shot('04-跨卷取消')
  // 后台 WKWebView 会暂停动画，鼠标停在提示上也会暂停它的倒计时。
  await drive({front:true})
  await wait(`(() => {
    const t=document.querySelector('#toast')
    if (toastEnd?.playState==='paused') t.dispatchEvent(new PointerEvent('pointerleave'))
    return !t.matches(':popover-open')
  })()`)

  await drive({menu:'settings'})
  await wait('!!document.querySelector("#dlg[open] [data-settings-dialog] [data-theme-picker]")')
  assert.ok(await js('!!document.querySelector("[data-app-disk]")'))
  await drive({appearance:'unknown'},400)
  assert.equal(await js('document.querySelector("[data-theme-choice=system]").ariaPressed'), 'true')
  await js('window.testVideo = document.querySelector(".raw-player video"); return true')
  const appearance = async mode => {
    await drive({appearance:mode})
    if (mode !== 'system') {
      await wait('matchMedia("(prefers-color-scheme:dark)").matches === ' + (mode === 'dark'))
    }
  }
  const theme = async (choice, actual) => {
    await wait('document.documentElement.dataset.theme === "' + actual + '"')
    assert.deepEqual(await js(`
      const choices = [...document.querySelectorAll('#dlg[open] [data-theme-choice]')]
      return [localStorage.theme, getComputedStyle(document.documentElement).colorScheme,
        choices.map(b => [b.dataset.themeChoice,b.getAttribute('aria-pressed')]),
        testVideo === document.querySelector('.raw-player video'),
        document.documentElement.hasAttribute('data-flip')]
    `), [choice,actual,['light','dark','system'].map(t => [t,String(t===choice)]),true,false])
  }
  await appearance('dark')
  await click('[data-theme-choice=light]')
  await theme('light','light')
  await appearance('light')
  await appearance('dark')
  await theme('light','light')
  // 和文字同时换底色，防止浅色按钮在切深色后的前几帧变成白底白字。
  assert.deepEqual(await js(`
    const bg = () => getComputedStyle(document.querySelector('[data-open-raw]')).backgroundColor
    const before = bg()
    document.querySelector('[data-theme-choice=dark]').click()
    return [before,bg()]
  `), ['rgb(255, 255, 255)','rgb(24, 28, 37)'])
  await appearance('light')
  await theme('dark','dark')
  await click('[data-theme-choice=system]')
  await theme('system','light')
  await appearance('dark')
  await theme('system','dark')
  await appearance('light')
  await theme('system','light')
  await appearance('system')
  await click('[data-theme-choice=light]')
  await theme('light','light')
  const tool = 'document.querySelector("[data-app-tool=v2]").innerText'
  assert.match(await js(tool),/可用/)
  fs.renameSync(home + '/v2',home + '/v2-off')
  await click('[data-app-recheck-tools]')
  await wait(tool+'.includes("未找到")')
  fs.renameSync(home + '/v2-off',home + '/v2')
  await click('[data-app-recheck-tools]')
  await wait(tool+'.includes("可用")')
  assert.deepEqual(await drive({size:[640,420]}), {width:780,height:560})
  await wait('innerWidth===780 && innerHeight===560')
  await shot('05-设置')
  await click('[data-app-settings-done]')
  await wait('!document.querySelector("#dlg").open')
  await shot('06-最小窗口')
  const rawBottom = await checkPlayer()
  await click('[data-app-settings]')
  await wait('!!document.querySelector("#dlg[open] [data-theme-choice=dark]")')
  await theme('light','light')
  await click('[data-theme-choice=dark]')
  await theme('dark','dark')
  await click('[data-app-settings-done]')
  await wait('!document.querySelector("#dlg").open')
  await shot('07-深色')

  // 模拟 WebKit 只触发一次 input，抬起时应按最终位置补 seek。
  await js(`(() => {
    const el = document.querySelector('.raw-player .p-line input')
    const {left,width} = el.parentElement.getBoundingClientRect()
    const send = (type,f) => el.dispatchEvent(new PointerEvent(type,{pointerId:7,isPrimary:true,button:0,clientX:left+width*f}))
    send('pointerdown',0.1)
    el.value=7.5; el.dispatchEvent(new Event('input'))
    send('pointerup',0.6)
  })()`)
  await wait('Math.abs(document.querySelector(".raw-player video").currentTime-45)<0.2')
  await click('.raw-player [title="全屏"]')
  await wait('document.fullscreenElement?.classList.contains("raw-player") && innerWidth>780')
  // AppKit 隐藏菜单栏时还会再次改变可视高度，等原生转场完成后核对 PNG 尺寸。
  await sleep(1100)
  await shot('08-全屏')
  // 屏幕比视频更宽（16:9 外接屏）时，画面曾撑出去盖住控制条。
  assert.deepEqual(await js(`
    return [...document.fullscreenElement.querySelectorAll('.p-row .p-btn')].filter(el => {
      const r = el.getBoundingClientRect()
      return r.width && r.height && !el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2))
    }).map(el => el.title)
  `), [])
  await js('document.exitFullscreen()')
  await wait('!document.fullscreenElement && innerWidth===780')
  await sleep(650)
  await js('location.hash="#/cut"')
  await wait('document.querySelector(".player:not(.raw-player) video")?.duration===75 && !loading && !moving')
  await shot('09-成片')
  const cutBottom = await checkPlayer()
  console.log('780×560 下原片、成片播放器底边', rawBottom, cutBottom)
  await click('button[data-raw]')
  await wait('document.querySelector(".raw-player video")?.duration===75 && !loading && !moving')
  await shot('10-有版本原片')
  await checkPlayer()
  assert.deepEqual(await drive({size:[1000,560]}), {width:1000,height:560})
  await wait('innerWidth===1000 && innerHeight===560')
  await shot('11-窄窗口')
  await checkPlayer(1000)
  console.log('设置重新检测、最小窗口、深色、原片拖动、全屏通过')

  // ⌘+ 不按 Shift 时系统收到的是 ⌘=，两种都要接住。红绿灯不放大，标题要一直让开它。
  await drive({size:[780,560]})
  await wait('innerWidth===780')
  for (const [key,shift,zoom] of [['=',false,1.1],['+',true,1.25],['=',false,1.5],['-',false,1.25],['0',false,1],['-',false,.9],['0',false,1],['=',false,1.1],['=',false,1.25],['=',false,1.5]]) {
    assert.deepEqual(await drive({key,shift}), {hit:true})
    await wait(`Math.abs(innerWidth-780/${zoom})<1.5`)
    assert.equal(JSON.parse(fs.readFileSync(home+'/support/zoom.json')).zoom, zoom)
    const left = await js(`document.querySelector('.bar .title').getBoundingClientRect().left*${zoom}`)
    assert.ok(left > 77 && left < 83, '标题位置 '+left)
  }
  // WebKit 放大后会算错 @container 的 px，控制条因此挤出去过。
  assert.deepEqual(await js(`
    const row = document.querySelector('.raw-player .p-row').getBoundingClientRect()
    return [...document.querySelectorAll('.raw-player .p-row button')].filter(el => {
      const r = el.getBoundingClientRect()
      return r.width && (r.right > row.right || r.bottom > row.bottom)
    }).map(el => el.title)
  `), [])
  await drive({key:'0'})
  await wait('innerWidth===780')
  console.log('放大、缩小、还原和记住大小通过')

  // 走实际的菜单、拖动、预检和撤销路径。废纸篓替身只接受这一份假工程。
  await drive({size:[1280,820]})
  await wait('innerWidth===1280')
  const folder = root+'/分章', first = folder+'/1-开场'
  const stamp = fs.statSync(first).ino
  const original = fs.readFileSync(first+'/.raw-comments.json')
  const fixture = folder+'/2-展示/剪辑工程'
  fs.mkdirSync(fixture+'/.v2',{recursive:true})
  fs.mkdirSync(fixture+'/scripts')
  const script = fixture+'/scripts/edit.py'
  fs.writeFileSync(script,'asset = "../../1-开场/原片/a.mp4"')
  await js('location.hash="#/chapters"')
  await wait('!loading && !moving && one?.id==="chapters" && !!document.querySelector(".side-head [data-tab=changes]")')
  await wait('document.querySelectorAll(".v-thumb img").length===3 && [...document.querySelectorAll(".v-thumb img")].every(i=>i.naturalWidth>0 && i.naturalWidth<=320 && i.naturalHeight<=180)')
  await click('.side-head [data-tab=changes]')
  for (const [v,model] of [['v3','gemini'],['v2','claude'],['v1','gpt']]) {
    await click('[data-version='+v+']')
    await wait(`[...document.querySelectorAll(".wc-logo")].some(i=>i.naturalWidth>0 && i.src.endsWith("/${model}.svg"))`)
  }
  await shot('12-模型和版本')
  const action = async (name, act) => {
    await click('[data-chapter-more="'+name+'"]')
    await click('[data-ch-action='+act+']')
  }
  // 能力在载入本章时决定。未提供系统废纸篓，先确认禁止删除，再让改名后的页面检测假工具。
  await click('[data-chapter-more="1-开场"]')
  assert.equal(await js('document.querySelector("[data-ch-action=delete]").disabled'),true)
  await js('hideChapterMenu()')
  fs.writeFileSync(home+'/trash',`#!/bin/sh
set -eu
[ "$3" = "$HOME/root/分章/2-新开场" ]
mv "$3" "$HOME/recycled"
printf '{"path":"%s/recycled"}\\n' "$HOME"
`,{mode:0o755})
  await action('1-开场','rename')
  await js('document.querySelector("#dlg input").value="新开场"')
  await click('#dlg button.hot')
  await wait('document.querySelector("#dlg[open] .tip")?.textContent.includes("2-展示")')
  assert.equal(fs.statSync(first).ino, stamp)
  await click('#dlg [value=yes]')
  await wait('!chapterEditBusy && document.querySelector("[data-chapter=\\"1-新开场\\"]") && !loading && !moving')
  assert.equal(fs.statSync(folder+'/1-新开场').ino,stamp)
  assert.equal(fs.readFileSync(script,'utf8'),'asset = "../../1-开场/原片/a.mp4"')
  assert.ok(await js('location.hash.includes("v=v1")'))
  await js(`(() => {
    const [a,b]=document.querySelectorAll('a.clip.ch')
    const fire=(type,x)=>a.dispatchEvent(new PointerEvent(type,{pointerId:8,isPrimary:true,button:0,clientX:x,clientY:a.getBoundingClientRect().top+10,bubbles:true}))
    fire('pointerdown',a.getBoundingClientRect().left+5)
    fire('pointermove',b.getBoundingClientRect().right-1)
    fire('pointerup',b.getBoundingClientRect().right-1)
  })()`)
  await wait('!chapterEditBusy && document.querySelector("[data-chapter=\\"2-新开场\\"]") && !loading && !moving')
  const moved=folder+'/2-新开场'
  assert.equal(fs.statSync(moved).ino,stamp)
  assert.deepEqual(fs.readFileSync(moved+'/.raw-comments.json'),original)
  await sleep(200)
  await action('2-新开场','delete')
  await wait('document.querySelector("#dlg[open] .danger")!=null')
  await click('#dlg [value=yes]')
  await wait('document.querySelector("#toast button")?.textContent==="撤销" && !chapterEditBusy')
  assert.equal(fs.statSync(home+'/recycled').ino,stamp)
  await click('#toast button')
  await wait('document.querySelector("#toast").textContent.includes("已撤销")')
  assert.equal(fs.statSync(moved).ino,stamp)
  console.log('通过：三个模型图标、历史版小图、改名确认、保留旧版、拖动重排、删除和撤销')
} finally {
  if (b.listening) b.close()
  if (home && proc.exitCode == null) {
    await api('/api/app/quit',{}).catch(() => {})
    await Promise.race([exited, sleep(3500,undefined,{ref:false})])
  }
  if (proc.exitCode == null) proc.kill()
  if (mount) {
    disk('detach',mount)
    fs.unlinkSync(home + '/copy.sparseimage')
  }
}
assert.equal(proc.exitCode,0)
await import('./startup.mjs')
