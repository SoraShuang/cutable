// 素材库的图形页。图形、字体、配色都来自 Graphics_library，这里只管怎么摆。
// 列表页不用点进去就能看说明、调样子、复制；点进去是看大图、拖时间轴。两边的样式与字体在同一右侧栏里。
// h、ic、toast、attempt、copy、thumb 这些小工具在 index.html 里。
import { FPS, fitAll } from '/gl/js/engine.js'
import { applyStyle, backgrounds, cards, current, defaults, ensureFonts, footage, loadPairingCss, matchOverlay, palettes, save, setFootage, stack } from '/gl/js/style.js'
import { charsOf, graphics, isOverlay, loadFootage, look, pairing, pairings, posterOf, propsOf, styleQuery } from '/gl/js/library.js'

const START = { ...defaults, lang: 'zh', palette: 'paper', bg: 'flat', shade: true }
const first = !localStorage['graphics-library-style-v1']
if (first) Object.assign(current, START)
current.shade ??= current.cam
if (first || !['palette', 'image'].includes(current.oScene)) matchOverlay()
export const ready = new Promise((res, rej) => document.head.append(h('link', { rel: 'stylesheet', href: '/gl/css/stage.css', onload: res, onerror: rej })))

const file = p => `${list.root}/Graphics_library/${p}`
const follows = new Set()
const follow = (el, f) => { f(el); follows.add({ el, f }); return el }
const sync = () => { for (const x of follows) x.el.isConnected ? x.f(x.el) : follows.delete(x) }
function choices(cls, items, now, pick, kid = ([, label]) => label) {
  const btns = items.map(x => h('button', { type: 'button', onclick: () => { pick(x[0]); sync() } }, kid(x)))
  return follow(h('div.' + cls, { role: 'group' }, btns), () => btns.forEach((b, i) => {
    const on = items[i][0] === now()
    b.classList.toggle('active', on)
    b.setAttribute('aria-pressed', String(on))
  }))
}

// ---------- 选字体 ----------
const KINDS = { all: '全部', hand: '手写', serif: '衬线', sans: '无衬线', display: '展示体', mono: '等宽', harmony: '鸿蒙' }
let kind = 'all', words = ''
const say = () => words.trim() || '测试 Testing'
const face = (p, role) => `font-family:${stack(p, role)};font-weight:${role === 'display' ? p.display.weight ?? 400 : 400}`
const lazy = (rows, root = null) => { const o = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { o.unobserve(e.target); loadPairingCss(e.target.pair) } }), { root, rootMargin: '300px' }); rows.forEach(r => o.observe(r)) }
const filter = rows => rows.forEach(r => r.hidden = kind !== 'all' && r.pair.kind !== kind)
function pickFont(p, el) {
  current.pairing = p.id
  el.classList.add('wait')
  redraw(null, true).then(() => el.classList.remove('wait'))
}

function fontSection() {
  const now = pairing().id
  const rows = pairings.map(p => {
    const el = h('label.frow', null,
      h('input', { type: 'radio', name: 'font', value: p.id, checked: p.id === now, onchange: () => pickFont(p, el) }),
      h('span.big', { style: face(p, 'display') }, say()),
      h('span.foot', null, h('b', null, p.name), h('span', null, p.vibe)),
      h('span.fcheck', null, ic('check')))
    el.pair = p
    return el
  })
  follow(rows[0].firstChild, () => { const on = rows.find(r => r.pair.id === pairing().id); if (on) on.firstChild.checked = true })
  const listEl = h('div.fontlist', { role: 'radiogroup', 'aria-label': '字体' }, rows)
  filter(rows); lazy(rows, null)
  const testInput = h('input.font-search', { type: 'text', value: words, placeholder: '测试 Testing', 'aria-label': '试写标题', maxlength: 60, oninput: e => { words = e.target.value; rows.forEach(r => r.querySelector('.big').textContent = say()) } })
  const kindBar = choices('choice', Object.entries(KINDS), () => kind, k => { kind = k; filter(rows) })
  kindBar.style.marginBottom = '6px'
  return h('div.opt-fonts', null,
    h('div.heading', null, h('h3', null, '字体'), h('span.grow'),
      choices('choice', [['zh', '中文'], ['en', 'English']], () => current.lang, l => { current.lang = l; redraw(null, true) })),
    testInput, kindBar, listEl)
}

