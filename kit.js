// 素材库的图形页。图形、字体、配色都来自 Graphics_library，这里只管怎么摆。
// 列表页不用点进去就能看说明、调样子、复制；点进去是看大图、拖时间轴。两边的样子控件（options）和字体列是同一套。
// h、ic、toast、attempt、copy、thumb 这些小工具在 index.html 里。
import { FPS, fitAll } from '/gl/js/engine.js'
import { applyStyle, backgrounds, cards, current, defaults, ensureFonts, footage, loadPairingCss, matchOverlay, palettes, save, setFootage, stack } from '/gl/js/style.js'
import { charsOf, graphics, isOverlay, loadFootage, look, pairing, pairings, posterOf, propsOf, styleQuery } from '/gl/js/library.js'

const START = { ...defaults, lang: 'zh', palette: 'paper', bg: 'flat', shade: true } // shade：口播叠加下面的画面显不显示。 第一次打开的样子：白纸、中文
const first = !localStorage['graphics-library-style-v1']
if (first) Object.assign(current, START)
current.shade ??= current.cam // 以前和人脸窗位是同一个开关，一起放到外面以后要分开管
if (first || !['palette', 'image'].includes(current.oScene)) matchOverlay() // 以前口播叠加不跟配色走，存下来的旧样子也对一次
export const ready = new Promise((res, rej) => document.head.append(h('link', { rel: 'stylesheet', href: '/gl/css/stage.css', onload: res, onerror: rej })))

const file = p => `${list.root}/Graphics_library/${p}`
/** 跟着当前样子走的控件：谁改了样子，里外、上下的控件一起对上 */
const follows = new Set()
const follow = (el, f) => { f(el); follows.add({ el, f }); return el }
const sync = () => { for (const x of follows) x.el.isConnected ? x.f(x.el) : follows.delete(x) }
/** 一排互斥的按钮。items：[[值, 文字], …]，now() 是现在选中的值 */
function choices(cls, items, now, pick, kid = ([, label]) => label) {
  const btns = items.map(x => h(cls === 'seg' ? 'button' : 'button.' + cls.replace(/s$|es$/, ''), { type: 'button', onclick: () => { pick(x[0]); sync() } }, kid(x)))
  return follow(h('div.' + cls, { role: 'group' }, btns), () => btns.forEach((b, i) => b.setAttribute('aria-pressed', String(items[i][0] === now()))))
}

// ---------- 选字体 ----------
const KINDS = { all: '全部', hand: '手写', serif: '衬线', sans: '无衬线', display: '展示体', mono: '等宽', harmony: '鸿蒙' }
let kind = 'all', words = '' // words：自己打的字
const say = () => words.trim() || '测试 Testing'
const face = (p, role) => `font-family:${stack(p, role)};font-weight:${role === 'display' ? p.display.weight ?? 400 : 400}`
/** 滚到眼前才去取字体。row.pair 是它的字体搭配 */
const lazy = (rows, root = null) => { const o = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { o.unobserve(e.target); loadPairingCss(e.target.pair) } }), { root, rootMargin: '300px' }); rows.forEach(r => o.observe(r)) }
const kindChips = rows => choices('chips', Object.entries(KINDS), () => kind, k => { kind = k; filter(rows) })
const filter = rows => rows.forEach(r => r.hidden = kind !== 'all' && r.pair.kind !== kind)
const wordsBox = rows => h('div.say', null, ic('pencil'), h('input', { type: 'text', value: words, placeholder: '打上你的标题试试', 'aria-label': '试写的文字', maxlength: 60, oninput: e => { words = e.target.value; rows.forEach(r => r.querySelector('.big').textContent = say()) } }))
const langRow = () => h('div.row.lang', null, h('span.small.mute', null, '图形里的示例文字'), choices('seg', [['zh', '中文'], ['en', 'English']], () => current.lang, l => { current.lang = l; redraw(null, true) }))
function pickFont(p, el) { // 先等字体到了再换，免得中间闪一下系统字体；等太久就先换上
  current.pairing = p.id
  el.classList.add('wait')
  redraw(null, true).then(() => el.classList.remove('wait'))
}

