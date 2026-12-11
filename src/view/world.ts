// フィールドの描画：背景の絵 → 水の動き・畑 → 物と人物（足元の y で前後を決める。絵の建物や木は切り抜きを手前に重ねる）
// → 時刻の光 → 周辺減光。座標はエリアの絵の px（ワールド単位）。画面には 800x450 の範囲を映す。
import { hourFloat } from '../core/clock.js';
import { APPLES, AreaId, AREAS, charScale, charScaleAt, Clear, inPoly, Occluder, PEN, PLOTS, Poly, WASTE, WINDOWS } from '../core/map.js';
import { CROPS, CropId } from '../core/params.js';
import { isResting, liftOf } from '../core/companion.js';
import { mokuAsleep, momoAsleep } from '../core/sim.js';
import { Companion, Dir, GameState, Plot } from '../core/state.js';
import { Ctx, drawAtFeet, drawShadow, makeCanvas, rng, SPRITE_SCALE, spriteImage, VIEW_H, VIEW_W } from './gfx.js';
import { interiorImage, SMITHY_FIRE } from './interior.js';
import { PICKUP_NAMES } from '../core/forage.js';
import { art as spriteArt, itemArt, companionPose, COMPANION_BODY, COMPANION_SCALE, drawArtAtCenter, COW_SCALE, cowPose, sleepPose, drawArtAtFeet, LEAF_COUNT } from './art.js';
import { Emitter, Particles, rand, smoke } from './particles.js';
import { MOKU, MOMO, PLAYER, ZZZ } from './sprites.js';

export interface Camera {
  x: number;
  y: number;
}

/** 表示だけに使う、主人公の歩きの状態 */
export interface PlayerAnim {
  moving: boolean;
  /** 歩いた距離（コマ送りに使う） */
  walked: number;
}

// ---------------------------------------------------------------- 背景の絵と、手前に重ねる切り抜き

interface Cutout {
  img: HTMLCanvasElement;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  baseY: number;
  sway?: Sway;
  /** 横の位置ごとの物の下端（outline の物だけ）。base[x - x0] */
  base?: Float32Array;
}

const art = new Map<AreaId, { img: HTMLImageElement; ready: boolean; cutouts: Cutout[]; sways: Cutout[] }>();

// ---------------------------------------------------------------- 風に揺れる木（絵の木の葉の部分を切り抜いて、上ほど大きく左右にずらす）

interface Sway {
  /** 葉の部分（楕円） */
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** ここより下は揺れない（幹） */
  pivotY: number;
  /** てっぺんの揺れ幅（px） */
  amp: number;
  phase: number;
}

const SWAYS: Record<string, Sway> = {
  plazaTree: { cx: 1311, cy: 966, rx: 62, ry: 50, pivotY: 1012, amp: 1.6, phase: 0 },
  smithyTree: { cx: 1656, cy: 872, rx: 47, ry: 48, pivotY: 918, amp: 1.3, phase: 1.7 },
  // 主人公とモクちゃんの家（大きな木）の茂り。左の2本の木は、木の家の枝と看板に重なるので揺らさない
  bigTree: { cx: 1043, cy: 378, rx: 84, ry: 50, pivotY: 425, amp: 1.0, phase: 0.6 },
  orchard1: { cx: 1142, cy: 528, rx: 42, ry: 54, pivotY: 580, amp: 1.1, phase: 1.1 },
  orchard2: { cx: 1220, cy: 538, rx: 44, ry: 54, pivotY: 590, amp: 1.1, phase: 2.9 },
  orchard3: { cx: 1288, cy: 553, rx: 37, ry: 48, pivotY: 600, amp: 1.0, phase: 0.3 },
  eastTree: { cx: 1336, cy: 500, rx: 38, ry: 50, pivotY: 550, amp: 1.2, phase: 3.6 },
  gateTree: { cx: 1490, cy: 478, rx: 64, ry: 64, pivotY: 540, amp: 1.5, phase: 4.4 },
};

/** 高さ y の所の、いまの揺れ（px） */
function swayAt(s: Sway, y: number, t: number): number {
  const top = s.cy - s.ry;
  const k = Math.max(0, Math.min(1, (s.pivotY - y) / (s.pivotY - top)));
  // ゆっくりした風の強弱に、小刻みなそよぎを重ねる
  const gust = 0.55 + 0.45 * Math.sin(t * 0.37 + s.phase * 0.7);
  const wave = Math.sin(t * 1.6 + s.phase) + 0.3 * Math.sin(t * 3.7 + s.phase * 2);
  return s.amp * gust * wave * Math.pow(k, 1.4);
}

/** 切り抜きを、横の細い帯に分けて、高さごとにずらして描く */
function drawSwayed(ctx: Ctx, co: Cutout, s: Sway, t: number): void {
  const h = co.y1 - co.y0;
  const w = co.x1 - co.x0;
  const stripe = 2;
  for (let sy = 0; sy < h; sy += stripe) {
    const y = co.y0 + sy;
    const dx = y >= s.pivotY ? 0 : swayAt(s, y, t);
    ctx.drawImage(co.img, 0, sy, w, Math.min(stripe + 1, h - sy), co.x0 + dx, y, w, Math.min(stripe + 1, h - sy));
  }
}

function bounds(poly: Poly): { x0: number; y0: number; x1: number; y1: number } {
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  return { x0: Math.floor(Math.min(...xs)) - 3, y0: Math.floor(Math.min(...ys)) - 3, x1: Math.ceil(Math.max(...xs)) + 3, y1: Math.ceil(Math.max(...ys)) + 3 };
}

function ellipsePoly(s: Sway): Poly {
  return Array.from({ length: 24 }, (_, i): [number, number] => [
    s.cx + Math.cos((i / 24) * Math.PI * 2) * s.rx,
    s.cy + Math.sin((i / 24) * Math.PI * 2) * s.ry,
  ]);
}

/** 背景の色の見分け（切り抜きから抜く所） */
const CLEAR_TEST: Record<Clear, (r: number, g: number, b: number) => boolean> = {
  grass: (r, g, b) => g > r * 0.95 && g > b * 1.15 && g > 80,
  sand: (r, g, b) => r > 185 && g > 160 && b > 110 && r - b > 35 && r >= g,
  water: (r, _g, b) => b > r + 40,
};

/** 切り抜きの中の背景の色の所を抜く。水は半透明に（噴水の水越しに後ろが見える） */
function clearColors(ctx: Ctx, w: number, h: number, clear: Clear[], inside: boolean): void {
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;
  const solid = clear.filter((c) => c !== 'water');
  const hit = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [px[i * 4], px[i * 4 + 1], px[i * 4 + 2]];
    if (solid.some((c) => CLEAR_TEST[c](r, g, b))) hit[i] = 1;
    else if (clear.includes('water') && CLEAR_TEST.water(r, g, b)) hit[i] = 2;
  }
  if (!inside) {
    // 外側から続いている背景の色だけを抜く（屋根や岩の中の、たまたま似た色の所は残す）
    const keep = new Uint8Array(w * h);
    const stack: number[] = [];
    for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
    for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
    while (stack.length) {
      const i = stack.pop()!;
      if (keep[i] || hit[i] !== 1) continue;
      keep[i] = 1;
      const x = i % w;
      if (x > 0) stack.push(i - 1);
      if (x < w - 1) stack.push(i + 1);
      if (i >= w) stack.push(i - w);
      if (i < (h - 1) * w) stack.push(i + w);
    }
    for (let i = 0; i < w * h; i++) if (hit[i] === 1 && !keep[i]) hit[i] = 0;
  }
  // まわり9マスの多数決で、ぽつぽつした抜け・残りをならす
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let n = 0;
      let wat = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          const v = hit[yy * w + xx];
          if (v === 1) n++;
          else if (v === 2) wat++;
        }
      const i = (y * w + x) * 4 + 3;
      if (n >= 5) px[i] = 0;
      else if (n >= 3) px[i] = Math.round(px[i] * 0.5);
      else if (wat >= 5) px[i] = Math.round(px[i] * 0.5);
    }
  ctx.putImageData(data, 0, 0);
}