// ---------- 图形 ----------
const views = new Set()
const plain = g => !isOverlay(g)
function stage(g) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), el = h('div.stage', { 'aria-hidden': 'true' }, svg)
  const v = { g, el, at: posterOf(g), draw: t => v.update(v.at = t), build() {
    v.old = false
    applyStyle(el, pairings)
    el.classList.toggle('no-cam', !(isOverlay(g) ? current.shade : current.cam))
    v.update = g.build(svg, propsOf(g)); fitAll(svg); v.update(Math.min(v.at, g.duration))
  } }
  views.add(v)
  return v
}
let fontJob = 0
const onPage = v => v.el.isConnected || !!views.delete(v)
function drawAll(only) {
  const mine = [...views].filter(v => onPage(v) && (!only || only(v.g)))
  const near = mine.filter(v => { v.old = true; if (v.off) return false; const r = v.el.getBoundingClientRect(); return r.bottom > -100 && r.top < innerHeight + 100 })
  near.forEach(v => v.build())
  cancelAnimationFrame(rest); rest = requestAnimationFrame(drawRest)
}
let rest
function drawRest() {
  const left = [...views].filter(v => v.old && !v.off && onPage(v))
  left.slice(0, 4).forEach(v => v.build())
  if (left.length > 4) rest = requestAnimationFrame(drawRest)
}
function redraw(only, fontsToo) {
  save(); sync()
  if (fontsToo) return loadFonts(500)
  drawAll(only)
}
async function loadFonts(wait) {
  const my = ++fontJob, job = ensureFonts(pairing(), charsOf(graphics.map(propsOf)))
  if (wait) { const slow = await Promise.race([job, new Promise(r => setTimeout(r, wait, 'slow'))]) === 'slow'; if (slow && my === fontJob) drawAll() }
  await job
  if (my === fontJob) drawAll()
}
const copyBtn = (g, cls = '') => {
  const b = h('button.btn' + cls, { type: 'button', title: '复制给 Agent', 'aria-label': `复制给 Agent：${g.name}`, onclick: attempt(() => copy(graphicText(g), b)) }, copyIcon(), '复制给 Agent')
  return b
}
let cat = 'all', listY = 0

function makePads() {
  const name = (a, id) => a.find(x => x.id === id)?.name
  const open = k => {
    const m = $('main.kit')
    if (!m) return
    m.dataset.sheet = m.dataset.sheet === k ? '' : k
    for (const b of pads.children) b.setAttribute('aria-expanded', String(b.dataset.for === m.dataset.sheet))
  }
  const pad = (k, mark, label, now) => h('button', { type: 'button', 'data-for': k, 'aria-expanded': 'false', onclick: () => open(k) }, mark, h('span', null, label, follow(h('small'), el => el.textContent = now())))
  const pads = h('div.pads', null,
    pad('opts', follow(h('i'), el => {
      const [bg, , b] = palettes.find(p => p.id === current.palette).swatch, over = mode() === 'overlay'
      el.style = `background:${over && onPhoto() ? `url("${footage.url}") center/cover` : bg};border-color:${over ? current.oAccent : b}`
    }), '调样子', () => mode() === 'plain' ? `${name(palettes, current.palette)} · ${name(backgrounds, current.bg)}` : `${onPhoto() ? '我的画面' : name(palettes, current.palette)} · ${current.oInk === 'dark' ? '暗字' : '亮字'}`),
    pad('fonts', follow(h('i', null, 'Aa'), el => el.style = face(pairing(), 'display')), '选字体', () => pairing().name))
  return { pads, close: () => { const m = $('main.kit'), k = m?.dataset.sheet; if (k) { open(k); pads.querySelector(`[data-for=${k}]`)?.focus() } } }
}

