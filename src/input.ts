// キーボード入力。押しっぱなし（held）と、押した瞬間（pressed）を分けて持つ。
// 将来スマホ対応するときは、画面上のボタンから press()/release() を呼べばよい。

import { HitList } from './core/hit.js';
import { runHeld } from './core/runKey.js';

export type Action = 'up' | 'down' | 'left' | 'right' | 'ok' | 'cancel' | 'menu' | 'run' | 'zoom';

const KEYMAP: Record<string, Action> = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
  KeyZ: 'ok',
  Enter: 'ok',
  Space: 'ok',
  KeyX: 'cancel',
  Backspace: 'cancel',
  Escape: 'menu',
  KeyQ: 'zoom',
};

const held = new Set<Action>();
const pressed = new Set<Action>();

export function press(a: Action): void {
  if (!held.has(a)) pressed.add(a);
  held.add(a);
}

export function release(a: Action): void {
  held.delete(a);
}

/** 走るキーは左右の Shift のどちらでもよいので、キーを押す・離すたびに Shift の印を見て合わせる */
function syncRun(e: KeyboardEvent, type: 'keydown' | 'keyup'): void {
  if (runHeld(e, type)) press('run');
  else release('run');
}

export function initInput(): void {
  window.addEventListener('keydown', (e) => {
    syncRun(e, 'keydown');
    const a = KEYMAP[e.code];
    if (!a) return;
    e.preventDefault();
    if (!e.repeat) press(a);
  });
  window.addEventListener('keyup', (e) => {
    syncRun(e, 'keyup');
    const a = KEYMAP[e.code];
    if (a) release(a);
  });
  window.addEventListener('blur', () => held.clear());
}

/**
 * マウス（と指）の操作。乗せた項目にカーソルが移り、左クリックで決定、右クリックでもどる。
 * 決定・もどるはキーと同じ扱いにするので、押したあとの動きはキー操作と変わらない
 */
export function initPointer(canvas: HTMLCanvasElement, hits: HitList, width: number, height: number): void {
  const zoneAt = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    return hits.at(((e.clientX - r.left) / r.width) * width, ((e.clientY - r.top) / r.height) * height);
  };
  const tap = (a: Action) => {
    press(a);
    release(a);
  };
  canvas.addEventListener('pointermove', (e) => {
    const z = zoneAt(e);
    z?.hover?.();
    canvas.style.cursor = z?.key || z?.click ? 'pointer' : 'default';
  });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const z = zoneAt(e);
    z?.hover?.();
    if (z?.click) z.click();
    else if (z?.key) tap(z.key);
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    tap('cancel');
  });
}

export const isHeld = (a: Action) => held.has(a);
export const wasPressed = (...as: Action[]) => as.some((a) => pressed.has(a));

/** フレームの終わりに呼ぶ */
export function endFrame(): void {
  pressed.clear();
}

/** 画面が切り替わったときに、押しっぱなしの影響を消す */
export function clearInput(): void {
  pressed.clear();
}