/** 輪郭を少しぼかして切り抜く（人物との境目が目立たないように） */
/** 切り抜きの各列で、いちばん下の不透明な所の y（物が地面に接している所） */
function columnBase(ctx: Ctx, w: number, h: number, y0: number): Float32Array {
  const a = ctx.getImageData(0, 0, w, h).data;
  const base = new Float32Array(w).fill(-Infinity);
  for (let x = 0; x < w; x++)
    for (let y = h - 1; y >= 0; y--)
      if (a[(y * w + x) * 4 + 3] > 128) {
        base[x] = y0 + y;
        break;
      }
  return base;
}

function cutout(img: HTMLImageElement, o: Pick<Occluder, 'poly' | 'baseY' | 'holes' | 'clear' | 'clearInside' | 'outline'>, sway?: Sway): Cutout {
  const b = bounds(o.poly);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const [mask, m] = makeCanvas(w, h);
  const path = (poly: Poly) => {
    m.beginPath();
    poly.forEach(([x, y], i) => (i ? m.lineTo(x - b.x0, y - b.y0) : m.moveTo(x - b.x0, y - b.y0)));
    m.closePath();
    m.fill();
  };
  m.fillStyle = '#000';
  path(o.poly);
  // 欄干のすき間などは抜く
  m.globalCompositeOperation = 'destination-out';
  for (const hole of o.holes ?? []) path(hole);
  const [c, ctx] = makeCanvas(w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, -b.x0, -b.y0);
  if (o.clear?.length) clearColors(ctx, w, h, o.clear, !!o.clearInside);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.filter = o.holes?.length ? 'blur(0.8px)' : 'blur(1.5px)';
  ctx.drawImage(mask, 0, 0);
  ctx.filter = 'none';
  return { img: c, ...b, baseY: o.baseY, sway, base: o.outline ? columnBase(ctx, w, h, b.y0) : undefined };
}

/** 人物（足元 x, y）が、この物の奥にいるか */
function isBehind(co: Cutout, x: number, y: number): boolean {
  if (!co.base) return y < co.baseY;
  // 体の幅の範囲で、いちばん手前（下）にある物の下端より奥なら、奥にいる
  let by = -Infinity;
  for (let dx = -6; dx <= 6; dx++) {
    const i = Math.round(x + dx) - co.x0;
    if (i >= 0 && i < co.base.length) by = Math.max(by, co.base[i]);
  }
  return y < by;
}

function areaArt(area: AreaId) {
  let a = art.get(area);
  const src = AREAS[area].image;
  if (!a && src) {
    const img = new Image();
    const entry = { img, ready: false, cutouts: [] as Cutout[], sways: [] as Cutout[] };
    img.onload = () => {
      entry.ready = true;
      entry.cutouts = AREAS[area].occluders.map((o) => cutout(img, o, o.sway ? SWAYS[o.sway] : undefined));
      if (area === 'village') {
        entry.sways = Object.values(SWAYS).map((s) => cutout(img, { poly: ellipsePoly(s), baseY: 0 }, s));
        buildRiverMask(img);
      }
    };
    img.src = src;
    art.set(area, entry);
    a = entry;
  }
  return a;
}


// ---------------------------------------------------------------- 引きの俯瞰（ズームアウト）

/**
 * 映す広さの倍率（1＝ふだん。2026-11-18 Ronnie「町全体を見れるくらいのズームオフ機能」）。
 * Q キーで 1 → 1.8 → 村全体 → 1 と切り替える。室内ではいつも 1
 */
const ZOOMS = [1, 1.8, Math.max(2000 / VIEW_W, 1493 / VIEW_H)];
let zoomIdx = 0;
let zoom = 1;
let zoomT = -1;

export function cycleZoom(): number {
  zoomIdx = (zoomIdx + 1) % ZOOMS.length;
  return zoomIdx;
}

/** 今の倍率（「！」の案内の位置合わせに使う） */
export function currentZoom(): number {
  return zoom;
}

function updateZoom(area: AreaId, t: number): void {
  // 室内は、人物を大きく描くぶん（charScale）引いて映し、画面の上では外と同じ大きさに見せる
  // （2026-11-20 Ronnie「木の家の中に入った時の大きさを、外にいるときと同じ大きさに」。横に黒い所が出てもよい）
  const target = area === 'village' ? ZOOMS[zoomIdx] : charScale(area);
  const dt = zoomT < 0 ? 1 : Math.min(0.1, Math.max(0, t - zoomT));
  zoomT = t;
  if (area !== 'village') zoom = target;
  else zoom += (target - zoom) * Math.min(1, dt * 7);
  if (Math.abs(target - zoom) < 0.002) zoom = target;
}

const vw = () => VIEW_W * zoom;
const vh = () => VIEW_H * zoom;

export function cameraFor(s: GameState): Camera {
  const a = AREAS[s.player.area];
  // 映す広さが絵より広いときは、真ん中に置く（まわりは暗い色）
  const axis = (size: number, view: number, at: number) => (view >= size ? (size - view) / 2 : Math.max(0, Math.min(size - view, at - view / 2)));
  return {
    x: Math.round(axis(a.w, vw(), s.player.x)),
    y: Math.round(axis(a.h, vh(), s.player.y - 30)),
  };
}

// ---------------------------------------------------------------- ウシ（牧場の中を歩き回る。表示だけの動き）

interface Cow {
  color: 'white' | 'black';
  /** 歩き回る範囲 */
  area: Poly;
  speed: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  dir: Dir;
  wait: number;
  walking: boolean;
  phase: number;
}

const cowRng = rng(4242);
const cows: Cow[] = [
  // 牧場の白ウシ2頭（重ならないように、離れた所から始める）
  { color: 'white', area: PEN, speed: 13, x: 616, y: 806, tx: 616, ty: 806, dir: 'left', wait: 3, walking: false, phase: 0 },
  { color: 'white', area: PEN, speed: 13, x: 530, y: 866, tx: 530, ty: 866, dir: 'right', wait: 6, walking: false, phase: 1.3 },
  // 荒野の黒ウシ
  { color: 'black', area: WASTE, speed: 9, x: 1860, y: 1060, tx: 1860, ty: 1060, dir: 'left', wait: 4, walking: false, phase: 2.1 },
];

/** 当たりに使う体の幅（横向きの絵の幅） */
function cowWidth(c: Cow): number {
  return (c.color === 'white' ? 180 : 190) * COW_SCALE;
}

/** 2頭の体が重なるか（横は体の幅、縦は奥行きの分だけ見る） */
function overlaps(a: Cow, ax: number, ay: number, b: Cow, bx: number, by: number): boolean {
  return Math.abs(ax - bx) < (cowWidth(a) + cowWidth(b)) * 0.5 + 6 && Math.abs(ay - by) < 36;
}

function randomTarget(c: Cow): [number, number] {
  const xs = c.area.map((p) => p[0]);
  const ys = c.area.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const others = cows.filter((o) => o !== c && o.area === c.area);
  for (let i = 0; i < 60; i++) {
    const x = x0 + cowRng() * (x1 - x0);
    const y = y0 + cowRng() * (y1 - y0);
    if (!inPoly(x, y, c.area)) continue;
    // 体の端も範囲の内側に収める
    const half = cowWidth(c) * 0.4;
    if (!inPoly(x - half, y, c.area) || !inPoly(x + half, y, c.area)) continue;
    // ほかの牛の今の場所と行き先には重ならない
    if (others.some((o) => overlaps(c, x, y, o, o.x, o.y) || overlaps(c, x, y, o, o.tx, o.ty))) continue;
    return [x, y];
  }
  return [c.x, c.y];
}

