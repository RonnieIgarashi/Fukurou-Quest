// 文字の点検：全画面を順に出して、枠や画面からのはみ出し・文字どうしの重なりを数える。
// 使い方：npm run build のあと、このファイルを public/js/ に写し、ブラウザのコンソールで
//   (await import('/js/text_audit.js')).run()
// セーブデータを書き換えるので、ふだん遊ぶ http://localhost:8766/ ではなく http://127.0.0.1:8766/ で開く。
import { createGame, MANA_IDS } from './core/state.js';
import { newSaveFile } from './core/save/schema.js';
import { LocalSaveStore } from './core/save/localStore.js';
import { inventoryItems, optionsFor, runItemAction, runTask } from './core/tasks.js';
import { LOOK, LOOK_NIGHT, STORY } from './core/story.js';

const P = CanvasRenderingContext2D.prototype;
const canvas = document.getElementById('screen');
let cap = null;
let rects = [];
let clips = [];
const stack = [];

function patch() {
  if (P.__audit) return;
  P.__audit = true;
  const wrap = (name, fn) => {
    const o = P[name];
    P[name] = function (...a) {
      if (cap) fn.call(this, ...a);
      return o.apply(this, a);
    };
  };
  wrap('fillRect', function (x, y, w, h) {
    if (String(this.fillStyle).startsWith('rgba(22, 20, 48') && this.canvas !== canvas) cap.frames.push({ x: x - 1, y: y - 1, w: w + 2, h: h + 2 });
  });
  wrap('beginPath', function () { if (this.canvas === canvas) rects = []; });
  wrap('rect', function (x, y, w, h) { if (this.canvas === canvas) rects.push({ x, y, w, h }); });
  wrap('clip', function () { if (this.canvas === canvas && rects[1]) clips = [...clips, rects[1]]; });
  wrap('save', function () { if (this.canvas === canvas) stack.push(clips); });
  wrap('restore', function () { if (this.canvas === canvas) clips = stack.pop() ?? []; });
  wrap('fillText', function (text, x, y) {
    if (this.canvas !== canvas) return;
    const s = canvas.width / 384;
    const size = parseFloat(this.font) / s;
    const w = this.measureText(text).width / s;
    let left = x / s;
    if (this.textAlign === 'center') left -= w / 2;
    if (this.textAlign === 'right') left -= w;
    cap.texts.push({ text, x: left, y: y / s, w, h: size, color: this.fillStyle, covers: clips.map((c) => ({ x: c.x / s, y: c.y / s, w: c.w / s, h: c.h / s })) });
  });
}

const inside = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
const hidden = (t, x, y) => t.covers.some((c) => inside(c, x, y));
const found = new Map();
let checked = 0;

function report(state, kind, what) {
  const k = `${kind}｜${what}`;
  if (!found.has(k)) found.set(k, state);
}

/** 1コマ描いて、はみ出しと重なりを調べる */
function shot(state) {
  cap = { frames: [], texts: [] };
  window.fq.frame();
  const { frames, texts: all } = cap;
  cap = null;
  checked++;
  const texts = all.filter((t) => t.color !== '#1a1630' && t.color !== '#3a2a60' && t.text.trim());
  const E = 0.6;
  for (const t of texts) {
    const cx = t.x + t.w / 2;
    const cy = t.y + t.h / 2;
    if (t.x < -E || t.x + t.w > 384 + E || t.y < -E || t.y + t.h > 216 + E) report(state, '画面の外', t.text);
    if (hidden(t, cx, cy)) continue;
    const mine = frames.filter((f) => inside(f, cx, cy)).sort((a, b) => a.w * a.h - b.w * b.h)[0];
    if (mine) {
      if (t.x < mine.x + 1 || t.x + t.w > mine.x + mine.w - 1 + E || t.y < mine.y || t.y + t.h > mine.y + mine.h - 1 + E) report(state, '枠の外', t.text);
    } else if (frames.some((f) => t.x < f.x + f.w - E && t.x + t.w > f.x + E && t.y < f.y + f.h - E && t.y + t.h > f.y + E && !t.covers.some((c) => c.x === f.x && c.y === f.y))) report(state, '枠に重なる', t.text);
  }
  for (let i = 0; i < texts.length; i++)
    for (let j = i + 1; j < texts.length; j++) {
      const a = texts[i];
      const b = texts[j];
      const x0 = Math.max(a.x, b.x) + E;
      const x1 = Math.min(a.x + a.w, b.x + b.w) - E;
      const y0 = Math.max(a.y, b.y) + E;
      const y1 = Math.min(a.y + a.h, b.y + b.h) - E;
      if (x1 <= x0 || y1 <= y0) continue;
      let hit = false;
      for (let u = 0; u <= 8 && !hit; u++)
        for (let v = 0; v <= 3 && !hit; v++) {
          const px = x0 + ((x1 - x0) * u) / 8;
          const py = y0 + ((y1 - y0) * v) / 3;
          if (!hidden(a, px, py) && !hidden(b, px, py)) hit = true;
        }
      if (hit) report(state, '文字どうし', `${a.text} × ${b.text}`);
    }
  return { frames, texts };
}