export function graphicsList() {
  views.clear()
  const cats = ['all', ...new Set(graphics.map(g => g.category))], opts = options()
  const cardsOf = graphics.map(g => {
    const v = stage(g); v.build()
    let raf
    const play = e => { if (e.pointerType !== 'mouse') return; const t0 = performance.now(); const loop = now => { if (!v.el.isConnected) return; v.draw(Math.min((now - t0) / 1000 % (g.duration + .6), g.duration)); raf = requestAnimationFrame(loop) }; raf = requestAnimationFrame(loop) }
    const box = h('a.shot' + (isOverlay(g) ? '.clear' : ''), { href: go('kit', 'graphics', g.id), 'aria-label': `看「${g.name}」的大图`, onclick: () => { const kb = $('.kitbody'); if (kb) listY = kb.scrollTop; if (!calm.matches) box.style.viewTransitionName = 'clip' } }, v.el)
    const el = h('article.art', { onpointerenter: play, onpointerleave: () => { cancelAnimationFrame(raf); v.draw(posterOf(g)) } },
      box,
      h('div.row', null, h('h3', null, g.name), h('small.num', null, `${g.duration.toFixed(1)} 秒`), h('span.grow'), copyBtn(g)),
      g.notes && h('p', null, g.notes))
    el.view = v
    return el
  })
  const pick = () => {
    for (const el of cardsOf) { const { view: v } = el; el.hidden = v.off = cat !== 'all' && v.g.category !== cat; if (!v.off && v.old) v.build() }
    opts.show(graphics.filter(g => cat === 'all' || g.category === cat))
  }
  pick(); loadFonts()
  const { pads, close } = makePads()
  const body = h('section.kitbody', null,
    h('div.categories', null, choices('choice', cats.map(c => [c, c === 'all' ? '全部' : c]), () => cat, k => { cat = k; pick() })),
    h('div.artgrid', null, cardsOf))
  return { body, options: opts.panel, pads, at: listY, close }
}

let live
export function graphicOne(g) {
  const kb = $('.kitbody')
  if (kb && !kb.querySelector('.kit-one-head')) listY = kb.scrollTop
  views.clear()
  const v = stage(g), opts = options(); opts.show([g]); v.at = calm.matches ? posterOf(g) : 0; v.build()
  const btn = h('button.icon', { type: 'button', onclick: () => live.toggle() })
  const bar = h('input', { type: 'range', min: 0, max: Math.round(g.duration * FPS), 'aria-label': '时间轴', oninput: () => live.seek(bar.value / FPS) })
  const time = h('output.small.mute.num')
  let t = v.at, playing = false, last
  const show = () => {
    const now = Math.min(t, g.duration); v.draw(now)
    bar.value = Math.round(now * FPS)
    time.textContent = `${now.toFixed(1)} / ${g.duration.toFixed(1)} 秒`
  }
  const shape = () => { btn.replaceChildren(ic(playing ? 'pause' : 'play')); btn.setAttribute('aria-label', playing ? '暂停' : '播放') }
  const tick = now => {
    if (!playing || !v.el.isConnected) return
    t += Math.min(.1, (now - last) / 1000); last = now
    if (t > g.duration + .9) t = 0
    show(); requestAnimationFrame(tick)
  }
  const me = live = {
    el: v.el,
    play() { if (playing) return; if (t >= g.duration) t = 0; playing = true; last = performance.now(); shape(); requestAnimationFrame(tick) },
    pause() { playing = false; shape() },
    toggle() { playing ? me.pause() : me.play() },
    seek(x) { me.pause(); t = Math.max(0, Math.min(g.duration, x)); show() },
    step(n) { me.seek(Math.min(t, g.duration) + n / FPS) },
  }
  show(); shape(); loadFonts()
  if (!calm.matches) requestAnimationFrame(() => requestAnimationFrame(() => me.play()))
  const { pads, close } = makePads()
  const body = h('section.kitbody', null,
    h('div.kit-one-head', null,
      h('a.icon', { href: go('kit', 'graphics'), title: '回到列表', 'aria-label': '回到列表' }, ic('chevron-left')),
      h('div', null, h('h2', null, g.name), h('small.num', null, `${g.category} · ${g.duration.toFixed(1)} 秒`)),
      h('span.grow'), copyBtn(g, '.primary')),
    h('div.kit-screen' + (isOverlay(g) ? '.clear' : ''), null, v.el),
    h('div.playbar', null, btn, bar, time, h('small.nowrap', null, '空格播放，← → 逐帧')),
    g.notes && h('p.kit-said', null, g.notes))
  return { body, options: opts.panel, pads, close }
}
export const graphicsPage = sub => { const g = graphics.find(x => x.id === sub); return g ? graphicOne(g) : graphicsList() }
export { graphicsPage as graphics }