export function updateCows(dt: number): void {
  for (const c of cows) {
    if (c.walking) {
      const dx = c.tx - c.x;
      const dy = c.ty - c.y;
      const d = Math.hypot(dx, dy);
      if (d < 1.5) {
        c.walking = false;
        c.wait = 2 + cowRng() * 6;
      } else {
        const sp = Math.min(d, c.speed * dt);
        const nx = c.x + (dx / d) * sp;
        const ny = c.y + (dy / d) * sp;
        // 横に動く量が大きければ横向き、縦なら正面か後ろ向き（奥行きのある歩き方に見えるよう、横を優先）
        if (Math.abs(dx) > Math.abs(dy) * 0.6) c.dir = dx > 0 ? 'right' : 'left';
        else if (Math.abs(dy) > 2) c.dir = dy > 0 ? 'down' : 'up';
        // ほかの牛にぶつかるなら、そこで止まって行き先を選び直す
        if (cows.some((o) => o !== c && o.area === c.area && overlaps(c, nx, ny, o, o.x, o.y))) {
          c.walking = false;
          c.wait = 0.8 + cowRng() * 2;
        } else {
          c.x = nx;
          c.y = ny;
        }
      }
    } else {
      c.wait -= dt;
      if (c.wait <= 0) {
        [c.tx, c.ty] = randomTarget(c);
        c.walking = true;
      }
    }
  }
}

function cowDrawable(c: Cow, t: number): Drawable {
  return {
    y: c.y,
    x: c.x,
    draw: (ctx) => {
      // 歩いている間は、立ち姿と歩き姿の絵を交互に（横向きのときだけ）
      const step = c.walking && Math.floor(t * 3 + c.phase) % 2 === 1;
      const pose = cowPose(c.color, c.dir, step);
      const img = spriteArt(pose.name);
      if (!img) return;
      const w = img.naturalWidth * COW_SCALE;
      const bob = c.walking ? Math.abs(Math.sin(t * 6 + c.phase)) * 1.0 : 0;
      // 立ち止まっているときは、息づかい（体がわずかにふくらむ）
      const breath = c.walking ? 1 : 1 + Math.sin(t * 1.4 + c.phase) * 0.012;
      drawShadow(ctx, c.x, c.y - 2, Math.min(w, 60) * 0.85);
      drawArtAtFeet(ctx, img, c.x, c.y + 2 - bob, COW_SCALE, pose.mirror, breath);
    },
  };
}

// ---------------------------------------------------------------- 畑（水彩風に、やわらかい塗りと線で描く）

function plotPath(ctx: Ctx, i: number, inset = 0): void {
  const p = PLOTS[i];
  const r = rng(300 + i);
  const pts: [number, number][] = [];
  const n = 18;
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    const cx = (p.x0 + p.x1) / 2;
    const cy = (p.y0 + p.y1) / 2;
    const rx = (p.x1 - p.x0) / 2 - inset;
    const ry = (p.y1 - p.y0) / 2 - inset;
    // 角の丸い四角に近い形（超楕円）
    const c = Math.cos(a);
    const s = Math.sin(a);
    const ex = Math.sign(c) * Math.pow(Math.abs(c), 0.35);
    const ey = Math.sign(s) * Math.pow(Math.abs(s), 0.35);
    pts.push([cx + ex * rx + (r() - 0.5) * 2, cy + ey * ry + (r() - 0.5) * 2]);
  }
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

function drawPlotGround(ctx: Ctx, i: number, p: Plot): void {
  const b = PLOTS[i];
  const tilled = p.stage !== 'wild';
  ctx.save();
  plotPath(ctx, i);
  const g = ctx.createLinearGradient(b.x0, b.y0, b.x1, b.y1);
  if (tilled) {
    g.addColorStop(0, '#9a6e4a');
    g.addColorStop(1, '#7c5636');
  } else {
    g.addColorStop(0, '#9c8a5c');
    g.addColorStop(1, '#86744c');
  }
  ctx.fillStyle = g;
  ctx.fill();
  ctx.clip();
  const r = rng(500 + i * 3 + (tilled ? 1 : 0));
  if (tilled) {
    // 畝の溝（少しゆれた横線）
    ctx.strokeStyle = 'rgba(60, 38, 24, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.lineCap = 'round';
    for (let y = b.y0 + 7; y < b.y1 - 2; y += 9) {
      ctx.beginPath();
      ctx.moveTo(b.x0 + 3, y + (r() - 0.5) * 1.5);
      ctx.quadraticCurveTo((b.x0 + b.x1) / 2, y + (r() - 0.5) * 3, b.x1 - 3, y + (r() - 0.5) * 1.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(190, 150, 110, 0.35)';
      ctx.beginPath();
      ctx.moveTo(b.x0 + 3, y - 2.5);
      ctx.lineTo(b.x1 - 3, y - 2.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(60, 38, 24, 0.55)';
    }
  } else {
    // 雑草の筆の跡
    for (let k = 0; k < 14; k++) {
      const x = b.x0 + 5 + r() * (b.x1 - b.x0 - 10);
      const y = b.y0 + 8 + r() * (b.y1 - b.y0 - 12);
      ctx.strokeStyle = r() < 0.5 ? 'rgba(96, 130, 60, 0.85)' : 'rgba(130, 160, 80, 0.8)';
      ctx.lineWidth = 1.3;
      for (const dx of [-2.5, 0, 2.5]) {
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + dx * 0.5, y - 3, x + dx, y - 5 - r() * 2);
        ctx.stroke();
      }
    }
  }
  // にじみ
  for (let k = 0; k < 6; k++) {
    const x = b.x0 + r() * (b.x1 - b.x0);
    const y = b.y0 + r() * (b.y1 - b.y0);
    const rad = 8 + r() * 14;
    const gg = ctx.createRadialGradient(x, y, 0, x, y, rad);
    gg.addColorStop(0, r() < 0.5 ? 'rgba(255, 240, 210, 0.12)' : 'rgba(60, 40, 20, 0.12)');
    gg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = gg;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  ctx.restore();
  // 縁の墨線（薄く）
  plotPath(ctx, i);
  ctx.strokeStyle = 'rgba(61, 48, 41, 0.45)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/** 作物1株（足元 x, y）。stage 0 芽 / 1 若葉 / 2 育ち / 3 収穫どき */
function drawPlant(ctx: Ctx, crop: CropId, stage: number, x: number, y: number, stalled: boolean): void {
  const leaf = stalled ? '#a8a060' : '#6fae4c';
  const leafLight = stalled ? '#c8c088' : '#9ccf6a';
  const ink = 'rgba(52, 60, 30, 0.85)';
  const leafAt = (lx: number, ly: number, rx: number, ry: number, rot: number) => {
    ctx.beginPath();
    ctx.ellipse(lx, ly, rx, ry, rot, 0, Math.PI * 2);
    ctx.fillStyle = leaf;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 0.9;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(lx - rx * 0.25, ly - ry * 0.3, rx * 0.45, ry * 0.4, rot, 0, Math.PI * 2);
    ctx.fillStyle = leafLight;
    ctx.fill();
  };
  ctx.lineCap = 'round';
  if (stage === 0) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - 3);
    ctx.stroke();
    leafAt(x - 2.2, y - 4, 2.4, 1.3, -0.4);
    leafAt(x + 2.2, y - 4, 2.4, 1.3, 0.4);
    return;
  }
  const h = stage === 1 ? 9 : 15;
  ctx.strokeStyle = stalled ? '#7a7440' : '#4c7a30';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + 1, y - h / 2, x, y - h);
  ctx.stroke();
  if (crop === 'bean') {
    for (let k = 3; k < h; k += 4) {
      const side = (k / 4) % 2 < 1 ? -1 : 1;
      leafAt(x + side * 3, y - k, 3.2, 2, side * 0.5);
    }
    if (stage === 3) {
      for (const [dx, dy] of [
        [-4, -7],
        [4, -11],
      ]) {
        ctx.beginPath();
        ctx.ellipse(x + dx, y + dy, 1.6, 3.6, 0.2, 0, Math.PI * 2);
        ctx.fillStyle = '#b8dc78';
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.stroke();
      }
    }
  } else {
    for (let k = 3; k < h; k += 4) {
      const side = (k / 4) % 2 < 1 ? -1 : 1;
      ctx.strokeStyle = leaf;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y - k);
      ctx.quadraticCurveTo(x + side * 3, y - k - 1, x + side * 5, y - k + 2);
      ctx.stroke();
    }
    if (stage >= 2) {
      const ripe = stage === 3;
      ctx.beginPath();
      ctx.ellipse(x, y - h - 3, 2, 4.5, 0, 0, Math.PI * 2);
      ctx.fillStyle = ripe ? '#e8c060' : '#b8cc70';
      ctx.fill();
      ctx.strokeStyle = ripe ? 'rgba(120, 80, 20, 0.8)' : ink;
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
  }
}

