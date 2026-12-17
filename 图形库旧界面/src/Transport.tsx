// 播放条：时间轴 + 播放控制（图标按钮共用一块玻璃）+ 速度 + 循环。
import { HugeiconsIcon } from '@hugeicons/react';
import { NextIcon, PauseIcon, PlayIcon, PreviousIcon, ReloadIcon } from '@hugeicons/core-free-icons';

import { GlassButtonGroup, GlassButtonGroupItem, GlassButtonGroupSeparator, GlassTabs } from '@/components/liquid-glass';
import { RangeSlider } from '@/components/liquid-glass/controls/RangeSlider';
import { Switch } from '@/components/liquid-glass/controls/Switch';

import { FPS } from '../js/engine.js';
import { restart, seek, set, step, toggle, usePlayer } from './lib/player';

const ACCENT = '#e9b44c';
const SPEEDS = [{ value: '0.25', label: '0.25×' }, { value: '0.5', label: '0.5×' }, { value: '1', label: '1×' }];

export function Transport() {
  const playing = usePlayer((p) => p.playing);
  const duration = usePlayer((p) => p.g?.duration ?? 0);
  const frame = usePlayer((p) => (p.g ? Math.round(Math.min(p.t, p.g.duration) * FPS) : 0));
  const speed = usePlayer((p) => p.speed);
  const loop = usePlayer((p) => p.loop);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-4">
        <div className="scrub min-w-0 flex-1" aria-label="时间轴">
          <RangeSlider label="" showValue={false} size="sm" color={ACCENT} min={0} max={Math.max(1, Math.round(duration * FPS))} step={1}
            value={frame} onChange={(f) => { if (f !== frame) seek(f / FPS); }} />
        </div>
        <output className="whitespace-nowrap text-xs tabular-nums text-ink-2">
          {(frame / FPS).toFixed(2)} / {duration.toFixed(2)} s · 第 {frame} 帧
        </output>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <GlassButtonGroup aria-label="播放控制" material="clear">
          <GlassButtonGroupItem reveal="重播" onClick={restart}><HugeiconsIcon icon={ReloadIcon} /></GlassButtonGroupItem>
          <GlassButtonGroupSeparator />
          <GlassButtonGroupItem reveal="上一帧" onClick={() => step(-1)}><HugeiconsIcon icon={PreviousIcon} /></GlassButtonGroupItem>
          <GlassButtonGroupItem reveal={playing ? '暂停' : '播放'} onClick={toggle}><HugeiconsIcon icon={playing ? PauseIcon : PlayIcon} /></GlassButtonGroupItem>
          <GlassButtonGroupItem reveal="下一帧" onClick={() => step(1)}><HugeiconsIcon icon={NextIcon} /></GlassButtonGroupItem>
        </GlassButtonGroup>

        <p className="hidden items-center gap-1.5 text-xs text-ink-3 min-[1560px]:flex">
          <kbd>空格</kbd>播放 <kbd>←</kbd><kbd>→</kbd>逐帧 <kbd>R</kbd>重播 <kbd>↑</kbd><kbd>↓</kbd>切换图形
        </p>

        <div className="flex items-center gap-4">
          <GlassTabs aria-label="播放速度" value={String(speed)} onValueChange={(v) => set({ speed: Number(v) })} options={SPEEDS} />
          <Switch size="sm" color={ACCENT} label="循环" checked={loop} onChange={(v) => set({ loop: v })} />
        </div>
      </div>
    </div>
  );
}
