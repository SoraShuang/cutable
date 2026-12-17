// 风格面板：示例文字、配色、背景、卡片、字体配对。面板和选项是普通元素，玻璃只用在控件上。
import { useEffect, useRef, useState } from 'react';

import { GlassButton, GlassTabs } from '@/components/liquid-glass';
import { Switch } from '@/components/liquid-glass/controls/Switch';

import { backgrounds, cards, defaults, describe, footage, loadPairingCss, palettes, stack } from '../js/style.js';
import { clearFootage, loadFootage, pairings, setStyle, useStyle } from './lib/style';

const ACCENT = '#e9b44c';
// 强调色的常备选项：白、黑，加几个在实拍上压得住的亮色
const ACCENTS = ['#ffffff', '#f2a93b', '#ffd84a', '#ff7a66', '#e5432f', '#c8f031', '#5fe3b0', '#39c6e8', '#4d8dff', '#141414'];
const KINDS: [string, string][] = [['all', '全部'], ['hand', '手写'], ['serif', '衬线'], ['sans', '无衬线'], ['display', '展示体'], ['mono', '等宽'], ['harmony', '鸿蒙']];
const kinds = KINDS.filter(([id]) => id === 'all' || pairings.some((p) => p.kind === id));

/** 字体配对的预览卡片：滚动到视野里才去取它的字体。 */
function Pair({ p, index, active }: { p: any; index: number; active: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      loadPairingCss(p);
    }, { rootMargin: '300px' });
    seen.observe(ref.current!);
    return () => seen.disconnect();
  }, [p]);
  return (
    <button ref={ref} className={`opt pair ${active ? 'on' : ''}`} aria-pressed={active} onClick={() => setStyle({ pairing: p.id })}>
      <div className="pair-sample" style={{ fontFamily: stack(p, 'display'), fontWeight: p.display.weight ?? 400 }}>Aa 图形库 2026</div>
      <div className="pair-body" style={{ fontFamily: stack(p, 'text') }}>说明文字 Caption text 0.09%</div>
      <div className="pair-meta"><strong>{String(index + 1).padStart(2, '0')} {p.name}</strong><span>{p.vibe}</span></div>
      <div className="pair-fonts">{p.display.en} · {p.display.zh} / {p.text.en}</div>
    </button>
  );
}

/** 口播叠加的专属设置：画面是自己拍的，所以只定字色和强调色。 */
function OverlayStyle({ style }: { style: any }) {
  const file = useRef<HTMLInputElement>(null);
  const picks: string[] = style.oPicks ?? [];
  const scene = style.oScene === 'image' && !footage.url ? 'dark' : style.oScene;
  const Dot = ({ c }: { c: string }) => (
    <button className={`dot ${style.oAccent === c ? 'on' : ''}`} style={{ background: c }} aria-label={`强调色 ${c}`} aria-pressed={style.oAccent === c} onClick={() => setStyle({ oAccent: c })} />
  );
  return (
    <>
      <section>
        <h3 className="sec-title">实拍画面</h3>
        <GlassTabs aria-label="预览用的实拍画面" value={scene}
          onValueChange={(v) => { if (v === 'image') { if (footage.url) setStyle({ oScene: 'image' }); else file.current!.click(); } else setStyle({ oScene: v, oInk: v === 'light' ? 'dark' : 'light' }); }}
          options={[{ value: 'dark', label: '深色占位' }, { value: 'light', label: '亮色占位' }, { value: 'image', label: footage.url ? '我的画面' : '放一帧…' }]} />
        <input ref={file} type="file" accept="image/*" hidden
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) loadFootage(f); }} />
        <p className="mt-2 text-xs leading-relaxed text-ink-3">
          {scene === 'image'
            ? <>已按这帧画面选好字色。<button className="link" onClick={() => file.current!.click()}>换一帧</button> · <button className="link" onClick={clearFootage}>移除</button></>
            : '放一帧你拍的画面（截图即可），字色和强调色就能对着真实背景来定。画面只留在本机浏览器里。'}
        </p>
        <div className="row-switch mt-3"><Switch size="sm" color={ACCENT} labelSide="left" label="显示画面（关掉即导出用的透明底）" checked={style.cam} onChange={(v) => setStyle({ cam: v })} /></div>
      </section>

      <section>
        <h3 className="sec-title">文字</h3>
        <GlassTabs aria-label="文字颜色" value={style.oInk} onValueChange={(v) => setStyle({ oInk: v })}
          options={[{ value: 'light', label: '亮字（暗背景）' }, { value: 'dark', label: '暗字（亮背景）' }]} />
      </section>

      <section>
        <h3 className="sec-title">强调色</h3>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENTS.map((c) => <Dot key={c} c={c} />)}
          <label className="dot pick" title="自选颜色" style={{ background: ACCENTS.includes(style.oAccent) || picks.includes(style.oAccent) ? undefined : style.oAccent }}>
            <input type="color" value={style.oAccent} onChange={(e) => setStyle({ oAccent: e.target.value })} aria-label="自选强调色" />
          </label>
        </div>
        {picks.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2">
            <span className="text-xs text-ink-3">画面里的颜色</span>
            {picks.map((c) => <Dot key={c} c={c} />)}
          </div>
        )}
      </section>
    </>
  );
}

