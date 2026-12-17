// 素材库的图形页。图形、字体、配色都来自 Graphics_library，这里只管怎么摆。
// 右边一列全是字体，点哪个左边的图形就都换成哪个。
// h、ic、toast、attempt、copy、thumb 这些小工具在 index.html 里。
import { FPS, fitAll } from '/gl/js/engine.js'
import { applyStyle, backgrounds, cards, current, defaults, ensureFonts, footage, loadPairingCss, matchOverlay, palettes, save, setFootage, stack } from '/gl/js/style.js'
import { charsOf, graphics, isOverlay, loadFootage, look, pairing, pairings, posterOf, propsOf, styleQuery } from '/gl/js/library.js'

const START = { ...defaults, lang: 'zh', palette: 'paper', bg: 'flat' } // 第一次打开的样子：白纸、中文
const first = !localStorage['graphics-library-style-v1']
if (first) Object.assign(current, START)
if (first || !['palette', 'image'].includes(current.oScene)) matchOverlay() // 以前口播叠加不跟配色走，存下来的旧样子也对一次
export const ready = new Promise((res, rej) => document.head.append(h('link', { rel: 'stylesheet', href: '/gl/css/stage.css', onload: res, onerror: rej })))

const file = p => `${list.root}/Graphics_library/${p}`
const press = (box, on) => [...box.querySelectorAll('[aria-pressed]')].forEach(b => b.setAttribute('aria-pressed', String(b === on)))
/** 一排互斥的按钮。items：[[值, 文字], …] */
function choices(cls, items, now, pick, kid = ([, label]) => label) {
  const box = h('div.' + cls, { role: 'group' }, items.map(x => h(cls === 'seg' ? 'button' : 'button.' + cls.replace(/s$|es$/, ''), { type: 'button', 'aria-pressed': String(x[0] === now), onclick: e => { press(box, e.currentTarget); pick(x[0]) } }, kid(x))))
  return box
}

// ---------- 选字体 ----------
const KINDS = { all: '全部', hand: '手写', serif: '衬线', sans: '无衬线', display: '展示体', mono: '等宽', harmony: '鸿蒙' }
let kind = 'all', words = '' // words：自己打的字
const say = () => words.trim() || current_title()
const face = (p, role) => `font-family:${stack(p, role)};font-weight:${role === 'display' ? p.display.weight ?? 400 : 400}`
/** 滚到眼前才去取字体。row.pair 是它的字体搭配 */
const lazy = (rows, root = null) => { const o = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { o.unobserve(e.target); loadPairingCss(e.target.pair) } }), { root, rootMargin: '300px' }); rows.forEach(r => o.observe(r)) }
const kindChips = rows => choices('chips', Object.entries(KINDS), kind, k => { kind = k; filter(rows) })
const filter = rows => rows.forEach(r => r.hidden = kind !== 'all' && r.pair.kind !== kind)
const wordsBox = rows => h('div.say', null, ic('pencil'), h('input', { type: 'text', value: words, placeholder: `打上你的标题，比如「${current_title()}」`, 'aria-label': '试写的文字', maxlength: 60, oninput: e => { words = e.target.value; rows.forEach(r => r.querySelector('.big').textContent = say()) } }))
function pickFont(p, el) { // 先等字体到了再换，免得中间闪一下系统字体；等太久就先换上
  current.pairing = p.id
  el.classList.add('wait')
  redraw(true).then(() => el.classList.remove('wait'))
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
  const list = h('div.frows', { role: 'radiogroup', 'aria-label': '字体', 'data-scroll': '' }, rows)
  filter(rows); lazy(rows, list)
  requestAnimationFrame(() => { const on = rows.find(r => r.pair.id === pairing().id); if (on && !list.scrollTop) list.scrollTop = on.offsetTop - list.clientHeight / 2 + 40 })
  return h('aside.fontcol', { 'data-keep': 'fonts' }, h('div.fhead', null, wordsBox(rows), kindChips(rows)), list)
}

const current_title = () => list.videos.filter(v => !v.finished && v.exists).sort((a, b) => day(b) - day(a))[0]?.title || '请不要尊重你的 Agent'

