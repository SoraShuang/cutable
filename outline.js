// 文件只在浏览器里读一遍，交给服务端的是文件名和文字。
function dropOutline(use) {
  const label = h('span', null, '拖入 .md 文件，或点这里选')
  const pick = attempt(async file => {
    if (!file) return
    if (!/\.md$/i.test(file.name)) throw new Error('请选择 .md 文件')
    await use({ filename: file.name, text: new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()) })
    label.textContent = file.name
  })
  const input = h('input', { hidden: true, type: 'file', accept: '.md', onchange: () => pick(input.files[0]) })
  return h('button.drop-md', { type: 'button', onclick: e => { if (e.target !== input) input.click() },
    ondragover: e => { e.preventDefault(); e.currentTarget.classList.add('over') },
    ondragleave: e => e.currentTarget.classList.remove('over'),
    ondrop: e => { e.preventDefault(); e.currentTarget.classList.remove('over'); pick(e.dataTransfer.files[0]) } }, input, ic('file-text'), label)
}
async function newVideo() {
  const { folder } = await call('/api/folder')
  const dir = h('input', { type: 'text', value: folder })
  let draft, r
  const body = [h('label', null, '文件夹', dir), h('p.mute.small', { style: 'margin:16px 0 6px' }, '大纲（选填）'), dropOutline(x => draft = x)]
  while (!r) { // 没建成就再打开，填好的还在
    if (!await ask('新建视频', body, '新建')) return
    r = await call('/api/new', { folder: dir.value, ...draft }).catch(e => toast(e.message, 7000))
  }
  list = null; location.hash = go(r.id, '大纲')
}

