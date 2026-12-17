// 播放器：时间轴状态和逐帧循环。舞台直接被 update(t) 驱动，React 只订阅需要显示的数值。
import { useSyncExternalStore } from 'react';

import { FPS } from '../../js/engine.js';

const HOLD = 0.9; // 循环前在末帧停一下

export const player = {
  g: null as any,
  update: null as null | ((t: number) => void),
  t: 0,
  playing: true,
  speed: 1,
  loop: true,
};

const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** 订阅播放器里的一个值（选出来的必须是数字、字符串或布尔）。 */
export function usePlayer<T>(pick: (p: typeof player) => T): T {
  return useSyncExternalStore(subscribe, () => pick(player));
}

export function render() {
  if (!player.g || !player.update) return;
  player.update(Math.min(player.t, player.g.duration));
  emit();
}

export function seek(t: number, pause = true) {
  if (!player.g) return;
  player.t = Math.max(0, Math.min(player.g.duration, t));
  if (pause) player.playing = false;
  render();
}
export const step = (frames: number) => seek(Math.min(player.t, player.g.duration) + frames / FPS);
export function toggle() {
  if (!player.playing && player.t >= player.g.duration) player.t = 0;
  player.playing = !player.playing;
  render();
}
export function restart() { player.t = 0; player.playing = true; render(); }
export function set(patch: Partial<typeof player>) { Object.assign(player, patch); emit(); }

let last = performance.now();
let raf = requestAnimationFrame(function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (player.playing && player.g) {
    player.t += dt * player.speed;
    if (player.t > player.g.duration + HOLD) {
      if (player.loop) player.t = 0;
      else { player.t = player.g.duration; player.playing = false; }
    }
    render();
  }
  raf = requestAnimationFrame(tick);
});
if (import.meta.hot) import.meta.hot.dispose(() => cancelAnimationFrame(raf));