const key = (code) => {
  window.dispatchEvent(new KeyboardEvent('keydown', { code }));
  window.dispatchEvent(new KeyboardEvent('keyup', { code }));
};
const press = (code, state) => {
  key(code);
  return shot(state);
};
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const isKana = () => localStorage.getItem('fukurou-quest.kana') === '1';

/** 会話を最後のページまで送りながら見る */
function talk(lines, state) {
  window.fq.say(lines);
  shot(state);
  for (let n = 0; n < 60; n++) {
    const r = shot(state);
    if (!r.frames.some((f) => f.y === 146 && f.h === 64)) break;
    key('KeyZ');
  }
  window.fq.reset();
}

/** いろいろな状態のゲームデータ */
function variants() {
  const out = [];
  const make = (f) => {
    const g = createGame('ヴァヴァヴァ');
    f(g);
    out.push(g);
  };
  const rich = (g) => {
    g.clock = 99 * 1440 + 20 * 60;
    for (const m of MANA_IDS) g.inv.mana[m] = 128;
    for (const k of Object.keys(g.inv.goods)) g.inv.goods[k] = 128;
    for (const k of Object.keys(g.inv.crops)) g.inv.crops[k] = 128;
    g.companions.momo.met = true;
  };
  make(rich);
  make((g) => { rich(g); g.water.carried = { pure: 1, river: 1 }; g.water.barrelPure = 20; g.forge.queue = [100, 200]; g.forge.ready = 1; });
  make((g) => { rich(g); g.water.carried = { pure: 1, river: 0 }; g.water.barrelPure = 10; g.forge.ready = 3; g.clock = 99 * 1440 + 600; });
  make((g) => {
    g.clock = 600;
    for (const m of MANA_IDS) g.inv.mana[m] = 0;
    for (const k of Object.keys(g.inv.goods)) g.inv.goods[k] = 0;
    for (const k of Object.keys(g.inv.crops)) g.inv.crops[k] = 0;
    g.sack = { day: 1, taken: 99 };
    g.forest = { woodDay: 1, woodTaken: 99 };
  });
  return out;
}

const PLOT_STATES = [
  { stage: 'wild' },
  { stage: 'tilled', crop: null },
  { stage: 'growing', crop: 'bean', growth: 0, watered: 'none', fed: false, dry: true },
  { stage: 'growing', crop: 'wheat', growth: 1, watered: 'river', fed: false, stalled: true, dry: false },
  { stage: 'growing', crop: 'wheat', growth: 1, watered: 'pure', fed: true },
  { stage: 'ready', crop: 'wheat', growth: 9, pureDays: 9 },
];

function field(mode) {
  const fq = window.fq;
  const reasons = new Set(['のどが渇いてきた。水くみ場で水を飲もう。', 'のどがカラカラで、走れない……。', '炉の白のマナが、火のマナに変わった（2）。', '建物の中では引いて見られません。', '森の中では引いて見られません。', '村全体の見え方（Q で切り替え）', '日記帳に記録しました。', 'セーブできませんでした（ブラウザの保存領域がいっぱいかもしれません）。', '100日目 20:00 から再開しました。']);
  const said = new Set();
  const spots = ['bed', 'desk', 'forge', 'barrel', 'appleTree', 'sack', 'log'].map((kind) => ({ kind }));
  for (const g of variants()) {
    Object.assign(fq.game, structuredClone(g));
    const cases = [...spots.map((s) => [s, null]), ...PLOT_STATES.map((p) => [{ kind: 'plot', plot: 0 }, p])];
    for (const [spot, plot] of cases) {
      if (plot) Object.assign(fq.game.plots[0], plot);
      const opts = optionsFor(fq.game, spot);
      fq.reset();
      fq.openTask(spot);
      const name = `${mode} 行動メニュー ${spot.kind}`;
      shot(name);
      fq.toast('きれいな水を持っていない（水くみ場でくめる）');
      shot(`${name}＋知らせ`);
      opts.forEach(() => press('ArrowDown', name));
      for (const o of opts) {
        if (o.disabled) reasons.add(o.disabled);
        else for (const m of runTask(structuredClone(fq.game), spot, o.id).messages) said.add(m);
      }
    }
    // 持ち物：全部の行・全部の行動・選べない理由
    fq.reset();
    press('KeyX', `${mode} メニュー`);
    const items = inventoryItems(fq.game);
    press('KeyZ', `${mode} 持ち物`);
    items.forEach((it) => {
      const name = `${mode} 持ち物 ${it.name}`;
      press('KeyZ', name);
      it.actions.forEach((a) => {
        if (a.disabled) {
          press('KeyZ', `${name} 知らせ`);
          reasons.add(a.disabled);
        } else for (const m of runItemAction(structuredClone(fq.game), it.id, a.id).messages) said.add(m);
        press('ArrowDown', name);
      });
      press('KeyX', name);
      press('ArrowDown', name);
    });
    fq.reset();
    // メニューと仲間
    press('KeyX', `${mode} メニュー`);
    for (let i = 0; i < 6; i++) press('ArrowDown', `${mode} メニュー`);
    press('ArrowDown', `${mode} メニュー`);
    press('KeyZ', `${mode} なかま`);
    fq.toast('のどが渇いてきた。水くみ場で水を飲もう。');
    shot(`${mode} なかま＋知らせ`);
    fq.reset();
  }
  // 知らせ：1つずつと、長い3つを同時に
  for (const r of reasons) {
    fq.reset();
    fq.toast(r);
    shot(`${mode} 知らせ`);
  }
  fq.reset();
  [...reasons].sort((a, b) => b.length - a.length).slice(0, 3).forEach((r) => fq.toast(r));
  shot(`${mode} 知らせ3つ`);
  for (const l of [...Object.values(STORY), ...Object.values(LOOK), ...Object.values(LOOK_NIGHT)]) talk(l, `${mode} 会話`);
  for (const m of said) talk([{ speaker: 'narration', text: m }], `${mode} 結果の文`);
  fq.say([{ speaker: 'player', text: 'ドラゴン' }]);
  [...reasons].sort((a, b) => b.length - a.length).slice(0, 3).forEach((r) => fq.toast(r));
  shot(`${mode} 会話＋知らせ3つ`);
  fq.reset();
}

