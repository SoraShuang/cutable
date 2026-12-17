// 大纲的编辑器：边写边排版，光标碰到的那一处才露出 **、# 这些记号。第一次点进大纲才加载。
// 打字、输入法、撤销、选区都由 CodeMirror 管（vendor/codemirror.js），这里只管怎么显示（规则在 markdown.js）和回车、Tab 这些快捷键。
import { EditorState, EditorSelection, StateEffect, Annotation, Prec, EditorView, ViewPlugin, Decoration, WidgetType, keymap, history, historyKeymap, standardKeymap, insertNewline } from '/vendor/codemirror.js'

// ---------- 显示 ----------
const redraw = StateEffect.define(), quiet = Annotation.define()
// 句子里的记号用 display:none 藏，后面的标点、换行才和没在编辑时一模一样；行首的记号旁边会停光标，得整个换掉，不然输入法会把它吃掉
const hidden = Decoration.mark({ class: 'gone' }), alone = Decoration.replace({}), sign = Decoration.mark({ class: 'sign' })
const marks = Object.fromEntries(['strong', 'em', 'code', 'a'].map(tagName => [tagName, Decoration.mark({ tagName })]))
class Pic extends WidgetType {
  constructor(text) { super(); this.text = text }
  eq(o) { return o.text === this.text }
  toDOM() { return h('span.mute.pic', null, this.text) }
  ignoreEvent() { return false }
}
const live = ViewPlugin.fromClass(class {
  constructor(view) {
    this.spots = []; this.held = false
    this.up = () => { if (this.held) { this.held = false; view.dispatch({ effects: redraw.of(null) }) } }
    addEventListener('mouseup', this.up); addEventListener('dragend', this.up)
    this.draw(view)
  }
  destroy() { removeEventListener('mouseup', this.up); removeEventListener('dragend', this.up) }
  update(u) {
    if (!u.docChanged && !u.viewportChanged && !u.selectionSet && !u.transactions.some(t => t.effects.some(e => e.is(redraw)))) return
    // 按着鼠标选字时先不露出记号，不然字一挪就选歪了
    if (this.held) this.spots = this.spots.map(p => u.changes.mapPos(p))
    else { const { anchor, head } = u.state.selection.main; this.spots = [head, anchor] }
    const old = this.decorations
    this.draw(u.view)
    if (!u.view.composing && !u.view.compositionStarted) return
    // 正在打拼音：光标这一行里的记号只跟着挪，不增不减，免得打断输入法。整行的样子照常更新
    const line = u.state.doc.lineAt(u.state.selection.main.head), inline = (a, b, d) => !d.spec.line
    const keep = []
    old.map(u.changes).between(line.from, line.to, (from, to, d) => { if (inline(from, to, d) && from >= line.from && to <= line.to && from < to) keep.push(d.range(from, to)) })
    this.decorations = this.decorations.update({ filterFrom: line.from, filterTo: line.to, filter: (a, b, d) => !inline(a, b, d) || b < line.from || a > line.to, add: keep, sort: true })
  }
  draw(view) { // 只算看得见的几段
    const { doc } = view.state, text = i => doc.line(i + 1).text, blank = i => !text(i).trim()
    const first = doc.lineAt(view.viewport.from).number - 1, last = doc.lineAt(view.viewport.to).number - 1
    let a = first, b = last
    while (a > 0 && blank(a)) a--
    while (a > 0 && !blank(a - 1)) a--
    while (b < doc.lines - 1 && !blank(b)) b++
    while (b < doc.lines - 1 && blank(b)) b++
    const rows = []
    for (let i = a; i <= b; i++) rows.push({ i, s: text(i), off: 0 })
    const on = this.spots.map(p => doc.lineAt(p).number - 1), touch = (x, y) => this.spots.some(p => p >= x && p <= y), out = []
    mdRows(rows, on[0] ?? -1, a === 0, b === doc.lines - 1)
    const spans = list => {
      for (const t of list) {
        const open = touch(t.a, t.b)
        if (t.pic) { out.push((open ? sign : Decoration.replace({ widget: new Pic(t.pic) })).range(t.a, t.b)); continue }
        out.push(marks[t.tag].range(t.a + t.open, t.b - t.close), (open ? sign : hidden).range(t.a, t.a + t.open), (open ? sign : hidden).range(t.b - t.close, t.b))
        spans(t.kids)
      }
    }
    for (const r of rows) {
      if (r.i < first || r.i > last) continue
      const { from } = doc.line(r.i + 1), here = on.includes(r.i), [cls, style] = mdLook(r)
      out.push(Decoration.line({ class: cls + (here ? ' here' : ''), attributes: style ? { style } : {}, line: true }).range(from))
      // 标题的 # 光标在这一行就露出来；列表和引用的记号画在左边，一直不露
      if (r.off && r.kind !== 'rule') out.push((here && ['h2', 'h3', 'more'].includes(r.kind) ? sign : alone).range(from, from + r.off))
      if (!['gap', 'code', 'rule'].includes(r.kind)) spans(mdSpans(r.s.slice(r.off), from + r.off))
    }
    this.decorations = Decoration.set(out, true)
  }
}, {
  decorations: p => p.decorations,
  eventHandlers: {
    mousedown() { this.held = true },
    compositionend(_, view) { setTimeout(() => view.dom.isConnected && view.dispatch({ effects: redraw.of(null) })) },
  },
})

