// 界面上的字：代码里照旧写中文，外面包一个 zh。中文界面原样显示，英文界面查 en.json。
// en.json 左边是中文原句，{} 是空格，「单数|复数」按第一个数字挑。漏没漏翻由 test-words.mjs 查。
const Words = (() => {
  const read = () => { // 选过就用选的，没选过跟着电脑：首选中文就是中文，别的都是英文
    try { if (['zh', 'en'].includes(localStorage.lang)) return localStorage.lang } catch {}
    return /^zh/i.test(navigator.language) ? 'zh' : 'en'
  }
  let lang = 'zh', EN, before = null
  let made = new Map() // 写出来的字 → 怎么用现在的语言再写一遍
  const tied = new WeakMap() // 文字节点、元素 → 上面写的是哪一句
  function load() { // 等它到了再往下走，不然会先闪一下中文。在这台电脑上只要一两毫秒
    try {
      const x = new XMLHttpRequest()
      x.open('GET', '/en.json', false); x.send()
      if (x.status === 200) EN = JSON.parse(x.responseText)
    } catch {}
    return EN
  }
  const keep = (text, again) => { made.delete(text); made.set(text, again); if (made.size > 4000) made.delete(made.keys().next().value); return text }
  const redo = v => typeof v === 'string' && before?.has(v) ? before.get(v)() : v
  function put(key, vals, note) {
    let s = lang === 'en' ? EN[note ? `${key}（${note}）` : key] ?? key : key, i = 0
    if (lang === 'en' && vals.length && s.includes('|')) s = s.split('|')[vals.find(v => /^\d+$/.test(v)) == 1 ? 0 : 1]
    if (vals.length) s = s.replace(/\{\}/g, () => vals[i++])
    return keep(s, () => put(key, vals.map(redo), note))
  }
  // 后端来的整句话：先找一样的，再找带空格的
  let shapes
  function look(text) {
    if (text in EN) return EN[text]
    shapes ??= Object.keys(EN).filter(k => k.includes('{}') && k.replaceAll('{}', '').length > 2).sort((a, b) => b.replaceAll('{}', '').length - a.replaceAll('{}', '').length)
      .map(k => [k, new RegExp('^' + k.split('{}').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]+?)') + '$')])
    for (const [k, re] of shapes) { const m = re.exec(text); if (m) return put(k, m.slice(1).map(x => EN[x] ?? x)) }
    return text
  }
  const said = text => !text || made.has(text) ? text : keep(lang === 'en' ? look(text) : text, () => said(text))
  const ATTRS = ['title', 'aria-label', 'placeholder', 'aria-valuetext']
  function tie(el, name, text) {
    if (!ATTRS.includes(name) || !made.has(text)) return
    if (!tied.has(el)) tied.set(el, {})
    tied.get(el)[name] = [text, made.get(text)]
  }
  function node(x) {
    if (typeof x !== 'string' || !made.has(x)) return x
    const n = document.createTextNode(x)
    tied.set(n, { text: [x, made.get(x)] })
    return n
  }
  const more = [] // 不在页面上、待会儿还要用的面板
  function turn(owner, name, text) { // 这处的字换成现在的语言。不是界面上的字就不动
    const mine = tied.get(owner)?.[name], again = mine?.[0] === text ? mine[1] : before.get(text)
    const now = again ? again() : text.split(' · ').map(x => redo(x.replace(/ \d+$/, '')) + (/ \d+$/.exec(x)?.[0] || '')).join(' · ') // 「剪好了 · 3 分钟」「已完成 5」这种是现拼的
    if (now !== text && again) { if (!tied.has(owner)) tied.set(owner, {}); tied.get(owner)[name] = [now, made.get(now)] }
    return now
  }
  function sweep(root) {
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, n => n.nodeType === 1 && (n.translate === false || n.localName === 'svg') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
    for (let n = root; n; n = walk.nextNode()) {
      if (n.nodeType === 3) { if (n.parentNode.localName === 'textarea') continue; const now = turn(n, 'text', n.data); if (now !== n.data) n.data = now; continue }
      for (const a of ATTRS) { const old = n.getAttribute(a); if (old) { const now = turn(n, a, old); if (now !== old) n.setAttribute(a, now) } }
    }
  }
  function set(to, save = true) {
    if (to === 'en' && !EN && !load()) return
    if (save) { try { localStorage.lang = to } catch {} }
    if (to === lang) return
    lang = to
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hans'
    before = made; made = new Map()
    document.title = redo(document.title)
    for (const root of [document.body, ...more.flatMap(f => f())]) sweep(root)
    before = null
    dispatchEvent(new Event('words')) // 按数据算出来的几处由各页自己补
  }
  addEventListener('storage', e => { if (e.key === 'lang' || e.key === null) set(read(), false) })
  set(read(), false)
  return { put, said, tie, node, set, more,
    date: (t, how) => { // 英文写成 Dec 29, 14:30，和中文一样用 24 小时
      const f = () => {
        const d = new Date(t), { month, day, ...clock } = how
        const on = month && d.toLocaleDateString('en-US', { month: 'short', day }), at = clock.hour && d.toLocaleTimeString('en-US', { ...clock, hour12: undefined, hourCycle: 'h23' })
        return keep(lang === 'en' ? [on, at].filter(Boolean).join(', ') : d.toLocaleString('zh-CN', how), f)
      }
      return f()
    },
    get lang() { return lang } }
})()
const zh = (s, ...more) => typeof s === 'string' ? Words.put(s, [], more[0]) : Words.put(s.join('{}'), more) // zh('删除', '短')：同一句话在这里要另一种英文，词典里写成「删除（短）」
