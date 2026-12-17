// 图形库外壳：左边图形库（缩略图），中间舞台和播放条，右边风格面板。
import { useEffect, useRef, useState } from 'react';

import { GlassTabs } from '@/components/liquid-glass';
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider';

import { FPS, fitAll } from '../js/engine.js';
import { applyStyle } from '../js/style.js';
import { Inspector } from './Inspector';
import { Library } from './Library';
import { Transport } from './Transport';
import { player, render, restart, seek, step, toggle } from './lib/player';
import { ambient, graphics, isOverlay, loadFootage, pairings, propsOf, setStyle, useStyle } from './lib/style';

const ACCENT = '#e9b44c';
const WIDE = '(min-width: 1180px)';
const TAB_KEY = 'graphics-library-tab';
const COMPARE = [{ value: 'off', label: '关' }, { value: 'overlay', label: '叠加' }, { value: 'wipe', label: '擦除' }, { value: 'ref', label: '原帧' }];
const byId = (id: string) => graphics.find((g: any) => g.id === id) ?? graphics[0];

function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const f = () => setOn(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [query]);
  return on;
}

export function App() {
  const { version } = useStyle();
  const [id, setId] = useState(() => byId(location.hash.slice(1)).id);
  const [compare, setCompare] = useState('off');
  const [mix, setMix] = useState(50);
  const [tab, setTab] = useState(() => { try { return localStorage.getItem(TAB_KEY) || 'list'; } catch { return 'list'; } });
  const wide = useMedia(WIDE);
  const stage = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);

  const g = byId(id);
  const mode = g.ref ? compare : 'off'; // 只有复刻的图形有原帧可比
  const live = useRef({ g, mode });
  live.current = { g, mode };

  // 换图形：对比模式下停在原片那一帧，否则从头播放
  useEffect(() => {
    player.g = g;
    if (location.hash.slice(1) !== g.id) history.replaceState(null, '', `#${g.id}`);
    if (live.current.mode !== 'off') { player.playing = false; player.t = g.ref.t; }
    else { player.t = 0; player.playing = true; }
  }, [g]);

  // 图形或风格变了（包括字体刚加载完）就重建舞台
  useEffect(() => {
    applyStyle(stage.current, pairings);
    player.update = g.build(svg.current, propsOf(g));
    fitAll(svg.current);
    render();
  }, [g, version]);

  const changeCompare = (next: string) => {
    setCompare(next);
    if (next !== 'off' && g.ref) seek(g.ref.t);
  };
  const changeTab = (next: string) => {
    setTab(next);
    try { localStorage.setItem(TAB_KEY, next); } catch { /* 忽略 */ }
  };

  useEffect(() => {
    const onHash = () => setId(byId(location.hash.slice(1)).id);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof Element ? e.target : document.body;
      if (el.matches('input, select, textarea, [role="slider"]')) return;
      const i = graphics.indexOf(live.current.g);
      if (e.key === ' ') { if (el.matches('button, [role="switch"], [role="radio"], [role="tab"]')) return; e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight') { if (el.closest('[role="toolbar"], [role="radiogroup"], [role="tablist"]')) return; e.preventDefault(); step(1); }
      else if (e.key === 'ArrowLeft') { if (el.closest('[role="toolbar"], [role="radiogroup"], [role="tablist"]')) return; e.preventDefault(); step(-1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setId(graphics[(i + 1) % graphics.length].id); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setId(graphics[(i - 1 + graphics.length) % graphics.length].id); }
      else if (e.key === 'r' || e.key === 'R') { if (!e.metaKey && !e.ctrlKey) restart(); }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    // 调试 / 导出接口
    (window as any).GL = {
      graphics, pairings, state: player, select: setId, seek, setCompare: changeCompare, setStyle, loadFootage, setTab: changeTab,
      /** 校准：列出每段带 data-fit 的文字的实际宽度、目标宽度和建议字号。 */
      calibrate() {
        return [...svg.current!.querySelectorAll<SVGTextElement>('text[data-fit]')].map((n) => {
          const w = n.getComputedTextLength(), fit = Number(n.dataset.fit), size = Number(n.getAttribute('font-size'));
          return { text: n.textContent, w: +w.toFixed(1), fit, size, suggest: +(size * fit / w).toFixed(1) };
        });
      },
    };
    return () => { window.removeEventListener('hashchange', onHash); window.removeEventListener('keydown', onKey); };
  }, []);

  const showStyle = !wide && tab === 'style';

  return (
    <div className="app grid h-dvh gap-3 p-3" style={{ gridTemplateColumns: wide ? '300px minmax(0, 1fr) 332px' : '300px minmax(0, 1fr)', ['--amb' as any]: ambient(isOverlay(g)) }}>
      <aside className="panel flex min-h-0 flex-col">
        <header className="flex items-center justify-between gap-2 px-4 pb-2 pt-4">
          <div>
            <h1 className="text-[17px] font-semibold leading-tight">图形库</h1>
            <p className="text-xs text-ink-3">{graphics.length} 个图形 · 悬停预览</p>
          </div>
          {!wide && (
            <GlassTabs aria-label="侧栏内容" size="sm" value={tab} onValueChange={changeTab}
              options={[{ value: 'list', label: '图形' }, { value: 'style', label: '风格' }]} />
          )}
        </header>
        {showStyle ? <Inspector overlay={isOverlay(g)} carded={!!g.ref} /> : <Library activeId={g.id} version={version} onSelect={setId} />}
      </aside>

      <main className="flex min-h-0 min-w-0 flex-col gap-3 px-2 py-1">
        <header className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-lg font-semibold">{g.name}</h2>
              <span className="text-[13px] text-ink-3">{g.en}</span>
              <span className="rounded-full border border-line px-2 py-px text-[11px] text-ink-2">{g.category}</span>
            </div>
            {g.notes && <p className="text-[12.5px] text-ink-3">{g.notes}</p>}
          </div>
          {g.ref && (
            <div className="flex items-center gap-3">
              {(mode === 'overlay' || mode === 'wipe') && (
                <div className="w-28" aria-label="对比程度">
                  <RangeSlider label="" showValue={false} size="sm" color={ACCENT} value={mix} onChange={setMix} />
                </div>
              )}
              <span className="text-xs text-ink-3">对比原帧</span>
              <GlassTabs aria-label="与原帧对比" value={compare} onValueChange={changeCompare} options={COMPARE} />
            </div>
          )}
        </header>

        <div className="grid min-h-0 flex-1 place-items-center [container-type:size]">
          <div className="frame checker">
            <div ref={stage} className="stage" id="stage">
              <svg ref={svg} id="svg" xmlns="http://www.w3.org/2000/svg" role="img" aria-label={`${g.name}（${g.en}）`} />
              {g.ref && mode !== 'off' && (
                <img id="ref" alt="原片参考帧" src={g.ref.src}
                  style={{ opacity: mode === 'overlay' ? mix / 100 : 1, clipPath: mode === 'wipe' ? `inset(0 0 0 ${mix}%)` : 'none' }} />
              )}
              {mode === 'wipe' && <div id="wipe-line" style={{ left: `${mix}%` }} />}
            </div>
          </div>
        </div>

        <Transport />
      </main>

      {wide && (
        <aside className="panel flex min-h-0 flex-col">
          <header className="px-4 pb-2 pt-4">
            <h2 className="text-[17px] font-semibold leading-tight">风格</h2>
            <p className="text-xs text-ink-3">改动立刻作用到所有图形</p>
          </header>
          <Inspector overlay={isOverlay(g)} carded={!!g.ref} />
        </aside>
      )}
    </div>
  );
}
