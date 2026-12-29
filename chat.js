// 右栏「对话」。每章一条，自己拿数据、自己更新，不进整页重画。
// 每章的面板是同一个节点（data-keep），换页、刷新都只是搬过去，草稿和滚动位置跟着它走。
const Chat = (() => {
  const secret = window.__cutableKey
  const rooms = new Map(), icons = new Map(), lengths = new Map()
  const RUN = { starting: 1, running: 1 }
  const REPLY = '回复要求：全用中文，用平常的文字，不用 Markdown。收到后先用一句话应一声。改完只用一两句说结果，不列步骤，不写路径，不加 v2 规定的英文结尾。存版、上传没成的，用中文说一句。没改成的、改得跟要求不一样的，必须讲。拿不准的先问我。'
  let link = null, linkAsk = 0, linking = false, checking = null, serial = 0, timer = null, beating = false
  const bare = s => s.replace(/^```[^\n`]*\n([\s\S]*?)\n?```[ \t]*$/gm, '$1') // Agent 写了 Markdown 时，成对的 ** 和反引号不露出来，只留里面的字
    .replace(/(`+)([^`\n]+)\1|\*\*(?=\S)(.*?\S)\*\*/g, (_, tick, code, bold) => code ?? bare(bold))
  const typing = e => e.isComposing || e.keyCode === 229 // 输入法正在选字
  const ready = () => link?.state === 'ready'
  const has = () => ready() || link?.state === 'login'
  const agents = () => (link?.agents || []).filter(a => a.st === 'ready' && a.models?.length)
  const agentOf = id => link?.agents?.find(a => a.id === id)

  async function api(url, data) {
    let r
    const headers = { 'x-cutable-key': secret, ...(data && { 'Content-Type': 'application/json' }) }
    try { r = await fetch(url, data ? { method: 'POST', headers, body: JSON.stringify(data) } : { headers, signal: AbortSignal.timeout(15000) }) }
    catch { throw new Error(OFFLINE) }
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.error || '出错了'), { code: r.status })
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
    for (const a of link.agents || []) icons.set(a.id, a.icon)
    for (const r of rooms.values()) r.face()
    clearTimeout(checking)
    if (link.state === 'checking') checking = setTimeout(askLink, 400) // 刚打开，还没查完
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
  const signWord = a => a.st === 'signing' ? '取消' : '登录', WAITING = '等你在浏览器里登录'
  const signIn = a => attempt(act)(a.st === 'signing' ? 'cancel' : 'login', a.id)
  function iconOf(id) {
    const known = icons.get(id)
    if (known) return known
    return { claude: 'claude', codex: 'gpt' }[id]
  }
  const logo = id => { const k = iconOf(id); return k ? h('img', { src: `/logo/models/${k}.svg`, alt: '' }) : h('span.ch-bot', null, ic('bot')) }

  // ---------- 选模型和思考强度 ----------
  // 两页：滑条选强度，「‹」去选模型。光标一直留在输入框里，按键由 onKey 转给菜单
  const LONG = 'persistent' // 一轮可能剪几个小时的那一档，只留在选了它的这一章
  const installed = () => (link?.agents || []).filter(a => a.st !== 'missing')
  const modelOf = x => agentOf(x?.agent)?.models?.find(m => m.id === x.model)
  const usual = m => m?.effort || (m?.efforts?.find(e => e.id === 'medium') || m?.efforts?.[0])?.id // Claude 不说默认哪一档。它自己不设时是 Medium
  const fit = x => ({ agent: x.agent, model: x.model, effort: modelOf(x)?.efforts?.some(e => e.id === x.effort) ? x.effort : usual(modelOf(x)) })
  const steps = x => { const l = modelOf(x)?.efforts; return l?.length > 1 ? l : null } // 只有一档的没得选
  let menu, shown = null // shown：菜单开着时才有
  const closeMenu = () => { if (shown) menu.hidePopover() }
  function openMenu(room, btn, byKey) {
    if (!menu) {
      document.body.append(menu = h('div.ctx-menu.ch-models', { id: 'chat-menu', popover: 'auto', role: 'dialog', 'aria-label': '模型和思考强度',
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
  const sigOf = room => { const c = room.choice(); return JSON.stringify([link.agents, c?.agent, c?.model]) }
  function turn(page) { // 换页
    const own = menu.contains(document.activeElement)
    Object.assign(shown, { page, sig: sigOf(shown.room), finish: null })
    menu.replaceChildren(page === 'level' ? levelPage() : modelPage())
    aim()
    if (own) enter()
  }
  function sync(room) { // 菜单开着时，外面变了就跟上：开剪了、登录好了、输入框长高了
    if (shown?.room !== room) return
    if (shown.btn.disabled || shown.btn.hidden) return closeMenu()
    place()
    if (shown.finish || shown.sig === sigOf(room)) return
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
    const bar = h('div.ch-sl', { role: 'slider', tabindex: '0', 'aria-label': '思考强度', 'aria-valuemin': '0', 'aria-valuemax': String(last) }, h('u'), dots, h('s'))
    const show = (p, k) => { // p：圆钮在哪，0 到 1。k：离它最近的一档
      bar.style.setProperty('--p', p)
      dots.forEach((d, n) => d.toggleAttribute('data-in', n / last < p))
      word.textContent = list[k].name
      bar.setAttribute('aria-valuenow', k); bar.setAttribute('aria-valuetext', list[k].name)
    }
    const settle = k => { i = k; show(k / last, k); list[k].id === room.choice()?.effort ? room.peek(null) : room.pick({ ...now, effort: list[k].id }) }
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
    return h('div.ch-ef', { 'data-agent': now.agent }, h('div.ch-lv', null,
      h('button.ch-back', { type: 'button', title: '换模型', 'aria-label': '换模型', onclick: () => turn('model') }, ic('chevron-left')),
      word, h('button.ch-who', { type: 'button', onclick: () => turn('model') }, modelOf(now).name)), bar)
  }

  function modelPage() {
    const { room } = shown, now = room.choice(), all = installed()
    if (!all.some(a => a.id === shown.tab)) shown.tab = all[0]?.id
    const list = h('div.ch-ls', { role: 'radiogroup', 'aria-label': '模型', onpointermove: () => mark() })
    const mark = row => { for (const b of list.querySelectorAll('button')) b.toggleAttribute('data-at', b === row) }
    const fill = () => {
      const a = agentOf(shown.tab)
      list.replaceChildren(h('div.ch-hd', null, '模型'), ...(a?.st === 'ready' ? (a.models || []).map(m => {
        const on = now?.agent === a.id && now.model === m.id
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

  // ---------- 一章的对话 ----------
  function make(id, unit) {
    const nid = ++serial
    let rev = null, loaded = false, bound = false, state = 'idle', since = null, error = null
    let server = [], mine = null, was = null, pulling = null, stopping = false, lastAt = 0, chain = Promise.resolve()
    let stuck = true, top = 0, shownOnce = false, composing = false, tried = false, moves = 0, stale = false, ended = ''
    const out = new Map(), rows = new Map(), wide = new Set()

    const box = h('textarea', { rows: 1, maxlength: 8000, 'aria-label': '跟 Agent 说' })
    let wasOpen = false, ahead = null // ahead：滑条正拖到的那一档，松手才算数
    const mdl = h('button.mdl', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onpointerdown: () => { wasOpen = !!shown },
      onclick: e => { (e.detail ? wasOpen : shown) ? closeMenu() : openMenu(self, mdl, !e.detail) } }) // 点在外面它自己会关，所以按下时就得看开没开
    const level = h('i')
    const go = h('button.ch-go', { type: 'button', onclick: () => go.hasAttribute('data-stop') ? stop() : submit() })
    const comp = h('div.ch-box', { onclick: e => { if (e.target === comp) box.focus({ preventScroll: true }) } }, box, h('div.row', null, mdl, h('span.grow'), go))
    const log = h('div.ch-log', { 'data-scroll': true, 'aria-live': 'polite' })
    const down = h('button.ch-down', { type: 'button', hidden: true, title: '到最新', 'aria-label': '到最新', onclick: () => { stuck = true; follow() } }, ic('chevron-down'))
    const main = h('div.ch-main', null, log, down), gate = h('div.lk', { hidden: true })
    const root = h('section.chat', { 'data-keep': 'chat-' + nid }, gate, main, comp)

    const dataNow = () => { // 手上最新的那份视频和章节。整页重画可能还在等，所以不用建面板时的那份
      const d = one?.id === id ? one : self.d
      return { d, c: d?.chapters.find(x => x.name === self.unit) || self.c }
    }
    async function fresh() { // 拼话用的视频和章节。刚改过名，手上那份还是旧的，就重新问
      const pick = d => { const c = d?.chapters.find(x => x.name === self.unit); return c && { d, c } }
      const now = one?.id === id && pick(one) || !stale && pick(self.d) || pick(await call('/api/video?id=' + encodeURIComponent(id)))
      if (!now) throw new Error('找不到这一章')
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
      if (ok(mine) || ok(was)) return ok(mine) || ok(was)
      if (was && agentOf(was.agent)?.st !== 'ready') return null // 登录过期了，不悄悄换成另一个
      const a = agents().find(a => a.id === was?.agent) || agents()[0]
      return !was && ok(link?.last) || (a ? fit({ agent: a.id, model: a.models[0].id }) : null)
    }

    // ---------- 滚动：在最底下才跟着走 ----------
    const atEnd = () => log.scrollHeight - log.clientHeight - log.scrollTop < 24
    function follow() {
      if (!log.clientHeight) return
      if (stuck) log.scrollTop = log.scrollHeight
      down.hidden = stuck || atEnd()
    }
    function settle() { // 面板被搬动、藏起来再出现之后，滚动位置放回原处
      if (!log.clientHeight) return
      if (stuck) log.scrollTop = log.scrollHeight
      else if (Math.abs(log.scrollTop - top) > 1) log.scrollTop = top
      down.hidden = stuck || atEnd()
    }
    log.addEventListener('scroll', () => {
      if (!log.clientHeight || !log.isConnected) return
      top = log.scrollTop; stuck = atEnd()
      down.hidden = stuck
    }, { passive: true })
    let seenH = 0
    new ResizeObserver(() => {
      const hNow = log.clientHeight
      if (!hNow) { seenH = 0; return }
      clamp()
      if (!seenH || stuck) settle()
      seenH = hNow
    }).observe(log)
    const eye = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { eye.unobserve(e.target); e.target._see?.() } }, { root: log })

    // ---------- 气泡 ----------
    const moreBtn = (label, toggle) => h('button.tx-more', { type: 'button', onclick: toggle }, label && h('span', null, label), ic('chevron-down'))
    function textBox(key, text) { // 太长只露前几行
      const p = h('p.tx', null, text), more = moreBtn('', () => {
        const open = !wide.has(key)
        open ? wide.add(key) : wide.delete(key)
        p.classList.toggle('open', open); face(open)
        if (stuck && !open) follow()
        stuck = atEnd(); down.hidden = stuck
      })
      const face = open => { more.title = more.ariaLabel = open ? '收起' : '看全'; more.setAttribute('aria-expanded', String(open)) }
      p.classList.toggle('open', wide.has(key)); face(wide.has(key))
      more.hidden = !wide.has(key)
      return [p, more]
    }
    function clamp() { for (const p of log.querySelectorAll('.tx:not(.open)')) p.nextElementSibling.hidden = p.scrollHeight <= p.clientHeight + 1 }
    const says = (agent, ...kids) => h('div.ai', null, logo(agent), ...kids)
    function meRow(m) {
      const notes = m.show.notes || [], open = wide.has(m.key), cut = notes.length > 7 && !open
      const item = n => h('li', { title: (n.file ? n.file + '\n' : '') + n.text }, h('b.num' + (n.file ? '.blue' : ''), null, rawTime(n.at)), h('span', null, n.text))
      const bubble = h('div.bb.me', null, textBox(m.key + '#', m.show.text),
        notes.length > 0 && h('ol', null, notes.slice(0, cut ? 6 : undefined).map(item)),
        cut && moreBtn(`还有 ${notes.length - 6} 条`, () => { wide.add(m.key); rows.get(m.key).sig = ''; stuck = false; render() }))
      const lost = m.status === 'failed' && !(state === 'failed' && error)
      return h('div.ch-me', null, bubble, lost && h('button.ch-lost', { type: 'button', onclick: () => resend(m.key) }, '没发出去 · 重试'))
    }
    function versionOf(m) {
      const p = dataNow().c?.projects.find(x => x.path === m.project)
      return { p, x: p?.versions?.find(x => x.v === m.v) }
    }
    function versionRow(m) {
      const { p, x } = versionOf(m), url = versionThumb(p, x || {}), time = h('small.num')
      const u = h('u', null, ic('film'), url && h('img', { src: url, alt: '', decoding: 'async', onerror: e => e.currentTarget.remove() }), h('i', null, ic('play')))
      const el = says(m.agent, h('button.bb.vid', { type: 'button', 'aria-label': `看 ${V(m.v)}`, onclick: attempt(() => showVersion(m.project, m.v)) }, u, h('p', null, h('b.num', null, V(m.v)), time)))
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
    const hhmm = t => new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
    const waitText = h('span.num'), waitDots = h('div.bb.ch-wait', null, h('i'), h('i'), h('i'), waitText)
    function wait() {
      const min = state === 'running' && since ? Math.floor((Date.now() - since) / 60000) : 0, hours = Math.floor(min / 60)
      const spent = [hours && hours + ' 小时', min % 60 && min % 60 + ' 分钟'].filter(Boolean).join(' ')
      const text = state !== 'running' || going() && !since ? '' : '正在剪' + (spent && ' · ' + spent)
      if (waitText.textContent !== text) waitText.textContent = text
    }
    const note = (text, label, run) => says(who(), h('div.bb.ch-note', null, h('span', null, text), h('button.btn.outlined.sm', { type: 'button', disabled: linking, onclick: run }, label)))
    function tail() { // 最后面那一条：现在是什么情况
      if (live() || going() && (loaded || going().sel)) return ['wait' + who(), () => says(who(), waitDots)]
      const a = state === 'failed' && error?.code === 'auth' && agentOf(was?.agent)
      if (a && a.st !== 'ready') {
        const text = a.st === 'signing' ? WAITING : error.text || a.name + ' 要重新登录'
        return ['auth' + text + linking, () => note(text, signWord(a), () => signIn(a))]
      }
      if (!ready()) return ['cards' + cardSig(), () => h('div.lk-in', null, cards())]
      if (state === 'stopped') return ['stopped', () => h('div.ch-end.mute', null, '停下了')]
      if (state === 'failed' && error) {
        const text = error.code === 'quota' ? '额度用完了' + (error.resetAt ? `，${sameDay(error.resetAt, Date.now()) ? '' : when(error.resetAt).split(' ')[0] + ' '}${hhmm(error.resetAt)} 恢复` : '') : error.code === 'auth' ? '没剪成' : error.text || '没剪成'
        return ['failed' + text, () => note(text, '重试', again)]
      }
      return null
    }
    const merged = () => { const seen = new Set(server.map(m => m.key)); return [...server, ...[...out.values()].filter(o => !seen.has(o.m.key)).map(o => o.m)] }
    function render() {
      const want = []
      let prev = 0, by = null // by：版本气泡用它前面那句话的图标
      for (let m of merged()) {
        if (!prev || m.at - prev > 30 * 60000) {
          const text = (sameDay(m.at, Date.now()) ? '' : when(m.at).split(' ')[0] + ' ') + hhmm(m.at)
          want.push(['t' + m.key, text, () => h('span.ch-t.num', null, text)])
        }
        prev = m.at
        if (m.kind === 'me') {
          const status = out.get(m.key)?.m.status || m.status
          want.push([m.key, JSON.stringify([m.show, status === 'failed' && !(state === 'failed' && error)]), () => meRow({ ...m, status })])
        } else if (m.kind === 'version') {
          m = { ...m, agent: m.agent || by || was?.agent }
          const { p, x } = versionOf(m)
          want.push([m.key, JSON.stringify([m.v, iconOf(m.agent), versionThumb(p, x || {})]), () => versionRow(m)])
        } else by = m.agent, want.push([m.key, JSON.stringify([m.text, iconOf(m.agent)]), () => says(m.agent, h('div.bb', null, textBox(m.key, bare(m.text))))])
      }
      const end = tail()
      if (end) want.push(['end', end[0], end[1]])
      wait()
      const keys = new Set(want.map(w => w[0])), fresh = []
      for (const [k, r] of rows) if (!keys.has(k)) { r.el.remove(); rows.delete(k) }
      want.forEach(([k, sig, build], i) => { // 没变的原样留着，也不挪动
        let r = rows.get(k)
        if (!r || r.sig !== sig) {
          const el = build()
          if (r) r.el.replaceWith(el)
          else fresh.push(el)
          rows.set(k, r = { sig, el })
        }
        if (log.children[i] !== r.el) log.insertBefore(r.el, log.children[i] || null)
      })
      clamp()
      if (shownOnce && log.clientHeight && !calm.matches && !document.hidden) for (const el of fresh)
        el.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'ease-out' })
      if (loaded || rows.size) shownOnce = true
      follow(); compose()
    }

    // ---------- 输入框 ----------
    function compose() {
      const text = !!box.value.trim(), stopBtn = live() && !text && !composing, sel = choice()
      go.toggleAttribute('data-stop', stopBtn)
      const label = stopBtn ? '停止' : '发送'
      if (go.title !== label) { go.title = go.ariaLabel = label; go.replaceChildren(...(stopBtn ? [] : [ic('send')])) }
      go.disabled = stopBtn ? stopping : !text || !sel
      const hint = !loaded && !out.size ? '' : live() ? '接着说…' : server.length || out.size ? '还想改哪里？' : '想怎么剪？'
      if (box.placeholder !== hint) box.placeholder = hint
      const a = agentOf((sel || was)?.agent), m = sel && a?.models?.find(m => m.id === sel.model), name = m?.name || a?.name
      const sig = JSON.stringify([a?.id, name]), eff = m?.efforts?.find(x => x.id === (ahead || sel.effort))?.name || ''
      if (mdl.dataset.sig !== sig) { mdl.dataset.sig = sig; mdl.replaceChildren(...(name ? [logo(a.id), h('span', null, name), level, ic('chevron-down')] : [])) }
      if (level.textContent !== eff) level.textContent = eff
      level.hidden = !eff
      mdl.hidden = !name || !loaded && !tried // 记录还没读回来，先空着，免得写错了又变
      mdl.disabled = !!held()
      if (name) mdl.title = name + (eff ? ' · ' + eff : '')
      sync(self)
    }
    box.addEventListener('input', () => { closeMenu(); compose() }) // 接着打字了，菜单就收起，回车直接发
    box.addEventListener('compositionstart', () => { composing = true; compose() })
    box.addEventListener('compositionend', () => { composing = false; compose() })
    box.addEventListener('blur', () => { composing = false })
    box.addEventListener('keydown', e => {
      if (typing(e)) return
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!go.disabled && !go.hasAttribute('data-stop')) submit() }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); box.blur() }
    })
    root.addEventListener('mousedown', e => { if (e.target.closest('.ch-go,.mdl,.ch-down')) e.preventDefault() }) // 点按钮不把光标从输入框带走

    // ---------- 动作 ----------
    const where = () => ({ id, unit: self.unit })
    const newId = () => crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
    const plain = show => [show.text, ...(show.notes || []).map(n => '  ' + (n.file ? n.file + '  ' : '') + rawTime(n.at) + '  ' + n.text.replaceAll('\n', '\n    '))].join('\n')
    const nameOf = a => agentOf(a)?.name || { claude: 'Claude', codex: 'Codex' }[a] || 'Agent'
    const talked = key => server.filter(m => m.key !== key && m.status !== 'failed')
    function quote(title, all) { // title(名字)：开头那句。后面照原样写谁说了什么、存了哪一版、最后一轮做没做完
      const list = all.slice(-20), said = list.filter(m => m.kind === 'agent').map(m => m.agent)
      if (!list.length) return ''
      const last = all.slice(all.findLastIndex(m => m.kind === 'me') + 1).filter(m => m.kind === 'agent')
      const broke = ended && (last.length < 2 || was?.effort === LONG) && last.every(m => m.agent === was?.agent) && server.findLast(m => m.kind === 'me')?.status !== 'failed' // 正常剪完的，应一声之后还有一句结果。能剪几个小时的那一档途中也说话，不看句数
      return [title([...new Set(said.length ? said : [was?.agent])].map(nameOf).join('、')),
        ...list.map(m => m.kind === 'me' ? '我：' + plain(m.show) : m.kind === 'version' ? `（存了 ${V(m.v)}）` : nameOf(m.agent) + '：' + m.text),
        broke && (ended === 'stopped' ? '（这一轮被我停下了，没做完）' : '（这一轮出错断了，没做完）'),
        list.some(m => m.show?.notes?.length) && NOTE_RULE].filter(Boolean).join('\n')
    }
    const past = key => quote(who => `这一章前面是 ${who} 剪的，下面是当时的对话，做完的已经在工程里：`, talked(key)) // 换了一个 Agent 接手：把最近聊的带给它
    function missed(agent, key) { // 换走又换回来：它上次说完以后，小双和别的 Agent 聊的那几句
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
    function send(show, words) { // words(known, past, {d, c})：这次要说的全文。没聊过的由它拼完整交接
      const key = newId()
      out.set(key, { m: { key, kind: 'me', at: Date.now(), show, status: 'sending' }, words, sel: settled() })
      stuck = true; render()
      return push(key)
    }
    const push = key => chain = chain.then(async () => {
      const o = out.get(key), gone = () => out.get(key) !== o // 等的时候点了停下，这条就作废了
      if (!o) return
      for (;;) {
        const seen = moves
        try {
          while (!loaded) { await pull(true); if (gone()) return }
          const sel = o.sel = live() && was || o.sel || choice() // 前一条已经开剪，这一条就是插话
          if (!sel) throw new Error('没有能用的 Agent')
          if (o.words && o.for !== sel.agent) {
            const known = await knows(sel.agent), now = !gone() && await fresh()
            const text = !gone() && await o.words(known, known ? '' : past(key), now)
            if (gone()) return
            if (seen !== moves) continue // 拼到一半章节改了名，路径是旧的
            o.prompt = [known && missed(sel.agent, key), text, REPLY].filter(Boolean).join('\n\n')
            o.for = sel.agent
          }
          await (o.flying = api('/api/chat/send', { ...where(), requestId: key, ...(o.prompt && { prompt: o.prompt }), show: o.m.show, agent: sel.agent, model: sel.model, ...(sel.effort && { effort: sel.effort }) }))
          o.flying = null
          if (gone()) return
          o.m.status = 'sent'; bound = true
          was = { agent: sel.agent, model: sel.model, effort: sel.effort }
          if (link) link.last = { ...was, effort: was.effort === LONG ? usual(modelOf(was)) : was.effort }
          if (!live()) { state = 'starting'; since = null; error = null }
          lastAt = Date.now()
          render(); chatDots(); wake()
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
      const o = out.get(key) || { m: { ...m }, for: moves ? null : was?.agent, words: whole(plain(m.show)) } // 后端有存底，换了 Agent、改过名才要重拼
      if (error) { error = null; state = 'idle' }
      o.sel = settled(); o.m.status = 'sending'; out.set(key, o)
      stuck = true; render(); push(key)
    }
    function again() {
      const lost = merged().filter(m => m.kind === 'me').at(-1)
      if (lost && (out.get(lost.key)?.m.status || lost.status) === 'failed') return resend(lost.key)
      error = null; state = 'idle'
      send({ text: '接着剪' }, whole('接着剪'))
    }
    async function submit() {
      const text = box.value.trim()
      if (!text || go.disabled) return
      box.value = ''; compose()
      await send({ text }, whole(text))
    }
    function putBack(shows) { // 没说成的话放回输入框。带评论的不放，评论还在评论页
      const text = shows.filter(s => s && !s.notes?.length).map(s => s.text)
      if (!text.length) return
      if (composing) return box.addEventListener('compositionend', () => putBack(shows), { once: true }) // 不打断正在打的拼音
      box.value = [...text, box.value].filter(Boolean).join('\n'); compose()
    }
    function stop() {
      if (stopping) return
      stopping = true
      const flying = [...out.values()].find(o => o.flying)?.flying, held = [], back = []
      for (const [key, o] of out) if (o.m.status === 'sending' && !o.flying) { // 还没发出去的，全部作废
        out.delete(key)
        if (!server.some(m => m.key === key)) back.push(o.m.show)
      }
      render(); Player.hand()
      const halt = async () => {
        const now = (await api('/api/chat/stop', where())).held || []
        for (const x of now) { out.delete(x.key); held.push(x.show) }
        server = server.filter(m => !now.some(x => x.key === m.key))
      }
      const job = (async () => {
        try {
          await halt()
          if (flying && await flying.then(() => true, () => false)) { // 点停下时已经在路上的，等它回来。又开了一轮就再停一次
            await pull(true)
            if (live()) await halt()
          }
          await pull(true)
        } catch (e) { toast(e.message, 7000) }
        finally { stopping = false; putBack([...held, ...back]); render() }
      })()
      chain = chain.then(() => job) // 停的时候又说的话，等停完再发
    }

    // ---------- 拿数据 ----------
    let turn = 0
    function pull(force) {
      if (pulling && !force) return pulling
      const my = ++turn, unitNow = self.unit
      const job = api('/api/chat?' + new URLSearchParams({ id, unit: unitNow, ...(rev != null && { rev }) })).then(now => {
        if (my !== turn || unitNow !== self.unit) return
        lastAt = Date.now()
        if (!now.same) take(now)
      }).finally(() => { if (pulling === job) pulling = null; if (!tried) { tried = true; face() } })
      return pulling = job
    }
    function take(now) {
      const busyBefore = !!RUN[state], versions = server.filter(m => m.kind === 'version').length, first = !loaded
      rev = now.rev; loaded = true
      bound = !!now.bound; state = now.state || 'idle'; since = now.since || null; error = now.error || null
      ended = ['stopped', 'failed'].includes(state) ? state : ''
      if (now.agent) {
        was = { agent: now.agent, model: now.model, effort: now.effort }
        if (mine && mine.agent === was.agent && mine.model === was.model && mine.effort === was.effort) mine = null
      }
      server = now.messages || []
      for (const m of server) { // 后端已经记下的，不再用自己这份
        const o = out.get(m.key)
        if (o && o.m.status !== 'sending' && m.status !== 'failed') out.delete(m.key)
        else if (o && o.m.status !== 'sending') o.m.status = m.status
      }
      if (error?.code === 'auth' && agentOf(was?.agent)?.st === 'ready') askLink()
      face(); chatDots(); Player.hand()
      if (!first && (busyBefore && !RUN[state] || server.filter(m => m.kind === 'version').length > versions)) refresh() // 剪完了，新版本马上出来
    }

    // ---------- 都没登录时 ----------
    const cardSig = () => JSON.stringify(installed().map(a => [a.id, a.st, linking]))
    const cards = () => installed().map(a => h('div.lk-r', null, logo(a.id), h('div', null, h('b', null, a.name), a.st === 'signing' && h('small', null, WAITING)),
      h('button.btn' + (a.st === 'signing' ? '' : '.primary'), { type: 'button', disabled: linking, onclick: () => signIn(a) }, signWord(a))))
    function face() {
      const gated = !ready() && !server.length && !out.size, sig = gated && tried ? cardSig() : ''
      gate.hidden = !gated; main.hidden = comp.hidden = gated
      if ((gate.dataset.sig || '') !== sig) { gate.dataset.sig = sig; gate.replaceChildren(...(sig ? [h('h3', null, '选一个 Agent 帮你剪'), ...cards()] : [])) }
      if (!gated) render()
      else if (shown?.room === self) closeMenu()
    }

    const self = {
      unit, root, d: null, c: null, face, render, pull, send, choice, settle,
      pick(next) { mine = next; ahead = null; compose() },
      peek(effort) { ahead = effort; compose() },
      at(d, c) { self.d = d; self.c = c; stale = false },
      move(unit) { // 章节改了名。没发出去的话里写着旧路径，重新拼
        self.unit = unit; moves++; stale = true
        for (const o of out.values()) o.prompt = o.for = null
      },
      focus() { if (!comp.hidden) box.focus({ preventScroll: true }) },
      visible: () => root.isConnected && root.clientHeight > 0,
      busy: () => composing || document.activeElement === box && !!box.value,
      get agent() { return was?.agent },
      get state() { return RUN[state] ? 'running' : null },
      get active() { return !!RUN[state] || !!going() },
      fresh: () => Date.now() - lastAt < 4000,
      tick() { if (live()) wait() },
      sent: n => { // 这一轮已经交出去、还在剪的那几条，不再重复算
        if (!RUN[state]) return false
        const from = since ? since - 60000 : 0
        return merged().some(m => m.kind === 'me' && m.status !== 'failed' && (!from || m.at >= from) && m.show.notes?.some(x => x.at === n.at && x.text === n.text && !x.file))
      },
    }
    return self
  }

  const keyOf = (id, unit) => JSON.stringify([id, unit])
  function room(d, c) {
    const k = keyOf(d.id, c.name)
    let r = rooms.get(k)
    if (!r) rooms.set(k, r = make(d.id, c.name))
    r.at(d, c)
    return r
  }
  const find = (d, c) => d && c && rooms.get(keyOf(d.id, c.name))
  const here = () => { // 正开着的这一章
    const sc = $('main.desk-shell .side-col'), c = one && one.id === route().id && one.chapters.find(x => x.name === one.activeChapter)
    return sc && c ? { c, r: find(one, c) } : null
  }

  // 只在「对话」开着，或这一章正在剪时才问。页面看不见就停
  function wake(ms = 0) { if (secret) { clearTimeout(timer); timer = setTimeout(beat, ms) } }
  async function beat() {
    timer = null
    if (beating || document.hidden || !has()) return
    beating = true
    let next = 0
    try {
      const at = here(), r = at?.r, seen = r?.visible()
      if (seen && link.agents.some(a => a.st === 'signing' || a.st === 'login' && (!ready() || r.agent === a.id))) { next = 3000; await askLink() } // 在浏览器里登录完，这边自己跟上
      if (r && (seen || r.active || at.c.chat)) {
        r.tick()
        try { await r.pull() } catch { next = 5000 }
        next = r.active ? 1500 : next || 5000
      }
    } finally { beating = false }
    if (next && !timer) wake(next)
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (link?.agents?.some(a => a.st === 'login' || a.st === 'signing')) askLink(); wake() } })

  return {
    has, linked: ready, wake,
    init: () => askLink(),
    mount(d, c) {
      const r = room(d, c)
      r.face(); wake()
      if (r.root.isConnected) return h('div', { 'data-keep': r.root.dataset.keep, 'data-same': true })
      return r.root
    },
    send: (d, c, show, words) => room(d, c).send(show, words),
    sent: (d, c, n) => !!find(d, c)?.sent(n),
    mark(d, c) { const r = find(d, c); return !!(r?.fresh() ? r.state : c.chat) }, // 正在剪，页签上有个点
    settle() { here()?.r?.settle() },
    focus() { here()?.r?.focus() },
    refreshed() { const at = here(); if (!at?.r) return; at.r.render(); if (at.c.chat && !timer && !beating) wake() }, // 新版本到手了，小图补上
    busy: () => !!here()?.r?.busy(),
    remap(id, pairs) { // 章节改了名，对话和草稿跟着走
      const moved = []
      for (const [k, r] of rooms) {
        const [rid, unit] = JSON.parse(k), hit = rid === id && pairs.find(x => x.from === unit)
        if (!hit) continue
        rooms.delete(k)
        if (hit.to) { r.move(hit.to); moved.push([keyOf(id, hit.to), r]) }
      }
      for (const [k, r] of moved) rooms.set(k, r)
    },
  }
})()