function drawPlot(ctx: Ctx, i: number, p: Plot, items: Drawable[]): void {
  drawPlotGround(ctx, i, p);
  if (!p.crop) return;
  const r = PLOTS[i];
  const crop = p.crop;
  const stage = p.stage === 'ready' ? 3 : Math.min(2, Math.floor((p.growth / CROPS[crop].days) * 3));
  // 1区画に3列x3段で植える
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) {
      const x = r.x0 + ((col + 0.5) * (r.x1 - r.x0)) / 3 + (row % 2) * 2;
      const y = r.y0 + ((row + 0.85) * (r.y1 - r.y0)) / 3;
      items.push({ y, x, draw: (c) => drawPlant(c, crop, stage, x, y, p.stalled) });
    }
}

// ---------------------------------------------------------------- 水の動き（村）

type Path = [number, number][];
/** 川の流れの中心線（上流から） */
const RIVER: Path = [
  // 川の真ん中の線（絵の水の色から測り直した。2026-11-20 Ronnie「上流の流れの座標がおかしくて、雨のように見える」）
  [562, 490],
  [552, 530],
  [540, 565],
  [530, 600],
  [510, 640],
  [490, 672],
  [468, 705],
  [445, 735],
  [420, 768],
  [392, 800],
  [365, 830],
  [340, 860],
  [318, 895],
  [302, 930],
  [296, 960],
  [300, 990],
];
/** 川の流れの半分の幅（上流ほど細い）。f は上流 0 〜 下流 1 */
const riverHalf = (f: number) => 8 + 34 * f;
/** 橋の下からの滝 */
const FALLS: Path = [
  [236, 1096],
  [214, 1190],
  [196, 1290],
  [178, 1400],
];
/** 波打ち際（西から東） */
const SHORE: Path = [
  [372, 1462],
  [600, 1458],
  [800, 1452],
  [1000, 1450],
  [1200, 1446],
  [1400, 1434],
  [1600, 1416],
  [1750, 1396],
  [1850, 1368],
  [1960, 1330],
];

