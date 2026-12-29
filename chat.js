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

  // ---------- 选模型 ----------
  let menu
  function openModels(room, btn) {
    if (!menu) document.body.append(menu = h('div.ctx-menu.ch-models', { id: 'chat-menu', popover: 'auto', role: 'menu', 'aria-label': '选模型' }))
    const now = room.choice(), model = now && agents().find(a => a.id === now.agent)?.models.find(m => m.id === now.model)
    const set = next => { menu.hidePopover(); room.pick(next) }
    const list = h('div.ch-list', null, link.agents.filter(a => a.st !== 'missing').flatMap((a, i) => [i > 0 && h('hr'), ...(a.st === 'ready' ? (a.models || []).map(m => {
      const on = now?.agent === a.id && now.model === m.id
      return h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(on), onclick: () => set({ agent: a.id, model: m.id, effort: on ? now.effort : m.effort }) },
        logo(a.id), h('span', null, m.name), h('span.grow'), on && ic('check'))
    }) : [h('button', { type: 'button', role: 'menuitem', onclick: () => { menu.hidePopover(); signIn(a) } }, logo(a.id), h('span', null, a.name), h('span.grow'), h('small', null, signWord(a)))])]).filter(Boolean))
    menu.replaceChildren(list) // 模型自己滚，「思考强度」一直在底下
    if (model?.efforts?.length) menu.append(h('hr'), h('div.ch-eff', { role: 'group', 'aria-label': '思考强度' }, h('small', null, '思考强度'),
      h('div', null, model.efforts.map(x => h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(x.id === now.effort), onclick: () => set({ ...now, effort: x.id }) }, x.name)))))
    menu.showPopover()
    const r = btn.getBoundingClientRect(), m = menu.getBoundingClientRect()
    menu.style.left = Math.max(8, Math.min(r.left, innerWidth - m.width - 8)) + 'px'
    menu.style.top = Math.max(8, r.top - m.height - 6) + 'px'
    const on = list.querySelector('[aria-checked=true]')
    if (on) list.scrollTop = on.offsetTop - (list.clientHeight - on.offsetHeight) / 2 // 打开就看得见现在用的
  }

  // ---------- 一章的对话 ----------
  function make(id, unit) {
    const nid = ++serial
    let rev = null, loaded = false, bound = false, state = 'idle', since = null, error = null
    let server = [], mine = null, was = null, pulling = null, stopping = false, lastAt = 0, chain = Promise.resolve()
    let stuck = true, top = 0, shownOnce = false, composing = false, tried = false, moves = 0, stale = false, ended = ''
    const out = new Map(), rows = new Map(), wide = new Set()

    const box = h('textarea', { rows: 1, maxlength: 8000, 'aria-label': '跟 Agent 说' })
    const mdl = h('button.mdl', { type: 'button', 'aria-haspopup': 'menu', onclick: () => openModels(self, mdl) })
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
    const ok = x => x?.agent && agents().some(a => a.id === x.agent && a.models.some(m => m.id === x.model)) && x
    const settled = () => loaded ? choice() : ok(mine) || null // 记录还没读回来：自己选过的才算数，别的等读回来再定
    function choice() {
      if (held()) return held()
      if (ok(mine) || ok(was)) return ok(mine) || was
      if (was && agentOf(was.agent)?.st !== 'ready') return null // 登录过期了，不悄悄换成另一个
      const a = agents().find(a => a.id === was?.agent) || agents()[0]
      return !was && ok(link?.last) || (a ? { agent: a.id, model: a.models[0].id, effort: a.models[0].effort } : null)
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
      const min = state === 'running' && since ? Math.floor((Date.now() - since) / 60000) : 0
      const text = state !== 'running' || going() && !since ? '' : min > 0 ? `正在剪 · ${min} 分钟` : '正在剪'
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
      const sig = JSON.stringify([a?.id, name]), eff = m?.efforts?.find(x => x.id === sel.effort)?.name
      if (mdl.dataset.sig !== sig) { mdl.dataset.sig = sig; mdl.replaceChildren(...(name ? [logo(a.id), h('span', null, name), ic('chevron-down')] : [])) }
      mdl.hidden = !name
      mdl.disabled = !!held()
      if (name) mdl.title = name + (eff ? ' · ' + eff : '')
    }
    box.addEventListener('input', compose)
    box.addEventListener('compositionstart', () => { composing = true; compose() })
    box.addEventListener('compositionend', () => { composing = false; compose() })
    box.addEventListener('blur', () => { composing = false })
    box.addEventListener('keydown', e => {
      if (typing(e)) return
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!go.disabled && !go.hasAttribute('data-stop')) submit() }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); menu?.matches(':popover-open') ? menu.hidePopover() : box.blur() } // 光标一直在输入框里，菜单开着就先关菜单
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
      const broke = ended && last.length < 2 && last.every(m => m.agent === was?.agent) && server.findLast(m => m.kind === 'me')?.status !== 'failed' // 正常剪完的，应一声之后还有一句结果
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
          if (link) link.last = was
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
    const installed = () => (link?.agents || []).filter(a => a.st !== 'missing'), cardSig = () => JSON.stringify(installed().map(a => [a.id, a.st, linking]))
    const cards = () => installed().map(a => h('div.lk-r', null, logo(a.id), h('div', null, h('b', null, a.name), a.st === 'signing' && h('small', null, WAITING)),
      h('button.btn' + (a.st === 'signing' ? '' : '.primary'), { type: 'button', disabled: linking, onclick: () => signIn(a) }, signWord(a))))
    function face() {
      const gated = !ready() && !server.length && !out.size, sig = gated && tried ? cardSig() : ''
      gate.hidden = !gated; main.hidden = comp.hidden = gated
      if ((gate.dataset.sig || '') !== sig) { gate.dataset.sig = sig; gate.replaceChildren(...(sig ? [h('h3', null, '选一个 Agent 帮你剪'), ...cards()] : [])) }
      if (!gated) render()
    }

    const self = {
      unit, root, d: null, c: null, face, render, pull, send, choice, settle,
      pick(next) { mine = next; compose() },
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
