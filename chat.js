// 右栏「对话」。主对话、章节和帮手共用面板，自己拿数据、自己更新，不进整页重画。
// 每条对话的面板是同一个节点（data-keep），换页、刷新都只是搬过去，草稿和滚动位置跟着它走。
const Chat = (() => {
  const secret = window.__cutableKey
  const rooms = new Map(), icons = new Map(), lengths = new Map(), films = new Map() // films：每个工程见过的版本，首页用
  const RUN = { starting: 1, running: 1 }
  const TONGUE = { zh: '用中文回，命令的说明也用中文。', en: '用英文回，命令的说明也用英文。', other: '我这次写的不是中文，就别用中文回。我写的是什么语言，你就用什么语言回，命令的说明也一样。' }
  const REPLY = lang => `回复要求：${TONGUE[lang] || '我最近写的话是什么语言，你就用什么语言回，命令的说明也一样。CuTable 写的这些提示不算。'}用平常的文字，不用 Markdown。收到后先用一句话应一声。改完只用一两句说结果，不列步骤，不写路径，不加 v2 规定的英文结尾。存版、上传没成的，说一句。没改成的、改得跟要求不一样的，必须讲。拿不准的先问我。`
  const PRESET = ['剪这一章', '继续', '接着剪'] // 只点了按钮、没写字的那几句。发的和存的一直是中文，写给人看时跟着界面走
  const stock = ({ text, notes = [], lang }) => (lang || notes.length > 0) && PRESET.includes(text) || notes.length > 0 && text === `改这 ${notes.length} 条`
  const told = show => !stock(show) ? show.text : PRESET.includes(show.text) ? zh(show.text) : zh`改这 ${show.notes.length} 条`
  function tongueOf(show) { // 认出写的是不是中文，直说用哪种回：小模型光看「跟着我的语言」会漏。只打了个 OK 就不说
    const mine = [!stock(show) && show.text, ...(show.notes || []).map(n => n.text)].filter(Boolean).join(' '), count = re => (mine.match(re) || []).length
    const han = count(/\p{Script=Han}/gu), kana = count(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)
    if (show.lang || han && !kana && han >= count(/\p{Script=Latin}+/gu)) return show.lang || 'zh'
    return han || kana || count(/\p{L}+/gu) >= (Words.lang === 'en' ? 1 : 3) ? 'other' : ''
  }
  let link = null, linkAsk = 0, linking = false, checking = null, serial = 0, timer = null, beating = false
  const bare = s => s.replace(/^```[^\n`]*\n([\s\S]*?)\n?```[ \t]*$/gm, '$1') // Agent 写了 Markdown 时，成对的 ** 和反引号不露出来，只留里面的字
    .replace(/(`+)([^`\n]+)\1|\*\*(?=\S)(.*?\S)\*\*/g, (_, tick, code, bold) => code ?? bare(bold))
  const typing = e => e.isComposing || e.keyCode === 229 // 输入法正在选字
  const ready = () => link?.state === 'ready'
  const has = () => ready() || link?.state === 'login'
  const agents = () => (link?.agents || []).filter(a => a.st === 'ready' && a.models?.length)
  const agentOf = id => link?.agents?.find(a => a.id === id)
  const names = new Map() // 见过的模型叫什么。退出登录以后就问不到了

  async function api(url, data, image = false) {
    let r
    const blob = data instanceof Blob
    const headers = { 'x-cutable-key': secret, ...(data && { 'Content-Type': blob ? data.type : 'application/json' }) }
    try { r = await fetch(url, data ? { method: 'POST', headers, body: blob ? data : JSON.stringify(data), signal: blob ? AbortSignal.timeout(60000) : undefined } : { headers, signal: AbortSignal.timeout(15000) }) }
    catch { throw new Error(zh(OFFLINE)) }
    if (image && r.ok) return r.blob()
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(Words.said(j.error) || zh('出错了')), { code: r.status })
    return j
  }

  // ---------- 有哪些 Agent ----------
  async function askLink(data) {
    if (!secret) return
    const my = ++linkAsk
    let next
    try { next = await api('/api/chat/link', data) }
    catch (e) {
      if (e.code === 404 || e.code === 403) next = { state: 'missing' }
      else if (data) throw e
      else return
    }
    if (my !== linkAsk) return
    const was = [has(), ready()]
    link = next
    for (const a of link.agents || []) { icons.set(a.id, a.icon); for (const m of a.models || []) names.set(tag(a.id, m.id), m.name) }
    for (const r of rooms.values()) r.face()
    syncPicker()
    clearTimeout(checking)
    if (link.state === 'checking' && !document.hidden) checking = setTimeout(askLink, 400) // 刚打开，还没查完
    if (was[0] === has() && was[1] === ready()) return
    Player.hand(); agentsChanged()
  }
  async function act(action, agent) { // 登录、取消登录
    if (linking) return
    linking = true
    for (const r of rooms.values()) r.face()
    try { await askLink({ action, agent }) }
    finally { linking = false; for (const r of rooms.values()) r.face(); wake() }
  }
  const signWord = a => a.st === 'signing' ? zh('取消') : zh('登录'), waiting = () => zh('等你在浏览器里登录')
  const signIn = a => attempt(act)(a.st === 'signing' ? 'cancel' : 'login', a.id)
  function iconOf(id) {
    const known = icons.get(id)
    if (known) return known
    return { claude: 'claude', codex: 'gpt' }[id]
  }
  const logo = id => { const k = iconOf(id); return k ? h('img', { src: `/logo/models/${k}.svg`, alt: '' }) : h('span.ch-bot', null, ic('bot')) }

  // ---------- 对话里出现哪些模型 ----------
  // 记的是藏起来的那些，以后出的新模型就会自己出现
  const tag = (agent, model) => agent + '/' + model
  const brand = id => ({ claude: 'Claude', codex: 'GPT' })[id] || agentOf(id)?.name || 'Agent'
  const readOff = () => { try { return new Set([].concat(JSON.parse(localStorage.chatModelsOff || '[]'))) } catch { return new Set() } }
  let off = readOff()
  const everyTag = () => agents().flatMap(a => a.models.map(m => tag(a.id, m.id)))
  const isOff = (agent, model) => off.has(tag(agent, model)) && everyTag().some(t => !off.has(t)) // 能用的全藏了（比如另一家退出了登录），就当没藏，不然一个都选不了
  const shelf = a => (a.models || []).filter(m => !isOff(a.id, m.id))
  const offered = () => agents().filter(a => shelf(a).length)
  function setOff(next) {
    off = next
    for (const r of rooms.values()) r.face()
    syncPicker()
  }
  Words.more.push(() => [...rooms.values()].map(r => r.root))
  addEventListener('words', () => { for (const r of rooms.values()) r.face() })
  addEventListener('storage', e => { if (e.key === 'chatModelsOff' || e.key === null) setOff(readOff()) })
  function flipModel(t) {
    const next = new Set(off)
    if (!next.delete(t)) next.add(t)
    if (everyTag().every(x => next.has(x))) return // 至少留一个
    try { next.size ? localStorage.chatModelsOff = JSON.stringify([...next]) : localStorage.removeItem('chatModelsOff') } catch {}
    setOff(next)
  }
  let shop // 设置里正在看的是哪一家
  function picker() { // 设置里的「对话里的模型」：左边挑一家，右边开关它的模型。没有能用的 Agent 时没有这一节
    const list = agents()
    if (!list.length) return null
    if (!list.some(a => a.id === shop)) shop = list[0].id
    const el = h('section.pref', { 'data-chat-models': pickerSig() }, h('h3', null, zh('对话里的模型')), h('div.ch-shop', null,
      h('div.ch-whos', { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Agent', onkeydown: walkShop }, list.map(a =>
        h('button', { type: 'button', role: 'tab', 'data-shop': a.id, onclick: () => { shop = a.id; markPicker(el) } }, logo(a.id),
          h('span', null, h('span.ch-brand', null, h('b', null, a.name), a.version && h('small', null, 'v' + a.version)), h('small.ch-plan', null, a.plan || zh('已登录')))))),
      list.map(a => h('div.ch-tgs', { role: 'tabpanel', 'aria-label': a.name, 'data-of': a.id }, a.models.map(m =>
        h('button.ch-tg', { type: 'button', role: 'switch', 'data-model': tag(a.id, m.id), onclick: () => flipModel(tag(a.id, m.id)) },
          h('span', null, m.name, m.fast && h('small', null, zh('快速模式'))), h('i')))))))
    markPicker(el)
    return el
  }
  function walkShop(e) {
    const all = [...e.currentTarget.children], i = all.indexOf(e.target.closest('[role=tab]'))
    const next = { ArrowDown: all[i + 1], ArrowUp: all[i - 1], Home: all[0], End: all.at(-1) }[e.key]
    if (!next || e.isComposing) return
    e.preventDefault()
    next.click()
    next.focus()
  }
  const pickerSig = () => JSON.stringify(agents().map(a => [a.id, a.name, a.version, a.plan, a.models.map(m => [m.id, m.name, m.fast])]))
  function markPicker(el) {
    const all = [...el.querySelectorAll('.ch-tg')], on = b => !off.has(b.dataset.model), last = all.filter(on).length === 1
    for (const b of all) { b.setAttribute('aria-checked', String(on(b))); b.disabled = last && on(b) }
    for (const b of el.querySelectorAll('[role=tab]')) { b.setAttribute('aria-selected', String(b.dataset.shop === shop)); b.tabIndex = b.dataset.shop === shop ? 0 : -1 }
    for (const x of el.querySelectorAll('.ch-tgs')) x.hidden = x.dataset.of !== shop
  }
  function syncPicker() { // 设置开着时跟上：别的标签页改了，或者刚登录好
    const form = document.querySelector('#dlg[open] .sheet-settings'), el = form?.querySelector('[data-chat-models]')
    if (!form) return
    if (el?.dataset.chatModels === (agents().length ? pickerSig() : undefined)) return el && markPicker(el)
    const at = el?.contains(document.activeElement) && { ...document.activeElement.dataset }, y = el?.querySelector('.ch-tgs:not([hidden])').scrollTop
    const now = picker()
    if (el) now ? el.replaceWith(now) : el.remove()
    else if (now) form.querySelector('.pref').after(now)
    if (!now) return
    now.querySelector('.ch-tgs:not([hidden])').scrollTop = y || 0
    if (at) [...now.querySelectorAll('button')].find(b => at.model ? b.dataset.model === at.model : b.dataset.shop === at.shop)?.focus({ preventScroll: true })
  }

  // ---------- 选模型和思考强度 ----------
  // 两页：滑条选强度，「‹」去选模型。光标一直留在输入框里，按键由 onKey 转给菜单
  const LONG = 'persistent' // 一轮可能剪几个小时的那一档，只留在选了它的这一章
  const installed = () => (link?.agents || []).filter(a => a.st !== 'missing')
  const modelOf = x => agentOf(x?.agent)?.models?.find(m => m.id === x.model)
  const usual = m => m?.effort || (m?.efforts?.find(e => e.id === 'medium') || m?.efforts?.[0])?.id // Claude 不说默认哪一档。它自己不设时是 Medium
  const fit = x => ({ agent: x.agent, model: x.model, effort: modelOf(x)?.efforts?.some(e => e.id === x.effort) ? x.effort : usual(modelOf(x)) })
  const steps = x => { const l = modelOf(x)?.efforts?.filter(e => !shown.room.lead || e.id !== LONG); return l?.length > 1 ? l : null } // 只有一档的没得选
  let menu, shown = null // shown：菜单开着时才有
  const closeMenu = () => { if (shown) menu.hidePopover() }
  function openMenu(room, btn, byKey) {
    if (!menu) {
      document.body.append(menu = h('div.ctx-menu.ch-models', { id: 'chat-menu', popover: 'auto', role: 'dialog', 'aria-label': zh('模型和思考强度'),
        onmousedown: e => e.preventDefault(), onbeforetoggle: e => { if (e.newState === 'closed') shut() } }))
      addEventListener('resize', () => { if (shown) place() })
      addEventListener('hashchange', closeMenu)
    }
    const now = room.choice()
    shown = { room, btn, tab: now?.agent || room.agent }
    turn(steps(now) ? 'level' : 'model')
    place()
    menu.showPopover()
    aim()
    if (byKey) enter()
    btn.setAttribute('aria-expanded', 'true')
    document.addEventListener('keydown', onKey, true)
  }
  function shut() { // 不管怎么关的都走这里。正拖着就停在最近的一档
    const { btn, finish } = shown
    shown = null
    document.removeEventListener('keydown', onKey, true)
    btn.setAttribute('aria-expanded', 'false')
    finish?.()
  }
  function place() { // 在输入框上面往上长，两页底边是同一条。窗口太矮才盖住输入框
    const box = shown.btn.closest('.ch-box').getBoundingClientRect()
    shown.over ??= box.top >= 216
    const base = Math.round(shown.over ? box.top : shown.btn.getBoundingClientRect().top)
    menu.style.left = Math.max(8, Math.min(box.left, innerWidth - 308)) + 'px'
    menu.style.bottom = innerHeight - base + 11 + 'px'
    menu.style.setProperty('--room', base - 19 + 'px')
  }
  const sigOf = room => { const c = room.choice(); return JSON.stringify([link.agents, c?.agent, c?.model, [...off]]) }
  function turn(page) { // 换页
    const own = menu.contains(document.activeElement)
    Object.assign(shown, { page, sig: sigOf(shown.room), finish: null, follow: null })
    menu.replaceChildren(page === 'level' ? levelPage() : modelPage())
    aim()
    if (own) enter()
  }
  function sync(room) { // 菜单开着时，外面变了就跟上：开剪了、登录好了、输入框长高了
    if (shown?.room !== room) return
    if (shown.btn.disabled || shown.btn.hidden) return closeMenu()
    place()
    menu.querySelector('.ch-fast')?.setAttribute('aria-pressed', String(room.fast(room.choice())))
    if (shown.finish) return
    if (shown.sig === sigOf(room)) return shown.follow?.()
    const y = menu.querySelector('.ch-ls')?.scrollTop
    turn(shown.page === 'level' && steps(room.choice()) ? 'level' : 'model')
    if (y) menu.querySelector('.ch-ls')?.scrollTo(0, y)
  }
  function aim() { // 打开就看得见现在用的
    const on = menu.querySelector('.ch-ls [aria-checked=true]'), list = on?.parentNode
    if (on) list.scrollTop = on.offsetTop - (list.clientHeight - on.offsetHeight) / 2
  }
  const enter = () => (menu.querySelector('.ch-sl,.ch-ls [aria-checked=true]') || menu.querySelector('.ch-ls button') || menu.querySelector('button'))?.focus({ preventScroll: true }) // 用键盘打开的，光标进菜单，读屏才念得出来

  function levelPage() {
    const me = shown, { room } = me, now = room.choice(), list = steps(now), last = list.length - 1
    let i = list.findIndex(e => e.id === now.effort)
    me.tab = now.agent // 再进模型页，停在现在这一家
    const word = h('b'), dots = list.map((_, k) => h('i', { style: '--k:' + k / last }))
    const bar = h('div.ch-sl', { role: 'slider', tabindex: '0', 'aria-label': zh('思考强度'), 'aria-valuemin': '0', 'aria-valuemax': String(last) }, h('u'), dots, h('s'))
    const show = (p, k) => { // p：圆钮在哪，0 到 1。k：离它最近的一档
      bar.style.setProperty('--p', p)
      dots.forEach((d, n) => d.toggleAttribute('data-in', n / last < p))
      word.textContent = list[k].name
      bar.setAttribute('aria-valuenow', k); bar.setAttribute('aria-valuetext', list[k].name)
    }
    const settle = k => { i = k; show(k / last, k); list[k].id === room.choice()?.effort ? room.peek(null) : room.pick({ ...now, effort: list[k].id }) }
    me.follow = () => { const k = list.findIndex(e => e.id === room.choice()?.effort); if (k >= 0 && k !== i) { i = k; show(k / last, k) } } // 别的窗口换了一档
    me.go = move => { if (!me.finish) settle(Math.max(0, Math.min(last, move(i, last)))) }
    bar.onpointerdown = e => {
      if (e.button || me.finish) return
      const r = bar.getBoundingClientRect(), wide = r.width - 32, off = e.clientX - r.left - 16 - i / last * wide, near = Math.abs(off) < 18, grab = near ? off : 0
      let k = i
      const follow = e => { const p = Math.max(0, Math.min(1, (e.clientX - r.left - 16 - grab) / wide)); k = Math.round(p * last); show(p, k); room.peek(list[k].id) }
      const stick = () => bar.setAttribute('data-drag', ''), late = near ? stick() : setTimeout(stick, 160) // 点在别处时，圆钮先滑过来再跟着手走
      me.finish = () => {
        clearTimeout(late); bar.removeAttribute('data-drag')
        bar.onpointermove = bar.onpointerup = bar.onpointercancel = bar.onlostpointercapture = me.finish = null
        settle(k)
      }
      bar.setPointerCapture(e.pointerId)
      bar.onpointermove = follow
      bar.onpointerup = bar.onpointercancel = bar.onlostpointercapture = me.finish
      follow(e)
    }
    show(i / last, i)
    const bolt = modelOf(now).fast && h('button.ch-fast', { type: 'button', title: zh('快速'), 'aria-label': zh('快速'), 'aria-pressed': String(room.fast(now)), onclick: () => room.quicken(!room.fast(now)) }, ic('bolt'))
    return h('div.ch-ef', { 'data-agent': now.agent }, h('div.ch-lv', null,
      h('button.ch-back', { type: 'button', title: zh('换模型'), 'aria-label': zh('换模型'), onclick: () => turn('model') }, ic('chevron-left')),
      word, h('button.ch-who', { type: 'button', onclick: () => turn('model') }, modelOf(now).name), bolt), bar)
  }

  function modelPage() {
    const { room } = shown, now = room.choice(), using = (a, m) => now?.agent === a.id && now.model === m.id // 正在用的，藏了也还在，换走才没
    const listed = a => (a.models || []).filter(m => using(a, m) || !isOff(a.id, m.id)), all = installed().filter(a => a.st !== 'ready' || listed(a).length)
    if (!all.some(a => a.id === shown.tab)) shown.tab = all[0]?.id
    const list = h('div.ch-ls', { role: 'radiogroup', 'aria-label': zh('模型'), onpointermove: () => mark() })
    const mark = row => { for (const b of list.querySelectorAll('button')) b.toggleAttribute('data-at', b === row) }
    const fill = () => {
      const a = agentOf(shown.tab)
      list.replaceChildren(h('div.ch-hd', null, zh('模型')), ...(a?.st === 'ready' ? listed(a).map(m => {
        const on = using(a, m)
        return h('button', { type: 'button', role: 'radio', 'aria-checked': String(on), onclick: () => {
          const next = fit({ agent: a.id, model: m.id, effort: now?.effort })
          room.pick(next)
          steps(next) ? turn('level') : closeMenu()
        } }, h('span', null, m.name), on && ic('check'))
      }) : a ? [h('button', { type: 'button', onclick: () => { closeMenu(); signIn(a) } }, h('span', null, signWord(a)))] : []))
    }
    const tabs = all.map(a => h('button', { type: 'button', role: 'tab', title: a.name, 'aria-label': a.name, onclick: () => flip(a.id) }, logo(a.id)))
    const flip = id => { // 换一家：只换右边，图标不重画
      const own = list.contains(document.activeElement)
      shown.tab = id; fill()
      tabs.forEach((t, n) => t.setAttribute('aria-selected', String(all[n].id === id)))
      list.scrollTop = 0; aim()
      if (own) enter()
    }
    const rows = () => [...list.querySelectorAll('button')], at = l => { const i = l.findIndex(b => b.hasAttribute('data-at')); return i < 0 ? l.findIndex(b => b.ariaChecked === 'true') : i }
    shown.step = way => {
      const l = rows(), i = at(l), row = l[i < 0 ? 0 : Math.max(0, Math.min(l.length - 1, i + way))]
      if (!row) return
      mark(row); row.scrollIntoView({ block: 'nearest' })
      if (menu.contains(document.activeElement)) row.focus({ preventScroll: true })
    }
    shown.side = way => { const to = all[all.findIndex(a => a.id === shown.tab) + way]; if (to) flip(to.id) }
    shown.press = () => { const l = rows(); l[at(l)]?.click() }
    flip(shown.tab)
    return h('div.ch-mp', null, h('div.ch-rail', { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Agent' }, tabs), list)
  }

  function onKey(e) { // 菜单开着时先问它。打字、选字、换行照旧归输入框
    if (typing(e) || e.altKey || e.ctrlKey || e.metaKey) return
    const level = shown.page === 'level', key = e.key, onBtn = menu.contains(e.target) && e.target.matches('button')
    let mine = true
    if (key === 'Escape') !level && steps(shown.room.choice()) ? turn('level') : closeMenu()
    else if (key === 'Tab') {
      const all = [...menu.querySelectorAll('button,[tabindex]')], i = all.indexOf(document.activeElement), way = e.shiftKey ? -1 : 1
      all.at(i < 0 ? Math.min(way, 0) : (i + way) % all.length).focus()
    } else if (e.shiftKey) mine = false
    else if (key === 'Enter') { if (onBtn) mine = false; else if (!e.repeat) level ? closeMenu() : shown.press() }
    else if (level && ['ArrowRight', 'ArrowUp'].includes(key)) shown.go(i => i + 1)
    else if (level && ['ArrowLeft', 'ArrowDown'].includes(key)) shown.go(i => i - 1)
    else if (level && key === 'Home') shown.go(() => 0)
    else if (level && key === 'End') shown.go((_, last) => last)
    else if (!level && ['ArrowUp', 'ArrowDown'].includes(key)) shown.step(key === 'ArrowUp' ? -1 : 1)
    else if (!level && ['ArrowLeft', 'ArrowRight'].includes(key)) shown.side(key === 'ArrowLeft' ? -1 : 1)
    else mine = false
    if (mine) e.preventDefault()
    if (mine || e.target.localName !== 'textarea') e.stopPropagation()
  }

  const finishAll = () => { for (const r of rooms.values()) r.finish() }
  for (const name of ['resize', 'pagehide', 'hashchange']) addEventListener(name, finishAll)
  document.addEventListener('visibilitychange', finishAll)
  matchMedia('(prefers-reduced-motion:reduce)').addEventListener('change', finishAll)

  const limit = 4 << 20, recent = new Map(), reading = new Map()

  // ---------- 对话面板 ----------
  const chapterName = unit => unit === '.' ? zh('原有内容') : part(unit).name
  const stepIcon = { look: 'eye', edit: 'pencil', run: 'terminal', web: 'search', image: 'image', hear: 'mic' }
  function make(id, unit, room) {
    const lead = room === 'main', helper = !!room && !lead
    let helpers = [], detailed = helper
    const sorting = () => lead && sorts.has(id) // 正在编排文件夹：忙的时候也写看了什么
    const nid = ++serial
    let logFile, rev = null, loaded = false, bound = false, state = 'idle', since = null, error = null
    let server = [], mine = null, was = null, pulling = null, stopping = false, lastAt = 0, chain = Promise.resolve()
    let quick = null, myQuick = null // 快速模式：这一章上次用的；刚点的，发出去就算数
    let stuck = true, top = 0, order = [], composing = false, tried = false, moves = 0, stale = false, ended = ''
    const out = new Map(), rows = new Map(), wide = new Set(), used = new Map() // used：老记录没写用的哪个模型，只有最后一句还知道

    const box = h('textarea', { rows: 1, maxlength: 8000, 'aria-label': zh('跟 Agent 说') })
    let wasOpen = false, ahead = null // ahead：滑条正拖到的那一档，松手才算数
    const mdl = h('button.mdl', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onpointerdown: () => { wasOpen = !!shown },
      onclick: e => { (e.detail ? wasOpen : shown) ? closeMenu() : openMenu(self, mdl, !e.detail) } }) // 点在外面它自己会关，所以按下时就得看开没开
    const level = h('i'), zap = ic('bolt')
    zap.classList.add('ch-zap')
    const halt = h('button.ch-stop', { type: 'button', title: zh('停止'), 'aria-label': zh('停止'), hidden: true, onclick: () => stop() })
    const go = h('button.ch-go', { type: 'button', title: zh('发送'), 'aria-label': zh('发送'), onclick: () => submit() }, ic('send'))
    const tray = h('div.ch-tray')
    let pics = [], queued = null, draftTop = 0, trayLeft = 0
    const count = h('span.num')
    const bot = h('button.ch-crew', { type: 'button', title: zh('帮手'), 'aria-label': zh('帮手'), hidden: true,
      onpointerdown: () => { wasOpen = crew.matches(':popover-open') }, onclick: e => {
        if (e.detail ? wasOpen : crew.matches(':popover-open')) return crew.hidePopover()
        const all = team()
        if (all.length === 1) return enterRoom(self, all[0])
        fillCrew(all); positionCrew(); crew.showPopover()
        if (!e.detail) crew.firstChild?.focus()
      } }, ic('bot'), count)
    const crew = h('div.ctx-menu.ch-crew-list', { popover: 'auto', role: 'menu', 'aria-label': zh('帮手'), onkeydown: walk, onbeforetoggle: e => bot.setAttribute('aria-expanded', String(e.newState === 'open')) })
    const comp = h('div.ch-box', { onclick: e => { if (e.target === comp) box.focus({ preventScroll: true }) } }, tray, box, h('div.row', null, mdl, bot, h('span.grow'), halt, go))
    const list = h('div.ch-rows'), log = h('div.ch-log', { 'data-scroll': true, 'aria-live': 'polite' }, list)
    const down = h('button.ch-down', { type: 'button', hidden: true, title: zh('到最新'), 'aria-label': zh('到最新'), onclick: () => { stuck = true; follow() } }, ic('chevron-down'))
    const main = h('div.ch-main', null, log, down), gate = h('div.lk', { hidden: true })
    const root = h('section.chat', { 'data-keep': 'chat-' + nid }, gate, main, comp, crew)

    const dataNow = () => { // 手上最新的那份视频和章节。整页重画可能还在等，所以不用建面板时的那份
      const now = route().id === id && one?.id === id && one
      return { d: now || self.d, c: now && now.chapters.find(x => x.name === self.unit) || self.c }
    }
    async function fresh() { // 拼话用的视频和章节。刚改过名，手上那份还是旧的，就重新问
      const pick = d => { const c = d?.chapters.find(x => x.name === self.unit); return c && { d, c } }
      const now = route().id === id && one?.id === id && pick(one) || !stale && pick(self.d) || pick(await call('/api/video?id=' + encodeURIComponent(id)))
      if (!now) throw new Error(zh('找不到这一章'))
      return now
    }
    const live = () => !!RUN[state]
    const going = () => [...out.values()].findLast(o => o.m.status === 'sending')
    const who = () => going()?.sel?.agent || was?.agent || choice()?.agent
    const held = () => live() && was || going()?.sel // 正在剪时只能接着跟这一个说
    const ok = x => x?.agent && agents().some(a => a.id === x.agent && a.models.some(m => m.id === x.model)) && fit(x)
    const settled = () => loaded ? choice() : ok(mine) || null // 记录还没读回来：自己选过的才算数，别的等读回来再定
    function choice() {
      if (held()) return held()
      if (helper) return was
      if (ok(mine) || ok(was)) return ok(mine) || ok(was)
      if (was && agentOf(was.agent)?.st !== 'ready') return null // 登录过期了，不悄悄换成另一个
      const all = offered(), a = all.find(a => a.id === was?.agent) || all[0], last = !was && ok(lead ? link?.lead : link?.last)
      return last && !isOff(last.agent, last.model) ? last : a ? fit({ agent: a.id, model: shelf(a)[0].id }) : null
    }
    const fast = x => !!modelOf(x)?.fast && (x.fast ?? (live() ? null : myQuick) ?? quick ?? link.last?.fast ?? agentOf(x.agent).fast ?? false)
    const pinned = x => x && { ...x, fast: fast(x) } // 发出去的那一刻是什么就是什么

    // ---------- 滚动：在最底下才跟着走 ----------
    const photos = () => list.querySelectorAll('.ch-pics')
    const atEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop < 24
    function follow() {
      if (!log.clientHeight) return
      if (stuck) log.scrollTop = log.scrollHeight
      down.hidden = stuck || atEnd()
    }
    function settle(moved = false) { // 面板被搬动、藏起来再出现之后，滚动位置放回原处
      if (!log.clientHeight) return
      if (moved || !seenH) { box.scrollTop = draftTop; tray.scrollLeft = trayLeft }
      if (stuck) log.scrollTop = log.scrollHeight
      else if (Math.abs(log.scrollTop - top) > 1) log.scrollTop = top
      down.hidden = stuck || atEnd()
    }
    box.addEventListener('scroll', () => { if (box.clientHeight) draftTop = box.scrollTop })
    tray.addEventListener('scroll', () => { if (tray.clientWidth) trayLeft = tray.scrollLeft })
    log.addEventListener('scroll', () => {
      if (!log.clientHeight || !log.isConnected) return
      top = log.scrollTop; stuck = atEnd()
      down.hidden = stuck
    }, { passive: true })
    let seenH = 0, seenW = 0
    new ResizeObserver(() => {
      if (crew.matches(':popover-open')) positionCrew()
      const hNow = log.clientHeight
      if (!hNow) { seenH = 0; finish(); return }
      if ((flights.size && height !== hNow) || (seenH && seenW !== log.clientWidth)) finish()
      if (!seenH || seenW !== log.clientWidth) clamp()
      seenW = log.clientWidth
      if (!seenH || stuck) settle()
      reveal()
      seenH = hNow
    }).observe(log)
    const eye = new IntersectionObserver(es => {
      for (const { target, isIntersecting } of es) {
        if (target._photo) {
          if (isIntersecting || log.clientHeight) target._photo(isIntersecting) // 换页时留着，回来不闪
        } else if (isIntersecting) { eye.unobserve(target); target._see?.() }
      }
    }, { root: log, rootMargin: '160px 0px' })

    // ---------- 对话动效 ----------
    const stage = h('div.ch-stage', { inert: true, 'aria-hidden': 'true' })
    root.append(stage)
    const running = new Set(), flights = new Map(), shifts = new Map()
    const rect = el => el.getBoundingClientRect(), xy = (y, x = 0) => 'translate(' + x + 'px,' + y + 'px)'
    const W = 'cubic-bezier(.28,.86,.22,1)', F = 'cubic-bezier(.22,.75,.24,1)'
    const spring = 'linear(0,0.0263,0.0936,0.1867,0.2934,0.4046,0.5134,0.615,0.7065,0.7863,0.8537,0.9089,0.9528,0.9863,1.0109,1.0278,1.0385,1.0441,1.046,1.045,1.042,1.0378,1.033,1.0279,1.0228,1.0181,1.0139,1.0102,1.007,1.0044,1.0023,1.0008,1)'
    const bounce = CSS.supports('animation-timing-function', spring), T = bounce ? 520 : 225, curve = bounce ? spring : W
    const allowed = () => !document.hidden && !calm.matches && log.clientHeight
    let pending, rim, fadeBox, height, awaitingDots = false
    function play(el, frames, duration, easing = F, delay = 0, done) {
      const a = el.animate(frames, { duration, easing, delay, fill: 'backwards' })
      running.add(a)
      a.finished.then(() => { if (running.delete(a)) done?.() }, () => running.delete(a))
      return a
    }
    function land(el) {
      flights.get(el)?.remove()
      flights.delete(el)
      el.classList.remove('ch-flying')
    }
    function finish() {
      for (const a of running) a.cancel()
      running.clear()
      shifts.clear()
      for (const el of flights.keys()) land(el)
      stage.replaceChildren()
      rim?.remove()
      pending = null
      awaitingDots = false
    }
    for (const name of ['wheel', 'touchstart', 'pointerdown']) main.addEventListener(name, finish, { passive: true })
    for (const name of ['input', 'compositionstart']) box.addEventListener(name, () => { fadeBox?.cancel(); rim?.remove() })
    function rise(el, y = 4, delay = 0) {
      play(el, { opacity: [0, 1], translate: ['0 ' + y + 'px', '0 0'] }, 146, F, delay)
    }
    function enter(el) {
      const dots = el.contains(waitDots), b = el.querySelector('.bb') || el
      rise(b, dots ? 6 : 4, dots ? 115 : el.matches('.ch-end') ? 44 : 0)
      if (dots) rise(el.firstChild, 6, 115)
      const notes = b.querySelector('ol')
      if (notes) rise(notes, 5, 70)
    }
    function reveal() {
      if (!pending || !log.clientHeight) return
      if (allowed()) {
        const el = rows.get(pending)?.el
        if (el) enter(el)
        if (list.contains(waitDots)) enter(waitDots.parentNode)
        else awaitingDots = !loaded
      }
      pending = null
    }
    function place(el, r) {
      const base = rect(stage)
      Object.assign(el.style, { left: r.left - base.left + 'px', top: r.top - base.top + 'px', width: r.width + 'px', height: r.height + 'px' })
      stage.append(el)
      return el
    }
    function copyBubble(el) {
      const b = el.querySelector('.me').cloneNode(true)
      for (const btn of b.querySelectorAll('button')) {
        if (btn.hidden) btn.remove()
        else btn.replaceWith(h('span.tx-more', null, ...btn.childNodes))
      }
      return b
    }
    function launch(el, src, target) {
      const body = copyBubble(el), source = h('div.ch-source', null, src.text)
      const paper = h('div.ch-paper', null, source), ghost = place(h('div.ch-flight', null, paper, body), target)
      source.style.width = src.r.width - 4 + 'px'
      source.style.height = src.r.height + 'px'
      source.scrollTop = src.scroll
      const lines = n => {
        const range = new Range()
        range.selectNodeContents(n)
        return [...range.getClientRects()].map(r => Math.round(r.width)).join(',')
      }
      const p = body.querySelector('.tx'), same = !src.scroll && p.textContent === src.text && lines(source) === lines(p) && p.scrollHeight <= p.clientHeight + 1
      const ms = same ? 92 : 135, zero = 'inset(0px 0px 0px 0px)', cut = target.height + 'px'
      paper.style.width = (same ? target.width - 2 : src.r.width + 20) + 'px'
      play(paper, { clipPath: [zero, 'inset(' + cut + ' 0 0 0)'] }, ms, F, 0, () => paper.remove())
      play(body, { clipPath: ['inset(0 0 ' + cut + ' 0)', zero] }, ms)
      if (!same) play(paper, { transform: [xy(0), xy(0, src.r.x - 13 - target.x)] }, T, curve)
      el.classList.add('ch-flying')
      flights.set(el, ghost)
      fadeBox = play(box, { opacity: [0, 1] }, 146, F, 80)
    }
    function retreat(back, old, view) {
      const to = rect(box), line = parseFloat(getComputedStyle(box).lineHeight)
      let y = 0
      for (const { key } of back) {
        const item = old.get(key)
        if (!composing && item && item.r.bottom > view.top && item.r.top < view.bottom) {
          const { el, r } = item, b = place(copyBubble(el), r)
          play(b, { transform: [xy(0), xy(to.top - 8 - r.top + Math.min(y, to.height - line), to.left - 13 - r.left)] }, 190, W)
          play(b, { opacity: [1, 0] }, 105, 'linear', 0, () => b.remove())
          y += line
        }
      }
      if (y) fadeBox = play(box, { opacity: [0, 1] }, 85, F, 105)
    }
    // 只从底部往上看一屏。连发时取还在动的替身的位置。
    function nearby(want, moving = true) {
      const near = new Map(), top = rect(log).top - 48
      for (let i = want.length - 1; i >= 0; i--) {
        const k = want[i], el = rows.get(k)?.el
        if (!el) continue
        const r = rect(moving && flights.get(el) || el.querySelector('.me') || el)
        near.set(k, { el, r })
        if (r.bottom < top) break
      }
      return near
    }
    function motion(keys, key, draft, back) {
      // 图比输入框高，跟着前一行一起滑，在气泡里淡入。
      const pictures = draft && pics.length || back?.some(m => m.show.images?.length)
      if (pictures) finish()
      if (!stuck || !allowed()) return
      if (draft) follow()
      const old = nearby(order), before = draft && rect(comp), view = rect(log)
      const src = draft && !pictures && { r: rect(box), text: box.value, scroll: box.scrollTop }
      const dots = !pictures && old.has('end') && list.contains(waitDots) && { r: rect(waitDots), el: waitDots.cloneNode(true), opacity: getComputedStyle(waitDots).opacity }
      const last = list.lastElementChild, logo = last?.matches('.ai') && rect(last.firstChild)
      return () => {
        for (const a of shifts.values()) a.cancel()
        shifts.clear()
        const now = nearby(keys, false)
        height = log.clientHeight
        for (const [k, { el }] of old) if (!now.has(k) && list.contains(el)) now.set(k, { el, r: rect(el.querySelector('.me') || el) })
        if (src) {
          rim?.remove()
          const edge = rim = h('div.ch-rim', { 'aria-hidden': 'true' })
          comp.prepend(edge)
          play(edge, { top: [before.top - rect(comp).top - 1 + 'px', '-1px'] }, 225, W, 0, () => edge.remove())
        }
        if (back && pictures) { // 退回大图会露出上面好几行，让它们一起下来
          const kept = [...now.keys()].find(k => k !== 'end' && old.has(k))
          if (kept) play(list, { transform: [xy(old.get(kept).r.y - now.get(kept).r.y), xy(0)] }, 190, W)
          rise(tray)
          return
        }
        if (back) retreat(back, old, view)
        for (const el of flights.keys()) if (!list.contains(el)) land(el)
        const swap = !key && !back && old.has('swap') !== now.has('swap')
        const ms = back ? 190 : swap ? 146 : T, easing = back || swap ? W : curve
        const shift = (el, dy, dx = 0, done) => {
          if (Math.abs(dy) < .25 && !dx) return done?.()
          // 空对话的路很长，回弹的几像素不能压到上一行。
          const frames = [{ transform: xy(dy, dx) }, { transform: xy(0) }]
          if (Math.abs(dy) > 150) frames.splice(1, 0, { transform: xy(Math.sign(dy) * .15, dx * .001), offset: .999 })
          const a = play(el, frames, ms, easing, 0, () => { shifts.delete(el); done?.() })
          shifts.set(el, a)
        }
        if (swap && old.has('swap')) {
          const { el, r } = old.get('swap')
          play(place(el, r), { opacity: [1, 0], translate: ['0 0', '0 -4px'] }, 120, F, 0, () => el.remove())
        }
        let floor = -Infinity, prev = 0, reply
        for (const [k, { el, r }] of [...now].reverse()) {
          const start = old.get(k), fresh = !start || k === 'end' && start.el !== el
          const b = el.querySelector('.bb'), wait = b === waitDots, card = b?.matches('.vid')
          const grow = fresh && dots && !reply && el.matches('.ai') && b?.querySelector('.tx')
          let dy = fresh ? 0 : start.r.y - r.y
          if (pictures && draft && (k === key || wait)) {
            dy = Math.max(0, prev)
            enter(el)
          } else if (k === key && src) {
            launch(el, src, r)
            dy = src.r.y - 8 - r.y
          } else if (grow) {
            reply = r
            dy = dots.r.y - r.y
            const cut = 'inset(0 ' + Math.max(0, rect(b).width - dots.r.width) + 'px ' + Math.max(0, r.height - dots.r.height) + 'px 0 round 17px 17px 17px 5px)'
            play(b, { clipPath: [cut, 'inset(0 0 0 0 round 17px 17px 17px 5px)'] }, T, curve)
            play(b.firstChild, { opacity: [0, 1] }, 146, F, 65)
          } else if (fresh && card) {
            dy = Math.max(10, prev)
            play(b, { opacity: [0, 1] }, 146)
          } else if (wait && dots && (key || reply)) {
            if (key) rise(el.firstChild, 6, 115)
            rise(b, 6, 115)
          } else if (fresh) enter(el)
          // 后面的行和飞行中的气泡一起上来，给长文留足位置。
          dy = Math.max(dy, floor)
          const ghost = flights.get(el)
          if (ghost) {
            place(ghost, r)
            shift(ghost, dy, (k === key && src ? src.r.x - 13 : start.r.x) - r.x, () => land(el))
          } else shift(el, dy)
          if (el.matches('.ai') && el === list.lastElementChild && logo && !key) shift(el.firstChild, logo.top - (r.bottom - logo.height) - dy)
          if (ghost || grow || fresh && card) floor = dy
          prev = dy
        }
        if (dots && (key || reply) && +dots.opacity && dots.r.top < view.bottom) {
          const ghost = place(h('div.ai', null, key && last.firstChild.cloneNode(true), dots.el), key ? old.get('end').r : dots.r)
          if (reply) {
            ghost.classList.add('ch-echo')
            ghost.style.top = reply.top - rect(stage).top + 'px'
            shift(ghost, dots.r.top - reply.top)
          } else if (src && now.has(key)) {
            const cut = y => 'inset(0 0 ' + (dots.r.bottom - y) + 'px 0)'
            play(ghost, { clipPath: [cut(src.r.top - 8), cut(now.get(key).r.top)] }, T, curve)
          }
          play(ghost, { opacity: [dots.opacity, 0] }, 65, 'linear', 0, () => ghost.remove())
        }
      }
    }

    // ---------- 贴图、看图 ----------
    const dataURL = file => new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(r.result)
      r.onerror = reject
      r.readAsDataURL(file)
    })
    function keep(id, src) { // 只留最近用的，连同找不到的也记住
      recent.delete(id); recent.set(id, src)
      let size = 0
      for (const url of recent.values()) size += url.length
      while (size > (32 << 20) || recent.size > 80) {
        const first = recent.keys().next().value
        size -= recent.get(first).length
        recent.delete(first)
      }
      return src
    }
    async function turned(file) { // 照片写了旋转或镜像，按浏览器转正后的样子存
      const d = new DataView(await file.arrayBuffer()), jpeg = file.type === 'image/jpeg'
      for (let i = jpeg ? 2 : 8; i + 12 < d.byteLength;) {
        if (jpeg && d.getUint16(i) === 0xffda) break
        if (jpeg ? d.getUint16(i) === 0xffe1 && d.getUint32(i + 4) === 0x45786966 : d.getUint32(i + 4) === 0x65584966) {
          const t = i + (jpeg ? 10 : 8), le = d.getUint16(t) === 0x4949
          const u = n => d.getUint16(n, le), dir = t + d.getUint32(t + 4, le)
          for (let j = 0, k = dir + 2; j < u(dir); j++, k += 12) if (u(k) === 274) return u(k + 8) > 1
        }
        i += jpeg ? 2 + d.getUint16(i + 2) : 12 + d.getUint32(i)
      }
      return false
    }
    async function open(p, file) {
      const img = new Image()
      img.src = await dataURL(file)
      await img.decode()
      if (!img.naturalWidth || !img.naturalHeight) throw new Error()
      const side = Math.max(img.naturalWidth, img.naturalHeight), scale = Math.min(1, 2000 / side)
      p.w = Math.max(1, Math.round(img.naturalWidth * scale))
      p.h = Math.max(1, Math.round(img.naturalHeight * scale))
      p.src = img.src; p.preview()
      return img
    }
    async function prepare(p, file) {
      const img = await p.open
      if (Math.max(img.naturalWidth, img.naturalHeight) <= 2000 && file.size <= limit && /^image\/(png|jpeg)$/.test(file.type) && !await turned(file).catch(() => true)) return file
      const c = h('canvas', { width: p.w, height: p.h }), ctx = c.getContext('2d')
      const encode = (type, q) => new Promise(resolve => c.toBlob(resolve, type, q))
      ctx.drawImage(img, 0, 0, p.w, p.h)
      let body = await encode('image/png')
      if (body.size > limit) {
        ctx.globalCompositeOperation = 'destination-over'
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, p.w, p.h)
        for (const q of [.94, .84, .7, .5]) {
          body = await encode('image/jpeg', q)
          if (body.size <= limit) break
        }
      }
      c.width = 0
      if (body.size > limit) throw Object.assign(new Error(zh('这张图太大，换一张')), { big: true })
      p.src = await dataURL(body); p.preview()
      return body
    }
    function enlarge(src) {
      const from = document.activeElement
      const d = h('dialog.ch-full', { 'aria-label': zh('参考图'), onclick: () => d.close(), onkeydown: e => e.stopPropagation(), onclose: () => {
        d.remove()
        if (from.isConnected) from.focus({ preventScroll: true })
        else if (here()?.visible()) Chat.focus()
      } }, h('img', { src, alt: '' }))
      document.body.append(d); d.showModal()
    }

    const imageURL = image => '/api/chat/image?' + new URLSearchParams({ ...where(), ...(image && { image }) })
    function read(id) {
      if (recent.has(id)) return keep(id, recent.get(id))
      if (!reading.has(id)) reading.set(id, api(imageURL(id), null, true).then(dataURL)
        .then(src => keep(id, src), e => e.code === 404 ? keep(id, '') : '')
        .finally(() => reading.delete(id)))
      return reading.get(id)
    }
    function sizePhoto(el, p) {
      const ratio = Math.max(.5, Math.min(2.5, p.w / p.h || 1))
      el.style.aspectRatio = ratio
      el.closest('.me').style.width = Math.min(200, 220 * ratio) + 8 + 'px'
    }
    function photo(p, small = false) {
      const el = h('button.ch-photo', { type: 'button', 'aria-label': zh('看大图'), disabled: true, onclick: () => enlarge(img.src) })
      const lost = () => { el.disabled = true; el.replaceChildren(ic('image')) }
      const img = h('img', { alt: '', draggable: 'false', onerror: lost })
      const paint = async visible => {
        if (!visible) { img.removeAttribute('src'); img.remove(); el.disabled = true; return }
        const src = p.src || (p.id && await read(p.id))
        if (!small && !el._visible) return
        if (src === '') return lost()
        if (src && img.src !== src) { img.src = src; el.replaceChildren(img); el.disabled = false }
      }
      if (small) {
        paint(true)
        if (!p.id) { el.classList.add('pending'); p.job.then(() => el.classList.toggle('pending', !p.id)) }
      } else {
        el._photo = on => { el._visible = on; paint(on) }
        if (p.job) el._photo(true)
      }
      if (!p.id) p.preview = () => paint(small || el._visible)
      return el
    }
    function thumb(p) {
      const item = h('div', null, photo(p, true), h('button.ch-remove', { type: 'button', 'aria-label': zh('去掉图片'), onclick: () => {
        const next = item.contains(document.activeElement) && item.nextElementSibling?.querySelector('.ch-remove')
        pics.splice(pics.indexOf(p), 1); item.remove(); compose()
        if (next) next.focus()
        else box.focus({ preventScroll: true })
      } }, ic('x')))
      return item
    }
    async function upload(p) {
      const got = await api(imageURL(), p.file)
      if (!got.path) throw new Error(zh(OFFLINE)) // 回答断在半路，图先留着
      keep(got.id, p.src)
      Object.assign(p, got)
      delete p.file; delete p.src; delete p.preview
    }
    box.addEventListener('paste', e => {
      const data = e.clipboardData, text = data?.getData('text/plain')
      const files = [...(data?.files || [])].filter(f => f.type.startsWith('image/'))
      if (!files.length || text && text !== files.map(f => f.name).join('\n')) return
      e.preventDefault(); closeMenu()
      for (const file of files) {
        if (pics.length >= 4) { toast(zh('一次最多贴 4 张')); break }
        const p = {}
        pics.push(p)
        p.open = open(p, file)
        p.job = prepare(p, file).then(body => {
          p.file = body
          return upload(p).catch(e => e)
        }, e => {
          const reason = e.big ? e.message : zh('这张图打不开，换一张')
          p.bad = true
          const i = pics.indexOf(p)
          if (i >= 0) { pics.splice(i, 1); tray.children[i].remove(); compose() }
          toast(reason)
          return new Error(reason)
        })
        tray.append(thumb(p))
      }
      compose()
    })

    // ---------- 气泡 ----------
    const moreBtn = (label, toggle) => h('button.tx-more', { type: 'button', onclick: toggle }, label && h('span', null, label), ic('chevron-down'))
    function pathy(text) { // 长路径只在 / 后面换行
      const cut = s => s.split('/').length < 3 ? s : s.match(/[^/]*\/|[^/]+/g).map((x, i) => [i > 0 && h('wbr'), h('span.ch-seg', null, x)])
      return h('span', null, text.split(/([^\s，。；：、！？（）「」“”"'`]+)/).map(cut))
    }
    function textBox(key, text, show = text, own = true) { // own：人和 Agent 自己写的，换语言时不动 // 太长只露前几行
      const p = h('p.tx', { translate: own && 'no' }, show), more = moreBtn('', () => {
        const open = !wide.has(key)
        open ? wide.add(key) : wide.delete(key)
        p.classList.toggle('open', open); face(open)
        if (stuck && !open) follow()
        stuck = atEnd(); down.hidden = stuck
      })
      const face = open => { more.title = more.ariaLabel = open ? zh('收起') : zh('看全'); more.setAttribute('aria-expanded', String(open)) }
      p.classList.toggle('open', wide.has(key)); face(wide.has(key))
      more.hidden = !wide.has(key)
      return [p, more]
    }
    function clamp(parent = log) {
      for (const s of parent.querySelectorAll('.ch-seg')) { // 一行放得下的那段不断开，放不下的照常断
        const w = s._w ||= s.offsetWidth, line = s.parentNode.parentNode.clientWidth
        if (w && line) s.toggleAttribute('data-long', w > line)
      }
      for (const p of parent.querySelectorAll('.tx:not(.open)')) p.nextElementSibling.hidden = p.scrollHeight <= p.clientHeight + 1
    }
    const copyBtn = text => h('button.btn.ch-copy', { type: 'button', title: zh('复制'), 'aria-label': zh('复制'), onclick: attempt(async e => {
      const btn = e.currentTarget
      await navigator.clipboard.writeText(text)
      flashCopied(btn, 1600)
    }) }, copyIcon())
    const says = (agent, ...kids) => h('div.ai', null, logo(agent), ...kids)
    function meRow(m) {
      const notes = m.show.notes || [], open = wide.has(m.key), cut = notes.length > 7 && !open
      const item = n => h('li', { translate: 'no', title: (n.file ? n.file + '\n' : '') + n.text }, h('b.num' + (n.file ? '.blue' : ''), null, rawTime(n.at)), h('span', null, n.text))
      const images = m.show.images || [], single = images.length === 1
      const bubble = h('div.bb.me', null,
        images.length > 0 && h('div.ch-pics', null, images.map(p => photo(p))),
        m.show.folder ? h('span.ch-dir', { translate: 'no' }, ic('folder'), m.show.text) : (!images.length || m.show.text) && textBox(m.key + '#', told(m.show), undefined, !stock(m.show)),
        notes.length > 0 && h('ol', null, notes.slice(0, cut ? 6 : undefined).map(item)),
        cut && moreBtn(zh`还有 ${notes.length - 6} 条`, () => { wide.add(m.key); rows.get(m.key).sig = ''; stuck = false; render() }))
      if (images.length) {
        const grid = bubble.firstChild
        if (single) sizePhoto(grid.firstChild, images[0])
        grid._photo = on => { grid._on = on; for (const b of grid.children) b._photo(on) }
        eye.observe(grid)
      }
      const lost = m.status === 'failed' && !(state === 'failed' && error)
      return h('div.ch-me', null, bubble, lost && h('button.ch-lost', { type: 'button', onclick: () => resend(m.key) }, zh('没发出去 · 重试')))
    }
    function versionOf(m) {
      const p = dataNow().c?.projects?.find(x => x.path === m.project), by = x => x.v === m.v
      const x = p && (p.versions?.find(by) || films.get(m.project)?.list?.find(by))
      if (p && !x && route().page === 'lib') askFilms(m.project)
      return { p, x }
    }
    function askFilms(project) { // 首页没问过版本。缺了补问一次，多出一版再问一次
      const film = films.get(project) || {}, n = server.filter(m => m.kind === 'version' && m.project === project).length
      if (film.n === n) return
      film.n = n
      films.set(project, film)
      call('/api/versions?project=' + encodeURIComponent(project)).then(r => { film.list = r.versions; render() }).catch(() => { film.n = null }) // 没问到，下次再问
    }
    function versionRow(m) {
      const { p, x } = versionOf(m), url = versionThumb(p, x || {}), time = h('small.num')
      const u = h('u', null, ic('film'), url && h('img', { src: url, alt: '', decoding: 'async', onerror: e => e.currentTarget.remove() }), h('i', null, ic('play')))
      const el = says(m.agent, h('button.bb.vid', { type: 'button', 'aria-label': zh`看 ${V(m.v)}`, onclick: attempt(() => {
        if (route().page !== 'lib') return showVersion(m.project, m.v)
        const { d, c } = dataNow()
        if (!c) return
        location.hash = unitURL(d, c) + '?' + new URLSearchParams({ v: m.v, project: m.project, branch: p?.branch || '' })
      }) }, u, h('p', null, h('b.num', null, V(m.v)), time)))
      if (x?.oid && x.video === 'ok') {
        const src = '/version/media?' + new URLSearchParams({ project: p.path, branch: p.branch, v: x.v, oid: x.oid })
        const put = s => { time.textContent = Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') }
        if (lengths.has(x.oid)) put(lengths.get(x.oid))
        else {
          el._see = () => { // 只读文件头，拿片长
            const v = h('video', { preload: 'metadata', muted: true })
            const done = () => { v.onloadedmetadata = v.onerror = null; v.removeAttribute('src'); v.load() }
            v.onloadedmetadata = () => { if (Number.isFinite(v.duration)) { lengths.set(x.oid, v.duration); put(v.duration) } done() }
            v.onerror = done
            v.src = src
          }
          eye.observe(el)
        }
      }
      return el
    }
    const hhmm = t => Words.date(t, { hour: '2-digit', minute: '2-digit', hour12: false })
    const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
    const clockOf = t => sameDay(t, Date.now()) ? hhmm(t) : when(t)
    const waitText = h('span.num'), waitDots = h('div.bb.ch-wait', null, h('i'), h('i'), h('i'), waitText)
    function wait() {
      const min = state === 'running' && since ? Math.floor((Date.now() - since) / 60000) : 0, hours = Math.floor(min / 60)
      const spent = [hours && zh`${hours} 小时`, min % 60 && zh`${min % 60} 分钟`].filter(Boolean).join(' ')
      const text = state !== 'running' || going() && !since ? '' : (room ? zh('正在忙') : zh('正在剪')) + (spent && ' · ' + spent)
      if (waitText.textContent !== text) waitText.textContent = text
    }
    const noteBtn = (label, run) => h('button.btn.outlined.sm', { type: 'button', disabled: linking, onclick: run }, label)
    const note = (text, label, run) => says(who(), h('div.bb.ch-note', null, h('span', null, text), noteBtn(label, run), relief() && noteBtn(zh`换 ${brand(relief().id)} 继续`, handOver)))
    const relief = () => !helper && ['quota', 'auth'].includes(error?.code) && agents().find(a => a.id !== was?.agent && a.models.some(m => !off.has(tag(a.id, m.id)))) // 这一家用不了时，能接手的另一家。全藏掉的不算
    function handOver() { // 用它在这一章上次用的那个模型
      const a = relief(), now = choice()
      if (!a) return
      const last = merged().findLast(m => m.kind === 'me' && m.agent === a.id && shelf(a).some(x => x.id === m.model))
      if (now?.agent !== a.id) mine = fit({ agent: a.id, model: last?.model || shelf(a)[0].id })
      again()
    }
    const swapRow = (from, to) => h('div.ch-swap', null, ic('swap'), ...[from, to].flatMap((x, i) => [i > 0 && ic('into'), logo(x.agent), h('b', null, called(x, i ? from : to))]))
    const called = (x, other) => names.get(tag(x.agent, x.model)) || (x.agent === other.agent ? x.model : brand(x.agent))
    const differ = (a, b) => a && b && (a.agent !== b.agent || a.model !== b.model)
    function tail() { // 最后面那一条：现在是什么情况
      if (live() || going() && (loaded || going().sel)) return ['wait' + who(), () => says(who(), waitDots)]
      const a = state === 'failed' && error?.code === 'auth' && agentOf(was?.agent)
      if (a && a.st !== 'ready') {
        const text = a.st === 'signing' ? waiting() : Words.said(error.text) || zh`${a.name} 要重新登录`
        return ['auth' + text + linking + relief()?.id, () => note(text, signWord(a), () => signIn(a))]
      }
      if (!ready()) return ['cards' + cardSig(), () => h('div.lk-in', null, cards())]
      if (state === 'stopped') return ['stopped', () => h('div.ch-end.mute', null, zh('停下了'))]
      if (state === 'failed' && error) {
        const text = error.code === 'quota' ? error.resetAt ? zh`额度用完了，${clockOf(error.resetAt)} 恢复` : zh('额度用完了') : error.code === 'auth' ? zh('没剪成') : Words.said(error.text) || zh('没剪成')
        return ['failed' + text + linking + relief()?.id, () => note(text, zh('重试'), again)]
      }
      return null
    }
    function merged() { // 后端的记录，加上自己这边还没记下的。正在重发的，用哪个模型以这次为准
      const seen = new Set(server.map(m => m.key)), by = (m, sel) => sel ? { ...m, agent: sel.agent, model: sel.model } : m
      return [...server.map(m => by(m, out.get(m.key)?.sel || used.get(m.key))), ...[...out.values()].filter(o => !seen.has(o.m.key)).map(o => by(o.m, o.sel))]
    }
    function render({ key, draft, back, history } = {}) {
      const want = []
      let prev = 0, by = null, sel = null // by：版本气泡用它前面那句话的图标。sel：上一句用的模型
      const swap = (key, to) => {
        if (differ(sel, to)) { const from = sel; want.push([key, JSON.stringify([from, to].flatMap((x, i, l) => [iconOf(x.agent), called(x, l[1 - i])])), () => swapRow(from, to)]) }
        sel = to
      }
      const messages = merged(), latest = sorting() && live() ? messages.findLastIndex(m => m.kind === 'me') : Infinity // 编排时只写最后一句之后的步骤，说完就收起
      // 停止期间只把原来的行留在屏幕上，不参与发送和交接。
      const display = stopping ? [...stopping.messages, ...messages.filter(m => !stopping.keys.has(m.key))] : messages
      for (let m of display) {
        if (m.kind === 'me' && m.model) swap('swap ' + m.key, { agent: m.agent, model: m.model })
        if (!prev || m.at - prev > 30 * 60000) {
          const text = clockOf(m.at)
          want.push(['t' + m.key, text, () => h('span.ch-t.num', null, text)])
        }
        prev = m.at
        if (m.kind === 'me') {
          const status = out.get(m.key)?.m.status || m.status
          want.push([m.key, JSON.stringify([m.show.text, m.show.notes, m.show.images?.length, status === 'failed' && !(state === 'failed' && error)]), () => meRow({ ...m, status })])
        } else if (m.kind === 'version') {
          m = { ...m, agent: m.agent || by || was?.agent }
          const { p, x } = versionOf(m)
          want.push([m.key, JSON.stringify([m.v, iconOf(m.agent), versionThumb(p, x || {})]), () => versionRow(m)])
        } else if (m.kind === 'cut') {
          if (m.items.length) want.push([m.key, JSON.stringify([m.agent, m.items]), () => says(m.agent, h('div.bb.ch-cuts', null, m.items.map(taskButton)))])
        } else if (m.kind === 'step') {
          const text = m.icon === 'run' ? m.text : Words.said(m.text) // 看了、改了、查了是 CuTable 写的，命令的说明是 Agent 写的
          if (detailed || messages.indexOf(m) > latest) want.push([m.key, text, () => h('div.ch-step', null, ic(stepIcon[m.icon] || 'eye'), h('span', null, pathy(text)))])
        } else if (m.kind === 'image') {
          if (detailed) want.push([m.key, m.path, () => says(by || was?.agent, h('div.bb.ch-picture', null,
            h('img', { src: '/thumb?path=' + encodeURIComponent(m.path), alt: m.path.split('/').pop(), onload: follow })))])
        } else if (m.kind === 'agent') by = m.agent, want.push([m.key, JSON.stringify([m.text, iconOf(m.agent)]), () => says(m.agent, h('div.bb', null, textBox(m.key, bare(m.text), pathy(bare(m.text))), copyBtn(bare(m.text))))])
      }
      const end = stopping ? stopping.end : tail()
      if (end) want.push(['end', end[0], end[1]])
      const next = loaded && !held() && choice() // 刚换了模型，还没说话
      if (next && sel) swap('swap', next)
      const keys = new Set(want.map(w => w[0])), built = []
      for (const [k, sig] of want) if (k.startsWith('swap') && !rows.has(k)) { // 换模型那一行发出去前后是同一行，不重画
        const old = [...rows].find(([o, r]) => o.startsWith('swap') && !keys.has(o) && r.sig === sig)
        if (old) { order[order.indexOf(old[0])] = k; rows.delete(old[0]); rows.set(k, old[1]) }
      }
      const changed = rows.size !== keys.size || want.some(([k, sig]) => !rows.has(k) || k === 'end' && rows.get(k).sig !== sig)
      const nextOrder = [...keys]
      const animate = !history && (changed || back?.length) && motion(nextOrder, key, draft, back)
      wait()
      if (draft) { box.value = ''; pics = []; tray.replaceChildren(); draftTop = trayLeft = 0 }
      if (back) putBack(back)
      const unwatch = el => { const grid = el.querySelector('.ch-pics'); if (grid) eye.unobserve(grid) }
      for (const [k, r] of rows) if (!keys.has(k)) { unwatch(r.el); r.el.remove(); rows.delete(k) }
      want.forEach(([k, sig, build], i) => { // 没变的原样留着，也不挪动
        let r = rows.get(k)
        if (!r || r.sig !== sig) {
          const el = build()
          if (r) {
            unwatch(r.el)
            if (flights.has(r.el)) land(r.el)
            if (running.size && k !== 'end') {
              // 小图和正文到了，剩下的动画接着播。
              for (const a of running) {
                const effect = a.effect, target = effect.target
                if (target === r.el) effect.target = el
                else if (r.el.contains(target)) effect.target = target === r.el.firstChild ? el.firstChild : el.querySelector(target.matches('.tx') ? '.tx' : '.bb')
              }
            }
            r.el.replaceWith(el)
          }
          built.push(el)
          rows.set(k, r = { sig, el })
        }
        if (list.children[i] !== r.el) list.insertBefore(r.el, list.children[i] || null)
      })
      order = nextOrder
      for (const el of built) clamp(el)
      follow(); compose()
      if (animate) animate()
      if (history && awaitingDots) {
        if (allowed() && list.contains(waitDots)) enter(waitDots.parentNode)
        awaitingDots = false
      }
    }

    // 派活卡片和机器人弹出的名单用同一种行。章节按最新一次派活去重。
    const helping = () => helpers.some(t => t.state === 'running')
    const working = () => JSON.stringify([!!RUN[state], server.filter(m => m.kind === 'cut').map(m => m.items.map(t => t.state)), helpers.map(t => t.state)])
    function team() {
      if (!lead) return helpers
      const cuts = new Map()
      for (const m of server) if (m.kind === 'cut') for (const t of m.items) cuts.set(t.unit, t)
      for (const [unit, t] of Object.entries(board.videos?.[id]?.chapters || {}))
        if (t.state === 'running' && cuts.get(unit)?.state !== 'running') cuts.set(unit, { ...t, unit })
      return [...cuts.values()].filter(t => t.state === 'running').concat(helpers)
    }
    function taskButton(task) {
      const running = task.state === 'running', name = task.unit ? chapterName(task.unit) : task.name
      const label = { done: zh('已完成'), stopped: zh('已停止'), failed: zh('没完成') }[task.state]
      const status = h('span.ch-task-state', null, running ? null : task.state === 'done' ? ic('check') : label)
      if (running) { status.dataset.since = task.since || 0; updateMinutes(status) }
      return h('button.ch-task', { type: 'button', title: name + (label ? ' · ' + label : ''), onclick: () => enterRoom(self, task) },
        logo(task.agent), h('span.grow', { translate: !task.unit && 'no' }, name), status)
    }
    function updateMinutes(el) {
      const since = +el.dataset.since, n = since && Math.floor((Date.now() - since) / 60000)
      const text = n > 0 ? zh`${n} 分钟` : zh('刚刚')
      if (el.textContent !== text) el.textContent = text
    }
    function fillCrew(all) {
      const sig = JSON.stringify(all.map(t => [t.id, t.unit, t.name, t.agent, t.state, t.since]))
      if (crew.dataset.sig === sig) return
      crew.dataset.sig = sig
      const at = [...crew.children].indexOf(document.activeElement)
      crew.replaceChildren(...all.map(taskButton))
      for (const b of crew.children) b.role = 'menuitem'
      crew.children[at]?.focus()
    }
    function walk(e) {
      if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], all = [...crew.children]
      if (!step) return
      e.preventDefault()
      const i = all.indexOf(document.activeElement)
      all.at(i < 0 ? Math.min(step, 0) : (i + step) % all.length).focus()
    }
    function positionCrew() {
      const r = comp.getBoundingClientRect()
      if (!r.width) return crew.hidePopover()
      Object.assign(crew.style, { left: r.left + 'px', width: r.width + 'px', bottom: innerHeight - r.top + 12 + 'px', maxHeight: r.top - 20 + 'px' })
    }
    function syncTeam() {
      if (helper) return
      const all = team(), n = all.filter(t => t.state === 'running').length
      bot.hidden = !all.length
      bot.toggleAttribute('data-live', !!n)
      const label = n ? zh`帮手，${n} 个正在忙` : zh('帮手，当前没有人在忙')
      if (bot.getAttribute('aria-label') !== label) {
        bot.setAttribute('aria-label', label)
        count.hidden = !n
        count.textContent = n ? String(n) : ''
      }
      if (crew.matches(':popover-open')) {
        if (all.length) fillCrew(all)
        else crew.hidePopover()
      }
      for (const el of root.querySelectorAll('[data-since]')) updateMinutes(el)
    }

    // ---------- 输入框 ----------
    const early = () => !room && unplaced(id, self.unit) // 文件夹还没复制到这一章
    function compose() {
      const sel = choice()
      go.disabled = !sel || pics.length > 4 || !pics.length && !box.value.trim() || early()
      halt.hidden = !live() && !stopping && !helping(); halt.disabled = !!stopping
      const hint = !loaded && !out.size ? '' : helper ? zh`跟 ${names.get(tag(was?.agent, was?.model)) || brand(was?.agent)} 说…` :
        lead ? zh('说说整支视频…') : early() ? zh('复制好了就能剪') : detailed ? zh`跟${chapterName(self.unit)}说…` : live() ? zh('接着说…') : server.length || out.size ? zh('还想改哪里？') : zh('想怎么剪？')
      if (box.placeholder !== hint) box.placeholder = hint
      const a = agentOf((sel || was)?.agent), m = sel && a?.models?.find(m => m.id === sel.model), name = m?.name || a?.name
      const sig = JSON.stringify([a?.id, name]), eff = m?.efforts?.find(x => x.id === (ahead || sel.effort))?.name || ''
      if (mdl.dataset.sig !== sig) { mdl.dataset.sig = sig; mdl.replaceChildren(...(name ? [logo(a.id), h('span', null, name), zap, level, ic('chevron-down')] : [])) }
      if (level.textContent !== eff) level.textContent = eff
      level.hidden = !eff
      const quickly = !!sel && fast(sel)
      zap.toggleAttribute('hidden', !quickly)
      mdl.hidden = !name || !loaded // 记录还没读回来，先空着，免得写的和发的不是一个
      mdl.disabled = helper || !!held()
      if (name) mdl.title = [name, quickly && zh('快速'), eff].filter(Boolean).join(' · ')
      sync(self); syncTeam()
    }
    box.addEventListener('input', () => { closeMenu(); self.closeCrew(); compose() }) // 接着打字了，菜单就收起，回车直接发
    box.addEventListener('compositionstart', () => { composing = true })
    box.addEventListener('compositionend', () => { composing = false; putBack(); compose() })
    box.addEventListener('blur', () => { composing = false; queueMicrotask(putBack) }) // 面板被搬动时只有这一下，没有 compositionend。等搬完、光标放回去再说
    box.addEventListener('keydown', e => {
      if (typing(e)) return
      if (crew.matches(':popover-open')) { // 名单开着：↑↓ 走进去，Esc 只收名单
        if (/^Arrow(Up|Down)$/.test(e.key)) return walk(e)
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return crew.hidePopover() }
        if (e.key === 'Enter') crew.hidePopover()
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!e.repeat) submit() } // 按着回车进来的，不把草稿发出去
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); box.blur() }
    })
    root.addEventListener('mousedown', e => { if (e.target.closest('.ch-go,.ch-stop,.mdl,.ch-crew,.ch-down,.ch-copy,.ch-photo,.ch-remove')) e.preventDefault() }) // 点按钮不把光标从输入框带走

    // ---------- 动作 ----------
    const where = () => room ? { id, room } : { id, unit: self.unit }
    const newId = () => crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
    const plain = ({ text, notes, images }) => [text, ...(notes || []).map(n => '  ' + (n.file ? n.file + '  ' : '') + rawTime(n.at) + '  ' + n.text.replaceAll('\n', '\n    ')),
      ...(images || []).map(p => '  贴的图「' + p.path + '」')].join('\n')
    const nameOf = a => agentOf(a)?.name || { claude: 'Claude', codex: 'Codex' }[a] || 'Agent'
    const talked = key => server.filter(m => ['me', 'agent', 'version'].includes(m.kind) && m.key !== key && m.status !== 'failed')
    function quote(title, all) { // title(名字)：开头那句。后面照原样写谁说了什么、存了哪一版、最后一轮做没做完
      const list = all.slice(-20), said = list.filter(m => m.kind === 'agent').map(m => m.agent)
      if (!list.length) return ''
      const last = all.slice(all.findLastIndex(m => m.kind === 'me') + 1).filter(m => m.kind === 'agent')
      const broke = ended && (last.length < 2 || was?.effort === LONG) && last.every(m => m.agent === was?.agent) && server.findLast(m => m.kind === 'me')?.status !== 'failed' // 正常剪完的，应一声之后还有一句结果。能剪几个小时的那一档途中也说话，不看句数
      return [title([...new Set(said.length ? said : [was?.agent])].map(nameOf).join('、')),
        ...list.map(m => m.kind === 'me' ? '我：' + plain(m.show) : m.kind === 'version' ? `（存了 ${V(m.v)}）` : nameOf(m.agent) + '：' + m.text),
        broke && (ended === 'stopped' ? '（这一轮被我停下了，没做完）' : '（这一轮出错断了，没做完）'),
        list.some(m => m.show?.notes?.length) && NOTE_RULE,
        all.length > 20 && logFile && '更早的在 ' + logFile].filter(Boolean).join('\n')
    }
    const past = key => quote(who => `这一章前面是 ${who} 剪的，下面是当时的对话，做完的已经在工程里：`, talked(key)) // 换了一个 Agent 接手：把最近聊的带给它
    function missed(agent, key) { // 换走又换回来：它上次说完以后，用户和别的 Agent 聊的那几句
      const all = talked(key), rest = all.slice(all.findLastIndex(m => m.kind === 'agent' && m.agent === agent) + 1)
      while (rest[0]?.kind === 'version') rest.shift() // 它自己存的那版
      const other = rest.findLastIndex(m => m.kind === 'agent')
      if (was?.agent === agent && (other < 0 || rest.slice(other + 1).some(m => m.kind === 'me'))) return '' // 没换过，或者上一句已经带给它了
      return quote(who => `这一章中间换给 ${who} 剪过，下面是当时的对话，做完的已经在工程里：`, rest)
    }
    async function knows(agent) { // 这个 Agent 有没有接着聊的会话
      if (!was) return false
      return agent === was.agent ? bound : !!(await api('/api/chat?' + new URLSearchParams({ ...where(), agent }))).bound
    }
    function send(show, words, draft = false) { // words(known, past, {d, c})：这次要说的全文。没聊过的由它拼完整交接
      const key = newId()
      out.set(key, { m: { key, kind: 'me', at: Date.now(), show, status: 'sending' }, words, sel: pinned(settled()) })
      stuck = true
      if (!draft && !log.clientHeight && !calm.matches && !document.hidden) pending = key
      else awaitingDots = !loaded && !out.get(key).sel && !!allowed()
      render({ key, draft })
      return push(key)
    }
    const push = key => chain = chain.then(async () => {
      const o = out.get(key), gone = () => out.get(key) !== o // 等的时候点了停下，这条就作废了
      if (!o) return
      for (;;) {
        const seen = moves
        try {
          let show = o.m.show
          const images = show.images
          if (images?.length) {
            const failed = (await Promise.race([Promise.all(images.map(p => p.job)), new Promise(done => o.drop = () => done([]))])).find(Boolean)
            if (gone()) return
            if (images.some(p => p.bad)) {
              show.images = images.filter(p => !p.bad)
              if (!show.images.length && !show.text) { out.delete(key); render(); return }
            }
            if (failed) throw failed
            show = { ...show, images: images.map(p => p.id) }
          }
          while (!loaded) { await pull(true); if (gone()) return }
          const cutting = live(), sel = o.sel = pinned(cutting && was || o.sel || choice()) // 前一条已经开剪，这一条就是插话
          if (!sel) throw new Error(zh('没有能用的 Agent'))
          if (!room && o.words && o.for !== sel.agent) {
            const known = await knows(sel.agent), now = !gone() && await fresh()
            const text = !gone() && await o.words(known, known ? '' : past(key), now)
            if (gone()) return
            if (seen !== moves) continue // 拼到一半章节改了名，路径是旧的
            o.prompt = [known && missed(sel.agent, key), text, REPLY(tongueOf(show))].filter(Boolean).join('\n\n')
            o.for = sel.agent
          }
          const asked = rev
          await (o.flying = api('/api/chat/send', { ...where(), requestId: key, ...(o.prompt && { prompt: o.prompt }), show, agent: sel.agent, model: sel.model, ...(sel.effort && { effort: sel.effort }), ...(modelOf(sel)?.fast && { fast: sel.fast }) }))
          o.flying = null
          if (gone()) return
          o.m.status = 'sent'; bound = true
          was = { agent: sel.agent, model: sel.model, effort: sel.effort }
          const chose = !cutting && modelOf(sel)?.fast // 插话、没有快速的模型，都不算选过
          if (chose) { quick = sel.fast; myQuick = null }
          if (link && !helper) link.last = { ...was, effort: was.effort === LONG ? usual(modelOf(was)) : was.effort, fast: chose ? sel.fast : link.last?.fast }
          if (!live() && (rev === asked || !server.some(m => m.key === key))) { state = 'starting'; since = null; error = null } // 确认来得晚，后来怎样已经问到了，就不改
          lastAt = Date.now(); rev = null
          render(); chatDots(); wake(); readBoard()
          await pull(true).catch(() => {})
          return
        } catch (e) {
          o.flying = null
          if (gone()) return
          if (seen !== moves) continue
          o.m.status = 'failed'
          toast(e.message, 7000); render(); askLink()
          return
        }
      }
    })
    const whole = text => (known, past, now) => known ? stillHandoff(now, text) : wholeHandoff(now, text, past)
    function resend(key) { // 同一条用原来的编号重发，后端只收一次
      const m = server.find(x => x.key === key) || out.get(key)?.m
      if (!m) return
      const o = out.get(key) || { m: { ...m }, for: moves ? null : was?.agent, words: whole(plain({ ...m.show, images: [] })) } // 后端有存底，换了 Agent、改过名才要重拼
      if (error) { error = null; state = 'idle' }
      for (const p of o.m.show.images || []) if (!p.id && p.file) p.job = upload(p).catch(e => e)
      o.sel = pinned(settled()); o.m.status = 'sending'; out.set(key, o)
      stuck = true; render(); push(key)
    }
    function again() {
      const lost = merged().filter(m => m.kind === 'me').at(-1)
      if (lost && (out.get(lost.key)?.m.status || lost.status) === 'failed') return resend(lost.key)
      error = null; state = 'idle'
      send({ text: room ? '继续' : '接着剪', lang: Words.lang }, whole('接着剪'))
    }
    async function submit() {
      const text = box.value.trim()
      if (text && early()) return toast(zh('这一章还在复制，好了再剪'))
      if (go.disabled || composing) return
      const opening = pics.filter(p => p.open && !p.w), my = queued = {}
      if (opening.length) { // 先知道图多大，气泡出来就不跳
        const all = await Promise.allSettled(opening.map(p => p.open))
        return queued === my && all.every(x => x.value) && submit()
      }
      await send({ text, ...(!text && { lang: Words.lang }), ...(pics.length && { images: pics }) }, whole(text), true)
    }
    const owed = []
    function putBack(messages = []) { // 没说成的话放回输入框。带评论的不放，评论还在评论页
      const returned = messages.flatMap(m => m.show.images || []).filter(p => !p.bad)
      if (returned.length) { pics.unshift(...returned); tray.prepend(...returned.map(thumb)); compose() }
      owed.push(...messages.map(m => told(m.show)).filter(Boolean))
      if (composing || !owed.length) return // 不打断正在打的拼音，打完再放
      const add = owed.splice(0).join('\n') + (box.value && '\n'), at = [box.selectionStart + add.length, box.selectionEnd + add.length, box.selectionDirection]
      box.value = add + box.value
      if (document.activeElement === box) box.setSelectionRange(...at)
      compose()
    }
    function stop() {
      if (stopping) return
      const messages = merged()
      queued = null
      stopping = { messages, keys: new Set(messages.map(m => m.key)), end: tail() }
      const flying = [...out.values()].find(o => o.flying)?.flying, held = [], back = []
      for (const [key, o] of out) if (o.m.status === 'sending' && !o.flying) { // 还没发出去的，全部作废
        out.delete(key); o.drop?.()
        if (!server.some(m => m.key === key)) back.push(o.m)
      }
      compose(); Player.hand()
      const cease = async () => {
        const now = (await api('/api/chat/stop', where())).held || []
        for (const x of now) { out.delete(x.key); held.push(x) }
        server = server.filter(m => !now.some(x => x.key === m.key))
      }
      const job = (async () => {
        try {
          await cease()
          if (flying && await flying.then(() => true, () => false)) { // 点停下时已经在路上的，等它回来。又开了一轮就再停一次
            await pull(true)
            if (live()) await cease()
          }
          await pull(true)
        } catch (e) { toast(e.message, 7000) }
        finally {
          stopping = false
          render({ back: [...held, ...back].filter(m => m.show && !m.show.notes?.length) })
        }
      })()
      chain = chain.then(() => job) // 停的时候又说的话，等停完再发
    }

    // ---------- 拿数据 ----------
    let turn = 0
    function pull(force) {
      if (pulling && !force) return pulling
      const my = ++turn, unitNow = self.unit
      const job = api('/api/chat?' + new URLSearchParams({ ...where(), ...((detailed || sorting()) && { steps: 1 }), ...(rev != null && { rev }) })).then(now => {
        if (my !== turn || unitNow !== self.unit) return
        lastAt = Date.now()
        if (!now.same) take(now)
      }).finally(() => { if (pulling === job) pulling = null; if (!tried) { tried = true; face() } })
      return pulling = job
    }
    function take(now) {
      const busyBefore = !!RUN[state], versions = server.filter(m => m.kind === 'version').length, first = !loaded, jobs = working()
      rev = now.rev; loaded = true; logFile = now.log
      helpers = now.helpers || []
      bound = !!now.bound; state = now.state || 'idle'; since = now.since || null; error = now.error || null
      ended = ['stopped', 'failed'].includes(state) ? state : ''
      if (now.agent) {
        was = { agent: now.agent, model: now.model, effort: now.effort }
        if (mine && mine.agent === was.agent && mine.model === was.model && mine.effort === was.effort) mine = null
      }
      quick = now.fast ?? null
      if (myQuick === quick) myQuick = null
      server = now.messages || []
      const end = server.findLast(m => m.kind === 'me')
      if (was && end && !end.model) used.set(end.key, was)
      for (const m of server) { // 后端已经记下的，不再用自己这份
        const o = out.get(m.key)
        if (o && o.m.status !== 'sending' && m.status !== 'failed') out.delete(m.key)
        else if (o && o.m.status !== 'sending') o.m.status = m.status
      }
      if (error?.code === 'auth' && agentOf(was?.agent)?.st === 'ready') askLink()
      const earlier = server.length > 1 && !rows.has(server[0].key) && rows.has(server.at(-1).key)
      face(first || earlier); chatDots(); Player.hand()
      if (here() === self && trail.length > 1) syncHeader(self)
      if (!first && jobs !== working()) readBoard()
      if (sorting() && busyBefore !== !!RUN[state]) readSorts()
      if (!first && (busyBefore && !RUN[state] || server.filter(m => m.kind === 'version').length > versions)) { // 剪完了，新版本马上出来
        if (!room) seenAgain()
        refresh()
      }
    }

    // ---------- 都没登录时 ----------
    const cardSig = () => JSON.stringify(installed().map(a => [a.id, a.st, linking]))
    const cards = () => installed().map(a => h('div.lk-r', null, logo(a.id), h('div', null, h('b', null, a.name), a.st === 'signing' && h('small', null, waiting())),
      h('button.btn' + (a.st === 'signing' ? '' : '.primary'), { type: 'button', disabled: linking, onclick: () => signIn(a) }, signWord(a))))
    function face(history = false) {
      const gated = !ready() && !server.length && !out.size, sig = gated && tried ? cardSig() : ''
      gate.hidden = !gated; main.hidden = comp.hidden = gated
      if ((gate.dataset.sig || '') !== sig) { gate.dataset.sig = sig; gate.replaceChildren(...(sig ? [h('h3', null, zh('选一个 Agent 帮你剪')), ...cards()] : [])) }
      if (!gated) render({ history })
      else if (shown?.room === self) closeMenu()
    }

    const self = {
      id, unit, root, lead, d: null, c: null, face, render, pull, send, choice, finish, fast, syncTeam,
      detail(on) { detailed = helper || on },
      closeCrew() {
        if (crew.matches(':popover-open')) crew.hidePopover()
        bot.setAttribute('aria-expanded', 'false')
      },
      settle() {
        settle(true); reveal()
        if (bot.getAttribute('aria-expanded') === 'true' && !crew.matches(':popover-open') && self.visible()) { positionCrew(); crew.showPopover() } // 整页重画会把开着的名单收掉
        const view = rect(log)
        for (const g of photos()) if (!g._on && rect(g).bottom > view.top && rect(g).top < view.bottom) g._photo(true)
      },
      rest() { for (const g of photos()) g._photo(false) },
      pick(next) { mine = next; ahead = null; render() },
      quicken(on) { myQuick = on; compose() },
      peek(effort) { ahead = effort; compose() },
      recheck: compose,
      at(d, c) { // 首页列表里的章只有名字：小图接着用上次的工程，拼话前重新问
        stale = !!c && !c.projects
        self.d = d; self.c = stale && self.c ? { ...c, projects: self.c.projects } : c
        for (const { path, versions } of c?.projects || []) {
          const film = films.get(path) || {}
          if (versions && versions.length >= (film.list?.length || 0)) films.set(path, Object.assign(film, { list: versions }))
        }
      },
      move(unit) { // 章节改了名。没发出去的话里写着旧路径，重新拼
        self.unit = unit; moves++; stale = true
        for (const o of out.values()) o.prompt = o.for = null
      },
      focus() { if (!comp.hidden) box.focus({ preventScroll: true }) },
      visible: () => root.isConnected && root.clientHeight > 0,
      busy: () => composing || document.activeElement === box && (!!box.value || !!pics.length),
      get agent() { return was?.agent },
      get state() { return RUN[state] || helping() ? 'running' : null },
      get active() { return !!RUN[state] || !!going() || helping() || lead && team().some(t => t.state === 'running') },
      fresh: () => Date.now() - lastAt < 4000,
      tick() { if (live()) wait(); syncTeam() },
      sent: n => { // 这一轮已经交出去、还在剪的那几条，不再重复算
        if (!RUN[state]) return false
        const from = since ? since - 60000 : 0
        return merged().some(m => m.kind === 'me' && m.status !== 'failed' && (!from || m.at >= from) && m.show.notes?.some(x => x.at === n.at && x.text === n.text && !x.file))
      },
    }
    return self
  }

  // 同一章从首页和工作台进去都复用原来的面板。room 单独占一格，避免与章名重名。
  const keyOf = (id, unit, room) => JSON.stringify([id, unit, room])
  function room(d, c, target) {
    const k = keyOf(d.id, c?.name, target)
    let r = rooms.get(k)
    if (!r) rooms.set(k, r = make(d.id, c?.name, target))
    r.at(d, c)
    return r
  }
  const find = (d, c) => d && c && rooms.get(keyOf(d.id, c.name))
  let trail = [], atHome = false
  const here = () => {
    const r = trail.at(-1)
    return r?.root.isConnected ? r : null
  }
  function latest(r) { // 只有最近看的三条对话留着图，别的回来再取
    for (const [k, x] of rooms) if (x === r) { rooms.delete(k); rooms.set(k, r); break }
    for (const x of [...rooms.values()].slice(0, -3)) x.rest()
  }
  function mount(base, ms, home = false) {
    if (trail[0] !== base || !here() || home !== atHome) { trail.at(-1)?.closeCrew(); trail = [base] } // 首页和工作台各从头开始
    atHome = home
    const r = trail.at(-1)
    latest(r)
    r.detail(trail.length > 1)
    if (r.root.isConnected) r.finish()
    r.face(); wake(ms)
    if (r.root.isConnected) return h('div', { 'data-keep': r.root.dataset.keep, 'data-same': true })
    return r.root
  }
  function enterRoom(parent, task) {
    if (parent !== here()) return
    const d = parent.d
    const c = task.unit && (d.chapters.find(c => c.name === task.unit) || { name: task.unit, projects: [] })
    const child = room(d, c, task.id)
    child.label = task.name
    child.icon = task.agent
    parent.closeCrew()
    trail.push(child)
    exchange(parent)
    child.focus()
  }
  function back() {
    if (trail.length > 1 && here()) exchange(trail.pop())
  }
  function exchange(old) {
    closeMenu()
    old.finish()
    const next = trail.at(-1)
    latest(next)
    next.detail(trail.length > 1)
    next.face()
    old.root.replaceWith(next.root)
    next.pull().catch(() => {})
    wake()
    settle()
  }
  function settle() {
    const r = here()
    if (!r) return
    syncHeader(r)
    r.settle()
  }
  function syncHeader(r) {
    const top = r.root.closest('main').querySelector('.topside'), crumb = top.querySelector('.ch-path')
    if (trail.length === 1) crumb?.remove()
    else {
      const title = trail.at(-2).lead ? zh('主对话') : zh('对话')
      const name = r.unit ? chapterName(r.unit) : r.label, icon = r.agent || r.icon
      const sig = JSON.stringify([title, name, icon])
      if (crumb?.dataset.sig !== sig) {
        crumb?.remove()
        top.prepend(h('div.ch-path', { 'data-sig': sig }, h('button', { type: 'button', onclick: () => { back(); here()?.focus() } }, ic('chevron-left'), title),
          logo(icon), h('span', { title: name }, name)))
      }
    }
  }

  // 只在「对话」开着，或这一章正在剪时才问。页面看不见就停
  function wake(ms = 0) { if (secret) { clearTimeout(timer); timer = setTimeout(beat, ms) } }
  async function beat() {
    timer = null
    if (beating || document.hidden || !has()) return
    beating = true
    let next = 0
    const r = here()
    try {
      const seen = r?.visible()
      if (seen && link.agents.some(a => a.st === 'signing' || a.st === 'login' && (!ready() || r.agent === a.id))) { next = 3000; await askLink() } // 在浏览器里登录完，这边自己跟上
      if (r && (seen || r.active || r.c?.chat)) {
        r.tick()
        try { await r.pull() } catch { next = 5000 }
        if (trail[0] !== r && route().page === 'desk') await trail[0].pull().catch(() => {}) // 人在帮手页，这一章自己剪完了也要知道
        next = r.active ? 1500 : next || 5000
      }
    } finally { beating = false }
    // 旧对话网络慢时，换过去的那一条也要马上拉到记录。
    if (!timer) r !== here() ? wake() : next && wake(next)
  }
  addEventListener('copies', () => here()?.recheck())
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (link?.state === 'checking' || link?.agents?.some(a => a.st === 'login' || a.st === 'signing')) askLink(); wake() } })

  return {
    has, linked: ready, wake, picker,
    init: () => askLink(),
    mount: (d, c) => mount(room(d, c)),
    mountMain: (d, ms, main) => mount(d.mode === 'single' && !main ? room(d, d.chapters[0]) : room(d, null, 'main'), ms, true),
    updateMain(d) {
      if (!here() || trail[0].id !== d.id) return
      for (const r of trail) {
        const c = r.unit && d.chapters.find(x => x.name === r.unit)
        if (r.unit && !c) { while (trail.length > 1) back(); break }
        r.at(d, c)
      }
      here().render()
    },
    boardChanged() { if (here()?.lead) here().syncTeam() },
    reset() { while (trail.length > 1 && here()) back() },
    send: (d, c, show, words) => room(d, c).send(show, words),
    sent: (d, c, n) => !!find(d, c)?.sent(n),
    mark(d, c) { const r = find(d, c); return !!(r?.fresh() ? r.state : c.chat) }, // 正在剪，页签上有个点
    settle,
    focus() { here()?.focus() },
    refreshed() {
      const r = here()
      if (!r) return
      if (r.unit && route().id === r.id && one?.id === r.id) r.at(one, one.chapters.find(c => c.name === r.unit))
      r.render() // 新版本到手了，小图补上
      if (r.c?.chat && !timer && !beating) wake()
    },
    busy: () => !!here()?.busy(),
    remap(id, pairs) { // 章节改了名，对话和草稿跟着走
      const moved = []
      for (const [k, r] of rooms) {
        const [rid, unit] = JSON.parse(k), hit = rid === id && unit && pairs.find(x => x.from === unit)
        if (!hit) continue
        r.finish()
        rooms.delete(k)
        if (hit.to) { r.move(hit.to); moved.push([keyOf(id, hit.to), r]) }
      }
      for (const [k, r] of moved) rooms.set(k, r)
    },
  }
})()