function pathLength(p: Path): number[] {
  const acc = [0];
  for (let i = 1; i < p.length; i++) acc.push(acc[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  return acc;
}

function pointOn(p: Path, acc: number[], d: number): { x: number; y: number; nx: number; ny: number } {
  const total = acc[acc.length - 1];
  d = Math.max(0, Math.min(total, d));
  let i = 1;
  while (i < acc.length - 1 && acc[i] < d) i++;
  const k = (d - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
  const dx = p[i][0] - p[i - 1][0];
  const dy = p[i][1] - p[i - 1][1];
  const len = Math.hypot(dx, dy) || 1;
  return { x: p[i - 1][0] + dx * k, y: p[i - 1][1] + dy * k, nx: -dy / len, ny: dx / len };
}

const RIVER_ACC = pathLength(RIVER);
const FALLS_ACC = pathLength(FALLS);
const SHORE_ACC = pathLength(SHORE);

/**
 * 川の流れを描いてよい所（絵の水の色の所だけ）。上流は木が川にかぶさっているので、
 * 流れの筋や泡が木の上に出て雨のように見えないよう、水の所だけに切り抜いて描く
 */
const RIVER_BOX = { x: 150, y: 470, w: 470, h: 540 };
let riverMask: HTMLCanvasElement | null = null;
let riverLayer: HTMLCanvasElement | null = null;

function buildRiverMask(img: HTMLImageElement): void {
  const { x, y, w, h } = RIVER_BOX;
  const src = document.createElement('canvas');
  src.width = w;
  src.height = h;
  const sc = src.getContext('2d')!;
  sc.drawImage(img, x, y, w, h, 0, 0, w, h);
  const data = sc.getImageData(0, 0, w, h);
  const px = data.data;
  const total = RIVER_ACC[RIVER_ACC.length - 1];
  // 川の線からの距離（流れの幅より少し広い所まで）
  const near = new Uint8Array(w * h);
  for (let d = 0; d <= total; d += 2) {
    const p = pointOn(RIVER, RIVER_ACC, d);
    const r = riverHalf(d / total) + 12;
    for (let yy = Math.floor(p.y - r - y); yy <= p.y + r - y; yy++)
      for (let xx = Math.floor(p.x - r - x); xx <= p.x + r - x; xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        if ((xx + x - p.x) ** 2 + (yy + y - p.y) ** 2 <= r * r) near[yy * w + xx] = 1;
      }
  }
  for (let i = 0; i < w * h; i++) {
    const r = px[i * 4];
    const g = px[i * 4 + 1];
    const b = px[i * 4 + 2];
    const water = (b > r + 18 && b >= g - 6 && b > 100) || (r > 215 && g > 220 && b > 225);
    px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255;
    px[i * 4 + 3] = water && near[i] ? 255 : 0;
  }
  sc.putImageData(data, 0, 0);
  // ふちを少しぼかす
  const m = document.createElement('canvas');
  m.width = w;
  m.height = h;
  const mc = m.getContext('2d')!;
  mc.filter = 'blur(1.2px)';
  mc.drawImage(src, 0, 0);
  riverMask = m;
  riverLayer = document.createElement('canvas');
  riverLayer.width = w;
  riverLayer.height = h;
}

function hash(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** 流れに沿って白い筋を流す */
function flowStreaks(ctx: Ctx, p: Path, acc: number[], t: number, n: number, speed: number, width: number | ((f: number) => number), len: number, alpha: number, salt: number): void {
  const total = acc[acc.length - 1];
  ctx.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    const d = (hash(i + salt) * total + t * speed * (0.8 + hash(i + salt + 50) * 0.4)) % total;
    const w = typeof width === 'number' ? width : width(d / total) * 2;
    const off = (hash(i + salt + 100) - 0.5) * w;
    const a = pointOn(p, acc, d);
    const b = pointOn(p, acc, d + len);
    const life = Math.sin((d / total) * Math.PI);
    const tw = 0.6 + 0.4 * Math.sin(t * 3 + i);
    ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * life * tw})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(a.x + a.nx * off, a.y + a.ny * off);
    ctx.lineTo(b.x + b.nx * off, b.y + b.ny * off);
    ctx.stroke();
  }
}

function drawShore(ctx: Ctx, t: number, cam: Camera): void {
  const total = SHORE_ACC[SHORE_ACC.length - 1];
  // 波が寄せては返す（0〜1）
  const wave = (k: number) => 0.5 + 0.5 * Math.sin(t * 0.9 - k * 0.004);
  const line = (lift: (d: number) => number) => {
    ctx.beginPath();
    for (let d = 0; d <= total; d += 12) {
      const p = pointOn(SHORE, SHORE_ACC, d);
      const y = p.y - lift(d);
      if (d === 0) ctx.moveTo(p.x, y);
      else ctx.lineTo(p.x, y);
    }
  };
  if (cam.y + vh() < 1300) return;
  // 濡れた砂（波が引いたあと）
  line((d) => 4 + 14 * wave(d));
  for (let d = total; d >= 0; d -= 12) {
    const p = pointOn(SHORE, SHORE_ACC, d);
    ctx.lineTo(p.x, p.y + 4);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(150, 120, 90, 0.16)';
  ctx.fill();
  // 寄せる波の白い泡
  line((d) => 2 + 12 * wave(d));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineWidth = 2.4;
  ctx.lineJoin = 'round';
  ctx.stroke();
  line((d) => -3 + 9 * wave(d + 300));
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  // 海のきらめき
  for (let i = 0; i < 26; i++) {
    const d = hash(i + 7) * total;
    const p = pointOn(SHORE, SHORE_ACC, d);
    const y = p.y + 8 + hash(i + 70) * 30;
    const a = Math.max(0, Math.sin(t * 2.2 + i * 1.9));
    ctx.fillStyle = `rgba(255, 255, 255, ${0.7 * a})`;
    ctx.fillRect(p.x + (hash(i + 3) - 0.5) * 20, y, 3, 1);
  }
}

// ---------------------------------------------------------------- 粒（水しぶき・もや・泡・煙・火の粉）

/** 川・滝・波打ち際の粒（地面の高さ。人物より奥に描く） */
const groundFx = new Particles(500);
/** 川の泡（水の所だけに切り抜いて描く） */
const riverFx = new Particles(200);
/** 噴水の粒（噴水と同じ前後関係で描く） */
const fountainFx = new Particles(320);
/** 煙（人物より手前、空の高さ） */
const skyFx = new Particles(240);
/** 室内（炉の火の粉と煙） */
const roomFx = new Particles(240);

const EMIT = {
  chimney: new Emitter(2.2),
  smithySmoke: new Emitter(1.6),
  fountain: new Emitter(75),
  fountainMist: new Emitter(2.5),
  fallsSpray: new Emitter(30),
  fallsMist: new Emitter(7),
  poolMist: new Emitter(3),
  riverFoam: new Emitter(9),
  shoreFoam: new Emitter(16),
  sparks: new Emitter(9),
  roomSmoke: new Emitter(2),
};

/** 噴水：吹き出し口・上の受け皿・下の受け皿（絵から測った値） */
const FOUNTAIN = { spoutX: 900, spoutY: 752, bowlY: 778, bowlHalf: 16, poolX: 900, poolY: 818 };

let lastT = -1;
let lastArea: AreaId | null = null;

/** 波打ち際の寄せ具合（drawShore と同じ式） */
const shoreWave = (t: number, k: number) => 0.5 + 0.5 * Math.sin(t * 0.9 - k * 0.004);

function splash(ps: Particles, x: number, y: number, n: number, power: number): void {
  for (let i = 0; i < n; i++) {
    ps.add({ kind: 'drop', x, y: y - 1, vx: rand(-1, 1) * 18 * power, vy: -rand(14, 32) * power, ay: 160, life: 0.5, size: 0.9, alpha: 0.75, floorY: y + 1 });
  }
}

/** 木から落ちる葉っぱ（Ronnie の素材）。木ごとに、ときどき1枚ずつ */
const leafEmit = Object.fromEntries(Object.keys(SWAYS).map((k) => [k, new Emitter(0.12)])) as Record<string, Emitter>;

function emitLeaves(dt: number, cam: Camera): void {
  for (const [name, s] of Object.entries(SWAYS)) {
    // 画面の近くの木だけ
    if (s.cx + s.rx < cam.x - 60 || s.cx - s.rx > cam.x + vw() + 60 || s.cy - s.ry > cam.y + vh() || s.pivotY + 60 < cam.y) continue;
    for (let i = leafEmit[name].count(dt); i > 0; i--) {
      const a = rand(0, Math.PI * 2);
      const r = Math.sqrt(rand());
      const floor = s.pivotY + rand(14, 44);
      skyFx.add({
        kind: 'leaf',
        x: s.cx + Math.cos(a) * s.rx * r * 0.8,
        y: s.cy + Math.sin(a) * s.ry * r * 0.6,
        vx: rand(2, 7),
        vy: rand(8, 13),
        life: rand(5, 7),
        size: rand(0.08, 0.11),
        alpha: 0.95,
        look: Math.floor(rand(0, LEAF_COUNT)),
        // 地面に着いたら、少しのあいだ止まってから消える
        floorY: floor,
        onLand: (p) => skyFx.add({ ...p, vx: 0, vy: 0, age: 0, life: 1.6, floorY: undefined, onLand: undefined, rot: p.rot, kind: 'leaf' }),
      });
    }
  }
}

function emitVillage(dt: number, t: number, forgeBusy: boolean): void {
  // 小屋の煙突の煙（いつも少し出ている。風で右へ流れる）
  // （2026-11-19 家を大きな木の家にしたので、煙突の煙は無くなった）
  // 鍛冶小屋：炉が動いているときは屋根から煙
  if (forgeBusy) for (let i = EMIT.smithySmoke.count(dt); i > 0; i--) smoke(skyFx, 1556, 892, 0.8);

  // 噴水：吹き出し口から左右へ弧を描いて落ちる。上の受け皿に落ちるもの、下の受け皿まで落ちるもの
  const f = FOUNTAIN;
  for (let i = EMIT.fountain.count(dt); i > 0; i--) {
    const side = rand() < 0.5 ? -1 : 1;
    const inner = rand() < 0.25;
    const vx = side * (inner ? rand(4, 12) : rand(20, 34));
    fountainFx.add({
      kind: 'drop',
      x: f.spoutX + rand(-1.5, 1.5),
      y: f.spoutY,
      vx,
      vy: -rand(38, 50),
      ay: 170,
      life: 3,
      size: rand(0.9, 1.5),
      alpha: rand(0.6, 0.9),
      floorY: inner ? f.bowlY : f.poolY + rand(-3, 5),
      onLand: (p) => {
        if (rand() < 0.35) splash(fountainFx, p.x, p.y, 2, inner ? 0.6 : 1);
        if (!inner && rand() < 0.3) fountainFx.add({ kind: 'foam', x: p.x, y: p.y, vx: rand(-4, 4), life: rand(0.6, 1.2), size: rand(0.8, 1.6), alpha: 0.7 });
      },
    });
  }
  for (let i = EMIT.fountainMist.count(dt); i > 0; i--) {
    fountainFx.add({ kind: 'mist', x: f.poolX + rand(-30, 30), y: f.poolY - 2, vx: rand(-3, 3), vy: -rand(3, 7), life: rand(1.5, 2.5), size: rand(5, 8), grow: 4, alpha: 0.22 });
  }

  // 滝：落ち口から飛ぶしぶきと、滝つぼから上がるもや・泡
  for (let i = EMIT.fallsSpray.count(dt); i > 0; i--) {
    const x = rand(110, 245);
    groundFx.add({ kind: 'drop', x, y: rand(1280, 1300), vx: rand(-25, 25), vy: -rand(20, 55), ay: 150, life: 1.2, size: rand(0.9, 1.6), alpha: 0.8, floorY: 1300 + rand(0, 12) });
  }
  for (let i = EMIT.fallsMist.count(dt); i > 0; i--) {
    groundFx.add({ kind: 'mist', x: rand(100, 245), y: rand(1282, 1306), vx: rand(-4, 6), vy: -rand(6, 12), drag: 0.3, life: rand(2.2, 3.4), size: rand(7, 11), grow: 6, alpha: 0.3 });
    if (rand() < 0.6) groundFx.add({ kind: 'foam', x: rand(100, 240), y: rand(1296, 1318), vx: rand(-3, 3), vy: rand(2, 8), life: rand(1, 2), size: rand(1, 2.4), alpha: 0.8 });
  }
  for (let i = EMIT.poolMist.count(dt); i > 0; i--) {
    groundFx.add({ kind: 'mist', x: rand(60, 150), y: rand(1400, 1440), vx: rand(-2, 4), vy: -rand(4, 8), life: rand(2, 3), size: rand(6, 9), grow: 5, alpha: 0.2 });
  }

  // 川：流れに乗って下る小さな泡
  const total = RIVER_ACC[RIVER_ACC.length - 1];
  for (let i = EMIT.riverFoam.count(dt); i > 0; i--) {
    const d = rand(0, total * 0.9);
    const p = pointOn(RIVER, RIVER_ACC, d);
    const q = pointOn(RIVER, RIVER_ACC, d + 4);
    const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const half = riverHalf(d / total) * 0.75;
    const off = rand(-half, half);
    const sp = rand(30, 46);
    riverFx.add({ kind: 'foam', x: p.x + p.nx * off, y: p.y + p.ny * off, vx: ((q.x - p.x) / len) * sp, vy: ((q.y - p.y) / len) * sp, life: rand(1.2, 2.4), size: rand(0.7, 1.5), alpha: 0.75 });
  }

  // 波打ち際：寄せる波の先の泡
  const st = SHORE_ACC[SHORE_ACC.length - 1];
  for (let i = EMIT.shoreFoam.count(dt); i > 0; i--) {
    const d = rand(0, st);
    const p = pointOn(SHORE, SHORE_ACC, d);
    const w = shoreWave(t, d);
    const rising = Math.cos(t * 0.9 - d * 0.004) > 0;
    groundFx.add({
      kind: 'foam',
      x: p.x + rand(-6, 6),
      y: p.y - (2 + 12 * w) + rand(-1, 2),
      vx: rand(-3, 3),
      vy: rising ? -rand(3, 8) : rand(2, 6),
      drag: 0.8,
      life: rand(0.8, 1.6),
      size: rand(0.8, 1.8),
      alpha: 0.85,
    });
  }
}

function emitRoom(area: AreaId, dt: number, forgeBusy: boolean): void {
  if (area !== 'smithy' || !forgeBusy) return;
  for (let i = EMIT.sparks.count(dt); i > 0; i--) {
    roomFx.add({ kind: 'spark', x: SMITHY_FIRE.x + rand(-22, 22), y: SMITHY_FIRE.y - rand(0, 8), vx: rand(-14, 14), vy: -rand(25, 60), ay: 12, drag: 0.6, life: rand(0.6, 1.4), size: rand(0.8, 1.6), alpha: 1 });
  }
  // 火口から煙突へ吸い込まれる煙
  for (let i = EMIT.roomSmoke.count(dt); i > 0; i--) {
    roomFx.add({ kind: 'puff', x: SMITHY_FIRE.x + rand(-10, 10), y: SMITHY_FIRE.y - 20, vx: rand(-2, 2), vy: -rand(18, 26), drag: 0.1, life: rand(2.2, 3), size: rand(5, 7), grow: 5, alpha: 0.45, vrot: rand(-0.4, 0.4) });
  }
}

function updateFx(area: AreaId, t: number, forgeBusy: boolean, cam: Camera): void {
  let dt = lastT < 0 ? 0 : t - lastT;
  // 止まっていた後（タブを離れていた等）に、一度に大量に出さない。重いときは1フレーム最大 0.1 秒ずつ進める
  if (dt < 0 || dt > 2) dt = 0.016;
  dt = Math.min(dt, 0.1);
  lastT = t;
  if (area !== lastArea) {
    for (const ps of [groundFx, riverFx, fountainFx, skyFx, roomFx]) ps.clear();
    lastArea = area;
  }
  if (area === 'village') {
    emitVillage(dt, t, forgeBusy);
    emitLeaves(dt, cam);
  } else emitRoom(area, dt, forgeBusy);
  for (const ps of [groundFx, riverFx, fountainFx, skyFx, roomFx]) ps.update(dt);
}

function drawFountain(ctx: Ctx, t: number): void {
  // 受け皿の波紋（水の落ちる左右から広がる）
  for (const side of [-1, 1])
    for (let i = 0; i < 3; i++) {
      const k = (t * 0.6 + i / 3 + (side > 0 ? 0.5 : 0)) % 1;
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.45 * (1 - k)})`;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(FOUNTAIN.poolX + side * 27, FOUNTAIN.poolY + 1, 3 + 14 * k, 1 + 4 * k, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  // きらめき
  for (let i = 0; i < 6; i++) {
    const a = Math.max(0, Math.sin(t * 3 + i * 2.3));
    ctx.fillStyle = `rgba(255, 255, 255, ${a})`;
    ctx.fillRect(868 + hash(i + 20) * 64, 812 + hash(i + 30) * 12, 1.6, 1.6);
  }
  fountainFx.draw(ctx);
}

/** リンゴの木の実（Ronnie のリンゴの絵。木といっしょに揺れる） */
function drawApples(ctx: Ctx, s: GameState, t: number): void {
  const img = itemArt('apple');
  if (!img) return;
  const h = 14;
  const w = (img.naturalWidth / img.naturalHeight) * h;
  APPLES.forEach((a, i) => {
    if (!s.apples[i]) return;
    const sw = SWAYS[a.tree];
    const dx = sw ? swayAt(sw, a.y, t) : 0;
    ctx.drawImage(img, a.x + dx - w / 2, a.y - h / 2, w, h);
  });
}

/** 落ちている物（拾える）。ふわっと上下して、ときどききらりと光る */
function pickupDrawable(kind: keyof typeof PICKUP_NAMES, x: number, y: number, t: number): Drawable {
  const icon = kind === 'fish' ? 'fish' : `mana-${kind.slice(5)}`;
  return {
    y,
    x,
    draw: (c) => {
      const img = itemArt(icon);
      const bob = kind === 'fish' ? 0 : Math.sin(t * 2.4 + x * 0.05) * 1.5 - 2;
      drawShadow(c, x, y, 22);
      if (img && kind === 'fish') {
        const h = 21;
        const w = (img.naturalWidth / img.naturalHeight) * h;
        c.drawImage(img, x - w / 2, y - h + bob, w, h);
      } else if (img) {
        // マナの絵は重心が真ん中の正方形（余白つき）。中心を足元の少し上に置く
        const s = 31;
        c.drawImage(img, x - s / 2, y - 14 - s / 2 + bob, s, s);
      }
      const k = Math.max(0, Math.sin(t * 1.7 + x));
      if (k > 0.9) {
        c.fillStyle = `rgba(255, 255, 255, ${(k - 0.9) * 8})`;
        c.fillRect(x + 4, y - 17 + bob, 2.2, 2.2);
      }
    },
  };
}

function drawRiver(ctx: Ctx, t: number): void {
  if (!riverMask || !riverLayer) return;
  const lc = riverLayer.getContext('2d')!;
  lc.globalCompositeOperation = 'source-over';
  lc.clearRect(0, 0, RIVER_BOX.w, RIVER_BOX.h);
  lc.save();
  lc.translate(-RIVER_BOX.x, -RIVER_BOX.y);
  flowStreaks(lc, RIVER, RIVER_ACC, t, 46, 38, (f) => riverHalf(f) * 0.8, 12, 0.55, 0);
  riverFx.draw(lc);
  lc.restore();
  lc.globalCompositeOperation = 'destination-in';
  lc.drawImage(riverMask, 0, 0);
  lc.globalCompositeOperation = 'source-over';
  ctx.drawImage(riverLayer, RIVER_BOX.x, RIVER_BOX.y);
}

function drawWater(ctx: Ctx, t: number, cam: Camera): void {
  const near = (x0: number, y0: number, x1: number, y1: number) => x1 > cam.x && x0 < cam.x + vw() && y1 > cam.y && y0 < cam.y + vh();
  if (near(RIVER_BOX.x, RIVER_BOX.y, RIVER_BOX.x + RIVER_BOX.w, RIVER_BOX.y + RIVER_BOX.h)) drawRiver(ctx, t);
  if (near(80, 1080, 320, 1460)) flowStreaks(ctx, FALLS, FALLS_ACC, t, 60, 110, 90, 22, 0.6, 500);
  drawShore(ctx, t, cam);
  groundFx.draw(ctx);
}

// ---------------------------------------------------------------- 人物

type Drawable = { y: number; x: number; draw: (ctx: Ctx) => void };

/** 仲間の前のフレームの位置（動いているかを見る） */
const lastPos: Partial<Record<'moku' | 'momo', { x: number; y: number }>> = {};

function companionDrawable(c: Companion, kind: 'moku' | 'momo', sleepTime: boolean, t: number, clock: number): Drawable {
  // 眠る時間でも、寝床へ飛んでいる間は起きている姿
  const asleep = isResting(c, kind, sleepTime);
  // 飛べる2匹なので、起きているときはふわふわ浮く（ゆっくり、小さく）
  const cs = charScaleAt(c.area, c.y);
  const float = (asleep ? 0 : Math.sin(t * 2.2 + (kind === 'moku' ? 0 : 2)) * 1.5 - (kind === 'momo' ? 12 : 3) * liftOf(c, kind)) * cs;
  return {
    // 家の中を飛んでいる間は、家具の後ろに隠れないよう手前に描く
    y: c.area === 'hut' && !asleep ? c.y + 1000 : c.y,
    x: c.x,
    draw: (ctx) => {
      drawShadow(ctx, c.x, c.y, (asleep ? 26 : 20) * cs);
      // Ronnie の素材の絵（向き4つ×羽ばたき）。ももっちゅは飛んでいるのでいつも速く羽ばたき、
      // モクちゃんは動いているときと、ときどき羽ばたく
      const moving = Math.hypot(c.x - (lastPos[kind]?.x ?? c.x), c.y - (lastPos[kind]?.y ?? c.y)) > 0.05;
      lastPos[kind] = { x: c.x, y: c.y };
      // 羽ばたきは1秒に4回ほど（速すぎると絵が読めない）
      const flap = !asleep && (kind === 'momo' ? Math.floor(t * 4.5) % 2 === 0 : moving ? Math.floor(t * 4) % 2 === 0 : Math.floor(t * 3) % 6 === 0);
      const pose = asleep ? { name: sleepPose(kind, clock), mirror: false } : companionPose(kind, c.dir, flap);
      const img = spriteArt(pose.name);
      if (img) {
        // 眠っているときは寝姿の絵で、ゆっくり呼吸させる
        const squash = asleep ? 1 + Math.sin(t * 1.6) * 0.015 : 1 + Math.sin(t * 2.4 + (kind === 'moku' ? 0 : 1)) * 0.01;
        if (asleep) drawArtAtFeet(ctx, img, c.x, c.y + 1, COMPANION_SCALE[kind] * cs, pose.mirror, squash);
        // 起きているときは、羽ばたいても体の位置が変わらないよう重心でそろえる
        else drawArtAtCenter(ctx, pose.name, img, c.x, c.y + float + 1 - COMPANION_BODY[kind] * cs, COMPANION_SCALE[kind] * cs, pose.mirror, squash);
      } else {
        const frames = kind === 'moku' ? MOKU : MOMO;
        const def = asleep ? frames.sleep : flap ? (kind === 'moku' ? MOKU.hop : MOMO.flap) : frames.idle;
        drawAtFeet(ctx, def, c.x, c.y + float + 1, c.dir === 'left', SPRITE_SCALE * cs);
      }
      if (asleep) {
        const z = Math.floor(t * 1.5) % 3;
        ctx.globalAlpha = 0.85;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(spriteImage(ZZZ), c.x + (10 + z * 2) * cs, c.y - ((kind === 'momo' ? 32 : 46) + z * 5) * cs, 7 * cs, 7 * cs);
        ctx.imageSmoothingEnabled = true;
        ctx.globalAlpha = 1;
      }
    },
  };
}

// ---------------------------------------------------------------- 光

type RGB = [number, number, number];
/** 時刻ごとの色（乗算）。昼は白＝そのまま */
const SKY: [number, RGB][] = [
  [0, [62, 72, 140]],
  [4.5, [62, 72, 140]],
  [5.5, [140, 120, 170]],
  [6.5, [255, 214, 200]],
  [8, [255, 255, 255]],
  [16, [255, 255, 255]],
  [17.5, [255, 214, 165]],
  [19, [210, 140, 140]],
  [20.5, [110, 98, 170]],
  [22, [70, 80, 150]],
  [24, [62, 72, 140]],
];

export function skyColor(hour: number): RGB {
  for (let i = 1; i < SKY.length; i++) {
    const [h1, c1] = SKY[i];
    const [h0, c0] = SKY[i - 1];
    if (hour <= h1) {
      const k = (hour - h0) / (h1 - h0 || 1);
      return [0, 1, 2].map((j) => Math.round(c0[j] + (c1[j] - c0[j]) * k)) as RGB;
    }
  }
  return SKY[0][1];
}

/** 暗さ 0（昼）〜1（真夜中） */
export function darkness(hour: number): number {
  const [r, g, b] = skyColor(hour);
  return Math.min(1, Math.max(0, (1 - (r + g + b) / (3 * 255)) / 0.6));
}

/** 牛小屋の左上のランタン（ガラスの真ん中）と、窓ガラスの形 */
const BARN_LANTERN = { x: 134, y: 293 };
const BARN_WINDOW: [number, number][] = [[238, 220], [338, 190], [340, 280], [240, 310]];
const BARN_WINDOW_BOX = { x0: 236, y0: 188, x1: 342, y1: 312 };

function glow(ctx: Ctx, x: number, y: number, r: number, color: string, alpha: number): void {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color.replace('A', String(alpha)));
  g.addColorStop(1, color.replace('A', '0'));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

function vignette(ctx: Ctx): void {
  const g = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.45, VIEW_W / 2, VIEW_H / 2, VIEW_W * 0.62);
  g.addColorStop(0, 'rgba(10, 8, 24, 0)');
  g.addColorStop(1, 'rgba(10, 8, 24, 0.35)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
}

// ---------------------------------------------------------------- 本体

export function drawWorld(ctx: Ctx, s: GameState, anim: PlayerAnim, t: number, clock = s.clock): Camera {
  const area = s.player.area;
  const a = areaArt(area);
  updateZoom(area, t);
  const cam = cameraFor(s);
  const forgeBusy = s.forge.queue.length > 0 || s.forge.ready > 0;
  updateFx(area, t, forgeBusy, cam);
  const inView = (co: Cutout) => co.x1 > cam.x && co.x0 < cam.x + vw() && co.y1 > cam.y && co.y0 < cam.y + vh();
  ctx.save();
  ctx.scale(1 / zoom, 1 / zoom);
  ctx.translate(-cam.x, -cam.y);
  if (a?.ready) {
    // 絵からはみ出す所は切り詰めて描く（村全体を映すときは、絵の左右に暗い帯が出る）
    const sx = Math.max(0, cam.x);
    const sy = Math.max(0, cam.y);
    const sw = Math.min(a.img.naturalWidth, cam.x + vw()) - sx;
    const sh = Math.min(a.img.naturalHeight, cam.y + vh()) - sy;
    ctx.drawImage(a.img, sx, sy, sw, sh, sx, sy, sw, sh);
  }
  else if (area === 'village') {
    ctx.fillStyle = '#9cbf6a';
    ctx.fillRect(cam.x, cam.y, vw(), vh());
  } else {
    ctx.drawImage(interiorImage(area), 0, 0, 800, 450);
    roomFx.draw(ctx);
  }

  const items: Drawable[] = [];
  if (area === 'village') {
    // 風に揺れる木
    for (const sw of a?.sways ?? []) if (inView(sw)) drawSwayed(ctx, sw, sw.sway!, t);
    drawWater(ctx, t, cam);
    drawApples(ctx, s, t);
    for (const p of s.pickups) items.push(pickupDrawable(p.kind, p.x, p.y, t));
    s.plots.forEach((p, i) => drawPlot(ctx, i, p, items));
    for (const c of cows) items.push(cowDrawable(c, t));
    // 噴水の水しぶき（噴水の絵の切り抜きのすぐ手前）
    items.push({ y: 841, x: FOUNTAIN.poolX, draw: (c) => drawFountain(c, t) });
  }

  // 仲間（同じエリアにいるときだけ）
  const moku = s.companions.moku;
  if (moku.met && moku.area === area) items.push(companionDrawable(moku, 'moku', mokuAsleep(clock), t, clock));
  const momo = s.companions.momo;
  if (momo.met && momo.area === area) items.push(companionDrawable(momo, 'momo', momoAsleep(clock), t, clock));

  // 主人公
  const p = s.player;
  const facing = p.dir === 'left' || p.dir === 'right' ? 'side' : p.dir;
  const step = anim.moving ? Math.floor(anim.walked / 11) % 4 : 0;
  items.push({
    y: p.y,
    x: p.x,
    draw: (c) => {
      const ps = charScaleAt(p.area, p.y);
      drawShadow(c, p.x, p.y, 30 * ps);
      drawAtFeet(c, PLAYER[facing][step], p.x, p.y + 2 * ps, p.dir === 'left', SPRITE_SCALE * ps);
    },
  });

  // 手前に来る絵（建物・木・岩・看板など）。奥に人物がいるときだけ、その人物の上に重ねて描く。
  // 揺れる木だけは、奥にいる人物が境目に近いほど薄くして切り替わりをなめらかにする（ほかの物は、
  // 薄くすると人が透けて見えてしまうので薄くしない。2026-11-17 Ronnie 指示）
  const chars = items.slice();
  for (const co of a?.cutouts ?? []) {
    let alpha = 1;
    let deepest = -Infinity;
    for (const ch of chars) {
      if (ch.x < co.x0 - 16 || ch.x > co.x1 + 16 || !isBehind(co, ch.x, ch.y)) continue;
      deepest = Math.max(deepest, ch.y);
      if (co.sway) alpha = Math.min(alpha, Math.min(1, (co.baseY - ch.y) / 14));
    }
    if (deepest === -Infinity) continue; // 奥に誰もいなければ、背景の絵のままでよい
    items.push({
      y: co.base ? deepest + 0.001 : co.baseY,
      x: (co.x0 + co.x1) / 2,
      draw: (g) => {
        g.globalAlpha = alpha;
        if (co.sway) drawSwayed(g, co, co.sway, t);
        else g.drawImage(co.img, co.x0, co.y0);
        g.globalAlpha = 1;
      },
    });
  }

  items.sort((a1, b1) => a1.y - b1.y);
  for (const it of items) it.draw(ctx);
  if (area === 'village') skyFx.draw(ctx);

  // ---- 光
  const hour = hourFloat(clock);
  const dark = darkness(hour);
  // 外（村・森）は空の色で暗くする
  if (area === 'village' || area === 'forest') {
    const [r, g, b] = skyColor(hour);
    if (r + g + b < 765) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(cam.x, cam.y, vw(), vh());
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  if (area === 'forest') {
    // 森は明かりなし
  } else if (area === 'village') {
    if (dark > 0.15) {
      ctx.globalCompositeOperation = 'lighter';
      for (const w of WINDOWS.hut) {
        glow(ctx, w.x, w.y, 10, 'rgba(255, 210, 120, A)', 0.8 * dark);
        glow(ctx, w.x, w.y + 14, 46, 'rgba(255, 170, 80, A)', 0.3 * dark);
      }
      glow(ctx, WINDOWS.forge.x, WINDOWS.forge.y, forgeBusy ? 14 : 8, 'rgba(255, 140, 60, A)', (forgeBusy ? 0.9 : 0.5) * dark);
      glow(ctx, WINDOWS.forge.x, WINDOWS.forge.y + 20, forgeBusy ? 70 : 36, 'rgba(255, 110, 40, A)', (forgeBusy ? 0.4 : 0.18) * dark);
      // ホタル（広場と川べり）
      for (let i = 0; i < 40; i++) {
        const fx = 400 + ((i * 397) % 1300) + Math.sin(t * 0.7 + i) * 30;
        const fy = 680 + ((i * 211) % 520) + Math.cos(t * 0.5 + i * 2) * 20;
        const blink = (Math.sin(t * 2 + i * 1.7) + 1) / 2;
        if (fx < cam.x - 8 || fy < cam.y - 8 || fx > cam.x + vw() + 8 || fy > cam.y + vh() + 8) continue;
        glow(ctx, fx, fy, 8, 'rgba(210, 255, 140, A)', 0.5 * blink * dark);
        ctx.fillStyle = `rgba(240, 255, 200, ${blink * dark})`;
        ctx.fillRect(fx, fy, 1.2, 1.2);
      }
      ctx.globalCompositeOperation = 'source-over';
    } else if (forgeBusy) {
      ctx.globalCompositeOperation = 'lighter';
      glow(ctx, WINDOWS.forge.x, WINDOWS.forge.y, 10, 'rgba(255, 120, 50, A)', 0.35 + 0.1 * Math.sin(t * 6));
      ctx.globalCompositeOperation = 'source-over';
    }
  } else {
    // 室内：夜は暗く、ろうそくや炉の明かりが灯る
    if (area === 'barn') {
      // 窓の外は空の色（夜は暗い青）
      const [r, g, b] = skyColor(hour);
      if (r + g + b < 765) {
        ctx.save();
        ctx.beginPath();
        BARN_WINDOW.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
        ctx.clip();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(BARN_WINDOW_BOX.x0, BARN_WINDOW_BOX.y0, BARN_WINDOW_BOX.x1 - BARN_WINDOW_BOX.x0, BARN_WINDOW_BOX.y1 - BARN_WINDOW_BOX.y0);
        ctx.restore();
      }
    }
    if (dark > 0.05) {
      ctx.globalCompositeOperation = 'multiply';
      const k = 1 - 0.45 * dark;
      ctx.fillStyle = `rgb(${Math.round(255 * k)}, ${Math.round(235 * k)}, ${Math.round(220 * k)})`;
      ctx.fillRect(0, 0, AREAS[area].w, AREAS[area].h);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.globalCompositeOperation = 'lighter';
    if (area === 'barn' && dark > 0.15) {
      // 左上のランタンに火が入る（ゆらぐ）
      const f = 0.04 * Math.sin(t * 9) + 0.03 * Math.sin(t * 13.7);
      glow(ctx, BARN_LANTERN.x, BARN_LANTERN.y, 16, 'rgba(255, 220, 140, A)', (0.9 + f) * dark);
      glow(ctx, BARN_LANTERN.x, BARN_LANTERN.y + 10, 190, 'rgba(255, 170, 80, A)', (0.32 + f) * dark);
    }
    if (area === 'hut') glow(ctx, 496, 112, 110, 'rgba(255, 190, 110, A)', 0.15 + 0.3 * dark + 0.03 * Math.sin(t * 9));
    if (area === 'smithy') {
      const f = forgeBusy ? 0.55 + 0.08 * Math.sin(t * 7) : 0.12;
      glow(ctx, SMITHY_FIRE.x, SMITHY_FIRE.y, forgeBusy ? 120 : 50, 'rgba(255, 120, 40, A)', f);
    }
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();
  vignette(ctx);
  return cam;
}
