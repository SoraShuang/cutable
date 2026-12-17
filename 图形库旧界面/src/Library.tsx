// 图形库：按分类排的缩略图，鼠标移上去就播放这个图形。
import { useEffect, useRef } from 'react';

import { fitAll } from '../js/engine.js';
import { applyStyle } from '../js/style.js';
import { graphics, pairings, propsOf } from './lib/style';

/** 缩略图停在哪一帧：复刻图形用原片对比帧，其余取靠后、内容已经出齐的一帧。 */
const posterOf = (g: any) => g.poster ?? g.ref?.t ?? g.duration * 0.72;

function Thumb({ g, version, active, onSelect }: { g: any; version: number; active: boolean; onSelect: (id: string) => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const update = useRef<((t: number) => void) | null>(null);
  const raf = useRef(0);

  useEffect(() => {
    applyStyle(wrap.current, pairings);
    // 缩略图里不画右侧的人脸窗位；口播叠加的人物占位一直留着，否则透明底上只剩几个字
    wrap.current!.classList.toggle('no-cam', g.category !== '口播叠加');
    update.current = g.build(svg.current, propsOf(g));
    fitAll(svg.current);
    update.current!(posterOf(g));
    return () => cancelAnimationFrame(raf.current);
  }, [g, version]);

  useEffect(() => { if (active) btn.current?.scrollIntoView({ block: 'nearest' }); }, [active]);

  const play = () => {
    cancelAnimationFrame(raf.current);
    const t0 = performance.now();
    const loop = (now: number) => {
      update.current?.(Math.min(((now - t0) / 1000) % (g.duration + 0.6), g.duration));
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
  };
  const stop = () => { cancelAnimationFrame(raf.current); update.current?.(posterOf(g)); };

  return (
    <button ref={btn} className={`thumb ${active ? 'on' : ''}`} aria-current={active} title={g.en}
      onClick={() => onSelect(g.id)} onPointerEnter={play} onPointerLeave={stop}>
      <div className="thumb-frame checker">
        <div ref={wrap} className="stage"><svg ref={svg} xmlns="http://www.w3.org/2000/svg" aria-hidden="true" /></div>
      </div>
      <div className="thumb-name"><span className="truncate">{g.name}</span><small>{g.duration.toFixed(1)}s</small></div>
    </button>
  );
}

const categories: string[] = [...new Set<string>(graphics.map((g: any) => g.category))];

export function Library({ activeId, version, onSelect }: { activeId: string; version: number; onSelect: (id: string) => void }) {
  return (
    <nav aria-label="图形列表" className="scroll min-h-0 flex-1 px-4 pb-4">
      {categories.map((cat) => {
        const items = graphics.filter((g: any) => g.category === cat);
        return (
          <section key={cat} className="pt-4 first:pt-1">
            <h3 className="sec-title flex justify-between"><span>{cat}</span><span>{items.length}</span></h3>
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-3">
              {items.map((g: any) => <Thumb key={g.id} g={g} version={version} active={g.id === activeId} onSelect={onSelect} />)}
            </div>
          </section>
        );
      })}
    </nav>
  );
}