/** 右边那一列。单选按钮自带 ↑↓ 键切换，一路按下去就能挨个比 */
function fontColumn() {
  const now = pairing().id
  const rows = pairings.map(p => {
    const el = h('label.frow', null, h('input', { type: 'radio', name: 'font', value: p.id, checked: p.id === now, onchange: () => pickFont(p, el) }),
      h('span.big', { style: face(p, 'display') }, say()), h('span.foot', null, h('b', null, p.name), h('span', null, p.vibe)))
    el.pair = p
    return el
  })
  follow(rows[0].firstChild, () => { const on = rows.find(r => r.pair.id === pairing().id); if (on) on.firstChild.checked = true })
  const list = h('div.frows', { role: 'radiogroup', 'aria-label': '字体', 'data-scroll': '' }, rows)
  filter(rows); lazy(rows, list)
  requestAnimationFrame(() => { const on = rows.find(r => r.pair.id === pairing().id); if (on && !list.scrollTop) list.scrollTop = on.offsetTop - list.clientHeight / 2 + 40 })
  return h('aside.fontcol', { 'data-keep': 'fonts' }, h('div.fhead', null, wordsBox(rows), kindChips(rows), langRow()), list)
}

// ---------- 图形 ----------
const views = new Set() // 页面上正在显示的舞台，换样子时一起重画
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
/** 重画。only 挑出受影响的图形。眼前的马上画，屏幕外的分几帧补上；被分类藏起来的等露出来再画 */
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
/** 改了样子就重画。换字体时等字体到了再画，半秒还没到就先用系统字体顶着，到了再画一遍 */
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
  const b = h('button.btn' + cls, { type: 'button', 'aria-label': `复制给 Agent：${g.name}`, onclick: attempt(() => copy(graphicText(g), b)) }, copyIcon(), '复制给 Agent')
  return b
}
let cat = 'all', listY = 0, row = 0 // 列表页看的分类、滚到哪儿、分类那一行多高
/** 列表和单个图形来回换时，样子控件和字体列从原来的位置滑过去；位置没变就一点不动 */
function stay() {
  history.scrollRestoration = 'manual' // 滚动位置自己记，不让浏览器在换页前先跳一下
  if (calm.matches) return
  const parts = () => ['.optbox', '.fontcol'].map(x => $('.lab ' + x)).map(el => el && getComputedStyle(el).position === 'sticky' && { el, y: el.getBoundingClientRect().top })
  const was = parts()
  queueMicrotask(() => parts().forEach(({ el, y }, i) => {
    const by = was[i] && el ? was[i].y - y : 0
    if (by) el.animate([{ translate: `0 ${by}px` }, { translate: '0 0' }], { duration: 350, easing: getComputedStyle(el).getPropertyValue('--glide') })
  }))
}
export function graphicsList() {
  stay(); views.clear()
  const cats = ['all', ...new Set(graphics.map(g => g.category))], opts = options()
  const cardsOf = graphics.map(g => {
    const v = stage(g); v.build()
    let raf
    const play = e => { if (e.pointerType !== 'mouse') return; const t0 = performance.now(); const loop = now => { if (!v.el.isConnected) return; v.draw(Math.min((now - t0) / 1000 % (g.duration + .6), g.duration)); raf = requestAnimationFrame(loop) }; raf = requestAnimationFrame(loop) }
    const box = h('div.shot' + (isOverlay(g) ? '.clear' : ''), null, v.el)
    const el = h('article.card', { onpointerenter: play, onpointerleave: () => { cancelAnimationFrame(raf); v.draw(posterOf(g)) } },
      h('a.open', { href: go('kit', 'graphics', g.id), 'aria-label': `看「${g.name}」的大图`, onclick: () => { if (!calm.matches) box.style.viewTransitionName = 'clip' } }, box),
      h('div.body', null, h('div.top', null, h('div', null, h('b', null, g.name), h('div.meta', null, h('span', null, g.category), h('span.num', null, `${g.duration.toFixed(1)} 秒`), g.ref && h('span', null, '含卡片'))), copyBtn(g)),
        g.notes && h('p', null, g.notes)))
    el.view = v
    return el
  })
  const pick = () => {
    for (const el of cardsOf) { const { view: v } = el; el.hidden = v.off = cat !== 'all' && v.g.category !== cat; if (!v.off && v.old) v.build() }
    opts.show(graphics.filter(g => cat === 'all' || g.category === cat))
  }
  pick(); loadFonts()
  const back = $('.lab.one') // 从单个图形回来
  const page = lab('', [choices('chips', cats.map(c => [c, c === 'all' ? `全部 ${graphics.length}` : c]), () => cat, k => { cat = k; pick() }), opts, h('div.grid', null, cardsOf)])
  if (back) page.at = listY
  return page
}
/** 列表页和单个图形页的骨架：左边内容（里面带着样子控件），右边字体列。屏幕窄时这两样收到底下两个按钮里 */
function lab(cls, kids) {
  const name = (a, id) => a.find(x => x.id === id)?.name
  const open = k => { box.dataset.sheet = box.dataset.sheet === k ? '' : k; for (const b of pads.children) b.setAttribute('aria-expanded', String(b.dataset.for === box.dataset.sheet)) ; const on = k === 'fonts' && box.querySelector('.frow:has(:checked)'); if (on) on.parentNode.scrollTop = on.offsetTop - 60; if (box.dataset.sheet) clear(k) }
  // 面板一出来，把露得最多的那张图整个挪到面板上面，边改边看得全
  const clear = k => {
    const top = 72, el = box.querySelector(k === 'opts' ? '.optbox' : '.fontcol'), panel = el.getBoundingClientRect(), end = innerHeight - 88 - el.offsetHeight - 8
    const all = [...box.querySelectorAll('.shot,.screen')].map(el => el.getBoundingClientRect()), bar = box.querySelector('.playbar')?.getBoundingClientRect()
    if (bar) all[0].height = bar.bottom - all[0].y // 单个图形连时间轴一起算
    const seen = all.filter(r => r.height && r.bottom > top && r.top < end)
    const r = seen.sort((a, b) => Math.min(b.bottom, end) - Math.max(b.top, top) - Math.min(a.bottom, end) + Math.max(a.top, top))[0]
    const by = !r || bar && r.right <= panel.left ? 0 : r.top < top || r.height > end - top ? r.top - top : Math.max(0, r.bottom - end)
    if (by) scrollBy({ top: by, behavior: calm.matches ? 'auto' : 'smooth' })
  }
  const pad = (k, mark, label, now) => h('button', { type: 'button', 'data-for': k, 'aria-expanded': 'false', onclick: () => open(k) }, mark, h('span', null, label, follow(h('small'), el => el.textContent = now())))
  const pads = h('div.pads', null,
    pad('opts', follow(h('i'), el => {
      const [bg, , b] = palettes.find(p => p.id === current.palette).swatch, over = mode() === 'overlay'
      el.style = `background:${over && onPhoto() ? `url("${footage.url}") center/cover` : bg};--b:${over ? current.oAccent : b}`
    }), '调样子', () => mode() === 'plain' ? `${name(palettes, current.palette)} · ${name(backgrounds, current.bg)}` : `${onPhoto() ? '我的画面' : name(palettes, current.palette)} · ${current.oInk === 'dark' ? '暗字' : '亮字'}`),
    pad('fonts', follow(h('i.aa', null, 'Aa'), el => el.style = face(pairing(), 'display')), '选字体', () => pairing().name))
  const box = h('div.lab' + cls, { 'data-sheet': '' }, h('div.main', null, kids), fontColumn(), pads)
  box.close = () => { const k = box.dataset.sheet; if (k) { open(k); pads.querySelector(`[data-for=${k}]`).focus() } }
  return box
}

