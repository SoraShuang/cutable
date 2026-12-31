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
const proc = spawn('./demo.sh', ['--pick', '-AppleLanguages', '(zh-Hans)'], { // 下面按中文找字，不跟着这台电脑的语言变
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

// 跟着页面布局走的类名集中在这里，功能按钮一律用 data- 标记。
const ui = {title:'.bar>b, .bar>[data-home]', name:'.ws-title .name', home:'[data-home]', versions:'.versions', side:'.side-col',
  sideToggle:'.side-toggle', thumbs:'.version .shot img', sliding:'main[data-slide]'}
// 视频库里点一下只是选中那条视频，再点中间那一章才进去。
const card = id => '.project[data-id='+id+'] .open'
const enter = async id => {
  await click(card(id))
  await wait('!!document.querySelector("'+card(id)+'[aria-current=true]") && !!document.querySelector("a.unit-row[href*='+id+']")')
  await click('a.unit-row[href*='+id+']')
}

// 以页面坐标检查顶栏，以窗口坐标比对 AppKit 按钮。最左边是页名或「视频库」按钮，按钮要离红绿灯远一点，免得点错。
let lightHeight
async function checkHeader(zoom = 1) {
  const lights = await drive({chrome:true})
  const header = await js(`
    const bar = document.querySelector('.bar').getBoundingClientRect()
    const title = document.querySelector('${ui.title}').getBoundingClientRect()
    const out = [...document.querySelectorAll('.bar :is(button,a)')].filter(el => {
      const r = el.getBoundingClientRect()
      return r.width && (r.left<bar.left-1 || r.right>bar.right+1 || r.top<bar.top-1 || r.bottom>bar.bottom+1)
    }).map(el => el.title || el.textContent)
    return {top:bar.top, height:bar.height, left:title.left, right:title.right, end:innerWidth,
      width:title.width, center:title.top+title.height/2, out}
  `)
  const why = JSON.stringify({zoom,lights,header})
  lightHeight ??= lights.height
  assert.ok(lights.height>0 && lights.height===lightHeight && Math.abs(lights.left-16)<=1, why)
  assert.ok(Math.abs(header.top)<=1 && Math.abs(header.height-44)<=1, why)
  assert.ok(Math.abs(lights.center-22*zoom)<=1 && Math.abs(header.center-22)<=1, why)
  assert.ok(header.width>0 && header.left*zoom>=lights.right+39 && header.right<=header.end+1, why)
  assert.deepEqual(header.out,[],why)
}
async function checkNav(page) {
  const nav = await js(`
    const visible = s => [...document.querySelectorAll(s)].find(el => el.getClientRects().length &&
      el.checkVisibility({opacityProperty:true,visibilityProperty:true}))
    const back = visible('${ui.home}')
    const r = back?.getBoundingClientRect()
    return {
      old:!!visible('.bar .corner, [data-back-desk], [data-nav-kit]'),
      settings:!!visible('[data-app-settings]'), name:!!visible('${ui.name}'),
      mark:!!visible('.bar>.home img'), back:!!back, inBar:!!back?.closest('.bar') && r.top>=0 && r.bottom<=44 && r.left<innerWidth/3 &&
        back.textContent.trim()==='视频库' && !!back.querySelector('img')
    }
  `)
  const lib = page==='lib'
  assert.deepEqual(nav, {old:false, settings:true, mark:true, name:!lib, back:!lib, inBar:!lib}, page)
}
async function checkColumns(narrow = false, folded = false) {
  await wait('!document.querySelector("'+ui.sliding+'")')
  const {width, left, right, player, scroll} = await js(`
    const rect = s => document.querySelector(s).getBoundingClientRect().toJSON()
    const main = document.querySelector('main')
    return {width:innerWidth, left:rect('${ui.versions}'), right:rect('${ui.side}'), player:rect('.player'),
      scroll:main.scrollHeight-main.clientHeight}
  `)
  const stacked = width<960
  const sideWidth = folded ? 50 : Math.max(296,Math.min(398,width*.225))
  const verWidth = stacked || narrow ? 68 : Math.max(148,Math.min(200,width*.116))
  const why = JSON.stringify({width,left,right,player,scroll})
  assert.ok(Math.abs(left.width-verWidth)<=1 && left.right<=player.left+1, why)
  assert.ok(right.width>0 && right.height>0 && (stacked ? right.top>=player.bottom-1 :
    right.left>=player.right-1 && Math.abs(right.width-sideWidth)<=1), why)
  assert.ok(stacked || scroll<=1, '三栏时整页不能滚 '+why)
  await checkNav('desk')
}
// 仅测容器边界会漏掉 WebKit 把 video 画到控件上方的情况。
async function checkPlayer(width = 780, zoom = 1) {
  const view = await js(`
    const root = document.querySelector('.player')
    const bounds = selector => root.querySelector(selector).getBoundingClientRect()
    const row = bounds('.p-row')
    const controls = [...root.querySelectorAll('.p-row button, .p-say textarea')]
    const blocked = controls.filter(el => {
      const r = el.getBoundingClientRect()
      return r.width && r.height && (
        el.closest('.p-row') && (r.left<row.left-1 || r.right>row.right+1 || r.bottom>row.bottom+1) ||
        !el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2)))
    })
    return {
      top:root.getBoundingClientRect().top, bottom:root.getBoundingClientRect().bottom,
      width:innerWidth, height:innerHeight, rowBottom:row.bottom, controls:controls.length,
      over:document.documentElement.scrollWidth - document.documentElement.clientWidth, // 接了鼠标时系统常显滚动条，页面会窄 17px
      scroll:document.documentElement.scrollHeight - document.documentElement.clientHeight,
      video:bounds('video').bottom, bar:bounds('.p-bar').top,
      glass:[root,...root.querySelectorAll('*')].filter(el => [null,'::before','::after'].some(x => getComputedStyle(el,x).backdropFilter!=='none')).map(el => el.className), // 盖在视频上的毛玻璃会留下一块空白
      last:[...root.querySelectorAll('.p-row button')].filter(el => el.getClientRects().length).at(-1).title,
      blocked:blocked.map(el => el.title || el.placeholder)
    }
  `)
  assert.ok(Math.abs(view.width-width/zoom)<1.5 && Math.abs(view.height-560/zoom)<1.5 &&
    view.glass.length===0 && view.last==='全屏' &&
    view.over<=0 && view.scroll<=1 && view.top>=43 && view.bottom<=view.height+1 &&
    view.controls>0 && view.rowBottom<=view.height+1 && view.video<=view.bar+1, JSON.stringify(view))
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
  const library = '!!document.querySelector("'+card('raw')+'") && !loading && !moving'
  const rawReady = 'document.querySelector(".raw-player video")?.duration===75 && !loading && !moving'
  await wait(library)
  await checkNav('lib')
  await checkHeader()
  await click('[data-app-settings]')
  await wait('!!document.querySelector("#dlg[open] [data-theme-picker]")')
  await click('[data-app-settings-done]')
  await wait('!document.querySelector("#dlg").open')
  await enter('raw')
  await wait(rawReady)
  // 刷新留在当前页，不能再次走冷启动的视频库首页。
  const start = await js('setTimeout(() => location.reload(),30); return performance.timeOrigin')
  await until(()=>js('performance.timeOrigin!=='+start+' && '+rawReady).catch(()=>false),'刷新原片页')
  await checkHeader()
  await checkColumns()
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
  const colors = `(() => {
    const button = getComputedStyle(document.querySelector('[data-handoff]'))
    return [getComputedStyle(document.body).backgroundColor, button.backgroundColor, button.color]
  })()`
  const [beforeTheme, afterTheme] = await js(`
    const before = ${colors}
    document.querySelector('[data-theme-choice=dark]').click()
    return [before,${colors}]
  `)
  assert.equal(beforeTheme[0],'rgb(255, 255, 255)')
  assert.equal(afterTheme[0],'rgb(32, 32, 32)')
  assert.notEqual(beforeTheme[2],afterTheme[2])
  await sleep(300)
  assert.deepEqual(afterTheme, await js(colors), '切换主题的第一帧，按钮前景和背景就应是最终颜色')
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
  await checkHeader()
  await checkColumns()
  await drive({menu:'settings'})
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
  await checkHeader()
  await click(ui.home)
  await wait(library)
  await checkNav('lib')
  await enter('cut')
  await wait('document.querySelector(".player:not(.raw-player) video")?.duration===75 && !loading && !moving')
  await shot('09-成片')
  // 评论横条按画面高度摆，画面大了离底边很远。鼠标放上去也要展开，不能是空白胶囊。
  assert.equal(await js(`const cap = document.querySelector('.p-cap'); cap.style.bottom = '150px'
    const r = cap.getBoundingClientRect()
    cap.closest('.p-box').dispatchEvent(new PointerEvent('pointermove',{clientX:r.x+r.width/2,clientY:r.bottom-2,pointerType:'mouse',bubbles:true}))
    const open = cap.classList.contains('near'); cap.classList.remove('near'); cap.style.bottom = ''
    return open`), true)
  const cutBottom = await checkPlayer()
  await checkColumns()
  console.log('780×560 下原片、成片播放器底边', rawBottom, cutBottom)
  await click('button[data-raw]')
  await wait('document.querySelector(".raw-player video")?.duration===75 && !loading && !moving')
  await shot('10-有版本原片')
  await checkPlayer()
  assert.deepEqual(await drive({size:[1000,560]}), {width:1000,height:560})
  await wait('innerWidth===1000 && innerHeight===560')
  await shot('11-窄窗口')
  await checkPlayer(1000)
  // 中间整栏一起滚。画面滑走后再点这条原片，要自己滑回来。假工程原片少，先把列表撑长。
  assert.ok(await js('document.querySelector("section.raw").style.minHeight="900px"; const w=document.querySelector(".workspace"); w.scrollTop=1e6; return w.scrollTop')>500)
  assert.ok(await js('document.querySelector(".player").getBoundingClientRect().bottom')<44)
  await click('.file.active [data-raw]')
  await wait('Math.abs(document.querySelector(".player").getBoundingClientRect().top-54)<=1')
  await js('document.querySelector("section.raw").style.minHeight=""; document.querySelector(".workspace").scrollTop=0')
  await checkColumns()
  console.log('设置重新检测、最小窗口、深色、原片拖动、全屏通过')

  // ⌘+ 不按 Shift 时系统收到的是 ⌘=，两种都要接住。红绿灯不放大，标题要一直让开它。
  await drive({size:[780,560]})
  await wait('innerWidth===780')
  for (const [key,shift,zoom] of [['=',false,1.1],['+',true,1.25],['=',false,1.5],['-',false,1.25],
    ['0',false,1],['-',false,.9],['0',false,1],['=',false,1.1],['=',false,1.25],
    ['=',false,1.5],['=',false,1.75],['=',false,2]]) {
    assert.deepEqual(await drive({key,shift}), {hit:true})
    await wait(`Math.abs(innerWidth-780/${zoom})<1.5`)
    assert.equal(JSON.parse(fs.readFileSync(home+'/support/zoom.json')).zoom, zoom)
    await checkHeader(zoom)
    // WebKit 放大后会算错 @container 的 px，控制条因此挤出去过。
    await checkPlayer(780,zoom)
  }
  await checkColumns()
  await click('[data-version=v3]')
  await wait('document.querySelector(".player:not(.raw-player) video")?.duration===75 && !loading && !moving')
  await checkPlayer(780,2)
  await drive({key:'0'})
  await wait('innerWidth===780')
  console.log('放大、缩小、还原和记住大小通过')

  // 菜单栏跟着界面语言马上换，快捷键和点了做什么都不变。⌘W、⌘Q 会关窗口，⌘C、⌘V 会动剪贴板，只核对不按。
  const menus = async () => (await drive({menu:'list'})).items
  const speak = async lang => {
    assert.equal(await js(`return (await fetch('/api/app/lang',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"lang":"${lang}"}'})).status`),200)
    assert.equal(JSON.parse(fs.readFileSync(home+'/support/lang.json')).lang, lang)
    return menus()
  }
  const HAN = /[\u4e00-\u9fff]/, moves = list => list.filter(x=>x[3]).map(x=>x.slice(1))
  await speak('en')
  const chinese = await speak('zh'), english = await speak('en')
  assert.deepEqual(english.filter(x=>HAN.test(x[0])),[])
  assert.deepEqual(moves(english),moves(chinese))
  const both = list => list.map(x=>x[0])
  for (const x of ['关于 CuTable','设置…','服务','隐藏 CuTable','隐藏其他','退出 CuTable','文件','关闭窗口','编辑','撤销','重做','剪切','复制','粘贴','全选',
    '显示','放大','缩小','实际大小','进入全屏幕','窗口','最小化','缩放','帮助']) assert.ok(both(chinese).includes(x),'菜单里没有 '+x)
  for (const [key,action] of [['x','cut:'],['c','copy:'],['v','paste:'],['a','selectAll:']]) {
    assert.ok(english.some(x=>x[1]===key && x[3]===action),'⌘'+key.toUpperCase()+' 不见了')
  }
  for (const key of ['w','q']) assert.ok(english.some(x=>x[1]===key),'⌘'+key.toUpperCase()+' 不见了')
  for (const lang of ['en','zh']) {
    await speak(lang)
    for (const [key,zoom] of [['=',1.1],['0',1]]) {
      assert.deepEqual(await drive({key}), {hit:true})
      await wait(`Math.abs(innerWidth-780/${zoom})<1.5`)
    }
  }
  console.log('菜单栏中英切换通过。中文界面里还是英文的：',both(chinese).filter(x=>!HAN.test(x) && x!=='CuTable').join('、') || '没有')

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
  await wait('!loading && !moving && one?.id==="chapters" && !!document.querySelector("button[data-tab=changes]")')
  await wait('document.querySelectorAll("'+ui.thumbs+'").length===3 && [...document.querySelectorAll("'+ui.thumbs+'")].every(i=>i.naturalWidth>0 && i.naturalWidth<=320 && i.naturalHeight<=180)')
  await checkColumns()
  await click('[data-ver-toggle]')
  await checkColumns(true)
  await click('[data-ver-toggle]')
  await click(ui.sideToggle)
  await checkColumns(false,true)
  await click(ui.sideToggle)
  await checkColumns()
  await click('button[data-tab=changes]')
  for (const [v,model] of [['v3','gemini'],['v2','claude'],['v1','gpt']]) {
    await click('[data-version='+v+']')
    await wait(`[...document.querySelectorAll(".wc-logo")].some(i=>i.naturalWidth>0 && i.src.endsWith("/${model}.svg"))`)
  }
  await shot('12-模型和版本')
  const menu = async name => {
    await js('const a=document.querySelector(".clip.ch[data-chapter=\\"'+name+'\\"]"), r=a.getBoundingClientRect(); a.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,button:2,clientX:r.left+20,clientY:r.top+20}))')
    await wait('document.querySelector("#ch-menu").matches(":popover-open")')
  }
  const action = async (name, act) => {
    await menu(name)
    await click('[data-ch-action='+act+']')
  }
  // 能力在载入本章时决定。未提供系统废纸篓，先确认禁止删除，再让改名后的页面检测假工具。
  await menu('1-开场')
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
