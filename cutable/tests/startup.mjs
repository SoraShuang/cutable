// 每个用例启动独立的无痕窗口，使用空白临时档案，不读取已安装应用的偏好。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'

const source = fileURLToPath(new URL('../target/release/bundle/macos/cutable.app',import.meta.url))
const app = fs.mkdtempSync('/private/tmp/cutable-startup-')+'/test.app'
fs.cpSync(source,app,{recursive:true,mode:fs.constants.COPYFILE_FICLONE})
execFileSync('/usr/bin/plutil',['-replace','CFBundleIdentifier','-string','local.cutable.startup.'+process.pid,app+'/Contents/Info.plist'])
execFileSync('/usr/bin/codesign',['--force','--sign','-',app])
const exe = app+'/Contents/MacOS/cutable'
fs.accessSync(exe,fs.constants.X_OK)
async function startup(appearance, stored, expected, system = 'zh-Hans-CN', fallback = false) {
  const socket = createServer().listen(0,'127.0.0.1')
  await once(socket,'listening')
  const {port} = socket.address()
  await new Promise(r => socket.close(r))
  assert.ok(port > 4500)
  const origin = 'http://127.0.0.1:' + port
  const home = fs.mkdtempSync('/private/tmp/cutable-boot-')
  const env = {...process.env, HOME:home, CFFIXED_USER_HOME:home, TMPDIR:home, DESK_BIN:home,
    DESK_APP_DATA:home+'/support', PORT:String(port), DESK_TEST_APPEARANCE:appearance}
  for (const key of ['DESK_DATA','DESK_ROOT','DESK_GUARD_PORT','DESK_TEST_THEME','DESK_TEST_SKIP_READY']) delete env[key]
  if (stored) env.DESK_TEST_THEME = stored
  if (fallback) env.DESK_TEST_SKIP_READY = '1'
  const proc = spawn(exe,['-AppleLanguages','('+system+')'],{env}) // 只骗这一个进程，不改电脑的语言
  const exited = once(proc,'exit')
  let logs = ''
  for (const s of [proc.stdout,proc.stderr]) s.on('data', chunk => { logs += chunk })
  const until = async probe => {
    const end = Date.now()+8000
    while (proc.exitCode == null && Date.now()<end) {
      const r = await probe()
      if (r) return r
      await sleep(30)
    }
    throw Error('启动检查超时 '+logs)
  }
  const call = async (body, path = 'test') => {
    const r = await fetch(origin+'/api/app/'+path, {method:'POST', headers:{origin,'content-type':'application/json'},
      body:JSON.stringify(body), signal:AbortSignal.timeout(5000)})
    const data = await r.json()
    assert.ok(r.ok, JSON.stringify(data))
    return data
  }
  const js = async code => (await call({eval:code})).result
  try {
    const shown = await until(() => logs.match(/CuTable shown (\d+)ms loaded=(\w+) focus=(\w+) visible=(\w+)/))
    const built = logs.match(/WK .* window (\d+)ms visible=(\w+)/)
    assert.equal(built?.[2], 'false', logs)
    assert.equal(shown[4], 'true', logs)
    const delay = +shown[1] - Number(built[1])
    assert.equal(shown[2], String(!fallback), logs)
    if (fallback) {
      assert.ok(delay >= 1480 && delay < 2500, logs)
      assert.equal(shown[3], 'false')
      assert.equal(await js('document.hasFocus()'),false)
    } else {
      assert.ok(logs.indexOf('CuTable loaded') >= 0 && logs.indexOf('CuTable loaded') < shown.index, logs)
    }
    // 后台窗口可能暂停 rAF，先检查显窗和焦点，再让测试窗口收到第一帧。
    await call({front:true})
    await until(() => js('!!window.firstFrame'))
    // 页面加载前底色跟随当前窗口外观。页面首帧则应尊重用户手选的主题。
    const chrome = await call({chrome:true})
    assert.deepEqual(chrome.background, appearance==='dark' ? [32,32,32] : [255,255,255])
    const color = [expected,expected,expected==='dark'?'rgb(32, 32, 32)':'rgb(255, 255, 255)']
    assert.deepEqual(await js('[firstLayout,firstFrame]'),[color,color])
    assert.equal(await js('localStorage.getItem("theme")'),stored)
    assert.equal(await js('matchMedia("(prefers-color-scheme:dark)").matches'),appearance==='dark')
    // 没选过界面语言：页面、菜单栏和首次引导都跟着电脑，也不替人记成选过。
    const lang = system.startsWith('zh') ? 'zh' : 'en', han = /[\u4e00-\u9fff]/
    const said = await until(() => js('const s = document.querySelector("[data-app-screen]")?.innerText; return s && [Words.lang,localStorage.getItem("lang"),s]'))
    assert.deepEqual(said.slice(0,2),[lang,null])
    assert.equal(han.test(said[2]),lang==='zh',said[2])
    const menu = (await call({menu:'list'})).items.map(x => x[0])
    assert.ok(menu.includes(lang==='zh' ? '设置…' : 'Settings…'),menu.join())
    assert.ok(!fs.existsSync(home+'/support/lang.json'))
    if (fallback || stored==='dark') {
      await js('setTimeout(() => location.reload(), 30); return true')
      await until(() => logs.match(/CuTable loaded/g)?.length===2)
      await until(() => js('!!window.firstFrame'))
      assert.deepEqual(await js('firstFrame'),color)
      assert.equal(logs.match(/CuTable shown/g)?.length,1,logs)
    }
    console.log('冷启动',system,appearance,stored??'未选择','→',expected,delay+'ms',fallback?'兜底':'')
  } finally {
    if (logs.includes('CuTable '+origin+' ') && proc.exitCode==null) await call({},'quit').catch(()=>{})
    await Promise.race([exited,sleep(2500,undefined,{ref:false})])
    if (proc.exitCode==null) { proc.kill(); await exited }
    fs.rmSync(home,{recursive:true,force:true})
  }
  assert.equal(proc.exitCode,0)
}

await startup('light',null,'light','en-US')
await startup('dark',null,'dark','zh-Hans-CN')
await startup('light','dark','dark','ja-JP')
await startup('dark','light','light','zh-Hant-TW')
await startup('dark','invalid','dark','en-US,zh-Hans-US')
await startup('dark','system','dark','zh-Hans-CN',true)
