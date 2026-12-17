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
  if (r.back) toast(`${dir.value} 的文件夹还在，把原来的卡片放回来了` + (r.kept ? '。里面已经有大纲，新拖的没有放进去' : ''), 9000)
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
// 编辑器第一次用到才加载；鼠标移到大纲上就先去拿，点下去不用等
let editorCode
const loadEditor = () => editorCode ??= import('/editor.js').catch(() => { editorCode = null; throw new Error('编辑器没加载出来，再点一次试试') })
function outlineSection(d, p, side = false) {
  const doc = d.outline, c = d.chapters.find(c => c.name === p.chapter)
  const status = h('span.small.mute', { role: 'status' })
  let field // 正在编辑时的编辑器
  const box = h('div.script-text', { tabindex: 0, title: '点一下编辑', onclick: attempt(async e => {
    if (field || e.target.closest('a') || !getSelection().isCollapsed) return // 在选字，不是要改
    await edit(e.clientX, e.clientY)
  }),
    onpointerenter: () => loadEditor().catch(() => {}), onfocus: () => loadEditor().catch(() => {}),
    onkeydown: attempt(async e => { if (e.target === box && e.key === 'Enter') { e.preventDefault(); await edit() } }) })
  const row = h('section.script-part', null, h('div.row.small.mute', null,
    side ? h('h3', null, ic('file-text'), ' 这一章的大纲') : c ? h('a.link', { href: go(d.id, c.name) }, c.name + ' · ' + STATE[c.state][0]) : whichChapter(d, p),
    h('span.grow'), status, !side && h('button.link.cut', { onclick: attempt(() => removeSection(d, p)) }, '删掉这一节')), box)
  const key = 'outline:' + JSON.stringify([d.id, doc.file, p.at])
  const show = text => {
    const f = field, at = f?.spot(); field = null
    if (f) f.onblur = null
    box.tabIndex = 0; box.style.minHeight = ''; box.replaceChildren(text ? mdBox(text.replaceAll('\r\n', '\n')) : '点一下写大纲'); f?.close()
    const line = at && [...box.querySelectorAll('.ln')].find(l => l.row === at.row) // 很长的大纲，编辑时上面没画出来的高度是估的，退出来别让眼前的字挪走
    if (line) scrollBy({ top: line.getBoundingClientRect().top - at.top, behavior: 'instant' })
  }
  show(p.raw)
  async function edit(x, y) { // x、y：点在哪，光标就落在哪
    const { openEditor } = await loadEditor()
    if (field || !box.isConnected) return field
    const f = field = openEditor(p.raw, '编辑大纲')
    const line = x != null && [...box.querySelectorAll('.ln')].findLast((l, i) => !i || l.getBoundingClientRect().top <= y), top = line && line.getBoundingClientRect().top
    let before = p.raw, version = doc.version, timer, saving, composing = false, failed = false
    box.style.minHeight = box.getBoundingClientRect().height + 'px' // 还没量好高度的时候，页面别缩回去
    box.tabIndex = -1; box.replaceChildren(f.dom)
    if (line) f.startAt(line.row, top, x, y)
    f.focus()
    const value = () => f.value.replaceAll('\n', doc.eol)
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
            if (choice === 'file') f.value = before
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
        if (!f.focused) { show(before); refresh(true) }
      } catch (e) {
        failed = true; remember()
        status.replaceChildren('没存上 ', h('button.link', { onclick: () => { failed = false; save() } }, '重试'))
        toast(e.message, 7000)
      }
    }
    f.dom.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer) })
    f.dom.addEventListener('compositionend', () => { composing = false; if (value() !== before) f.oninput() })
    f.oninput = () => {
      failed = false; pendingOutlines.add(save); remember()
      clearTimeout(timer); status.textContent = '待保存'
      if (!composing) timer = setTimeout(save, 800)
    }
    f.onescape = () => f.blur()
    f.onblur = () => {
      if (f.focused) { if (pendingOutlines.has(save)) save(); return } // 只是切到别的窗口：存一下，光标留着
      if (saving) return
      if (pendingOutlines.has(save)) save()
      else show(before)
    }
    return f
  }
  const saved = localStorage.getItem(key)
  if (saved) {
    const draft = JSON.parse(saved)
    if (draft.text !== p.raw) row.append(h('button.btn', { onclick: attempt(async () => { const f = await edit(); if (f) { f.value = draft.text; f.oninput() } }) }, '恢复上次没存上的文字'))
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
    h('button.btn', { style: 'margin-top:16px', onclick: attempt(async () => { await outlineAction(d, { action: 'create', text: '' }); await $('.script-part')?.edit() }) }, '从空白开始写'))
  const parts = d.outline.parts
  const add = attempt(async () => {
    await flushOutlines()
    await outlineAction(d, { action: 'add' })
    const last = $('.script-part:last-of-type')
    const f = await last?.edit()
    if (f) { f.setSelectionRange(f.value.indexOf(' ') + 1, f.value.length); last.scrollIntoView({ block: 'nearest' }) }
  })
  const missing = parts.filter(p => !p.chapter).length, built = missing < parts.length, pairs = byNumber(d)
  return [h('div.row', null, h('h2', null, h('span.hl', null, d.outline.file)), h('span.small.mute', null, '点哪段改哪段，自动保存'), h('span.grow'),
    pairs.length > 1 && h('button.btn', { onclick: attempt(() => linkByNumber(d, pairs)) }, `按编号接上 ${pairs.length} 节`),
    missing > 0 && h('button.btn' + (built ? '' : '.hot'), { onclick: attempt(() => buildChapters(d)) }, built ? `补建 ${missing} 个章节文件夹` : '按大纲建章节文件夹')),
    h('div.panel.script', null, (parts.length ? parts : [{ at: 0, raw: '' }]).map(p => outlineSection(d, p)),
      h('button.btn', { onclick: add }, ic('plus'), '加一节'))]
}