// ---------- 图形 ----------
const views = new Set() // 页面上正在显示的舞台，换样子时一起重画
function stage(g, small) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), el = h('div.stage', { 'aria-hidden': 'true' }, svg)
  const v = { el, at: posterOf(g), draw: t => v.update(v.at = t), build() {
    applyStyle(el, pairings)
    if (small) el.classList.toggle('no-cam', !isOverlay(g)) // 小图里不画人脸窗位
    v.update = g.build(svg, propsOf(g)); fitAll(svg); v.update(Math.min(v.at, g.duration))
  } }
  views.add(v)
  return v
}
let fontJob = 0
const onPage = v => v.el.isConnected || !!views.delete(v)
function drawAll() { for (const v of views) if (onPage(v)) v.build() }
/** 改了样子就全部重画。换字体时等字体到了再画，半秒还没到就先用系统字体顶着，到了再画一遍 */
function redraw(fontsToo) {
  save()
  if (fontsToo) return loadFonts(500)
  drawAll()
}
async function loadFonts(wait) {
  const my = ++fontJob, job = ensureFonts(pairing(), charsOf(graphics.map(propsOf)))
  if (wait) { const slow = await Promise.race([job, new Promise(r => setTimeout(r, wait, 'slow'))]) === 'slow'; if (slow && my === fontJob) drawAll() }
  await job
  if (my === fontJob) drawAll()
}
const paletteRow = after => choices('swatches', palettes.map(p => [p.id, p.name, p.swatch]), current.palette, id => { current.palette = id; matchOverlay(); redraw(); after?.() },
  ([, label, [bg, a, b]]) => [h('i', { style: `background:${bg};--a:${a};--b:${b}` }), h('span', null, label)])
const langRow = () => choices('seg', [['zh', '中文'], ['en', 'English']], current.lang, l => { current.lang = l; redraw(true) })
let cat = 'all'
export function graphicsList() {
  views.clear()
  const cats = ['all', ...new Set(graphics.map(g => g.category))]
  const cardsOf = graphics.map(g => {
    const v = stage(g, true); v.build()
    let raf
    const play = e => { if (e.pointerType !== 'mouse') return; const t0 = performance.now(); const loop = now => { if (!v.el.isConnected) return; v.draw(Math.min((now - t0) / 1000 % (g.duration + .6), g.duration)); raf = requestAnimationFrame(loop) }; raf = requestAnimationFrame(loop) }
    const el = h('a.card', { href: go('kit', 'graphics', g.id), hidden: cat !== 'all' && g.category !== cat, onpointerenter: play, onpointerleave: () => { cancelAnimationFrame(raf); v.draw(posterOf(g)) }, onclick: () => { if (!calm.matches) box.style.viewTransitionName = 'clip' } },
      h('div.body', null, h('b', null, g.name), h('div.meta', null, h('span', null, g.category), h('span.num', null, `${g.duration.toFixed(1)} 秒`))))
    const box = h('div.shot', null, v.el); el.prepend(box); el.cat = g.category
    return el
  })
  loadFonts()
  return [
    h('div.lab', null, h('div', null, h('div.tools-row', null, choices('chips', cats.map(c => [c, c === 'all' ? `全部 ${graphics.length}` : c]), cat, k => { cat = k; cardsOf.forEach(c => c.hidden = k !== 'all' && c.cat !== k) }),
      h('div', { style: 'margin-left:auto' }, paletteRow())),
    h('div.grid', null, cardsOf)), fontColumn()),
  ]
}

let live // 正在看的那个图形的播放器
export function graphicOne(g) {
  views.clear()
  const i = graphics.indexOf(g), v = stage(g); v.at = calm.matches ? posterOf(g) : 0; v.build()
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
  const near = n => graphics[(i + n + graphics.length) % graphics.length]
  return h('div.lab.one', null,
    h('div.main', null,
      h('div.screen' + (isOverlay(g) ? '.clear' : ''), null, v.el),
      h('div.panel.playbar', null, btn, bar, time, h('span.small.mute.nowrap.keys', null, '空格播放，← → 逐帧'))),
    h('div.knobs', null,
      h('section.panel', null, h('h2', null, g.name), h('p.mute.small', { style: 'margin-top:4px' }, `${g.category} · ${g.en}`),
        g.notes && h('p', { style: 'margin-top:12px' }, g.notes),
        h('div.acts', null, h('button.btn.hot.big', { onclick: attempt(() => copy(graphicText(g))) }, ic('copy'), '复制给 Agent'),
          h('div.row', null, h('a.btn', { href: go('kit', 'graphics', near(-1).id), title: near(-1).name }, ic('chevron-left'), '上一个'), h('a.btn', { href: go('kit', 'graphics', near(1).id), title: near(1).name }, '下一个', ic('chevron-right'))))),
      options(g)), fontColumn())
}
export const graphicsPage = sub => { const g = graphics.find(x => x.id === sub); return g ? graphicOne(g) : graphicsList() }
export { graphicsPage as graphics }

