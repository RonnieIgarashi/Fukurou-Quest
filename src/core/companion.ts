// 仲間の寝床への行き帰り（2026-12-10 Ronnie「急に瞬間移動するのが怖い」）。
// 眠る時間になったら、村の家の入口まで飛んで中に入り、寝床まで飛んで眠る。起きたら逆の順で外へ出る。
import { BEDS, ENTRANCES, HOME } from './map.js';
import { Companion } from './state.js';

export type CompanionKind = 'moku' | 'momo';

/** 飛ぶ速さ（絵の px/秒）。家の中は絵が大きいので速め */
const FLY = { village: 80, hut: 140 };

/** 寝床で眠っているか（眠る時間でも、飛んで向かっている間は false） */
export function isResting(c: Companion, kind: CompanionKind, asleep: boolean): boolean {
  const bed = BEDS[kind];
  return asleep && c.area === bed.area && Math.hypot(bed.x - c.x, bed.y - c.y) <= 1;
}

/** 浮いている高さの割合（0〜1）。寝床の近くでは下げて、降りる・飛び立つように見せる */
export function liftOf(c: Companion, kind: CompanionKind): number {
  const bed = BEDS[kind];
  return c.area === bed.area ? Math.min(1, Math.hypot(bed.x - c.x, bed.y - c.y) / 60) : 1;
}

/** 目的地へ向かって飛ぶ。着いたら true */
function flyTo(c: Companion, x: number, y: number, dt: number): boolean {
  const dx = x - c.x;
  const dy = y - c.y;
  const d = Math.hypot(dx, dy);
  const step = (c.area === 'hut' ? FLY.hut : FLY.village) * dt;
  if (d <= Math.max(step, 0.5)) {
    c.x = x;
    c.y = y;
    return true;
  }
  c.x += (dx / d) * step;
  c.y += (dy / d) * step;
  if (Math.abs(dx) > Math.abs(dy) * 1.3) c.dir = dx < 0 ? 'left' : 'right';
  else c.dir = dy < 0 ? 'up' : 'down';
  return false;
}

/**
 * 寝床への行き帰りを dt 秒ぶん進める。
 * 戻り値：'bed'＝寝床へ向かっているか眠っている／'leaving'＝起きて外へ向かっている／'out'＝いま家から出た／
 * 'free'＝外にいて起きている（自由に動いてよい）
 */
export function stepCompanion(c: Companion, kind: CompanionKind, asleep: boolean, dt: number): 'bed' | 'leaving' | 'out' | 'free' {
  const bed = BEDS[kind];
  if (asleep) {
    if (c.area !== bed.area) {
      if (flyTo(c, HOME.x, HOME.y, dt)) {
        c.area = bed.area;
        Object.assign(c, ENTRANCES.hut);
      }
    } else if (flyTo(c, bed.x, bed.y, dt)) c.dir = 'down';
    return 'bed';
  }
  if (c.area === 'village') return 'free';
  if (!flyTo(c, ENTRANCES.hut.x, ENTRANCES.hut.y, dt)) return 'leaving';
  c.area = 'village';
  Object.assign(c, HOME);
  c.dir = 'down';
  return 'out';
}

/** 画面が暗い間（寝て時間が飛んだとき）に、眠る時間の仲間を寝床に置いておく */
export function settleInBed(c: Companion, kind: CompanionKind): void {
  const bed = BEDS[kind];
  c.area = bed.area;
  c.x = bed.x;
  c.y = bed.y;
  c.dir = 'down';
}