// ---------- 列表和引用 ----------
const QUOTE = /^(?: {0,3}>[ \t]?)+/
const ITEM = /^((?: {0,3}>[ \t]?)*)([ \t]*)(?:([-*+•])|(\d+)([.、)]))([ \t]+)(\[[ xX]\][ \t]+)?/
function item(s) {
  const m = ITEM.exec(s)
  return m && { all: m[0], q: m[1], gap: m[2], col: mdCol(m[2]), dot: m[3], no: m[4] && +m[4], sep: m[5], pad: m[6], task: m[7] || '' }
}
const spell = (m, over) => { const x = { ...m, ...over }; return x.q + x.gap + (x.dot || x.no + x.sep) + x.pad + x.task }
const level = s => { const t = s.replace(QUOTE, ''); return t.trim() ? mdCol(/^[ \t]*/.exec(t)[0]) : -1 } // 空行是 -1
function inFence(doc, n) { // 在 ``` 里面就不当列表
  let open = false
  for (let i = n - 1; i > 0 && doc.line(i).text.trim(); i--) if (MD.fence.test(doc.line(i).text)) open = !open
  return open
}
function prefix(doc, line) { // 这一行开头藏掉的记号有多长
  const m = (ITEM.exec(line.text) || QUOTE.exec(line.text))?.[0]
  if (!m || inFence(doc, line.number)) return 0
  const task = item(line.text)?.task.length || 0 // [ ] 是看得见的
  return m.length - task
}
// 从第 j 行起，同一层的编号本来是 old、old+1……的，改成 now、now+1……；本来就不连着的不动
function shift(all, j, m, old, now) {
  for (; j < all.length; j++) {
    const x = item(all[j]), at = level(all[j])
    if (at < 0 || at > m.col) continue
    if (!x || x.col < m.col || x.q !== m.q || x.no !== old || x.sep !== m.sep) return
    all[j] = spell(x, { no: now }) + all[j].slice(x.all.length)
    old++; now++
  }
}
function above(all, i, col) { // 同一层的上一项
  for (let j = i - 1; j >= 0; j--) {
    const x = item(all[j]), at = level(all[j])
    if (at < 0 || at > col) continue
    return x && x.col === col ? x : null
  }
}
const parent = (all, i, col) => { for (let j = i - 1; j >= 0; j--) { const x = item(all[j]), at = level(all[j]); if (at < 0 || at >= col) continue; return x } }
const under = (all, i, col) => { let j = i + 1; while (j < all.length && level(all[j]) > col) j++; return j } // 下一层的都跟着走
function renumber(all, i, m, gap) { // 换了层以后，自己接新一层的号，两边的编号都顺一下
  const col = mdCol(gap), same = above(all, i, col), no = m.no == null ? null : same?.sep === m.sep ? same.no + 1 : 1
  all[i] = spell(m, { gap, ...(no != null && { no }) }) + all[i].slice(m.all.length)
  return { col, no }
}
function indent(all, i) {
  const m = item(all[i]); if (!m) return
  let prev, child
  for (let j = i - 1; j >= 0 && !prev; j--) { const x = item(all[j]); if (x) { prev = x; if (x.col > m.col) child = x } else if (level(all[j]) === 0) break }
  if (prev && m.col > prev.col) return // 已经比上一项深一层了
  if (child) for (let j = i - 1; j >= 0; j--) { const x = item(all[j]); if (!x) continue; if (x.col <= m.col) break; if (x.col < child.col) child = x }
  const used = all.map(item).find(x => x?.gap)?.gap // 跟着文件里已有的缩进写，没有就用 Tab，和 Obsidian 一样
  const step = used && !used.includes('\t') && !(m.no != null && used.length < 3) ? used.slice(0, 4) : '\t'
  const gap = child ? child.gap : m.gap + step, end = under(all, i, m.col)
  for (let j = i + 1; j < end; j++) all[j] = swap(all[j], m.gap, gap)
  renumber(all, i, m, gap)
  if (m.no != null) shift(all, end, m, m.no + 1, m.no)
}
function outdent(all, i, like) { // like：空的一项退出来时，跟着外面那层的记号写
  const m = item(all[i]); if (!m) return
  const up = parent(all, i, m.col), gap = up?.gap || '', end = under(all, i, m.col)
  for (let j = i + 1; j < end; j++) all[j] = swap(all[j], m.gap, gap)
  if (m.no != null) shift(all, end, m, m.no + 1, 1)
  const me = like && up ? { ...m, dot: up.dot, no: up.no, sep: up.sep, pad: up.pad } : m
  if (me !== m) { all[i] = spell(me) + all[i].slice(m.all.length) }
  const now = item(all[i]), { col, no } = renumber(all, i, now, gap)
  if (no != null) shift(all, i + 1, { ...now, col }, no, no + 1)
}
const swap = (s, old, now) => { const q = QUOTE.exec(s)?.[0] || '', t = s.slice(q.length); return t.startsWith(old) ? q + now + t.slice(old.length) : s }

