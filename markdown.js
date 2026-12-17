// 大纲怎么显示。没在编辑时（mdBox）和正在编辑时（editor.js）都用这一份逐行规则，所以点进去、点出来字不会跳。
// 认得：# 标题、列表、> 引用、--- 分隔线、**加粗**、*斜体*、`代码`、[链接](http…)、图片。别的（表格、代码块）照原样显示文字。
const MD = {
  head: /^(#{1,6})[ \t]+/, rule: /^\s*(-{3,}|\*{3,})\s*$/, quote: /^ {0,3}>[ \t]?/,
  item: /^([ \t]*)(?:([-*+•])|(\d+)([.、)]))([ \t]+)/, fence: /^\s*(`{3,}|~{3,})/,
  span: /!\[\[([^\]|]+)[^\]]*\]\]|!\[([^\]]*)\]\([^)]*\)|`([^`]+)`|\*\*(.+?)\*\*(?!\*)|(?<![*\w])\*([^*\s][^*]*)\*(?![*\w])|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
  full: 30.4, // 一行正文的高度：16px × 1.9
  room: { h2: [42, 12.6], h3: [27.2, 6.8], rule: [32, 32] }, // 上下各空多少，其余都是 12.8
}
const mdRoom = (kind, side) => MD.room[kind]?.[side] ?? 12.8
const mdCol = s => [...s].reduce((n, c) => c === '\t' ? n + 4 - n % 4 : n + 1, 0) // 缩进有多宽

// 一句里的加粗、链接这些：[{ a, b, open, close, tag, href, pic, kids }]，a、b 是在这句里的位置
function mdSpans(s, at = 0) {
  if (!/[*`[]/.test(s)) return []
  return [...s.matchAll(MD.span)].map(m => {
    const a = at + m.index, t = { a, b: a + m[0].length }
    if (m[1] != null || m[2] != null) return { ...t, pic: m[1] != null ? `〔图片：${m[1]}〕` : `〔图片 ${m[2]}〕` }
    if (m[3] != null) return { ...t, open: 1, close: 1, tag: 'code', kids: [] }
    if (m[4] != null) return { ...t, open: 2, close: 2, tag: 'strong', kids: mdSpans(m[4], a + 2) }
    if (m[5] != null) return { ...t, open: 1, close: 1, tag: 'em', kids: mdSpans(m[5], a + 1) }
    return { ...t, open: 1, close: m[7].length + 3, tag: 'a', href: m[7], kids: mdSpans(m[6], a + 1) }
  })
}

// 一行一行认。rows：[{ i 第几行, s 这一行的原文, off 前面藏掉几个字 }]，连续的一段，开头结尾不能切在段落中间。
// cur：光标在第几行；最后一行是不是全文的最后由 end 说。算完每行多出：
//   kind 是什么，above 和上面隔多远，pad/low 引用底色里再空多少，tall 空行多高（null 就是一整行），q 几层引用，d 第几层列表，mark 列表记号
function mdRows(rows, cur = -1, start = true, end = true, inner = false) {
  let before = null, levels = [], fence = null
  for (const r of rows) {
    const t = r.s.slice(r.off), near = before && before.kind !== 'gap' ? before : null
    r.above = r.pad = r.low = 0; r.q = 0; r.d = 0
    let m
    if (!t.trim()) { r.kind = 'gap'; fence = null }
    else if (fence) { r.kind = 'code'; if (t.trim().startsWith(fence)) fence = null }
    else if (m = MD.fence.exec(t)) { r.kind = 'code'; fence = m[1] }
    else if (MD.quote.test(t)) r.kind = 'quote'
    else if (m = MD.head.exec(t)) { r.kind = m[1].length < 3 ? 'h2' : 'h3'; r.off += m[0].length }
    else if (near?.kind !== 'p' && MD.rule.test(t)) r.kind = 'rule'
    else if (m = MD.item.exec(t)) {
      const col = mdCol(m[1])
      if (!near || !['li', 'more'].includes(near.kind)) levels = col > 1 ? [0] : []
      while (levels.at(-1) >= col) levels.pop()
      levels.push(col)
      r.kind = 'li'; r.d = levels.length; r.off += m[0].length
      r.mark = m[2] ? ['disc', 'circle', 'square'][Math.min(r.d, 3) - 1] : JSON.stringify(m[3] + m[4] + (m[4] === '、' ? '' : ' '))
    }
    else if (near && ['li', 'more'].includes(near.kind) && /^\s/.test(t)) { r.kind = 'more'; r.d = near.d; r.off += t.match(/^\s+/)[0].length }
    else r.kind = 'p'
    before = r
  }
  const group = k => k === 'more' ? 'li' : k === 'code' ? 'p' : k
  // 引用：去掉 > 再认一遍里面的
  for (let i = 0; i < rows.length; i++) if (rows[i].kind === 'quote') {
    let j = i
    while (rows[j + 1]?.kind === 'quote') j++
    const part = rows.slice(i, j + 1)
    const mine = part.map(r => ({ i: r.i, s: r.s, off: r.off + MD.quote.exec(r.s.slice(r.off))[0].length }))
    mdRows(mine, cur, true, true, true)
    const solid = mine.filter(r => r.kind !== 'gap'), first = solid[0] || mine[0], last = solid.at(-1) || mine[0]
    mine.forEach((r, k) => {
      r.pad += r.above; r.above = 0; r.q++
      if (r === first) r.pad += 2 + mdRoom(group(r.kind), 0)
      if (r === last) r.low += 2 + mdRoom(group(r.kind), 1)
      Object.assign(part[k], r, { box: 'quote', top: k === 0, bottom: k === mine.length - 1 })
    })
    i = j
  }
  const block = r => r.box || group(r.kind)
  // 各段之间空多少。中间有空行就由空行来撑，没有就加在下一行上面
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], prev = rows[i - 1]
    if (r.kind !== 'gap' || r.box) {
      if (prev && (prev.kind !== 'gap' || prev.box) && block(prev) !== block(r)) r.above = Math.max(mdRoom(block(prev), 1), mdRoom(block(r), 0))
      else if (prev && block(prev) === block(r) && ['h2', 'h3', 'rule'].includes(block(r))) r.above = Math.max(mdRoom(block(r), 1), mdRoom(block(r), 0))
      continue
    }
    let j = i
    while (rows[j + 1]?.kind === 'gap' && !rows[j + 1].box) j++
    const n = j - i + 1, here = cur >= r.i && cur <= rows[j].i, next = rows[j + 1]
    const gap = Math.max(prev ? mdRoom(block(prev), 1) : 0, next ? mdRoom(block(next), 0) : 12.8)
    const head = !prev && start, tail = !next && end
    for (let k = i; k <= j; k++) {
      const at = k - i
      if (head && tail) rows[k].tall = null
      else if (head) rows[k].tall = here ? null : 0
      else if (tail) rows[k].tall = inner && !here ? 0 : n > 1 && !at ? gap : null
      else if (n === 2) rows[k].tall = (cur === rows[i].i ? at === 1 : at === 0) ? gap : null // 光标那行撑开，另一行当间距
      else rows[k].tall = !at || at === n - 1 ? gap : null
      rows[k].edge = head || tail
    }
    i = j
  }
  return rows
}
// 一行的样式名和尺寸，两边共用
function mdLook(r) {
  const n = (k, v) => v ? `--${k}:${+v.toFixed(2)}px;` : ''
  return [
    ['ln', r.kind, r.q > 0 && 'q', r.top && 'top', r.bottom && 'bottom'].filter(Boolean).join(' '),
    n('above', r.above) + n('pad', r.pad) + n('low', r.low) + (r.kind === 'gap' && r.tall != null ? `--tall:${r.tall}px;` : '') +
      (r.q ? `--q:${r.q};` : '') + (r.d ? `--d:${r.d};` : '') + (r.kind === 'li' ? `list-style-type:${r.mark}` : ''),
  ]
}
function mdBox(text) { // 没在编辑时的样子
  const rows = mdRows(text.split('\n').map((s, i) => ({ i, s, off: 0 })))
  const fill = (s, spans, a, b) => {
    const out = []
    for (const t of spans) {
      out.push(s.slice(a, t.a)); a = t.b
      if (t.pic) { out.push(h('span.mute.pic', null, t.pic)); continue }
      out.push(h(t.tag, t.href && { href: t.href, target: '_blank', rel: 'noreferrer' }, fill(s, t.kids, t.a + t.open, t.b - t.close)))
    }
    out.push(s.slice(a, b))
    return out.flat().filter(x => x !== '')
  }
  return h('div.md', null, rows.filter(r => !r.edge || r.box).map(r => {
    const [cls, style] = mdLook(r), s = r.kind === 'gap' || r.kind === 'rule' ? '' : r.s.slice(r.off)
    const line = h(r.kind === 'h2' || r.kind === 'h3' ? r.kind : 'div', { class: cls, style: style || null })
    line.row = r.i // 点进去编辑时，用来找是第几行
    line.append(...fill(s, r.kind === 'code' ? [] : mdSpans(s), 0, s.length))
    return line
  }))
}
