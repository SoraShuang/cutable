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
  throw Error('等待超时 ' + label)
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
      bottom:root.getBoundingClientRect().bottom, width:document.documentElement.scrollWidth,
      video:bounds('video').bottom, bar:bounds('.p-bar').top,
      blocked:blocked.map(el => el.title || el.placeholder)
    }
  `)
  assert.ok(view.bottom <= 560 && view.width === width && view.video <= view.bar+1, JSON.stringify(view))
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
  assert.notEqual(before.dev,fs.statSync(raw).dev)
  assert.equal((await drag('enter',big)).items[0].move,false)
  await wait('document.querySelector("[data-app-drop-pill]").innerText.includes("复制到")')
  await drag('drop',big)
  const task = await wait('activeTask?.id')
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
  await wait('!document.querySelector("#toast").matches(":popover-open")')

  await drive({menu:'settings'})
  await wait('document.querySelector("#dlg[open] [data-app-settings-dialog]")!=null')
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
  await click('[title="换成深色"]')
  await wait('document.documentElement.dataset.theme==="dark" && !document.documentElement.hasAttribute("data-flip")')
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
