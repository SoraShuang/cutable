// 原片只用媒体自身的时钟。意见与草稿跟着文件走，不依赖剪辑工程。
const Raw = (() => {
  const drafts = new Map(), pending = new WeakSet()
  let current, serial = 0
  const typing = e => e.isComposing || e.keyCode === 229
  const tool = (icon,title,fn) => h('button', {title,'aria-label':title,onclick:attempt(fn)},ic(icon))
  async function remove(d,c,n) {
    const {token} = await writeRaw(d,c,'delete',{note:n.id,before:n.text})
    await refresh(true,true)
    toast(zh('已删除评论'),6000,{label:zh('撤销'),run:attempt(async () => {
      await writeRaw(d,c,'undo',{token})
      await refresh(true,true)
    })})
  }
  function missing(d,c) {
    const lost = c.rawInfo.notes.filter(n => n.missing)
    if (!lost.length) return null
    return h('details.raw-miss', null, h('summary', null, zh`原片未找到（${lost.length}）`),
      h('div.n-scroll', { style: 'padding:0' }, h('ol', null, lost.map(n => h('li', null,
        h('div.n-top', null, h('span.n-at.num', null, rawTime(n.at)), h('span.n-ver', null, n.file), h('span.grow'),
          h('div.n-tools', { style: 'opacity:1' }, h('button.bad', { type: 'button', title: zh('删除'), onclick: attempt(() => remove(d, c, n)) }, ic('trash')))),
        h('p', { translate: 'no' }, n.text))))))
  }

  function make(d,c,f,key) {
    const id = ++serial, audioOnly = f.kind === 'audio', off = new AbortController()
    let mounted = false
    const on = (el, types, fn) => types.split(' ').forEach(t => el.addEventListener(t, e => {
      if (root.isConnected) { mounted = true; fn(e) }
      else if (mounted) off.abort()
    }, { signal: off.signal }))
    const video = h('video.raw.big',{preload:'metadata',playsinline:true,src:src(f.path)+'&t='+encodeURIComponent(key)})
    const btn = (icon,title,fn,cls='') => h('button.p-btn'+cls,{type:'button',title,'aria-label':title,onclick:attempt(fn)},ic(icon))
    const sbtn = (icon,title,fn,cls='') => h('button.s-btn'+cls,{type:'button',title,'aria-label':title,onclick:fn},typeof icon === 'string' ? ic(icon) : icon)
    const toggle = () => video.paused ? play() : video.pause()
    const playBtn = btn('play',zh('播放'),toggle)
    const time = h('span.p-time.num'), chip = h('span.n-at.num'), marks = h('div.p-marks')
    const range = h('input',{type:'range',min:0,max:0,step:.01,value:0,'aria-label':zh('进度')})
    const line = h('div.p-line',null,h('div.p-track',null,h('i.p-done')),h('i.p-knob'),range,marks)
    const badge = h('span.raw-pill',{title:f.name},h('span',null,zh`原片 · ${f.name}`))
    const capTime = h('span.num'), capLead = document.createTextNode(zh('在 '))
    const cap = h('button.p-cap',{type:'button',hidden:audioOnly,onclick:e => { e.stopPropagation(); open() }},ic('message-circle'),h('span',null,capLead,capTime,zh(' 评论')))
    const box = h('textarea',{'data-raw-input':true,rows:1,maxlength:4000,placeholder:zh('写原片评论…（Enter 发送，Shift+Enter 换行）'),'aria-label':zh('原片评论')})
    const dockBtn = sbtn(dockIcon(),zh('移到画面上方 / 放回底部'),() => {
      morph?.finish()
      const top = say.classList.toggle('dock-top')
      dockBtn.title = dockBtn.ariaLabel = top ? zh('放回画面下方') : zh('移到画面上方')
    },'.s-dock')
    const closeBtn = sbtn('x',zh('收起 (Esc)'),() => close(),'.s-close')
    const go = h('button.s-go',{type:'button',title:zh('发送 (Enter)'),'aria-label':zh('发送'),onclick:send},sendIcon())
    dockBtn.hidden = closeBtn.hidden = audioOnly
    const body = h('div.s-in', null,
      h('div.s-top', null, box),
      h('div.s-bot', null, h('span.s-time-grp.num', null, ic('message-circle'), chip), !audioOnly && h('i.vr'), dockBtn, h('span.grow'), closeBtn, go))
    const say = h('div.p-say',{hidden:!audioOnly,onclick:e => e.stopPropagation(),onpointerdown:e => e.stopPropagation()},body)
    const vol = h('input',{type:'range',min:0,max:1,step:.05,'aria-label':zh('音量')})
    const mute = btn('volume-2',zh('静音'),() => { video.muted = !video.muted; if (!video.muted && !video.volume) video.volume=.5 })
    const rates = [1,1.25,1.5,2,.5]
    const speed = h('button.p-speed.num',{title:zh('倍速'),onclick:() => {
      video.playbackRate = rates[(rates.indexOf(video.playbackRate)+1)%rates.length]
      speed.textContent = video.playbackRate+'×'
    }},'1×')
    const full = btn('maximize',zh('全屏'),() => document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : root.requestFullscreen?.().catch(() => {}))
    const bar = h('div.p-bar',null,line,h('div.p-row',null,playBtn,
      btn('back-10',zh('退 10 秒'),()=>seek(video.currentTime-10),'.skip'),btn('ahead-10',zh('进 10 秒'),()=>seek(video.currentTime+10),'.skip'),
      h('span.p-vol',null,mute,vol),time,badge,h('div.p-mid'),speed,full))
    let notes = [], signature, editing, sending = false, dragging = false, chosen, opened = audioOnly, openedAt = 0, broken = false
    const onMediaClick = () => {
      if (broken || performance.now() - openedAt < 260) return
      if (!audioOnly && opened && !box.value.trim()) return close()
      if (document.activeElement !== document.body) document.activeElement?.blur()
      toggle()
    }
    const media = h('div.p-media',{onclick:onMediaClick},video,audioOnly && ic('music'))
    const stage = h('div.p-box',null,media,cap,say)
    const morph = audioOnly ? null : capMorph({ stage, cap, say, body })
    const root = h('section.player.raw-player' + (audioOnly ? '.audio-only' : ''), { 'data-keep': 'raw-' + id, 'aria-label': zh('原片') }, stage, bar)
    const scroll = h('div.n-scroll', { 'data-scroll': true })
    const panel = h('div.n-list', { 'data-keep': 'raw-notes-' + id }, scroll)
    const duration = () => Number.isFinite(video.duration) ? video.duration : 0
    const second = () => Math.floor(video.currentTime)
    let draft = drafts.get(key) || {text:'',at:0}
    box.value = draft.text
    const hideCap = () => cap.classList.remove('near')
    function syncOverlay(instant) {
      root.classList.toggle('writing', opened)
      if (audioOnly) {
        say.hidden = broken
        cap.hidden = true
      } else morph.to(broken ? 'none' : opened ? 'say' : 'cap', instant)
    }
    const early = () => unplaced(d.id, c.name) // 文件夹还没复制到这一章，后端先不收
    function open(quiet) {
      if (broken || box.disabled || early()) return
      openedAt = performance.now()
      video.pause(); opened = true
      if (draft.text) seek(draft.at)
      tick(); syncOverlay(!!quiet); hideCap()
      if (!quiet) {
        box.focus({preventScroll:true})
        if (stage.scrollTop || stage.scrollLeft) stage.scrollTop = stage.scrollLeft = 0
      }
    }
    function close() {
      if (audioOnly) return
      opened = false; box.blur(); tick(); syncOverlay()
    }
    on(stage, 'pointerenter pointermove', e => {
      if (audioOnly || broken || e.pointerType === 'touch' || opened || dragging) return
      const r = stage.getBoundingClientRect(), pad = cap.classList.contains('near') ? 24 : 0
      const half = Math.min(150, Math.max(120, r.width * .16))
      cap.classList.toggle('near', Math.abs(e.clientX - r.left - r.width / 2) <= half + pad && r.bottom - e.clientY <= 72 + pad)
    })
    on(stage, 'pointerleave pointercancel', hideCap)
    on(document, 'fullscreenchange', () => { morph?.finish(); hideCap() })
    on(window, 'resize', () => { morph?.finish(); hideCap() })
    on(window, 'blur scroll', hideCap)
    on(document, 'pointerdown', e => { if (!audioOnly && opened && !box.value.trim() && !root.contains(e.target)) close() })
    function play() {
      if (!audioOnly && opened) close()
      document.querySelectorAll('video,audio').forEach(m => { if (m !== video) m.pause() })
      video.play().catch(() => {})
    }
    function seek(at) {
      if (duration()) video.currentTime = Math.max(0,Math.min(at,duration()))
      tick()
    }
    function tick() {
      const t = video.currentTime, end = duration()
      const label = rawTime(t)+' / '+rawTime(end)
      if (time.textContent !== label) time.replaceChildren(h('b',null,rawTime(t)),' / '+rawTime(end))
      range.max = end
      range.value = t
      line.style.setProperty('--at',end ? t/end : 0)
      const hasDraft = !!draft.text.trim()
      const atSec = hasDraft ? draft.at : second()
      const at = zh`原片 · ${rawTime(atSec)}`
      if (chip.textContent !== at) chip.textContent = at
      capTime.textContent = rawTime(atSec)
      capLead.data = hasDraft && !sending ? zh('继续在 ') : zh('在 ')
      cap.classList.toggle('kept', hasDraft && !sending)
      cap.disabled = early(); cap.title = early() ? zh('还在复制') : ''
      go.disabled = early() || sending || pending.has(draft) || box.disabled || !end || !box.value.trim()
    }
    function face(button,icon,title) {
      button.title = title
      button.setAttribute('aria-label',title)
      button.replaceChildren(ic(icon))
    }
    function volume() {
      const level = video.muted ? 0 : video.volume
      vol.value = level
      vol.style.setProperty('--p',level*100+'%')
      face(mute,level?'volume-2':'volume-x',level?zh('静音'):zh('打开声音'))
    }
    vol.oninput = () => {video.volume = +vol.value; video.muted = !video.volume}
    video.onvolumechange = volume
    video.volume = Number(localStorage.volume ?? 1)
    video.onpause = () => face(playBtn,'play',zh('播放'))
    video.onplay = () => { if (!audioOnly && opened) close(); face(playBtn,'pause',zh('暂停')) }
    video.ontimeupdate = tick
    video.ondurationchange = () => {tick(); markers()}
    video.onloadedmetadata = () => {
      // 只预载元数据时，WebKit 要定位一次才会解出开头的画面。
      if (video.videoWidth && video.videoHeight) stage.classList.toggle('bars', Math.abs(video.videoWidth / video.videoHeight - 16 / 9) > .02)
      box.disabled = audioOnly && early()
      if (draft.text || video.readyState === 1) seek(draft.text ? draft.at : 0)
      syncOverlay(); tick()
    }
    video.onerror = () => {
      broken = true
      video.pause()
      box.disabled = go.disabled = true
      range.disabled = playBtn.disabled = true
      opened = false
      media.onclick = null
      media.replaceChildren(h('div.p-missing',null,zh('浏览器无法播放'),h('button.btn',{onclick:reveal(f.path)},ic('folder'),zh('在访达显示'))))
      syncOverlay(true)
    }
    let dragX = null, dragId = null
    range.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return
      dragging = true; dragX = e.clientX; dragId = e.pointerId; video.pause()
      try { range.setPointerCapture(e.pointerId) } catch {}
    }
    range.onpointerup = e => {
      if (e.pointerId !== dragId) return
      const start = dragX; dragX = null; dragId = null; dragging = false
      if (start == null || Math.abs(e.clientX - start) < 3) return
      const end = duration(), rect = line.getBoundingClientRect()
      if (!end || !rect.width) return
      const dest = Math.min(end, Math.max(0, (e.clientX - rect.left) / rect.width * end))
      if (Math.abs(+range.value - dest) > .08) seek(dest)
    }
    range.onlostpointercapture = range.onpointercancel = e => { if (e.pointerId === dragId) { dragging = false; dragX = null; dragId = null } }
    range.onblur = () => { dragging = false; dragX = null; dragId = null }
    range.oninput = () => {video.pause(); seek(+range.value)}
    root.onfullscreenchange = () => document.fullscreenElement ? face(full,'minimize',zh('退出全屏')) : face(full,'maximize',zh('全屏'))
    root.onmousedown = e => { if (e.target.closest('button')) e.preventDefault() }
    box.disabled = !video.readyState
    on(window, 'copies', () => { if (audioOnly && !broken && video.readyState) box.disabled = early(); tick() })
    box.onfocus = () => video.pause()
    box.oninput = () => {
      video.pause()
      draft = {at:draft.text ? draft.at : second(), text:box.value}
      if (draft.text) drafts.set(key,draft)
      else drafts.delete(key)
      tick()
    }
    box.onkeydown = e => {
      if (typing(e)) return
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go.click() }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); audioOnly ? box.blur() : close() }
    }
    async function send() {
      if (go.disabled || pending.has(draft)) return
      sending = go.disabled = true
      box.readOnly = true
      const sent = draft
      pending.add(sent)
      try {
        const {id} = await writeRaw(d,c,'add',{file:f.name,fileId:f.fileId,size:f.size,mtimeMs:f.mtimeMs,at:draft.at,text:draft.text})
        if (!audioOnly) morph.snap({ text: 0 })
        if (drafts.get(key) === sent) {
          drafts.delete(key)
          if (current?.key===key) current.clear()
        }
        chosen = id
        if (!audioOnly) close()
        await refresh(true,true)
        if (root.isConnected) show(id)
      } finally {
        pending.delete(sent)
        sending = box.readOnly = false
        if (current?.key===key) current.tick()
      }
    }
    function show(id) {
      for (const el of scroll.querySelectorAll('li')) {
        el.classList.toggle('on',el.dataset.note === id)
        if (el.dataset.note !== id) continue
        const a = el.getBoundingClientRect(), b = scroll.getBoundingClientRect()
        if (a.top < b.top || a.bottom > b.bottom) scroll.scrollTop += a.top-b.top-4
      }
    }
    function jump(n) {
      video.pause()
      seek(n.at)
      show(chosen = n.id)
      seePlayer()
    }
    function markers() {
      const groups = new Map()
      for (const n of notes) {
        if (!groups.has(n.at)) groups.set(n.at,[])
        groups.get(n.at).push(n)
      }
      marks.replaceChildren(...(duration() ? [...groups].map(([at,group]) =>
        h('button'+(group.length>1?'.many':''),{title:rawTime(at),'data-raw-at':at,style:'--x:'+Math.min(1,at/duration()),
          onclick:()=>jump(group[(group.findIndex(n=>n.id===chosen)+1)%group.length])})) : []))
    }
    function edit(n,body) {
      if (editing) return
      const field = editing = h('textarea',{rows:2,maxlength:4000,'aria-label':zh('改文字')},n.text)
      body.replaceWith(field)
      field.focus({preventScroll:true})
      function close() { field.onblur=null; editing=null; field.replaceWith(body) }
      const save = attempt(async () => {
        if (field.readOnly) return
        const text = field.value.trim()
        if (!text || text === n.text) return close()
        field.readOnly = true
        try {
          await writeRaw(d,c,'edit',{note:n.id,before:n.text,text})
          close()
          await refresh(true,true)
        } finally { field.readOnly = false }
      })
      field.onblur = save
      field.onkeydown = e => {
        if (typing(e) || field.readOnly) return
        if (e.key==='Escape') close()
        if (e.key==='Enter' && !e.shiftKey) {e.preventDefault(); save()}
      }
    }
    function card(n) {
      const body = h('p',{translate:'no'},n.text)
      return h('li.here',{'data-note':n.id,onclick:e => {if (!e.target.closest('button,textarea')) jump(n)}},
        h('div.n-top',null,h('button.n-at.num',{'data-raw-at':n.at,onclick:()=>jump(n)},rawTime(n.at)),h('span.grow'),
          h('span.n-tools',null,tool('pencil',zh('改文字'),()=>edit(n,body)),tool('trash',zh('删除'),()=>remove(d,c,n)))),body)
    }
    function sync(c,p,choose) {
      badge.querySelector('button')?.remove()
      const latest = p?.versions?.[0]
      if (latest) badge.append(h('button',{onclick:()=>choose(null,latest.v)},latest.v==='unsaved'?zh('回未存'):zh`回 ${V(latest.v)}`))
      const sig = JSON.stringify(c.rawInfo.notes)
      if (signature !== sig && !editing) {
        signature = sig
        notes = c.rawInfo.notes.filter(n=>!n.missing && n.file===f.name).sort((a,b)=>a.at-b.at)
        const y = scroll.scrollTop, lost = missing(d,c)
        scroll.replaceChildren(notes.length ? h('ol',null,notes.map(card)) : h('p.side-empty.mute.small',null,zh('还没有评论')))
        if (lost) scroll.append(lost)
        scroll.scrollTop = y
        markers()
      }
      const count = notes.length, chatting = chatOn(d, c), num = count > 0 && h('span.count.blue.num', null, String(count))
      const topside = h('div.topside.row', null,
        Chat.has() ? [tabBtn('raw', !chatting, 'message-circle', zh('原片评论'), num), chatTab(d, c, chatting)] : [h('h3', null, zh('原片评论')), num],
        h('span.grow'),
        h('button.icon.side-toggle', { type: 'button', onclick: toggleSide }, ic('panel-right')))
      const sideCol = h('aside.inspector.side-col.raw-side', { 'data-tab': chatting ? 'chat' : 'raw', 'data-ck': key, 'data-unit': unitKey(d, c) },
        h('div.side-mini', { 'aria-label': zh('原片评论数') }, h('span.side-stat', { title: zh('原片评论') }, ic('message-circle'), count > 0 && h('span.count.blue.num', null, String(count))), chatStat(d, c)),
        h('div.side-body', null, h('div.side-pane', { 'data-pane': 'raw', 'data-off': chatting ? '' : null }, panel.isConnected ? placeholder(panel) : panel),
          chatPane(d, c, chatting)))
      return [topside, sideCol]
    }
    syncOverlay(true); tick(); volume()
    const clear = () => { draft = {text:'',at:0}; box.value = ''; tick() }
    return {root,key,play,toggle,open,close,box,video,sync,clear,tick,busy:()=>editing || sending || dragging || (!audioOnly && opened) || document.activeElement===box || document.fullscreenElement===root}
  }
  function placeholder(el) {return h('div',{'data-keep':el.dataset.keep,'data-same':true})}
  document.addEventListener('keydown',e => {
    if (!current?.root.isConnected || typing(e) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey ||
        e.target.closest?.('input,textarea,button,select,a,summary,[contenteditable]') || $('dialog[open],#menu:popover-open,#ch-menu:popover-open') ||
        [...document.querySelectorAll('video,audio')].some(m=>m!==current.video && !m.paused)) return
    if (e.key==='Escape') { current.close(); return }
    if (e.key===' ' || e.code==='KeyC') {
      e.preventDefault()
      if (!e.repeat) e.key===' ' ? current.toggle() : current.open()
    }
  })
  return {
    mount(d, c, f, p, choose) {
      const key = JSON.stringify([d.id, c.name, f.path, f.fileId, f.size, f.mtimeMs])
      if (!current?.root.isConnected || current.key !== key) current = make(d, c, f, key)
      const [topside, sideCol] = current.sync(c, p, choose)
      return [current.root.isConnected ? placeholder(current.root) : current.root, topside, sideCol]
    },
    play:()=>current?.play(),
    busy:()=>current?.root.isConnected && current.busy(),
    missing,
    remap(id, pairs) {
      if (!pairs?.length || !drafts.size) return
      const next = []
      for (const [k, v] of drafts) {
        try {
          const a = JSON.parse(k)
          if (a[0] === id) {
            const byName = pairs.find(x => x.from === a[1])
            const byPath = typeof a[2] === 'string' && pairs.find(x => x.oldDir && (a[2] === x.oldDir || a[2].startsWith(x.oldDir + '/')))
            if ((byName && !byName.to) || (byPath && !byPath.newDir)) continue
            if (byName) a[1] = byName.to
            if (byPath) a[2] = byPath.newDir + a[2].slice(byPath.oldDir.length)
            next.push([JSON.stringify(a), v]); continue
          }
        } catch {}
        next.push([k, v])
      }
      drafts.clear()
      for (const [k, v] of next) drafts.set(k, v)
    },
  }
})()