let live // 正在看的那个图形的播放器
export function graphicOne(g) {
  const chips = $('.lab:not(.one) .main>.chips')
  if (chips) { listY = scrollY; row = chips.getBoundingClientRect().height }
  stay(); views.clear()
  const v = stage(g), opts = options(); opts.show([g]); v.at = calm.matches ? posterOf(g) : 0; v.build()
  const btn = h('button.btn.icon', { onclick: () => live.toggle() }), bar = h('input', { type: 'range', min: 0, max: Math.round(g.duration * FPS), 'aria-label': '时间轴', oninput: () => live.seek(bar.value / FPS) }), time = h('output.small.mute.num')
  let t = v.at, playing = false, last
  const show = () => {
    const now = Math.min(t, g.duration); v.draw(now)
    bar.value = Math.round(now * FPS); bar.style.setProperty('--p', now / g.duration * 100 + '%')
    time.textContent = `${now.toFixed(1)} / ${g.duration.toFixed(1)} 秒`
  }
  const shape = () => { btn.replaceChildren(ic(playing ? 'pause' : 'play')); btn.setAttribute('aria-label', playing ? '暂停' : '播放') }
  const tick = now => {
    if (!playing || !v.el.isConnected) return
    t += Math.min(.1, (now - last) / 1000); last = now
    if (t > g.duration + .9) t = 0 // 停一下再从头放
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
  return lab('.one', [
    h('div.named', { style: row && `height:${row}px` }, h('a.btn.icon', { href: go('kit', 'graphics'), title: '回到列表', 'aria-label': '回到列表' }, ic('chevron-left')),
      h('div', null, h('h2', null, g.name), h('span.small.mute.nowrap.num', null, `${g.category} · ${g.duration.toFixed(1)} 秒`)), copyBtn(g, '.hot')),
    opts,
    h('div.view', null,
      h('div.screen' + (isOverlay(g) ? '.clear' : ''), null, v.el),
      h('div.panel.playbar', null, btn, bar, time, h('span.small.mute.nowrap.keys', null, '空格播放，← → 逐帧')),
      g.notes && h('p.said', null, g.notes))])
}
export const graphicsPage = sub => { const g = graphics.find(x => x.id === sub); return g ? graphicOne(g) : graphicsList() }
export { graphicsPage as graphics }

const ACCENTS = ['#ffffff', '#f2a93b', '#ffd84a', '#ff7a66', '#e5432f', '#c8f031', '#5fe3b0', '#39c6e8', '#4d8dff', '#141414'] // 在实拍上压得住的颜色
let side = 'plain' // 「全部」里两类图形都有，现在调的是哪一类
let has = { plain: true, overlay: false, cards: 0, one: true } // 眼前有哪些图形
const mode = () => has.plain && has.overlay ? side : has.overlay ? 'overlay' : 'plain'
const onPhoto = () => current.oScene === 'image' && footage.url
/** 换样子的控件。show(图形们) 告诉它眼前是哪些图形，管不着的选项就收起来 */
function options() {
  const set = (key, only) => x => { current[key] = x; redraw(only) }
  const part = (cls, label, when, ...kids) => follow(h('div.' + cls, null, label && h('h3', null, label), kids), el => el.hidden = !when())
  const tick = (key, only, label, title) => h('label.tick', { title }, follow(h('input', { type: 'checkbox', onchange: e => set(key, only)(e.target.checked) }), el => el.checked = current[key]), label)
  const isPlain = () => mode() === 'plain', isOver = () => mode() === 'overlay'
  // 叠在实拍上的图形：字色和强调色要对着真实画面来定
  const cut = list.videos.flatMap(v => v.chapters).filter(c => c.final).sort((a, b) => b.final.mtime - a.final.mtime)[0]
  const use = async blob => { const { cam, ...found } = await loadFootage(blob); Object.assign(current, found, { shade: true }); redraw(isOverlay) }
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: attempt(async () => { const f = file.files[0]; file.value = ''; if (f) await use(f) }) })
  const auto = '会自动选好亮字还是暗字，再挑出画面里的颜色'
  const dot = (c, i, from) => h('button.dot', { type: 'button', style: 'background:' + c, 'aria-label': from + c, 'aria-pressed': String(current.oAccent === c), onclick: () => set('oAccent', isOverlay)(c) })
  const picks = follow(h('div.dots.picks', { role: 'group', 'aria-label': '画面里的颜色' }), el => { el.hidden = !current.oPicks?.length; el.replaceChildren(h('span.small.mute', null, '画面里的'), ...(current.oPicks ?? []).map((c, i) => dot(c, i, '画面里的颜色 '))) })
  const accents = ACCENTS.map((c, i) => follow(dot(c, i, '强调色 '), el => el.setAttribute('aria-pressed', String(current.oAccent === c))))
  const any = h('label.dot.any', { title: '自己选颜色' }, follow(h('input', { type: 'color', 'aria-label': '自己选强调色', oninput: e => set('oAccent', isOverlay)(e.target.value) }), el => el.value = current.oAccent))
  const reset = () => {
    const was = structuredClone({ ...current }), img = footage.url
    Object.assign(current, START); setFootage(null); matchOverlay(); redraw(null, true)
    toast('恢复成默认样子了', 7000, { label: '撤销', run: () => { Object.assign(current, was); setFootage(img); redraw(null, true) } })
  }
  const box = h('div.optbox', null, h('section.panel.opts', { 'aria-label': '图形的样子', 'data-scroll': '' },
    part('o-side', null, () => has.plain && has.overlay, choices('seg', [['plain', '普通图形'], ['overlay', '口播叠加']], () => side, x => side = x)),
    part('o-scene', '垫的画面', isOver,
      part('o-from', null, () => footage.url, choices('seg', [['palette', '跟着配色'], ['image', '我的画面']], () => current.oScene, x => { current.oScene = x; if (x === 'palette') matchOverlay(); redraw(isOverlay) })),
      h('div.row', null, cut && h('button.btn', { type: 'button', title: auto, onclick: attempt(async () => use(await (await fetch(thumb(cut.final.path, cut.final.mtime, true))).blob())) }, ic('film'), '用刚剪好的一帧'),
        h('button.btn', { type: 'button', title: auto, onclick: () => file.click() }, ic('image'), '自己放一张'), file),
      tick('shade', isOverlay, '显示画面', '关掉就是导出用的透明底')),
    part('o-ink', '文字', isOver, choices('seg', [['light', '亮字'], ['dark', '暗字']], () => current.oInk, set('oInk', isOverlay))),
    part('o-acc', '强调色', isOver, h('div.dots', { role: 'group', 'aria-label': '强调色' }, accents, any), picks),
    part('o-pal', '配色', () => true, choices('swatches', palettes.map(p => [p.id, p.name, p.swatch]), () => current.palette, id => { current.palette = id; matchOverlay(); redraw() },
      ([, label, [bg, a, b]]) => [h('i', { style: `background:${bg};--a:${a};--b:${b}` }), h('span', null, label)])),
    part('o-bg', '背景', isPlain, choices('seg', backgrounds.map(b => [b.id, b.name]), () => current.bg, set('bg', plain)), h('div.row', null, tick('grain', plain, '加颗粒'), tick('cam', plain, '留出人脸窗位'))),
    part('o-card', ['卡片', follow(h('small.mute'), el => el.textContent = has.one ? '' : ` 仅 ${has.cards} 个`)], () => isPlain() && has.cards, choices('chips', cards.map(c => [c.id, c.name]), () => current.card, set('card', g => g.ref))),
    h('div.o-end', null, h('button.link.small', { type: 'button', onclick: reset }, '恢复默认样子'))))
  box.show = gs => { has = { plain: gs.some(plain), overlay: gs.some(isOverlay), cards: gs.filter(g => g.ref).length, one: gs.length === 1 }; for (const x of follows) if (box.contains(x.el) || x.el.closest('.pads')) x.f(x.el) }
  return box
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
  if (e.key === 'Escape' && !$('#dlg').open) $('.lab')?.close()
  if (!live?.el.isConnected || e.metaKey || e.ctrlKey || e.altKey || $('#dlg').open || e.target.closest?.('input,select,textarea')) return
  if (e.key === ' ' && !e.target.closest?.('button,a')) { e.preventDefault(); live.toggle() }
  else if (e.key === 'ArrowRight') { e.preventDefault(); live.step(1) }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); live.step(-1) }
})
