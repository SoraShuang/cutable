// 章节页的成片播放器和评论。评论存在工程自己的 .v2/comments 里，只在本机。
// 每条评论记的是某一帧开头的时间（往下取到毫秒）。跳回去时停在那一帧的正中间，所以前后都不会差一帧。
// 章节页每几秒会重画一次，播放器和列表不跟着重建，留在原处（见 mount），所以不会闪，也不会丢字。
const Player = (() => {
const drafts = new Map() // 没发出去的字和画，按工程、分支和版本分开存，离开再回来还在
let current = null, serial = 0
let rate = 1, volume = Number(localStorage.volume ?? 1), muted = false // 换一章接着用
const num = id => +(/\d+/.exec(id)?.[0] || 0)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const typing = e => e.isComposing || e.keyCode === 229 // 输入法正在选字
function clock(t, digits = 0) {
  const k = 10 ** digits, n = Math.floor(t * k + 1e-6), s = Math.floor(n / k)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` + (digits ? '.' + String(n % k).padStart(digits, '0') : '')
}
function ink(g, strokes, w, h) { // 黄笔，外面一圈深色，亮的暗的画面上都看得清
  const size = Math.max(w, h) * .005
  g.lineCap = g.lineJoin = 'round'
  for (const [width, color] of [[size * 1.9, 'rgb(10 14 22/.6)'], [size, '#ffe24d']]) {
    g.lineWidth = width; g.strokeStyle = color
    for (const s of strokes) {
      const p = s.map(([x, y]) => [x * w, y * h])
      g.beginPath(); g.moveTo(...p[0])
      for (let i = 1; i < p.length - 1; i++) g.quadraticCurveTo(...p[i], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2)
      const end = p.at(-1)
      g.lineTo(end[0] + (p.length === 1 ? .1 : 0), end[1]); g.stroke()
    }
  }
}

// 改动用保存时的结构化秒数。cut 的起点就是这一版的切口，removed 只表示删掉的长度。
function changePanel(id, jump) {
  const root = h('section.wc', {'data-keep':'changes-' + id})
  const durations = new Map() // 在这一页看过的版本，即使后来缺片，也知道当时的时长
  let items = [], active, quiet = 0, generation = 0
  const manual = () => quiet = performance.now() + 4500
  const pane = () => root.closest('.side-pane')
  function highlight(t, force = false) {
    let best
    for (const row of items) {
      if (t >= row.from && t < row.end && (!best || row.span < best.span)) best = row
    }
    if (best === active && !force) return
    active?.node.classList.remove('active')
    active = best
    if (!best) return
    best.node.classList.add('active')
    const sc = pane()
    if (!sc || sc.hasAttribute('data-off') || performance.now() < quiet || getComputedStyle(sc).visibility !== 'visible') return
    const a = best.node.getBoundingClientRect(), b = sc.getBoundingClientRect()
    if (a.top < b.top || a.bottom > b.bottom) sc.scrollTop += a.top - b.top - (b.height - a.height) / 2
  }
  function modelLogo(raw) {
    let s = (raw || '').trim().toLowerCase()
    if (!s) return null
    while (/^(openai|anthropic|google|models)\//.test(s)) s = s.replace(/^(openai|anthropic|google|models)\//, '')
    const hits = [
      [/^(?:chat)?gpt(?:$|[\s._/-]|\d)/, 'gpt'],
      [/^claude(?:$|[\s._/-]|\d)/, 'claude'],
      [/^gemini(?:$|[\s._/-]|\d)/, 'gemini'],
    ].filter(([re]) => re.test(s))
    if (hits.length !== 1) return null
    const sep = '[\\s._/+,（）()、：:；;&|·，-]'
    const fams = new Set(['gpt', 'chatgpt', 'claude', 'gemini']
      .filter(k => new RegExp(`(?:^|${sep})${k}(?:$|${sep}|\\d)`).test(s))
      .map(k => k === 'chatgpt' ? 'gpt' : k))
    return fams.size === 1 ? hits[0][1] : null
  }
  function modelBadge(raw) {
    const label = (raw || '').trim()
    if (!label) return null
    const key = modelLogo(label)
    if (!key) return [h('span', null, label)]
    return [h('img.wc-logo', { src: `/logo/models/${key}.svg`, alt: raw, title: raw, width: 16, height: 16, decoding: 'async',
      onerror: e => e.currentTarget.remove() }), h('span', null, label)]
  }
  function display(x, playable, duration) {
    items = []; active = null
    const whole = [], timed = [], { prompts, changes, at, model } = x
    let request
    if (prompts.length) {
      const dateStr = at ? Words.date(at, { month: 'numeric', day: 'numeric' }) : ''
      const toggle = h('button.wc-label', { type: 'button', 'aria-expanded': 'false' },
        h('b', null, zh('当时提的要求')), h('span.grow'),
        prompts.length > 1 && h('small', null, zh`共 ${prompts.length} 条`),
        dateStr && h('small.num', null, dateStr),
        ic('chevron-down'))
      const words = h('div.wc-prompt', { translate: 'no' }, prompts.at(-1))
      request = h('div.wc-card', null, toggle, words)
      words.onclick = () => { if (getSelection().isCollapsed) toggle.click() }
      toggle.onclick = () => {
        manual()
        const open = request.classList.toggle('expanded')
        toggle.setAttribute('aria-expanded', String(open))
        words.replaceChildren(...(open ? prompts : [prompts.at(-1)]).map(text => h('p', null, text)))
      }
    }
    const meta = (model || at) && h('div.wc-meta', null, ...(modelBadge(model) || []), h('span.grow'), at ? h('small.num', null, when(at)) : null)
    const title = x.text && h('div.wc-ver', null, h('h2', { translate: 'no' }, x.text))
    for (const change of changes) {
      const { from, to = from, text, removed, kind } = change
      if (!Number.isFinite(from) || from < 0 || !Number.isFinite(to) || to < from || duration && to - from > duration * .8) {
        whole.push(h('div.wc-whole-item', null, h('small', null, zh('全片')), h('p', { translate: 'no' }, text)))
      } else {
        const a = clock(from), b = clock(to)
        const time = h('button.wc-pill.change-time.num', { type: 'button', 'data-at': from, disabled: !playable,
          onclick: e => { e.stopPropagation(); e.currentTarget.blur(); jump(from) } }, b !== a ? a + ' – ' + b : a)
        const node = h('div.wc-node', { onclick: () => { if (playable && getSelection().isCollapsed) jump(from) } },
          time, h('p', null, kind === 'cut' && removed ? zh`剪掉 ${removed} 秒 · ` : '', text))
        timed.push({ node, from, span: to - from, end: to > from ? to : from + .5 })
      }
    }
    timed.sort((a, b) => a.from - b.from)
    items = playable ? timed : []
    root.replaceChildren(...[request, meta, title, whole.length && h('div.wc-whole', null, whole),
      timed.length && h('div.wc-tl', null, timed.map(x => x.node)),
      !changes.length && h('p.mute.small', { style: 'margin-top:14px' }, zh('这一版没有记录具体改动'))].filter(Boolean))
  }
  function step(dir) {
    if (!items.length) return
    const idx = items.indexOf(active)
    const next = idx < 0 ? (dir > 0 ? 0 : items.length - 1) : (idx + dir + items.length) % items.length
    jump(items[next].from)
  }
  return {
    root, highlight, step,
    bind() {
      const sc = pane()
      if (!sc) return
      sc.onwheel = sc.onpointerdown = sc.ontouchstart = sc.onkeydown = manual
    },
    async load(query, playable, mediaReady, at) {
      const my = ++generation
      items = []; active = null; quiet = 0
      root.replaceChildren()
      if (pane()) pane().scrollTop = 0
      if (!query) return
      try {
        const [x, seconds] = await Promise.all([call('/api/version?' + query), mediaReady])
        if (my !== generation) return
        if (seconds > 0) durations.set(x.oid, seconds)
        display(x, playable && seconds > 0, durations.get(x.oid) || x.duration)
        highlight(at())
      } catch (e) {
        if (my === generation) root.replaceChildren(h('p.mute.small', null, e.message))
      }
    },
  }
}

function make(d, c, p) {
  let selected, draft, generation = 0, loading = true, unavailable = false, revealed = false, sent
  const id = ++serial, off = new AbortController()
  const post = (action, more) => call('/api/comments', { project: p.path, action, ...more })
  const root = h('section.player', { 'aria-label': zh('成片'), 'data-keep': `player-${id}` })
  // 离开以后，留在整页上的监听自己撤掉（还没挂进页面时不提前撤）
  let mounted = false
  const on = (el, types, fn) => types.split(' ').forEach(t => el.addEventListener(t, e => {
    if (root.isConnected) { mounted = true; fn(e) }
    else if (mounted) off.abort()
  }, { signal: off.signal }))
  const v = h('video.big', { preload:'auto' })
  v.volume = volume; v.muted = muted; v.defaultPlaybackRate = v.playbackRate = rate
  const empty = () => !box.value.trim() && !draft.strokes.length

  // ---------- 时间和帧 ----------
  let f = { fps: 30, start: 0 }, data = { notes: [] }
  const total = () => Math.max(1, f.count || Math.floor((v.duration || 1) * f.fps))
  const timeOf = n => f.times ? f.times[n] : f.start + n / f.fps
  const frameAt = t => {
    let n
    if (f.times) { let a = 0, b = f.times.length; while (b - a > 1) { const m = a + b >> 1; f.times[m] <= t + .001 ? a = m : b = m } n = a }
    else n = Math.floor((t - f.start + .001) * f.fps)
    return Math.min(total() - 1, Math.max(0, n || 0))
  }
  const middle = n => n < total() - 1 ? (timeOf(n) + timeOf(n + 1)) / 2 : timeOf(n) + (f.times ? .002 : .5 / f.fps)
  const stamp = n => Math.floor(timeOf(n) * 1000 + 1e-6) / 1000
  // 切版记住原始秒数，即使短片只能停在末帧。用户另选进度或播放后，以新位置为准。
  let anchor = null
  let cur = 0, want = null, seen = null // 现在对着哪一帧；还没跳到的；屏幕上真正显示的
  const displayedAt = () => anchor !== null && anchor < v.duration ? anchor : v.paused ? middle(cur) : timeOf(cur)
  const jump = () => { if (want === null) return; const n = want; want = null; v.currentTime = middle(n) }
  function seek(n, at = null) {
    anchor = at
    cur = Math.min(total() - 1, Math.max(0, n)); want = cur
    if (opened && !empty()) draft.at = stamp(cur)
    if (!v.seeking) jump()
    update()
  }
  const step = n => { v.pause(); fine = true; seek(cur + n) }
  const skip = s => v.paused ? seek(frameAt(timeOf(cur) + s)) : v.currentTime = Math.min(v.duration || 0, Math.max(0, v.currentTime + s))
  const toggle = () => {
    if (loading || unavailable) return
    if (!v.paused) return v.pause()
    if (opened) close()
    setPen(false); fine = false
    if (cur >= total() - 1) seek(0)
    v.play().catch(() => {})
  }
  const tick = (_, m) => {
    if (!root.isConnected) return
    seen = frameAt(m.mediaTime)
    if (!v.paused && !v.seeking) { cur = seen; update() }
    callback = v.requestVideoFrameCallback(tick)
  }
  async function settled() { // 等画面真的停在这一帧
    v.pause()
    for (let i = 0; i < 100 && (v.seeking || want !== null || v.readyState < 2); i++) await sleep(50)
    for (let i = 0; i < 10 && seen !== cur; i++) await sleep(20) // 本来就停在这一帧时，浏览器不一定再报一次，不多等
    if (v.seeking || v.readyState < 2) throw new Error(zh('画面还没读出来，再试一次'))
  }
  on(v, 'seeked', () => { jump(); buffered() })
  on(v, 'pause', () => { if (loading || unavailable) return; if (want === null && !dragging) seek(v.seeking ? cur : seen ?? cur); wake(); update() })
  on(v, 'play', () => { anchor = null; if (opened) close(); wake(); update() })
  on(v, 'progress timeupdate', () => buffered())

  // ---------- 画面和笔 ----------
  const sheet = h('canvas', { 'aria-hidden': 'true' }), shown = h('img', { alt: '', hidden: true, onerror: () => { shown.hidden = true } })
  const pic = h('div.p-pic', null, v, shown, sheet)
  let pen = false, sending = false, again = false, stroke = null, opened = false, dragging = false, resume = false, fine = false // fine：刚逐帧走过，时间多显示两位
  const redraw = () => { const g = sheet.getContext('2d'); g.clearRect(0, 0, sheet.width, sheet.height); ink(g, draft.strokes, sheet.width, sheet.height) }
  const fit = new ResizeObserver(entries => {
    if (!root.isConnected) return fit.disconnect()
    for (const { target } of entries) {
      if (target === pic) {
        sheet.width = Math.round(pic.clientWidth * devicePixelRatio)
        sheet.height = Math.round(pic.clientHeight * devicePixelRatio)
        redraw()
      } else { markers(); paintChosen() }
    }
  })
  fit.observe(pic)
  function setPen(x) { if (x) v.pause(); pen = x; update() }
  const spot = e => { const r = pic.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height].map(n => +Math.min(1, Math.max(0, n)).toFixed(5)) }
  on(pic, 'pointerdown', e => {
    if (e.button || !pen || sending) return
    e.preventDefault(); pic.setPointerCapture(e.pointerId)
    draft.strokes.push(stroke = [spot(e)]); draft.at = stamp(cur); redraw(); update()
  })
  on(pic, 'pointermove', e => { if (stroke) { for (const x of e.getCoalescedEvents?.() || [e]) stroke.push(spot(x)); redraw() } })
  on(pic, 'pointerup pointercancel', () => { stroke = null })
  const undo = () => { if (sending) return; draft.strokes.pop(); redraw(); update() }
  const clear = () => { if (sending) return; draft.strokes = []; redraw(); update() }
  async function snapshot() { // 这一帧加上笔迹，一张图
    const k = Math.min(1, 2560 / Math.max(v.videoWidth, v.videoHeight)), w = Math.round(v.videoWidth * k), hh = Math.round(v.videoHeight * k)
    const cv = h('canvas', { width: w, height: hh }), g = cv.getContext('2d')
    g.drawImage(v, 0, 0, w, hh); ink(g, draft.strokes, w, hh)
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'))
    if (!blob) throw new Error(zh('这一帧没截下来，再试一次'))
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob) })
  }

  // ---------- 写评论：平时是画面上的小胶囊，点一下变成画面浮层输入框 ----------
  const button = (icon, label, run, cls = '') => h('button.p-btn' + cls, { type: 'button', title: label, 'aria-label': label, onclick: run }, ic(icon))
  const sbtn = (icon, label, run, cls = '') => h('button.s-btn' + cls, { type: 'button', title: label, 'aria-label': label, onclick: run }, typeof icon === 'string' ? ic(icon) : icon)
  const capTime = h('span.num'), capLead = document.createTextNode(zh('在 ')), cap = h('button.p-cap', { type: 'button', onclick: e => { e.stopPropagation(); open() } }, ic('message-circle'), h('span', null, capLead, capTime, zh(' 评论')))
  const penBtn = sbtn('pencil', zh('在画面上画'), () => setPen(!pen), '.s-pen'), undoBtn = sbtn('undo-2', zh('退一笔'), undo, '.s-undo'), clearBtn = sbtn('trash', zh('画的全清掉'), clear, '.s-clear')
  const chip = h('span.n-at.num'), box = h('textarea', { rows: 1, maxlength: 4000, placeholder: zh('写评论…（Enter 发送，Shift+Enter 换行）'), 'aria-label': zh('写评论') })
  const dockBtn = sbtn(dockIcon(), zh('移到画面上方 / 放回底部'), () => {
    morph.finish()
    const top = say.classList.toggle('dock-top')
    dockBtn.title = dockBtn.ariaLabel = top ? zh('放回画面下方') : zh('移到画面上方')
  }, '.s-dock')
  const sendBtn = h('button.s-go', { type: 'button', title: zh('发送 (Enter)'), 'aria-label': zh('发送'), onclick: () => send() }, sendIcon())
  const closeBtn = sbtn('x', zh('收起 (Esc)'), () => close(), '.s-close')
  const body = h('div.s-in', null,
    h('div.s-top', null, box),
    h('div.s-bot', null,
      h('span.s-time-grp.num', null, ic('message-circle'), sbtn('chevron-left', zh('上一帧'), () => step(-1), '.by'), chip, sbtn('chevron-right', zh('下一帧'), () => step(1), '.by')),
      h('i.vr'), penBtn, undoBtn, clearBtn, dockBtn, h('span.grow'), closeBtn, sendBtn))
  const say = h('div.p-say', { hidden: true, onclick: e => e.stopPropagation(), onpointerdown: e => e.stopPropagation() }, body)
  let openedAt = 0
  const early = () => unplaced(d.id, c.name) // 文件夹还没复制到这一章，后端先不收
  on(window, 'copies', () => { update(); hand() })
  function open(quiet) {
    if (loading || unavailable || early()) return
    openedAt = performance.now()
    v.pause(); opened = draft.open = true
    if (quiet) morph.to('say', true)
    if (empty()) seek(cur, anchor)
    else seek(frameAt(draft.at)) // 有没发的字或画，就回到当时那一帧
    hideCap()
    if (!quiet) {
      box.focus({ preventScroll: true })
      if (box0.scrollTop || box0.scrollLeft) box0.scrollTop = box0.scrollLeft = 0
    }
  }
  function close() { opened = draft.open = pen = false; box.blur(); update() }
  on(box, 'beforeinput compositionstart', () => v.pause()) // 一打字就停住，锁在这一帧
  on(box, 'input', () => { v.pause(); draft.text = box.value; draft.at = stamp(cur); update() })
  on(box, 'keydown', e => {
    if (typing(e)) return
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pen ? setPen(false) : close() }
  })
  on(document, 'pointerdown', e => { if (opened && empty() && !stroke && !root.contains(e.target)) close() }) // 空着点别处就收回去。点控制条是在找画面，不收
  on(pic, 'click', () => {
    if (pen || performance.now() - openedAt < 260) return
    if (opened && empty()) return close()
    if (document.activeElement !== document.body) document.activeElement?.blur()
    toggle()
  })
  async function send() {
    const text = box.value.trim()
    if (sending) { again = true; return } // 上一条还在存，存完接着发
    if (empty() || loading || unavailable) return
    let finish
    sent = new Promise(resolve => finish = resolve)
    const from = box.getBoundingClientRect()
    morph.snap({ text: 0 })
    sending = true; stroke = null
    box.value = draft.text = ''; close()
    let saved
    try {
      await settled()
      const at = stamp(cur), drawing = draft.strokes.length ? await snapshot() : undefined
      saved = await post('add', { at, text, version:selected.v, branch:p.branch, oid:selected.oid, mtime:selected.final?.mtime, drawing })
      await pull()
      const savedKey = chosen = notes.find(n => n.id === saved.id)?.key ?? null // 接口只回编号，键要从回读的列表里取
      if (root.isConnected) {
        paintChosen(); showNotes(); showChosen()
        // 先让列表滚到新条目。飞行和落点反馈自己结束，不阻塞下一条。
        requestAnimationFrame(() => fly(savedKey, from, at, !!drawing))
        if (drawing && !shown.hidden) await Promise.race([shown.decode().catch(() => {}), sleep(1500)])
      }
    } catch (e) {
      if (!saved) { // 写入失败才退回草稿。写入后只是回读失败，交给下次轮询，避免重复发送。
        box.value = draft.text = [text, box.value].filter(Boolean).join('\n')
        again = false
        opened = draft.open = true; draft.at = stamp(cur)
      }
      if (root.isConnected) toast(saved ? zh('评论已保存，暂时读不到列表') : e.message, 7000)
    } finally {
      if (saved) { draft.strokes = []; if (root.isConnected) redraw() }
      sending = false; finish(); update()
    }
    if (again && root.isConnected) { again = false; send() }
  }

  // ---------- 控制条 ----------
  const range = h('input', { type: 'range', min: 0, max: 0, step: 1, value: 0, 'aria-label': zh('进度') }), marks = h('div.p-marks'), loaded = h('i'), tip = h('div.p-tip', { 'aria-hidden': 'true' })
  const line = h('div.p-line', null, h('div.p-track', null, loaded, h('i.p-done')), h('i.p-knob'), marks, range, tip)
  fit.observe(line) // 竖屏视频可能一直等高等宽，进度条仍会跟着右栏收放。
  let groups = [], prevGroups = [], down = null
  const near = e => { // 鼠标旁边的那个评论点：同一位置白点优先于灰点
    const x = e.clientX - line.getBoundingClientRect().left, far = g => Math.abs(g.x - x)
    const hit = list => {
      const g = list.length && list.reduce((a, b) => far(b) < far(a) ? b : a)
      return g && far(g) < 9 ? g : null
    }
    return hit(groups) || hit(prevGroups)
  }
  function hover(e) { // 进度条上方的小气泡：指着的时间，指着评论就是那条评论
    const r = line.getBoundingClientRect(), moved = down && Math.abs(e.clientX - down.x) > 4, g = moved ? null : near(e)
    for (const x of groups) x.el.classList.toggle('near', x === g)
    for (const x of prevGroups) x.el.classList.toggle('near', x === g)
    tip.classList.toggle('was', !!g?.prev)
    if (g?.prev) {
      const n = g.ns[g.idx % g.ns.length], many = g.ns.length > 1
      tip.replaceChildren(h('b.num', null, `${V(g.ver)} · ${clock(n.at, 0)}`), many ? zh`${g.ns.length} 条 · ${n.text}` : n.text)
    } else if (g) {
      const i = g.ns.findIndex(n => n.key === chosen), n = g.ns[Math.max(0, i)], many = g.ns.length > 1
      tip.replaceChildren(h('b.num', null, clock(n.at, 2)), many ? i < 0 ? zh`${g.ns.length} 条评论` : zh`第 ${i + 1}/${g.ns.length} 条　${n.text}` : n.text)
    } else tip.replaceChildren(h('span.num', null, clock(stamp(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (total() - 1))), 2)))
    const half = tip.offsetWidth / 2 - 8
    tip.style.left = Math.max(half, Math.min(r.width - half, g ? g.x : e.clientX - r.left)) + 'px'
  }
  on(line, 'pointermove pointerenter', hover)
  on(line, 'pointerleave', () => {
    for (const g of groups) g.el.classList.remove('near')
    for (const g of prevGroups) g.el.classList.remove('near')
  })
  on(range, 'pointerdown', e => { if (e.button) return; down = { x: e.clientX, g: near(e) }; dragging = true; resume = !v.paused; v.pause(); line.classList.add('held') })
  on(range, 'input', e => { v.pause(); fine = false; seek(+range.value) })
  const drop = () => { if (dragging && resume) v.play().catch(() => {}); dragging = resume = false; line.classList.remove('held') }
  on(range, 'change pointercancel', () => { if (!down?.g) drop() })
  on(range, 'pointerup', () => setTimeout(() => { drop(); down = null })) // 原地点一下不会有 change
  on(range, 'click', e => { if (down?.g && Math.abs(e.clientX - down.x) <= 4) { resume = false; pick(down.g); hover(e) } }) // 点在评论上：跳到那条。按住拖走就还是拖进度
  function buffered() { // 已经读进来的那几段
    const d = v.duration || 1, at = []
    for (let i = 0; i < v.buffered.length; i++) { const a = v.buffered.start(i) / d * 100, b = v.buffered.end(i) / d * 100; at.push(`transparent ${a}%,color-mix(in srgb,var(--ink) 14%,transparent) ${a}%,color-mix(in srgb,var(--ink) 14%,transparent) ${b}%,transparent ${b}%`) }
    loaded.style.background = at.length ? `linear-gradient(90deg,${at})` : ''
  }
  const play = button('play', zh('播放'), toggle), now = h('b'), all = document.createTextNode(''), time = h('span.p-time.num', null, now, all)
  const loud = h('input', { type: 'range', min: 0, max: 1, step: .05, 'aria-label': zh('音量') }), mute = button('volume-2', zh('静音'), () => { muted = v.muted = !v.muted; if (!muted && !v.volume) v.volume = volume = .5 })
  on(loud, 'input', () => { v.volume = volume = +loud.value; muted = v.muted = !volume; localStorage.volume = volume })
  on(v, 'volumechange', () => noise())
  function noise() {
    const quiet = v.muted || !v.volume
    loud.value = quiet ? 0 : v.volume; loud.style.setProperty('--p', (quiet ? 0 : v.volume * 100) + '%')
    face(mute, quiet ? 'volume-x' : 'volume-2', quiet ? zh('打开声音') : zh('静音'))
  }
  function face(b, icon, label) { if (b.title === label) return; b.replaceChildren(ic(icon)); b.title = label; b.setAttribute('aria-label', label) }
  const SPEEDS = [1, 1.25, 1.5, 2, .5], speed = h('button.p-speed.num', { type: 'button', title: zh('倍速'), 'aria-label': zh('倍速'), onclick: () => { v.defaultPlaybackRate = v.playbackRate = rate = SPEEDS[(SPEEDS.indexOf(rate) + 1) % SPEEDS.length]; speed.textContent = rate + '×' } }, rate + '×') // 点一下换一档
  const full = button('maximize', zh('全屏'), () => document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen().then(() => navigator.keyboard?.lock?.(['Escape'])).catch(() => {})) // 全屏里按 Esc 先收输入框，再按才退出
  on(document, 'fullscreenchange', () => { const x = document.fullscreenElement === root; face(full, x ? 'minimize' : 'maximize', x ? zh('退出全屏') : zh('全屏')); wake() })
  const old = h('button.old-pill', { type: 'button', hidden: true, onclick: () => select(latest().v) })
  const opsSlot = h('span.p-ops-host', { style: 'display:contents' })
  const bar = h('div.p-bar', null, line, h('div.p-row', null, play, button('back-10', zh('退 10 秒'), () => skip(-10), '.skip'), button('ahead-10', zh('进 10 秒'), () => skip(10), '.skip'), h('span.p-vol', null, mute, loud), time, old, h('div.p-mid'), h('span.p-end', null, opsSlot, speed, full)))
  // 点这些按钮不把光标从输入框带走；鼠标点过的按钮也不留焦点，接着按空格就是播放
  on(root, 'mousedown', e => { if (e.target.closest('button')) e.preventDefault() })
  // 全屏播放时，鼠标不动就收起控制条。
  let timer
  const rest = () => { if (!v.paused && !opened && !(document.fullscreenElement && bar.matches(':hover'))) root.classList.add('idle') }
  const wake = () => { root.classList.remove('idle'); clearTimeout(timer); timer = setTimeout(rest, 1600) }
  on(root, 'pointermove pointerdown', wake)
  on(root, 'pointerleave', rest)
  on(document, 'keydown', e => {
    const el = e.target, shut = document.querySelector('dialog[open],.menu:popover-open,#ch-menu:popover-open')
    if (pen && (e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey && draft.strokes.length) { e.preventDefault(); return undo() } // 拿着笔时退的是笔迹，光标在输入框里也一样
    if (e.defaultPrevented || typing(e) || shut || el.matches?.('textarea,select,input:not([type=range]),video,audio') || el.isContentEditable) return
    if (e.metaKey || e.ctrlKey || e.altKey) return
    if (e.key === 'Escape') { if (pen) setPen(false); else if (opened) close(); else if (document.fullscreenElement === root) document.exitFullscreen(); return }
    if (document.fullscreenElement === root && ['[',']'].includes(e.key)) {
      e.preventDefault()
      const next = p.versions[p.versions.indexOf(selected) + (e.key === '[' ? 1 : -1)]
      if (next) select(next.v)
      return
    }
    if (loading || unavailable) return
    // 画面已经滚出去了、或者正在放别的素材，这几个键就归别人用
    if (pic.getBoundingClientRect().bottom < 120 || [...document.querySelectorAll('video.raw,audio')].some(m => !m.paused)) return
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { if (el === loud) return; e.preventDefault(); const way = e.key === 'ArrowLeft' ? -1 : 1; e.shiftKey ? skip(way * 10) : step(way) }
    if (e.code === 'KeyC' && !e.shiftKey && !opened) { e.preventDefault(); open() }
    if (e.key === ' ' && !el.closest?.('button,summary')) { e.preventDefault(); if (!e.repeat) toggle() }
  })

  // ---------- 列表 ----------
  // notes 只放未处理评论（给计数与复制）；allNotes = 未处理 + history（给当前版白点、右栏和上一版灰点，已去重）
  let notes = [], allNotes = [], chosen = null, editing = null, raw = '', asked = 0
  let historySyncing = false, historySyncAt = 0
  const liveKey = n => n.key || `live:${n.id}@${n.created_at || ''}`
  const picUrl = (n, small) => n.archived
    ? `/drawing?project=${encodeURIComponent(p.path)}&history=${encodeURIComponent(n.key)}${small ? '&small=1' : ''}`
    : `/drawing?project=${encodeURIComponent(p.path)}&name=${encodeURIComponent(n.drawing)}&t=${encodeURIComponent(n.created_at)}${small ? '&small=1' : ''}`
  let copying = false
  const copyCount = h('span.count.num'), copyBtn = h('button.btn', { type: 'button', onclick: attempt(async () => {
    if (copying) return
    copying = true
    const busyTimer = setTimeout(() => { if (copying) copyBtn.dataset.copying = '1' }, 200)
    const load = async () => {
      await editing?.()
      await sent
      const now = await pull()
      if (!root.isConnected) return ''
      const list = (now.notes || []).filter(n => !n.done_in)
      return list.length ? prompt(now, list) : ''
    }
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        let fail, done = false, has = false
        const blob = load().then(t => { done = true; has = !!t; return has ? new Blob([t], { type: 'text/plain' }) : Promise.reject(new Error('EMPTY')) }, e => { fail = e; return Promise.reject(e) })
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
          if (has && root.isConnected) {
            flashCopied(copyBtn)
            toast(zh('复制好了，粘贴给 Agent 就行'))
          }
        } catch (e) {
          if (fail) throw fail
          if (done && !has) return
          throw e instanceof Error ? e : new Error(String(e || zh('复制失败')))
        }
      } else {
        const t = await load()
        if (t && root.isConnected) await copy(t, copyBtn)
      }
    } finally {
      clearTimeout(busyTimer)
      delete copyBtn.dataset.copying
      copying = false
    }
  }) }, copyIcon(), zh('复制给 Agent'), copyCount)
  // 接上 Agent 以后，底下换成直接发。正在剪时只算还没发过的
  const handCount = h('span.count.num'), waiting = () => notes.filter(n => !Chat.sent(d, c, n))
  let handing = false
  const handBtn = h('button.btn.primary', { type: 'button', hidden: true, 'data-hand': true, onclick: attempt(async () => {
    if (handing) return
    handing = true
    try {
      await editing?.()
      await sent
      const now = await pull(), list = waiting().sort(byTime), dir = c.path, path = p.path
      if (!root.isConnected || !list.length) return
      Chat.send(d, c, { text: `改这 ${list.length} 条`, notes: list.map(n => ({ at: n.at, text: n.text })) },
        async (known, past, at) => {
          const moved = at.c.path !== dir && await call('/api/comments?project=' + encodeURIComponent(at.c.path + path.slice(dir.length))) // 发之前章节改了名，工程也跟着换了地方
          const words = prompt(moved || now, list)
          return known ? words : wholeHandoff(at, words, past)
        })
      openChat()
    } finally { handing = false; hand() }
  }) }, ic('sparkles'), zh('发给 Agent'), handCount)
  function hand() {
    const direct = Chat.linked(), n = direct ? waiting().length : notes.length
    foot.hidden = !n
    copyBtn.hidden = direct; handBtn.hidden = !direct; handBtn.disabled = early()
    if (handCount.textContent !== String(n || '')) handCount.textContent = n || ''
  }
  const live = h('ol')
  const scroll = h('div.n-scroll', { 'data-scroll': true }, live)
  const foot = h('div.n-foot', null, copyBtn, handBtn)
  const panel = h('section.n-list', { hidden: true, 'data-keep': `notes-${id}` }, scroll, foot)
  on(panel, 'pointerup', () => { const el = document.activeElement; if (el?.matches('button')) el.blur() })
  const byTime = (a, b) => a.at - b.at || num(a.id) - num(b.id)
  const label = x => x === 'unsaved' ? '未存版本' : x === 'detached' ? '没存版本的旧成片' : V(x)
  const choose = n => {
    if (loading || unavailable) return
    if (opened) close()
    v.pause(); chosen = n.key; seek(frameAt(n.at)); paintChosen()
    seePlayer()
  }
  function paintChosen() {
    for (const el of scroll.querySelectorAll('li')) el.classList.toggle('on', el.dataset.key === chosen)
    for (const g of groups) g.el.classList.toggle('on', g.ns.some(n => n.key === chosen))
  }
  function showChosen() { // 选中的那条露出来。只滚列表，窄屏时列表在下面，不把整页带走
    const el = scroll.querySelector('li.on'), a = el?.getBoundingClientRect(), b = scroll.getBoundingClientRect()
    if (el) scroll.scrollTop += Math.min(0, a.top - b.top) || Math.max(0, a.bottom - b.bottom)
  }
  function fly(key, from, at, drawn) {
    if (!root.isConnected || document.hidden) return
    const full = document.fullscreenElement === root
    const mini = panel.closest('.side-col')?.querySelector('.side-mini [data-open-tab=notes]')
    const item = cards.get(key)?.el, mark = groups.find(g => g.ns.some(n => n.key === key))?.el
    const visible = el => {
      const r = el?.getBoundingClientRect()
      return r?.width && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).visibility === 'visible'
    }
    // 全屏或窄屏看不到列表时落到对应的评论点。收起侧栏时不展开。
    const target = full ? mark : visible(mini) ? mini : visible(item) ? item : mark
    if (!visible(target)) return
    const light = () => {
      if (!target.isConnected) return
      const glow = target === mark ? { boxShadow: '0 0 0 6px color-mix(in srgb,var(--yellow) 45%,transparent)' } : { backgroundColor: 'var(--sel)' }
      target.animate([glow, glow, {}], { duration: 540, easing: 'ease-out' })
    }
    if (calm.matches || !from.width) return light()
    const r = target.getBoundingClientRect()
    const x = from.left + from.width / 2, y = from.top + from.height / 2
    let tx = r.left + r.width / 2, ty = r.top + r.height / 2
    if (target === item) { // 很长的评论可能只有一部分露在列表里
      const b = scroll.getBoundingClientRect()
      ty = (Math.max(r.top, b.top, 0) + Math.min(r.bottom, b.bottom, innerHeight)) / 2
    }
    const pill = h('span.n-flight.num', { 'aria-hidden': 'true', style: `left:${x}px;top:${y}px` }, ic(drawn ? 'pencil' : 'message-circle'), clock(at, 2))
    const layer = full ? root : document.body
    layer.append(pill)
    const dx = tx - x, dy = ty - y, lift = Math.min(64, Math.hypot(dx, dy) * .15)
    // 抛物线随距离缩放。前半程保留时间标签，到落点才收小。
    const path = Array.from({ length: 13 }, (_, i) => {
      const t = i / 12, end = Math.max(0, (t - .55) / .45)
      const rise = 4 * t * (1 - t) * lift
      return { transform: `translate(${dx * t}px,${dy * t - rise}px) scale(${1 - end * .68})`, opacity: 1 - end * .85 }
    })
    const flight = pill.animate(path, { duration: 460, easing: 'cubic-bezier(.32,0,.43,1)' })
    flight.onfinish = () => { pill.remove(); light() }
    flight.oncancel = () => pill.remove()
  }
  const identity = n => ({id:n.id, branch:p.branch, version:n.version, at:n.at, created_at:n.created_at, before:n.text})
  const removeNote = n => attempt(async () => {
    if (editing?.id === n.key) await editing()
    const { token } = await post('delete', identity(n))
    if (chosen === n.key) chosen = null
    await pull()
    toast(zh('评论删掉了'), 7000, { label: zh('撤销'), run: attempt(async () => { await post('undo', { token }); await pull() }) })
  })
  function card(n) {
    const here = !unavailable, tool = (icon, label, run, cls = '') => h('button' + cls, { type: 'button', title: label, 'aria-label': zh`${label}：${n.text}`, onclick: e => { e.stopPropagation(); run() } }, ic(icon))
    const text = h('p', { translate: 'no' }, n.text)
    const doneVer = n.resolved && n.done_in && /^v\d+$/i.test(n.done_in) ? zh`${V(n.done_in)} 已改` : null
    const verLabel = n.version === 'unsaved' ? zh('未存') : V(n.version)
    const tools = !n.resolved && h('div.n-tools', null, tool('pencil', zh('改文字'), () => edit(n, text)), tool('trash', zh('删除'), removeNote(n), '.bad'))
    const sketchImg = () => h('img', { src: picUrl(n, true), alt: '', style: `aspect-ratio:${v.videoWidth / v.videoHeight || 16 / 9}`, onerror: e => {
      const img = e.currentTarget
      if (!img.dataset.fb) { img.dataset.fb = '1'; img.src = picUrl(n, false); return }
      img.closest('.n-sketch')?.remove()
    } })
    return h('li' + (here ? '.here' : '') + (n.resolved ? '.done' : ''), { 'data-key': n.key, onclick: here && (() => { if (getSelection().isCollapsed) choose(n) }) },
      h('div.n-top', null,
        here ? h('button.n-at.num', { type: 'button', onclick: e => { e.stopPropagation(); choose(n) } }, clock(n.at, 0)) : h('span.n-at.num', null, clock(n.at, 0)),
        verLabel && h('span.n-ver.num', null, verLabel),
        h('span.grow'),
        doneVer && h('span.n-done', null, ic('check'), doneVer),
        tools),
      text, n.hasDrawing && (here ? h('button.n-sketch', { type: 'button', 'aria-label': zh('跳到这一帧'), onclick: e => { e.stopPropagation(); choose(n) } }, sketchImg())
        : h('a.n-sketch', { href: picUrl(n), target: '_blank', 'aria-label': zh('看大图') }, sketchImg())))
  }
  async function edit(n, text) { // 就地改：回车或点别处保存，Esc 不改
    await editing?.()
    const field = h('textarea', { rows: 1, maxlength: 4000, 'aria-label': zh('改评论'), onclick: e => e.stopPropagation() }, n.text)
    let done
    const close = () => { editing = null; field.onblur = null; field.replaceWith(text) }
    const save = () => done ??= (async () => {
      const now = field.value.trim()
      if (!now || now === n.text) return close()
      field.readOnly = true
      try {
        await post('edit', { ...identity(n), text:now })
        // 回读列表之前就可能再次编辑或删除。卡片上的按钮要用刚写成功的文字做并发校验。
        n.text = text.textContent = now
        close()
        await pull()
      } catch (e) { done = null; field.readOnly = false; toast(e.message, 7000); throw e }
    })()
    const quiet = () => save().catch(() => {}) // 没存上时字还留在框里
    field.onkeydown = e => {
      e.stopPropagation()
      if (typing(e)) return
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); quiet() }
      if (e.key === 'Escape' && !done) { e.preventDefault(); done = Promise.resolve(); close() }
    }
    field.onblur = e => { if (!e.relatedTarget?.closest('.topside')) quiet() }
    editing = save
    editing.id = n.key
    editing.close = close
    text.replaceWith(field); field.focus({ preventScroll: true }); field.select()
  }
  const cards = new Map()
  function fill(ol, list) { // 没变的那几条原样留着，不重画
    list.forEach((n, i) => {
      const sig = JSON.stringify(n), was = cards.get(n.key)
      if (!was || was.sig !== sig && editing?.id !== n.key) cards.set(n.key, { sig, el: card(n) })
      const el = cards.get(n.key).el
      if (ol.children[i] !== el) ol.insertBefore(el, ol.children[i] || null)
    })
    while (ol.children.length > list.length) ol.lastChild.remove()
  }
  function prevVersion() { // 灰点只看紧挨着的上一版；未存成片和分支第一版不借
    if (!selected?.oid) return null
    const saved = p.versions.filter(x => x.oid)
    const idx = saved.findIndex(x => x.v === selected.v)
    return idx >= 0 && idx + 1 < saved.length ? saved[idx + 1].v : null
  }
  function markers() { // 进度条上的评论点：本版白点 + 上一版灰点。挨得太近并成一个，同位置白点优先
    const wide = line.clientWidth, end = Math.max(1, total() - 1)
    groups = []; prevGroups = []
    if (!loading && !unavailable) {
      for (const n of allNotes.filter(n => n.here).sort(byTime)) {
        const x = frameAt(n.at) / end * wide, last = groups.at(-1)
        last && x - last.x < 14 ? last.ns.push(n) : groups.push({ x, ns: [n] })
      }
      const prevVer = prevVersion(), dur = v.duration || 0
      if (prevVer && dur > 0) {
        const rawPrev = []
        for (const n of allNotes.filter(n => n.version === prevVer && n.at >= 0 && n.at <= dur).sort(byTime)) {
          const x = frameAt(n.at) / end * wide, last = rawPrev.at(-1)
          last && x - last.x < 14 ? last.ns.push(n) : rawPrev.push({ x, prev: true, ver: prevVer, ns: [n], idx: 0 })
        }
        prevGroups = rawPrev.filter(pg => !groups.some(wg => Math.abs(wg.x - pg.x) < 8))
      }
    }
    for (const g of prevGroups) g.el = h('button.prev' + (g.ns.length > 1 ? '.many' : ''), { type: 'button', style: `--x:${g.x / (wide || 1)}`, 'aria-label': zh`${V(g.ver)} · ${clock(g.ns[0].at, 0)} 的评论` })
    for (const g of groups) g.el = h('button' + (g.ns.every(n => n.resolved) ? '.done' : '') + (g.ns.length > 1 ? '.many' : ''), { type: 'button', style: `--x:${g.x / (wide || 1)}`, 'aria-label': zh`跳到 ${clock(g.ns[0].at, 2)} 的评论`, onclick: () => pick(g) })
    marks.replaceChildren(...prevGroups.map(g => g.el), ...groups.map(g => g.el))
  }
  function pick(g) {
    if (g.prev) {
      const n = g.ns[g.idx % g.ns.length]
      g.idx = (g.idx + 1) % g.ns.length
      if (loading || unavailable) return
      if (opened) close()
      v.pause(); chosen = null; seek(frameAt(n.at)); paintChosen()
      return
    }
    choose(g.ns[(g.ns.findIndex(n => n.key === chosen) + 1) % g.ns.length]); showNotes?.(); showChosen()
  }
  function render() {
    for (const n of allNotes) n.here = n.version === selected.v
    const hereAll = allNotes.filter(n => n.here).sort(byTime)
    const herePending = notes.filter(n => n.version === selected.v)
    fill(live, hereAll)
    panel.hidden = !notes.length && !hereAll.length
    panel.toggleAttribute('data-empty', !hereAll.length)
    for (const key of cards.keys()) if (!hereAll.some(n => n.key === key)) cards.delete(key)
    copyCount.textContent = notes.length || ''
    hand()
    const counts = new Map()
    for (const n of notes) counts.set(n.version, (counts.get(n.version) || 0) + 1)
    if (raw && root.isConnected) counted(d.id, c.name, p.path, notes.length, herePending.length, counts)
    markers(); paintChosen(); update()
  }
  async function pull() {
    const my = ++asked, now = await call('/api/comments?project=' + encodeURIComponent(p.path))
    if (now.branch !== p.branch) throw new Error(zh('工程已经切换分支'))
    if (now.historyPending && !historySyncing && performance.now() >= historySyncAt) {
      historySyncing = true
      post('sync', { branch: p.branch }).then(
        () => {},
        () => { historySyncAt = performance.now() + 30000 }
      ).finally(() => { historySyncing = false })
    }
    if (my !== asked || JSON.stringify(now) === raw) return now
    raw = JSON.stringify(now); data = now
    const rawNotes = now.notes || []
    // 计数、角标和给 Agent 的提示词只用还没处理的评论；history 永不进复制文字。
    const livePending = rawNotes.filter(n => !n.done_in).map(n => ({ ...n, key: liveKey(n), archived: false, resolved: false, hasDrawing: !!n.drawing }))
    // 后端提供 history 时已包含所有已处理记录（含原件仍在与原件已清），只读且去重；旧后端无 history 字段时退回 notes 里带 done_in 的条目
    const histList = Array.isArray(now.history)
      ? now.history.map(x => ({ ...x, key: x.key, archived: true, resolved: true, hasDrawing: !!x.hasDrawing, done_in: x.done_in || null }))
      : rawNotes.filter(n => !!n.done_in).map(n => ({ ...n, key: liveKey(n), archived: false, resolved: true, hasDrawing: !!n.drawing }))
    notes = livePending
    allNotes = [...livePending, ...histList]
    if (editing && !notes.some(n => n.key === editing.id)) editing.close()
    if (chosen && !allNotes.some(n => n.key === chosen)) chosen = null
    render()
    return now
  }
  function prompt(srcData = data, list = notes) {
    const line = n => `${n.id}  ${clock(n.at, 3)}  ${n.text.replace(/\n/g, '\n    ')}` + (n.drawing ? `\n    标记图：${srcData.dir}/${n.drawing}` : '')
    const groups = Map.groupBy(list, n => n.version)
    const dirs = (d.toolDirs?.length ? d.toolDirs : ['~/.local/bin', '/opt/homebrew/bin', '/usr/local/bin']).join(':')
    return [
      '我在工作台给这支视频留了评论，请在最新版本上改。各条时间对应标明的版本。', '',
      `工程：${srcData.project}`, `分支：${p.branch}`,
      ...[...groups].sort((a, b) => vnum(b[0]) - vnum(a[0])).flatMap(([k, ns]) => ['', label(k), ...ns.sort(byTime).map(line)]), '',
      `改完重新渲染，再用 v2 save 存一版，每改好一条就加一个 --resolves，比如 ${list.slice(0, 2).map(n => '--resolves ' + n.id).join(' ')}。没改的不要加，告诉我原因。`,
      '存版时 --prompt 和说明里只写一句总结，不要放上面的评论原文。评论只留在这台电脑上，存进版本的文字上传时会一起带走。',
      `本次命令先把 ${dirs} 加进 PATH，以便找到工具。`,
    ].join('\n')
  }

  // ---------- 拼起来 ----------
  const box0 = h('div.p-box', null, pic, cap, say)
  const morph = capMorph({ stage: box0, cap, say, body })
  // 只在画面下沿正中显示评论入口。离开时多留一圈，指针在边缘移动也不会反复开关。
  const hideCap = () => cap.classList.remove('near')
  on(box0, 'pointerenter pointermove', e => {
    if (e.pointerType === 'touch' || opened || dragging) return
    const r = box0.getBoundingClientRect(), pad = cap.classList.contains('near') ? 24 : 0
    const half = Math.min(150, Math.max(120, r.width * .16))
    cap.classList.toggle('near', Math.abs(e.clientX - r.left - r.width / 2) <= half + pad && r.bottom - e.clientY <= 72 + pad)
  })
  on(box0, 'pointerleave pointercancel', hideCap)
  on(document, 'fullscreenchange', () => { morph.finish(); hideCap() })
  on(window, 'resize', () => { morph.finish(); hideCap() })
  on(window, 'blur scroll', hideCap)
  function update() {
    const t = stamp(cur), x = cur / Math.max(1, total() - 1), drawn = opened && !!draft.strokes.length
    const n = v.paused && !pen && (sending || !drawn) ? allNotes.find(x => x.key === chosen) : null // 选中那条存过的画
    if (+range.value !== cur) range.value = cur
    line.style.setProperty('--at', x); range.setAttribute('aria-valuetext', clock(t, 2))
    now.textContent = clock(t, fine ? 2 : 0); all.data = ` / ${clock(v.duration || 0)}`; chip.textContent = (earlier() ? V(selected.v) + ' · ' : '') + clock(t, 2)
    capTime.textContent = clock(empty() ? t : draft.at); cap.classList.toggle('kept', !empty() && !sending); capLead.data = !empty() && !sending ? earlier() ? zh`继续在 ${V(selected.v)} ` : zh('继续在 ') : earlier() ? zh`在 ${V(selected.v)} ` : zh('在 ')
    v.paused ? face(play, 'play', zh('播放')) : face(play, 'pause', zh('暂停'))
    root.classList.toggle('writing', opened); root.classList.toggle('pen', pen)
    morph.to(opened ? 'say' : 'cap'); penBtn.setAttribute('aria-pressed', pen)
    undoBtn.hidden = clearBtn.hidden = !draft.strokes.length
    sheet.hidden = !v.paused || !(opened || sending)
    sendBtn.disabled = empty() || early(); cap.disabled = early(); cap.title = early() ? zh('还在复制') : ''
    const image = n?.hasDrawing && n.here && frameAt(n.at) === cur ? picUrl(n) : ''
    if (image && shown.getAttribute('src') !== image) shown.src = image
    shown.hidden = !image
    bar.inert = box0.inert = loading
    if (!loading && !unavailable) changes.highlight(displayedAt())
  }
  function sized() { range.max = total() - 1; markers(); paintChosen(); update() }
  // ---------- 版本 ----------
  const changes = changePanel(id, t => {
    if (loading || unavailable) return
    v.pause(); fine = true
    if (opened) close()
    seek(frameAt(t), t < v.duration ? t : null)
    seePlayer()
  })
  const still = h('canvas.p-still', {'aria-hidden':'true'})
  const notice = h('span.p-version', {hidden:true}), missing = h('div.p-missing', {hidden:true})
  root.append(box0, bar, missing, notice)
  let cueTimer, loadOff, callback, request = 0, pendingAt = 0
  const at = () => loading || unavailable ? pendingAt : anchor ?? timeOf(cur)
  const latest = () => p.versions.find(x => x.oid)
  const spec = x => [p.path,p.branch,x.v,x.oid || x.final.mtime].join('\0')
  const earlier = () => !!selected?.oid && selected.v !== latest()?.v
  function locate() {
    const q = route().query, name = q.get('v')
    if (!name || q.has('branch') && q.get('branch') !== p.branch || q.has('project') && q.get('project') !== p.path) return p.versions[0]
    return p.versions.find(x => x.v === name) || p.versions[0]
  }
  function address(x) {
    history.replaceState(null, '', versionURL(d,c,p,x.v))
  }
  function reveal() {
    if (!root.isConnected) return
    changes.bind()
    const row = document.querySelector('.v2-list')
    if (!row) return
    for (const b of row.querySelectorAll('[data-version]')) {
      if (b.dataset.version === selected.v) {
        const changed = !b.hasAttribute('aria-current')
        b.setAttribute('aria-current','true')
        if (changed || !revealed) {
          const a = b.getBoundingClientRect(), r = row.getBoundingClientRect()
          row.scrollTop += Math.min(0,a.top-r.top) || Math.max(0,a.bottom-r.bottom)
          row.scrollLeft += Math.min(0,a.left-r.left) || Math.max(0,a.right-r.right)
        }
      } else b.removeAttribute('aria-current')
    }
    revealed = true
  }
  function labelVersion() {
    old.hidden = !earlier()
    if (!old.hidden) old.replaceChildren(zh`${V(selected.v)} 旧版 · `, h('strong', null, zh`回 ${V(latest().v)}`))
    root.dataset.version = selected.v
    const cv = document.querySelector('[data-crumb-ver]')
    if (cv) cv.textContent = selected.v === 'unsaved' ? zh('未存') : V(selected.v)
    document.querySelector('main.desk-shell')?.classList.toggle('oldview', earlier())
    reveal()
  }
  function showMissing() {
    morph.finish(); unavailable = true; still.remove()
    const back = latest()
    missing.replaceChildren(h('p',null,selected.oid ? zh`本地找不到 ${V(selected.v)} 成片` : zh('本地找不到成片')),
      h('div.row', null, back && back.v !== selected.v && h('button.btn', {onclick:() => select(back.v)},zh`回到最新 ${V(back.v)}`),
        p.url && selected.uploaded && h('a.btn',out(p.url),zh('去 V2 Video 看'))))
    missing.hidden = false
    box0.hidden = bar.hidden = true
    root.classList.remove('idle')
    if (document.fullscreenElement === root) missing.append(button('minimize',zh('退出全屏'),() => document.exitFullscreen()))
  }
  // 同一播放器原地切源，全屏根节点不动。连续选择时旧请求和旧帧回调都不再更新界面。
  async function loadMedia(x, query, t, my) {
    loadOff?.abort()
    loadOff = new AbortController()
    const {signal} = loadOff
    if (callback) v.cancelVideoFrameCallback(callback)
    loading = true; unavailable = false
    v.pause()
    want = seen = down = null
    dragging = resume = fine = false
    line.classList.remove('held')
    loaded.style.background = ''
    shown.hidden = true
    try {
      if (x.video !== 'ok') { v.removeAttribute('src'); v.load(); showMissing(); return 0 }
      missing.hidden = true
      box0.hidden = bar.hidden = false
      const metadata = new Promise((resolve,reject) => {
        signal.onabort = () => resolve()
        v.addEventListener('loadedmetadata', resolve, {once:true, signal})
        v.addEventListener('error', reject, {once:true, signal})
      })
      v.src = x.oid ? '/version/media?' + query : src(x.final.path) + '&player=1&t=' + x.final.mtime
      const [frames] = await Promise.all([call(x.oid ? '/version/frames?' + query : '/api/frames?path=' + encodeURIComponent(x.final.path)), metadata])
      if (my !== generation) return 0
      f = frames
      v.playbackRate = rate
      const ar = v.videoWidth / v.videoHeight || f.ratio || 16/9
      box0.style.setProperty('--ar', ar); box0.classList.toggle('bars', Math.abs(ar - 16/9) > .02)
      cur = frameAt(t)
      loading = false
      callback = v.requestVideoFrameCallback(tick)
      sized()
      anchor = null
      if (cur || t > 0) seek(cur, t)
      if (draft.open && !empty()) open(true)
      if (still.isConnected) {
        const uncover = () => {
          if (my === generation && !v.seeking && v.readyState >= 2) {
            still.remove(); still.width = still.height = 1
          }
        }
        v.addEventListener('seeked', uncover, {signal})
        v.addEventListener('loadeddata', uncover, {signal})
        uncover()
      }
      return v.duration
    } catch (e) {
      if (my === generation) showMissing()
      return 0
    } finally {
      if (my === generation) { loading = false; render() }
    }
  }
  function changeVersion(x, manual) {
    const t = at(), my = ++generation
    // 切换期间暂留上一帧，等目标帧解码好才揭开。画布只用于这次切换。
    if (!loading && !unavailable && v.readyState >= 2 && !still.isConnected) {
      still.width = Math.max(1, pic.clientWidth); still.height = Math.max(1, pic.clientHeight)
      still.getContext('2d').drawImage(v,0,0,still.width,still.height)
      pic.append(still)
    }
    if (selected) { close(); morph.finish(); stroke = null; hideCap(); say.classList.remove('dock-top') }
    pendingAt = t
    selected = x
    draft = drafts.get(spec(x)) || {text:'', strokes:[], at:0, open:false}
    drafts.set(spec(x), draft)
    box.value = draft.text
    redraw()
    chosen = null; cards.clear(); scroll.scrollTop = 0
    const query = x.oid && new URLSearchParams({project:p.path,branch:p.branch,v:x.v,oid:x.oid})
    const media = loadMedia(x, query, t, my)
    labelVersion(); wake(); render()
    changes.load(query, x.video === 'ok', media, displayedAt)
    if (manual && document.fullscreenElement === root) {
      clearTimeout(cueTimer)
      notice.textContent = x.oid ? V(x.v) : zh('未存')
      notice.hidden = false
      cueTimer = setTimeout(() => notice.hidden = true, 1100)
    }
  }
  async function select(name) {
    const my = ++request
    if (editing) try { await editing() } catch { return }
    if (sending) await sent
    if (my !== request || !root.isConnected) return
    const x = p.versions.find(x => x.v === name)
    if (!x) return
    address(x)
    if (x !== selected || unavailable && x.video === 'ok') changeVersion(x, true)
  }
  function sync(next) {
    p = next
    const x = locate()
    if (route().query.get('v') && x === p.versions[0]) address(x)
    if (selected?.final && x.oid && p.savedWork?.mtime === selected.final.mtime && p.savedWork.version === x.v && !drafts.has(spec(x))) {
      drafts.set(spec(x), draft)
      drafts.delete(spec(selected))
    }
    if (selected && spec(x) === spec(selected) && x.video === selected.video) {
      selected = x; labelVersion(); update()
      if (unavailable) showMissing()
    } else changeVersion(x, false)
  }
  const look = () => pull().catch(e => { if (!data.project && root.isConnected) { data.project = p.path; toast(e.message, 7000) } })
  const timer2 = setInterval(() => {
    if (!root.isConnected) { clearInterval(timer2); loadOff?.abort(); off.abort(); return }
    if (!document.hidden && !sending) look()
  }, 3000)
  function stepNote(dir, activeTab) {
    if (activeTab === 'changes') return changes.step(dir)
    const list = allNotes.filter(n => n.here).sort(byTime)
    if (!list.length) return
    const idx = list.findIndex(n => n.key === chosen)
    const next = idx < 0 ? (dir > 0 ? 0 : list.length - 1) : (idx + dir + list.length) % list.length
    choose(list[next]); showChosen()
  }
  const self = {
    path: p.path, branch: p.branch, root, nodes: [root, panel, changes.root],
    setOps(el) { opsSlot.replaceChildren(el || '') },
    hand,
    earlier,
    step: stepNote,
    // 忙的时候只更新版本列表，正在放的画面、草稿、全屏和拖动都原地保留。
    catalog(next) {
      if (!next || next.path !== p.path || next.branch !== p.branch || !next.versions) return false
      const x = next.versions.find(row => spec(row) === spec(selected))
      if (!x || JSON.stringify(p.versions) === JSON.stringify(next.versions)) return false
      p = next; selected = x; labelVersion(); update()
      return true
    },
    version:() => selected.v, select, sync, reveal,
    highlight:() => changes.highlight(displayedAt(),true),
    count:name => raw ? name ? notes.filter(n => n.version === name).length : notes.length : name ? p.versions.find(x => x.v === name)?.notes : p.notes,
    busy:() => dragging || !!stroke || pen || sending || !!editing || opened || document.fullscreenElement === root || document.activeElement === box,
    async flush() {
      if (editing) await editing()
      if (sending) throw new Error(zh('正在发送评论，请稍后再试'))
    },
  }
  noise(); sync(p); look()
  return self
}

return {
  mount(d, c, p) {
    if (current?.root.isConnected && current.path === p.path && current.branch === p.branch) {
      current.sync(p)
      return current.nodes.map(x => h('div', {'data-keep':x.dataset.keep, 'data-same':true}))
    }
    current = make(d, c, p)
    return current.nodes
  },
  count:(path, v) => current?.root.isConnected && current.path === path ? current.count(v) : null,
  version:path => current?.root.isConnected && current.path === path ? current.version() : null,
  earlier:() => !!current?.root.isConnected && current.earlier(),
  setOps:el => current?.setOps(el),
  hand:() => { if (current?.root.isConnected) current.hand() },
  step:(dir, tab) => current?.step(dir, tab),
  select:v => current?.select(v),
  reveal:() => current?.reveal(),
  highlight:() => current?.highlight(),
  catalog:p => current?.root.isConnected && current.catalog(p),
  busy:() => !!current?.root.isConnected && current.busy(),
  flush:() => current?.root.isConnected ? current.flush() : Promise.resolve(),
  remap(pairs) {
    if (!pairs?.length || !drafts.size) return
    const next = []
    for (const [k, v] of drafts) {
      const parts = k.split('\0'), p = parts[0]
      const hit = pairs.find(x => x.oldDir && (p === x.oldDir || p.startsWith(x.oldDir + '/')))
      if (hit) { if (hit.newDir) next.push([[hit.newDir + p.slice(hit.oldDir.length), ...parts.slice(1)].join('\0'), v]) }
      else next.push([k, v])
    }
    drafts.clear()
    for (const [k, v] of next) drafts.set(k, v)
  },
}
})()