async function setKana(on) {
  if (isKana() === on) return;
  window.fq.reset();
  key('KeyX'); shot('切り替え');
  for (let i = 0; i < 3; i++) press('ArrowDown', '切り替え');
  press('KeyZ', '切り替え');
  press('KeyX', '切り替え');
}

export async function run() {
  if (location.hostname === 'localhost') throw new Error('セーブデータを消さないよう、127.0.0.1 で開いてください');
  patch();
  window.requestAnimationFrame = () => 0; // コマ送りはこちらでする
  await document.fonts.load('12px "DotGothic16"', 'あア亜');
  found.clear();
  checked = 0;
  localStorage.clear();
  const store = new LocalSaveStore(localStorage);
  for (const id of ['slot1', 'slot2']) {
    const g = createGame('ヴァヴァヴァ');
    g.clock = 99 * 1440 + 20 * 60;
    await store.save(newSaveFile(id, g, new Date()));
  }
  await wait(100);
  for (const kana of [false, true]) {
    const mode = kana ? 'ひらがな' : '漢字';
    shot('開始');
    // タイトル（2周目はフィールドのメニューから戻ってくる）
    if (isKana() !== kana) {
      press('ArrowUp', `${mode} タイトル`);
      press('KeyZ', `${mode} タイトル＋知らせ`);
      press('ArrowDown', `${mode} タイトル＋知らせ`);
    }
    window.fq.toast('つづきのデータがありません。');
    shot(`${mode} タイトル＋知らせ`);
    key('KeyZ'); shot('移動'); await wait();
    shot(`${mode} 日記帳（新しく）`);
    press('ArrowUp', `${mode} 日記帳（新しく）`);
    press('KeyZ', `${mode} 上書きの確認`);
    shot(`${mode} 上書きの確認`);
    press('KeyZ', `${mode} 名前`);
    shot(`${mode} 名前`);
    press('ArrowUp', `${mode} 名前`);
    press('ArrowRight', `${mode} 名前`);
    window.fq.toast('名前を1文字以上入れてください。');
    shot(`${mode} 名前＋知らせ`);
    key('Escape'); shot('移動'); await wait();
    key('KeyX'); shot('移動');
    press('ArrowDown', `${mode} タイトル`);
    key('KeyZ'); shot('移動'); await wait();
    shot(`${mode} 日記帳（つづき）`);
    key('KeyZ'); shot('移動'); await wait();
    shot(`${mode} 再開`);
    await setKana(kana);
    field(mode);
    // タイトルへ
    key('KeyX'); shot('移動');
    for (let i = 0; i < 4; i++) press('ArrowDown', `${mode} メニュー`);
    key('KeyZ'); shot('移動'); await wait();
    press('ArrowUp', `${mode} タイトル`);
  }
  const rows = [...found].map(([k, s]) => `${s}｜${k}`);
  return { checked, 漢字: rows.filter((r) => r.startsWith('漢字')).length, ひらがな: rows.filter((r) => r.startsWith('ひらがな')).length, rows };
}
export { shot, press, key, setKana };