// 把光标附近这一段拿出来改，改完只把有变化的几个字写回去
function rework(view, fn) {
  const { doc, selection: { main } } = view.state
  const i0 = doc.lineAt(main.from).number, i1 = doc.lineAt(main.to).number
  const part = n => { const s = doc.line(n).text; return !s.trim() || item(s) || level(s) > 0 || QUOTE.test(s) }
  let a = i0, b = i1
  while (a > 1 && part(a - 1)) a--
  while (b < doc.lines && part(b + 1)) b++
  const was = [], changes = []
  for (let n = a; n <= b; n++) was.push(doc.line(n).text)
  const now = [...was]
  if (fn(now, i0 - a, i1 - a) === false) return false
  now.forEach((s, k) => {
    const t = was[k]; if (s === t) return
    let x = 0, y = 0
    while (x < Math.min(s.length, t.length) && s[x] === t[x]) x++
    while (y < Math.min(s.length, t.length) - x && s.at(-1 - y) === t.at(-1 - y)) y++
    const { from } = doc.line(a + k)
    changes.push({ from: from + x, to: from + t.length - y, insert: s.slice(x, s.length - y) })
  })
  if (!changes.length) return true
  const set = view.state.changes(changes)
  view.dispatch({ changes: set, selection: { anchor: set.mapPos(main.anchor, 1), head: set.mapPos(main.head, 1) }, userEvent: 'input.indent', scrollIntoView: true })
  return true
}
function enter(view) {
  const { state } = view, { doc } = state, { from, to, empty } = state.selection.main, line = doc.lineAt(from)
  const m = item(line.text), q = QUOTE.exec(line.text)?.[0] || '', start = line.from + (m ? m.all.length : q.length)
  if (!m && !q || from < start || inFence(doc, line.number)) return insertNewline(view)
  if (empty && !line.text.slice(start - line.from).trim()) { // 空的一项：退一层，到头了就去掉记号
    if (m?.col) return rework(view, (all, i) => outdent(all, i, true))
    const rest = m ? m.q : q.replace(/ {0,3}>[ \t]?$/, '')
    view.dispatch({ changes: { from: line.from, to: line.to, insert: rest }, selection: { anchor: line.from + rest.length }, userEvent: 'delete', scrollIntoView: true })
    return true
  }
  const add = '\n' + (m ? spell(m, { ...(m.no != null && { no: m.no + 1 }), task: m.task && '[ ] ' }) : q)
  const last = doc.lineAt(to), skip = /^[ \t]*/.exec(last.text.slice(to - last.from))[0].length
  const changes = [{ from, to: to + skip, insert: add }]
  if (m?.no != null) { // 后面的编号往后顺
    const was = []
    for (let n = last.number + 1; n <= doc.lines && (was.length < 2000); n++) {
      const s = doc.line(n).text
      if (s.trim() && !item(s) && level(s) <= m.col) break
      was.push(s)
    }
    const now = [...was]
    shift(now, 0, m, m.no + 1, m.no + 2)
    now.forEach((s, k) => { if (s !== was[k]) { const l = doc.line(last.number + 1 + k), y = item(was[k]), x = l.from + y.q.length + y.gap.length; changes.push({ from: x, to: x + String(/\d+/.exec(was[k].slice(x - l.from))[0]).length, insert: String(item(s).no) }) } })
  }
  view.dispatch({ changes, selection: { anchor: from + add.length }, userEvent: 'input', scrollIntoView: true })
  return true
}
function backspace(view) { // 在一项的最前面退格：去掉记号
  const { doc, selection: { main } } = view.state, line = doc.lineAt(main.head), n = prefix(doc, line)
  if (!main.empty || !n || main.head !== line.from + n) return false
  const m = item(line.text), keep = m ? m.q : QUOTE.exec(line.text)[0].replace(/ {0,3}>[ \t]?$/, '')
  view.dispatch({ changes: { from: line.from + keep.length, to: main.head + (m?.task.length || 0) }, userEvent: 'delete.backward', scrollIntoView: true })
  return true
}
const tab = back => view => {
  const { doc, selection: { main } } = view.state, line = doc.lineAt(main.from)
  if (!item(line.text) || inFence(doc, line.number)) return false // 不在列表里，Tab 照常去下一个按钮
  return rework(view, (all, i, j) => { while (i <= j) { const m = item(all[i]), end = m ? under(all, i, m.col) : i + 1; back ? m?.col && outdent(all, i) : indent(all, i); i = Math.max(end, i + 1) } })
}
const wrap = n => view => { // 加粗是两个 *，斜体是一个
  const { state } = view, { doc, selection: { main } } = state, parts = []
  for (let p = main.from; ;) { // 记号不能跨行，一行一行加
    const line = doc.lineAt(p), start = line.from + Math.max(prefix(doc, line), MD.head.exec(line.text)?.[0].length || 0)
    let a = Math.max(p, start), b = Math.min(main.to, line.to)
    while (a < b && /\s/.test(doc.sliceString(a, a + 1))) a++
    while (b > a && /\s/.test(doc.sliceString(b - 1, b))) b--
    while (b - a > 2 && doc.sliceString(a, a + 1) === '*' && doc.sliceString(b - 1, b) === '*') { a++; b-- }
    let k = 0
    while (k < 3 && a - k > start && b + k < line.to && doc.sliceString(a - k - 1, a - k) === '*' && doc.sliceString(b + k, b + k + 1) === '*') k++
    if (a < b || main.empty) parts.push({ a, b, on: n === 2 ? k >= 2 : k % 2 === 1 })
    if (line.to >= main.to) break
    p = line.to + 1
  }
  if (!parts.length) return true
  const off = parts.every(x => x.on), star = '*'.repeat(n)
  const changes = state.changes(parts.filter(x => x.on === off).flatMap(({ a, b }) => off ? [{ from: a - n, to: a }, { from: b, to: b + n }] : a === b ? [{ from: a, insert: star + star }] : [{ from: a, insert: star }, { from: b, insert: star }]))
  const a = parts[0].a, b = parts.at(-1).b
  view.dispatch({ changes, selection: a === b ? { anchor: off ? changes.mapPos(a) : a + n } : { anchor: changes.mapPos(a, 1), head: changes.mapPos(b, -1) }, userEvent: 'input', scrollIntoView: true })
  return true
}
const home = view => { // 已经在字的最前面了，再按也不动
  const { doc, selection: { main } } = view.state, line = doc.lineAt(main.head), n = prefix(doc, line)
  return main.empty && n > 0 && main.head === line.from + n
}
// 光标不停在藏起来的列表、引用记号里：往左越过去就到上一行末尾，别的情况停在字的最前面
const skipSigns = EditorState.transactionFilter.of(tr => {
  if (!tr.selection || !tr.newSelection.main.empty || tr.isUserEvent('input.type.compose')) return tr
  const { head } = tr.newSelection.main, line = tr.newDoc.lineAt(head), start = line.from + prefix(tr.newDoc, line)
  if (head >= start) return tr
  const left = !tr.docChanged && tr.isUserEvent('select') && !tr.isUserEvent('select.pointer') && tr.startState.selection.main.head === start && line.from > 0
  return [tr, { selection: EditorSelection.cursor(left ? line.from - 1 : start), sequential: true }]
})