export function Inspector({ overlay = false, carded = false }: { overlay?: boolean; carded?: boolean }) {
  const { style } = useStyle();
  const [kind, setKind] = useState('all');
  const [copied, setCopied] = useState('');

  const copy = async () => {
    try { await navigator.clipboard.writeText(`${describe(pairings, overlay)}\n${JSON.stringify(style)}`); setCopied('已复制'); }
    catch { setCopied('复制失败'); }
    setTimeout(() => setCopied(''), 1400);
  };

  return (
    <>
      <div className="scroll min-h-0 flex-1 space-y-5 px-4 pb-4 pt-1">
        <section>
          <h3 className="sec-title">示例文字</h3>
          <GlassTabs aria-label="示例文字的语言" value={style.lang} onValueChange={(v) => setStyle({ lang: v })}
            options={[{ value: 'en', label: 'English' }, { value: 'zh', label: '中文' }]} />
        </section>

        {overlay ? <OverlayStyle style={style} /> : <>
        <section>
          <h3 className="sec-title">配色</h3>
          <div className="grid grid-cols-3 gap-1.5">
            {palettes.map((p: any) => (
              <button key={p.id} className={`opt swatch ${style.palette === p.id ? 'on' : ''}`} aria-pressed={style.palette === p.id} title={p.note} onClick={() => setStyle({ palette: p.id })}>
                <i style={{ background: p.swatch[0] }}><b style={{ background: p.swatch[1] }} /><b style={{ background: p.swatch[2] }} /></i>
                <span>{p.name}</span>
              </button>
            ))}
          </div>
        </section>

        <section>
          <h3 className="sec-title">背景</h3>
          <GlassTabs aria-label="背景" value={style.bg} onValueChange={(v) => setStyle({ bg: v })}
            options={backgrounds.map((b: any) => ({ value: b.id, label: b.name }))} />
          <div className="mt-3 space-y-2.5">
            <div className="row-switch"><Switch size="sm" color={ACCENT} labelSide="left" label="叠加颗粒" checked={style.grain} onChange={(v) => setStyle({ grain: v })} /></div>
            <div className="row-switch"><Switch size="sm" color={ACCENT} labelSide="left" label="人脸窗位" checked={style.cam} onChange={(v) => setStyle({ cam: v })} /></div>
          </div>
        </section>

        {/* 只有原片复刻的那几个图形还带卡片 */}
        {carded && <section>
          <h3 className="sec-title">卡片</h3>
          <div className="grid grid-cols-3 gap-1.5">
            {cards.map((c: any) => (
              <button key={c.id} className={`opt ${style.card === c.id ? 'on' : ''}`} aria-pressed={style.card === c.id} title={c.note} onClick={() => setStyle({ card: c.id })}>{c.name}</button>
            ))}
          </div>
        </section>}

        </>}

        <section>
          <h3 className="sec-title">字体配对</h3>
          <div className="mb-2.5 flex flex-wrap gap-1.5">
            {kinds.map(([id, name]) => (
              <button key={id} className={`opt chip ${kind === id ? 'on' : ''}`} aria-pressed={kind === id} onClick={() => setKind(id)}>{name}</button>
            ))}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {pairings.map((p, i) => (kind === 'all' || p.kind === kind) && <Pair key={p.id} p={p} index={i} active={style.pairing === p.id} />)}
          </div>
        </section>
      </div>

      <footer className="border-t border-line px-4 pb-4 pt-3">
        <p className="mb-2.5 text-xs text-ink-2">{describe(pairings, overlay)}</p>
        <div className="flex gap-2">
          <GlassButton size="sm" material="tinted" className="flex-1 bg-accent text-black" onClick={copy}>{copied || '复制当前风格'}</GlassButton>
          <GlassButton size="sm" tint={0.2} className="flex-1" onClick={() => setStyle({ ...defaults, lang: style.lang })}>恢复原片</GlassButton>
        </div>
      </footer>
    </>
  );
}