const ACCENTS = ['#ffffff', '#f2a93b', '#ffd84a', '#ff7a66', '#e5432f', '#c8f031', '#5fe3b0', '#39c6e8', '#4d8dff', '#141414'] // 在实拍上压得住的颜色
function options(g) {
  const box = h('section.panel.opts')
  const part = (label, ...kids) => h('div', null, h('h3', null, label), kids.filter(Boolean))
  const tick = (key, label) => h('label.tick', null, h('input', { type: 'checkbox', checked: current[key], onchange: e => { current[key] = e.target.checked; redraw() } }), label)
  const fill = () => box.replaceChildren(...(isOverlay(g) ? overlay() : plain()),
    part('示例文字', langRow()),
    h('div', null, h('button.link.small', { type: 'button', onclick: () => { Object.assign(current, START); setFootage(null); matchOverlay(); redraw(true); fill() } }, '恢复默认样子')))
  const plain = () => [
    part('配色', paletteRow()),
    part('背景', choices('seg', backgrounds.map(b => [b.id, b.name]), current.bg, x => { current.bg = x; redraw() }), h('div.row', { style: 'margin-top:10px;gap:6px 20px' }, tick('grain', '加颗粒'), tick('cam', '留出人脸窗位'))),
    ...(g.ref ? [part('卡片', choices('chips', cards.map(c => [c.id, c.name]), current.card, x => { current.card = x; redraw() }))] : []),
  ]
  const overlay = () => { // 叠在实拍上的图形：字色和强调色要对着真实画面来定
    const cut = list.videos.flatMap(v => v.chapters).filter(c => c.final).sort((a, b) => b.final.mtime - a.final.mtime)[0]
    const use = async blob => { Object.assign(current, await loadFootage(blob)); redraw(); fill() }
    const pick = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: attempt(async () => { if (pick.files[0]) await use(pick.files[0]) }) })
    const dots = cs => h('div.dots', null, cs.map(c => h('button.dot', { type: 'button', style: 'background:' + c, 'aria-label': '强调色 ' + c, 'aria-pressed': String(current.oAccent === c), onclick: () => { current.oAccent = c; redraw(); fill() } })),
      cs === ACCENTS && h('label.dot.any', { title: '自己选颜色' }, h('input', { type: 'color', value: current.oAccent, 'aria-label': '自己选强调色', oninput: e => { current.oAccent = e.target.value; redraw() } })))
    return [
      part('配色', paletteRow(fill)),
      part('垫在下面的画面',
        footage.url && choices('seg', [['palette', '跟着配色'], ['image', '我的画面']], current.oScene, x => { current.oScene = x; if (x === 'palette') matchOverlay(); redraw(); fill() }),
        h('div.row', { style: footage.url ? 'margin-top:10px' : null }, cut && h('button.btn', { type: 'button', onclick: attempt(async () => use(await (await fetch(thumb(cut.final.path, cut.final.mtime, true))).blob())) }, ic('film'), '用刚剪好的一帧'),
          h('button.btn', { type: 'button', onclick: () => pick.click() }, ic('image'), '自己放一张'), pick),
        h('p.small.mute', { style: 'margin-top:8px' }, '放上真实画面，会自动选好亮字还是暗字，再挑出画面里的颜色。'),
        h('div', { style: 'margin-top:8px' }, tick('cam', '显示画面（关掉就是导出用的透明底）'))),
      part('文字', choices('seg', [['light', '亮字'], ['dark', '暗字']], current.oInk, x => { current.oInk = x; redraw() })),
      part('强调色', dots(ACCENTS), current.oPicks?.length > 0 && [h('p.small.mute', { style: 'margin:12px 0 8px' }, '画面里的颜色'), dots(current.oPicks)]),
    ]
  }
  fill()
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
  if (!live?.el.isConnected || e.metaKey || e.ctrlKey || e.altKey || $('#dlg').open || e.target.closest?.('input,select,textarea')) return
  if (e.key === ' ' && !e.target.closest?.('button,a')) { e.preventDefault(); live.toggle() }
  else if (e.key === 'ArrowRight') { e.preventDefault(); live.step(1) }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); live.step(-1) }
})