// ---------- 给 outline.js 用 ----------
// 用法和原来的输入框差不多：value、setSelectionRange、focus、oninput、onblur
export function openEditor(text, label) {
  text = text.replace(/\r\n?/g, '\n') // 编辑器里一律用 \n，存的时候 outline.js 再换回文件原来的
  const field = {
    oninput: null, onblur: null, onescape: null,
    get value() { return view.state.doc.toString() },
    set value(text) { if (text !== field.value) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: quiet.of(true) }) },
    get focused() { return document.activeElement === view.contentDOM },
    setSelectionRange(a, b = a) { const n = view.state.doc.length; view.dispatch({ selection: { anchor: Math.min(a, n), head: Math.min(b, n) } }) },
    startAt(row, top, x, y) { // 第 row 行原来在屏幕 top 的位置，点的是 x、y：那一行还放在原处，光标落在点到的字上
      const { from } = view.state.doc.line(Math.min(row + 1, view.state.doc.lines))
      for (let i = 0; i < 6; i++) { // 长文里没画出来的行，高度是估的，滚过去画出来再对一次
        view.measure()
        const off = view.documentTop + view.lineBlockAt(from).top - top
        if (Math.abs(off) < 1) break
        scrollBy({ top: off, behavior: 'instant' })
      }
      field.setSelectionRange(view.posAtCoords({ x, y }, false))
    },
    spot() { // 现在屏幕最上面的是第几行、在哪，退出时照着放回去
      const l = [...view.contentDOM.querySelectorAll('.ln')].find(l => l.textContent.trim() && l.getBoundingClientRect().bottom > 0)
      return l && { row: view.state.doc.lineAt(view.posAtDOM(l)).number - 1, top: l.getBoundingClientRect().top }
    },
    focus() { view.focus() }, blur() { view.contentDOM.blur() },
    close() { view.destroy() },
  }
  const view = new EditorView({ state: EditorState.create({ doc: text, selection: { anchor: text.length }, extensions: [
    Prec.highest(keymap.of([
      { key: 'Enter', run: enter, shift: insertNewline }, { key: 'Backspace', run: backspace },
      { key: 'Tab', run: tab(false), shift: tab(true) }, { key: 'Mod-b', run: wrap(2), preventDefault: true }, { key: 'Mod-i', run: wrap(1), preventDefault: true },
      { key: 'Home', run: home }, { mac: 'Cmd-ArrowLeft', run: home }, { mac: 'Ctrl-a', run: home },
      { key: 'Escape', run: () => { field.onescape?.(); return true } },
    ])),
    keymap.of([...standardKeymap, ...historyKeymap]), history(), EditorView.lineWrapping, live, skipSigns,
    EditorView.contentAttributes.of({ class: 'md', 'aria-label': label, spellcheck: 'false' }),
    EditorView.scrollMargins.of(() => ({ top: 84, bottom: 40 })), // 别滚到顶上那排导航底下
    EditorView.updateListener.of(u => { if (u.docChanged && !u.transactions.some(t => t.annotation(quiet))) field.oninput?.() }),
    EditorView.domEventHandlers({
      blur: () => { field.onblur?.() },
      copy: (_, v) => v.state.selection.main.empty, cut: (_, v) => v.state.selection.main.empty, // 没选字时什么也不复制，不整行剪走
    }),
  ] }) })
  field.dom = view.dom; field.view = view
  return field
}