const pendingOutlines = new Set()
const flushOutlines = () => Promise.all([...pendingOutlines].map(save => save()))
addEventListener('pagehide', flushOutlines)
addEventListener('blur', flushOutlines)
document.addEventListener('visibilitychange', () => { if (document.hidden) flushOutlines() })
async function outlineAction(d, data) {
  const result = await call('/api/outline', { id: d.id, file: d.outline?.file, version: d.outline?.version, ...data })
  list = null
  await refresh(true)
  return result
}
async function buildChapters(d) {
  await flushOutlines()
  const fresh = await call('/api/video?id=' + encodeURIComponent(d.id))
  const rows = h('div.chs')
  const start = 1 + Math.max(-1, ...fresh.chapters.map(c => +(part(c.name).no || -1)))
  const number = () => [...rows.children].forEach((r, i) => r.firstChild.textContent = start + i)
  for (const p of fresh.outline?.parts || []) if (!p.chapter) {
    const row = h('div', null, h('span.mute.num'), h('input', { type: 'text', value: p.name, 'aria-label': '章节名' }),
      h('button.btn.icon', { type: 'button', 'aria-label': '去掉这一章', onclick: () => { row.remove(); number() } }, ic('x')))
    row.at = p.at; rows.append(row)
  }
  if (!rows.children.length) return toast(fresh.outline?.parts.length ? '章节都建好了' : '先写一节大纲吧')
  number()
  const lost = fresh.chapters.filter(c => !c.outline && !isFull(c))
  if (await ask('按大纲建章节文件夹', [lost.length > 0 && h('p.tip', { style: 'margin-bottom:12px' }, `「${lost.map(c => c.name).join('」「')}」还没对上大纲。要是只改过标题，先取消，在那一节上面选它，不用另建。`),
    h('p.mute.small', { style: 'margin-bottom:12px' }, '可以改名或去掉几章，已有的文件夹会保留。'), rows], '建文件夹'))
    await outlineAction(fresh, { action: 'build', rows: [...rows.children].map(r => ({ at: r.at, name: r.querySelector('input').value.trim() })) })
}
async function removeSection(d, p) {
  await flushOutlines()
  const { version } = await outlineAction(d, { action: 'edit', at: p.at, before: p.raw, text: '' })
  toast('删掉了一节，章节文件夹还在', 10000, { label: '撤销', run: attempt(() => outlineAction(d, { action: 'undo', version, at: p.at, raw: p.raw })) })
}
// 标题里的「四、」和文件夹的「4-」编号一样，就当作一对候选，点了按钮才真的接上
function byNumber(d) {
  const free = d.chapters.filter(c => !c.outline && !isFull(c))
  return d.outline.parts.filter(p => !p.chapter).flatMap(p => {
    const m = /^(?:([一二三四五六七八九十])|(\d+))\s*[、.．]/.exec(p.heading), no = m && (m[2] ? +m[2] : '一二三四五六七八九十'.indexOf(m[1]) + 1)
    const c = m && free.find(c => +part(c.name).no === no && part(c.name).no)
    return c ? [{ at: p.at, chapter: c.name, heading: p.heading }] : []
  })
}
async function linkByNumber(d, pairs) {
  await flushOutlines()
  if (!await ask('按编号接上？', [h('pre', null, pairs.map(x => `${x.heading}  →  ${x.chapter}`).join('\n'))], '接上')) return
  for (const { at, chapter } of pairs) await call('/api/outline', { id: d.id, file: d.outline.file, version: d.outline.version, action: 'link', at, chapter })
  list = null; await refresh(true); toast(`接上了 ${pairs.length} 节`)
}
// 这一节没对上章节：有落单的文件夹就让人选一下（多半是标题改过），没有就是还没建
function whichChapter(d, p) {
  const free = p.raw ? d.chapters.filter(c => !c.outline && !isFull(c)) : []
  if (!free.length) return '还没建章节'
  return h('select.which', { 'aria-label': '这一节是哪一章', onchange: attempt(async e => { await flushOutlines(); await outlineAction(d, { action: 'link', at: p.at, chapter: e.target.value }); toast('接上了') }) },
    h('option', { value: '' }, '没对上章节，选一下'), free.map(c => h('option', { value: c.name }, '就是 ' + c.name)))
}
// 点在排好版的哪个字上，就算出它在原文里的位置：看得见的字在原文里顺序不变，只是中间夹着 #、** 这些记号
function spotIn(box, raw, x, y) {
  const at = document.caretPositionFromPoint(x, y)
  if (!at || !box.contains(at.offsetNode)) return raw.length
  const before = document.createRange()
  before.setStart(box, 0); before.setEnd(at.offsetNode, at.offset)
  let i = 0
  for (const c of before.toString().replace(/\s/g, '')) { const n = raw.indexOf(c, i); if (n >= 0 && n - i < 300) i = n + 1 }
  if (!before.toString().trim()) i = raw.match(/^#* */)[0].length
  return i
}
function caretY(field) { // 输入框不告诉我们光标在多高，照着摆一份一样的量一下
  const s = getComputedStyle(field), dot = h('span', null, '|')
  const copy = h('div', { style: `position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;width:${field.clientWidth}px;font:${s.font};line-height:${s.lineHeight};letter-spacing:${s.letterSpacing}` }, field.value.slice(0, field.selectionStart), dot)
  document.body.append(copy)
  const y = dot.offsetTop + dot.offsetHeight / 2
  copy.remove()
  return field.getBoundingClientRect().top + y
}
function outlineSection(d, p, side = false) {
  const doc = d.outline, c = d.chapters.find(c => c.name === p.chapter)
  const status = h('span.small.mute', { role: 'status' })
  const box = h('div.script-text', { tabindex: 0, title: '点一下编辑', onclick: e => {
    if (e.target.closest('a,textarea') || !getSelection().isCollapsed) return // 在选字，不是要改
    const spot = spotIn(box, p.raw.replaceAll('\r\n', '\n'), e.clientX, e.clientY), f = edit()
    f.setSelectionRange(spot, spot)
    scrollBy(0, caretY(f) - e.clientY) // 刚点的那一行留在原来的高度
  },
    onkeydown: e => { if (e.target === box && e.key === 'Enter') { e.preventDefault(); edit() } } })
  const row = h('section.script-part', null, h('div.row.small.mute', null,
    side ? h('h3', null, ic('file-text'), ' 这一章的大纲') : c ? h('a.link', { href: go(d.id, c.name) }, c.name + ' · ' + STATE[c.state][0]) : whichChapter(d, p),
    h('span.grow'), status, !side && h('button.link.cut', { onclick: attempt(() => removeSection(d, p)) }, '删掉这一节')), box)
  const key = 'outline:' + JSON.stringify([d.id, doc.file, p.at])
  const show = text => box.replaceChildren(text ? mdBox(text.replaceAll('\r\n', '\n')) : '点一下写大纲')
  show(p.raw)
  function edit() {
    if (box.querySelector('textarea')) return
    const field = h('textarea', { rows: 1, 'aria-label': '编辑大纲', spellcheck: false })
    let before = p.raw, version = doc.version, timer, saving, composing = false, failed = false
    field.value = before
    field.style.minHeight = box.offsetHeight + 'px'
    box.replaceChildren(field); field.focus({ preventScroll: true })
    const value = () => field.value.replaceAll('\n', doc.eol)
    const remember = () => {
      try { localStorage.setItem(key, JSON.stringify({ before, text: value() })) } catch {}
    }
    function save() {
      clearTimeout(timer)
      if (saving) return saving
      if (composing || failed) return
      saving = write().finally(() => { saving = null })
      return saving
    }
    async function write() {
      try {
        while (before !== value()) {
          const text = value()
          status.textContent = '正在保存…'
          const body = JSON.stringify({ action: 'edit', id: d.id, file: doc.file, at: p.at, chapter: p.chapter, version, before, text })
          const r = await fetch('/api/outline', { method: 'POST', body, keepalive: new Blob([body]).size < 64000 })
          if (r.status === 409) {
            const current = (await call('/api/video?id=' + encodeURIComponent(d.id))).outline
            const other = current?.file === doc.file && current.parts.find(s => s.at === p.at)
            if (!other) throw new Error('这一节的位置变了，请先复制你写的内容')
            const choice = await compareOutline(value(), other.raw)
            if (!choice) throw new Error('两份都留着，请选一份')
            localStorage.setItem(key + ':另一份', choice === 'mine' ? other.raw : value())
            before = other.raw; version = current.version
            if (choice === 'file') field.value = before
            continue
          }
          if (!r.ok) throw new Error((await r.json()).error)
          version = (await r.json()).version
          before = text
          const shift = text.length - p.raw.length
          for (const s of doc.parts) if (s.at > p.at) s.at += shift
          p.raw = text; doc.version = version
          if (composing) return
        }
        localStorage.removeItem(key)
        status.textContent = '已保存'
        pendingOutlines.delete(save)
        if (!field.matches(':focus')) { show(before); refresh(true) }
      } catch (e) {
        failed = true; remember()
        status.replaceChildren('没存上 ', h('button.link', { onclick: () => { failed = false; save() } }, '重试'))
        toast(e.message, 7000)
      }
    }
    field.oncompositionstart = () => { composing = true; clearTimeout(timer) }
    field.oncompositionend = () => { composing = false; field.oninput() }
    field.oninput = () => {
      failed = false; pendingOutlines.add(save); remember()
      clearTimeout(timer); status.textContent = '待保存'
      if (!composing) timer = setTimeout(save, 800)
    }
    field.onkeydown = e => { if (e.key === 'Escape' && !composing && !e.isComposing) field.blur() }
    field.onblur = () => {
      if (saving) return
      if (pendingOutlines.has(save)) save()
      else show(before)
    }
    return field
  }
  const saved = localStorage.getItem(key)
  if (saved) {
    const draft = JSON.parse(saved)
    if (draft.text !== p.raw) row.append(h('button.btn', { onclick: () => { const f = edit(); if (f) { f.value = draft.text; f.oninput() } } }, '恢复上次没存上的文字'))
  }
  row.edit = edit
  return row
}
function compareOutline(mine, file) {
  const dlg = $('#dlg')
  return new Promise(resolve => {
    const option = (name, text, value) => h('div', null, h('pre', null, text), h('button.btn', { value }, name))
    dlg.replaceChildren(h('form.versus', { method: 'dialog' }, h('h2', null, '文件里也改了这一节'), option('留我写的', mine, 'mine'), option('用文件里的', file, 'file')))
    dlg.returnValue = ''; dlg.onclose = () => resolve(dlg.returnValue); dlg.showModal()
  })
}
function outlinePage(d) {
  if (!d.exists) return h('div.blank', null, '日期文件夹不在了')
  if (!d.outline) return h('section.panel', null, h('h2', null, '把大纲放进来'),
    h('p.mute', { style: 'margin:10px 0 20px' }, `把大纲存成 视频素材/${d.folder}/${d.folder}.md，放好后这里会自动更新。`),
    (d.candidates || []).map(file => h('div.row', { style: 'margin-bottom:12px' }, file, h('span.grow'), h('button.btn', { onclick: attempt(() => outlineAction(d, { action: 'choose', file })) }, '用这份'))),
    dropOutline(data => outlineAction(d, { action: 'create', ...data })),
    h('button.btn', { style: 'margin-top:16px', onclick: attempt(async () => { await outlineAction(d, { action: 'create', text: '' }); $('.script-part')?.edit() }) }, '从空白开始写'))
  const parts = d.outline.parts
  const add = attempt(async () => {
    await flushOutlines()
    await outlineAction(d, { action: 'add' })
    const last = $('.script-part:last-of-type')
    const f = last?.edit()
    if (f) { f.setSelectionRange(f.value.indexOf(' ') + 1, f.value.length); f.scrollIntoView({ block: 'nearest' }) }
  })
  const missing = parts.filter(p => !p.chapter).length, built = missing < parts.length, pairs = byNumber(d)
  return [h('div.row', null, h('h2', null, h('span.hl', null, d.outline.file)), h('span.small.mute', null, '点哪段改哪段，自动保存'), h('span.grow'),
    pairs.length > 1 && h('button.btn', { onclick: attempt(() => linkByNumber(d, pairs)) }, `按编号接上 ${pairs.length} 节`),
    missing > 0 && h('button.btn' + (built ? '' : '.hot'), { onclick: attempt(() => buildChapters(d)) }, built ? `补建 ${missing} 个章节文件夹` : '按大纲建章节文件夹')),
    h('div.panel.script', null, (parts.length ? parts : [{ at: 0, raw: '' }]).map(p => outlineSection(d, p)),
      h('button.btn', { onclick: add }, ic('plus'), '加一节'))]
}