const ACCENTS = ['#ffffff', '#f2a93b', '#ffd84a', '#ff7a66', '#e5432f', '#c8f031', '#5fe3b0', '#39c6e8', '#4d8dff', '#141414']
let side = 'plain'
let has = { plain: true, overlay: false, cards: 0, one: true }
const mode = () => has.plain && has.overlay ? side : has.overlay ? 'overlay' : 'plain'
const onPhoto = () => current.oScene === 'image' && footage.url

function options() {
  const set = (key, only) => x => { current[key] = x; redraw(only) }
  const part = (when, ...kids) => follow(h('div', null, kids), el => el.hidden = !when())
  const tick = (key, only, label, title) => h('label.tick-row', { title }, label, follow(h('input', { type: 'checkbox', onchange: e => set(key, only)(e.target.checked) }), el => el.checked = current[key]))
  const isPlain = () => mode() === 'plain', isOver = () => mode() === 'overlay'
  const cut = list.videos.flatMap(v => v.chapters).filter(c => c.final).sort((a, b) => b.final.mtime - a.final.mtime)[0]
  const use = async blob => { const { cam, ...found } = await loadFootage(blob); Object.assign(current, found, { shade: true }); redraw(isOverlay) }
  const fileIn = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: attempt(async () => { const f = fileIn.files[0]; fileIn.value = ''; if (f) await use(f) }) })
  const auto = '会自动选好亮字还是暗字，再挑出画面里的颜色'
  const dot = (c, from) => h('button.dot', { type: 'button', style: 'background:' + c, 'aria-label': from + c, 'aria-pressed': String(current.oAccent === c), onclick: () => set('oAccent', isOverlay)(c) })
  const picks = follow(h('div.dots', { role: 'group', 'aria-label': '画面里的颜色' }), el => { el.hidden = !current.oPicks?.length; el.replaceChildren(h('small', null, '画面里的'), ...(current.oPicks ?? []).map(c => dot(c, '画面里的颜色 '))) })
  const accents = ACCENTS.map(c => follow(dot(c, '强调色 '), el => el.setAttribute('aria-pressed', String(current.oAccent === c))))
  const any = h('label.dot.any', { title: '自己选颜色' }, follow(h('input', { type: 'color', 'aria-label': '自己选强调色', oninput: e => set('oAccent', isOverlay)(e.target.value) }), el => el.value = current.oAccent))
  const reset = () => {
    const was = structuredClone({ ...current }), img = footage.url
    Object.assign(current, START); setFootage(null); matchOverlay(); redraw(null, true)
    toast('恢复成默认样子了', 7000, { label: '撤销', run: () => { Object.assign(current, was); setFootage(img); redraw(null, true) } })
  }
  const styleSec = h('div.opt-style', null,
    h('div.heading', null, h('h3', null, '配色'), h('span.grow'),
      h('button.icon', { type: 'button', title: '恢复默认样子', 'aria-label': '恢复默认样子', onclick: reset }, ic('rotate-cw'))),
    part(() => has.plain && has.overlay, choices('choice', [['plain', '普通图形'], ['overlay', '口播叠加']], () => side, x => side = x)),
    choices('swatches', palettes.map(p => [p.id, p.name, p.swatch]), () => current.palette, id => { current.palette = id; matchOverlay(); redraw() },
      ([, label, [bg, a, b]]) => [h('i', { title: label, style: `background:linear-gradient(90deg,${bg} 47%,${a} 47% 76%,${b} 76%)` }), h('span', null, label)]),
    part(isOver,
      part(() => !!footage.url, h('div.row.group', null, h('span.g-label', null, '垫的画面'), h('span.grow'), choices('choice', [['palette', '跟着配色'], ['image', '我的画面']], () => current.oScene, x => { current.oScene = x; if (x === 'palette') matchOverlay(); redraw(isOverlay) }))),
      h('div.row', { style: 'gap:6px;flex-wrap:wrap;margin:6px 0 12px' },
        cut && h('button.btn.outlined', { type: 'button', title: auto, onclick: attempt(async () => use(await (await fetch(thumb(cut.final.path, cut.final.mtime, true))).blob())) }, ic('film'), '用刚剪好的一帧'),
        h('button.btn.outlined', { type: 'button', title: auto, onclick: () => fileIn.click() }, ic('image'), '自己放一张'), fileIn),
      tick('shade', isOverlay, '显示画面', '关掉就是导出用的透明底'),
      h('div.row.group', null, h('span.g-label', null, '文字'), h('span.grow'), choices('choice', [['light', '亮字'], ['dark', '暗字']], () => current.oInk, set('oInk', isOverlay))),
      h('div', { style: 'font-size:13px;margin-top:8px' }, '强调色'),
      h('div.dots', { role: 'group', 'aria-label': '强调色' }, accents, any), picks),
    part(isPlain,
      h('div.row.group', null, h('span.g-label', null, '背景'), h('span.grow'), choices('choice', backgrounds.map(b => [b.id, b.name]), () => current.bg, set('bg', plain))),
      tick('grain', plain, '加颗粒'),
      tick('cam', plain, '留出人脸窗位'),
      part(() => has.cards > 0, h('div.row.group', null, h('span.g-label', null, '卡片'), h('span.grow'), choices('choice', cards.map(c => [c.id, c.name]), () => current.card, set('card', g => g.ref))))))
  const panel = h('aside.options', { 'aria-label': '图形样式' }, styleSec, h('hr'), fontSection())
  return {
    panel,
    show: gs => { has = { plain: gs.some(plain), overlay: gs.some(isOverlay), cards: gs.filter(g => g.ref).length, one: gs.length === 1 }; for (const x of follows) if (panel.contains(x.el) || x.el.closest('.pads')) x.f(x.el) },
  }
}
const source = g => 'js/graphics/' + g.id.replace(/^m-/, 'motion/').replace(/^o-/, 'overlay/') + '.js'
function graphicText(g) {
  return [
    `用图形库里的「${g.name}」，${g.duration} 秒${isOverlay(g) ? '，透明底，叠在实拍画面上' : ''}`,
    `样子：${look(g)}`,
    `图形文件：${file(source(g))}（能换的文字和数字看 zh 和 props）`,
    `导出方法：${file('README.md')}`,
    `导出页面：${location.origin}/gl/render.html?${styleQuery(g)}`,
    '画面上的字换成：',
  ].join('\n')
}

addEventListener('keydown', e => {
  if (e.key === 'Escape' && !$('#dlg').open) $('main.kit')?.closeSheet?.()
  if (!live?.el.isConnected || e.metaKey || e.ctrlKey || e.altKey || $('#dlg').open || e.target.closest?.('input,select,textarea')) return
  if (e.key === ' ' && !e.target.closest?.('button,a')) { e.preventDefault(); live.toggle() }
  else if (e.key === 'ArrowRight') { e.preventDefault(); live.step(1) }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); live.step(-1) }
})
