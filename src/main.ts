// 起動と画面の切り替え（タイトル → セーブ枠 → 名前入力 → ムービー → フィールド）。
import { dayOf, formatClock, hourFloat, START_TIME } from './core/clock.js';
import { AreaId, AREAS, ENTRANCES, EXIT_TO_VILLAGE, HOME, charScale, charScaleAt, isBlockedAt, nearestFree, Spot, spotAt } from './core/map.js';
import { appendKana, backspace, isValidName, KANA_GRID } from './core/names.js';
import { BODY, NAME_MAX, TIME, WATER } from './core/params.js';
import { LocalSaveStore, MemoryKeyValue, slotIds } from './core/save/localStore.js';
import { newSaveFile } from './core/save/schema.js';
import { SaveStore, SaveSummary } from './core/save/store.js';
import { pickupAt, takePickup } from './core/forage.js';
import { advance, checkBedtime, GameEvent, mokuAsleep, momoAsleep } from './core/sim.js';
import { createGame, Dir, GameState, MANA_IDS, ManaId } from './core/state.js';
import { fillName, Line, lookLines as lookLinesFor, Speaker, STORY, STORY_MOVIE, StoryId } from './core/story.js';
import { inventoryItems, optionsFor, runItemAction, runTask, TaskOption } from './core/tasks.js';
import { clearInput, endFrame, initInput, isHeld, wasPressed, initPointer } from './input.js';
import { isResting, settleInBed, stepCompanion } from './core/companion.js';
import { BASE_H, BASE_W, Ctx, spriteImage, VIEW_W } from './view/gfx.js';
import { movieExists, playMovie, portrait, preloadPortraits } from './view/media.js';
import { drawCursor, drawFrame, Screen } from './view/screen.js';
import { MOKU, MOMO, PLAYER, SpriteDef } from './view/sprites.js';
import { fitBox, itemArt } from './view/art.js';
import { cameraFor, currentZoom, cycleZoom, darkness, drawWorld, PlayerAnim, updateCows } from './view/world.js';

// ---------------------------------------------------------------- 準備

const canvas = document.getElementById('screen') as HTMLCanvasElement;
const screen = new Screen(canvas);

function browserStorage() {
  try {
    const k = '__fukurou_test__';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    return window.localStorage;
  } catch {
    return new MemoryKeyValue(); // プライベートブラウズなどで使えないときは、閉じるまでの一時保存
  }
}
const store: SaveStore = new LocalSaveStore(browserStorage());

initInput();
preloadPortraits(['player', 'moku', 'momo']);
initPointer(canvas, screen.hits, BASE_W, BASE_H);

type Scene = 'title' | 'slots' | 'name' | 'field';
let scene: Scene = 'title';
let t = 0;

function go(next: Scene): void {
  scene = next;
  clearInput();
}

// ---------------------------------------------------------------- タイトル

const TITLE_ITEMS = ['はじめから', 'つづきから', 'もじ'];
let titleIdx = 0;

// ---- ひらがなモード（端末ごとの設定。セーブデータには入れない）
const KANA_KEY = 'fukurou-quest.kana';
try {
  screen.kana = window.localStorage.getItem(KANA_KEY) === '1';
} catch {
  /* 設定を読めない環境では漢字のまま */
}
function toggleKana(): void {
  screen.kana = !screen.kana;
  try {
    window.localStorage.setItem(KANA_KEY, screen.kana ? '1' : '0');
  } catch {
    /* 保存できなくても、この場では切り替わる */
  }
  // すばやく切り替えたとき、前の知らせが残って混乱しないよう、前の知らせは消してから出す
  toasts = toasts.filter((m) => m.key !== 'kana');
  toast(screen.kana ? 'ひらがなで表示します。' : '漢字で表示します。', 'kana');
}
const kanaLabel = () => (screen.kana ? 'もじ：ひらがな' : 'もじ：かんじ');
const titleBg: GameState = createGame('');

function updateTitle(): void {
  if (wasPressed('up')) titleIdx = (titleIdx + TITLE_ITEMS.length - 1) % TITLE_ITEMS.length;
  if (wasPressed('down')) titleIdx = (titleIdx + 1) % TITLE_ITEMS.length;
  if (wasPressed('ok')) {
    if (titleIdx === 2) toggleKana();
    else void openSlots(titleIdx === 0 ? 'new' : 'continue');
  }
}

function drawTitle(ctx: Ctx): void {
  // 背景は村。1分で1日がめぐる
  titleBg.clock = START_TIME - 60 + Math.floor((t * 24) % 1440);
  titleBg.player.x = 905;
  titleBg.player.y = 930;
  drawWorld(screen.world, titleBg, { moving: false, walked: 0 }, t);
  ctx.fillStyle = 'rgba(10, 8, 30, 0.35)';
  ctx.fillRect(0, 0, BASE_W, BASE_H);
  screen.text(BASE_W / 2, 44, 'フクロウクエスト', { size: 30, align: 'center', color: '#fff6d8', shadow: '#3a2a60' });
  screen.text(BASE_W / 2, 82, '— プロトタイプ —', { size: 10, align: 'center', color: '#c8c0f0' });
  drawFrame(ctx, BASE_W / 2 - 52, 116, 104, 60);
  TITLE_ITEMS.forEach((label, i) => {
    screen.text(BASE_W / 2 - 30, 124 + i * 16, label === 'もじ' ? kanaLabel() : label, { size: 11, color: i === titleIdx ? '#ffe066' : '#f4f0ff' });
    if (i === titleIdx) drawCursor(ctx, BASE_W / 2 - 44, 127 + i * 16, t);
    screen.hits.add({ x: BASE_W / 2 - 50, y: 122 + i * 16, w: 100, h: 16, key: 'ok', hover: () => (titleIdx = i) });
  });
  screen.text(BASE_W / 2, 196, '↑↓ えらぶ　Z 決定　X もどる', { size: 9, align: 'center', color: '#b8b0e0' });
}

// ---------------------------------------------------------------- セーブ枠

let slotMode: 'new' | 'continue' = 'new';
let slotIdx = 0;
let slotList: (SaveSummary | null)[] = [];
let confirmOverwrite = false;

async function openSlots(mode: 'new' | 'continue'): Promise<void> {
  const list = await store.list();
  slotList = slotIds().map((id) => list.find((s) => s.slotId === id) ?? null);
  if (mode === 'continue' && slotList.every((s) => !s)) {
    toast('つづきのデータがありません。');
    return;
  }
  toasts = []; // タイトルで出した知らせを、次の画面へ持ち越さない
  slotMode = mode;
  slotIdx = mode === 'continue' ? Math.max(0, slotList.findIndex((s) => s)) : Math.max(0, slotList.findIndex((s) => !s));
  confirmOverwrite = false;
  go('slots');
}

function updateSlots(): void {
  if (confirmOverwrite) {
    if (wasPressed('ok')) startNaming(slotIds()[slotIdx]);
    if (wasPressed('cancel', 'menu')) confirmOverwrite = false;
    return;
  }
  if (wasPressed('up')) slotIdx = (slotIdx + slotList.length - 1) % slotList.length;
  if (wasPressed('down')) slotIdx = (slotIdx + 1) % slotList.length;
  if (wasPressed('cancel', 'menu')) go('title');
  if (wasPressed('ok')) {
    const s = slotList[slotIdx];
    if (slotMode === 'continue') {
      if (s) void continueGame(s.slotId);
    } else if (s) confirmOverwrite = true;
    else startNaming(slotIds()[slotIdx]);
  }
}

function drawSlots(ctx: Ctx): void {
  drawTitleBackdrop(ctx);
  screen.text(BASE_W / 2, 30, slotMode === 'new' ? 'どの日記帳に記録しますか？' : 'どの日記帳から再開しますか？', { size: 12, align: 'center' });
  slotList.forEach((s, i) => {
    const y = 56 + i * 40;
    drawFrame(ctx, 60, y, 264, 34);
    const sel = i === slotIdx;
    if (sel) drawCursor(ctx, 48, y + 13, t);
    const col = sel ? '#ffe066' : '#f4f0ff';
    if (!confirmOverwrite) screen.hits.add({ x: 60, y, w: 264, h: 34, key: 'ok', hover: () => (slotIdx = i) });
    screen.text(72, y + 6, `日記帳 ${i + 1}`, { size: 10, color: '#b8b0e0' });
    if (s) {
      screen.text(72, y + 18, `${s.playerName}　${s.day}日目 ${formatClock(s.clock)}`, { size: 11, color: col });
      screen.text(312, y + 18, new Date(s.updatedAt).toLocaleDateString('ja-JP'), { size: 9, color: '#b8b0e0', align: 'right' });
    } else screen.text(72, y + 18, '（まだ何も書かれていない）', { size: 11, color: sel ? col : '#8a84b0' });
  });
  if (confirmOverwrite) {
    const q = screen.wrapLabel('この日記帳に上書きしますか？', 208, 11);
    const w = Math.max(200, ...q.map((l) => screen.textWidth(l, 11) + 24));
    const y = 116 + (q.length - 1) * 13;
    screen.panel((BASE_W - w) / 2, 92, w, y - 76);
    q.forEach((l, i) => screen.text(BASE_W / 2, 100 + i * 13, l, { size: 11, align: 'center' }));
    screen.text(BASE_W / 2, y, 'Z はい　　X いいえ', { size: 10, align: 'center', color: '#ffe066' });
    screen.hits.add({ x: 140, y: y - 4, w: 50, h: 17, key: 'ok' });
    screen.hits.add({ x: 194, y: y - 4, w: 52, h: 17, key: 'cancel' });
  }
}

function drawTitleBackdrop(ctx: Ctx): void {
  titleBg.clock = START_TIME + 600;
  drawWorld(screen.world, titleBg, { moving: false, walked: 0 }, t);
  ctx.fillStyle = 'rgba(10, 8, 30, 0.6)';
  ctx.fillRect(0, 0, BASE_W, BASE_H);
}

// ---------------------------------------------------------------- 名前入力

let nameSlot = 'slot1';
let nameStr = '';
let cur = { r: 0, c: 0 };
const NAME_ROWS = KANA_GRID.length; // この下に「けす／けってい」の行
const COMMANDS = ['けす', 'けってい'];

function startNaming(slotId: string): void {
  nameSlot = slotId;
  nameStr = '';
  cur = { r: 0, c: 0 };
  go('name');
}

/** 文字盤のカーソル移動。空きマスは飛ばし、最下段は「けす／けってい」の2つ */
function moveCursor(dr: number, dc: number): void {
  let { r, c } = cur;
  const onCommands = r === NAME_ROWS;
  if (dc !== 0) {
    if (onCommands) c = (c + dc + COMMANDS.length) % COMMANDS.length;
    else
      for (let n = 0; n < 10; n++) {
        c = (c + dc + 10) % 10;
        if (KANA_GRID[r][c]) break;
      }
    cur = { r, c };
    return;
  }
  const col = onCommands ? (c === 0 ? 2 : 7) : c;
  for (let n = 0; n <= NAME_ROWS; n++) {
    r = (r + dr + NAME_ROWS + 1) % (NAME_ROWS + 1);
    if (r === NAME_ROWS) {
      cur = { r, c: col < 5 ? 0 : 1 };
      return;
    }
    if (KANA_GRID[r][col]) {
      cur = { r, c: col };
      return;
    }
  }
}

function updateName(): void {
  if (wasPressed('up')) moveCursor(-1, 0);
  if (wasPressed('down')) moveCursor(1, 0);
  if (wasPressed('left')) moveCursor(0, -1);
  if (wasPressed('right')) moveCursor(0, 1);
  if (wasPressed('cancel')) {
    if (nameStr) nameStr = backspace(nameStr);
    else void openSlots('new');
  }
  if (wasPressed('menu')) void openSlots('new');
  if (wasPressed('ok')) {
    if (cur.r < NAME_ROWS) nameStr = appendKana(nameStr, KANA_GRID[cur.r][cur.c]);
    else if (cur.c === 0) nameStr = backspace(nameStr);
    else if (isValidName(nameStr)) void startNewGame(nameSlot, nameStr);
    else toast('名前を1文字以上入れてください。');
    if (cur.r < NAME_ROWS && [...nameStr].length >= NAME_MAX) cur = { r: NAME_ROWS, c: 1 };
  }
}

function drawName(ctx: Ctx): void {
  drawTitleBackdrop(ctx);
  drawFrame(ctx, 40, 6, 304, 34);
  // 知らせは質問文の場所に出す。文字は枠で隠せないので、その間は質問文を出さない
  if (!toasts.some((m) => t - m.t0 < 4)) screen.text(52, 11, 'あなたの名前は？（カタカナ6文字まで）', { size: 10, color: '#b8b0e0' });
  const shown = [...nameStr].concat(Array(NAME_MAX).fill('＿')).slice(0, NAME_MAX);
  shown.forEach((ch, i) => screen.text(140 + i * 18, 23, ch, { size: 13, color: i < [...nameStr].length ? '#fff6d8' : '#6f68b0' }));
  drawFrame(ctx, 40, 44, 304, 166);
  const cw = 26;
  const ch = 15;
  const x0 = 58;
  const y0 = 52;
  KANA_GRID.forEach((row, r) =>
    row.forEach((k, c) => {
      if (!k) return;
      const x = x0 + c * cw + (c >= 5 ? 8 : 0);
      const y = y0 + r * ch;
      const sel = cur.r === r && cur.c === c;
      if (sel) {
        ctx.fillStyle = 'rgba(255, 224, 102, 0.25)';
        ctx.fillRect(x - 4, y - 1, 18, 14);
      }
      screen.text(x, y, k, { size: 11, color: sel ? '#ffe066' : '#f4f0ff' });
      screen.hits.add({ x: x - 4, y: y - 1, w: 18, h: ch, key: 'ok', hover: () => (cur = { r, c }) });
    }),
  );
  COMMANDS.forEach((label, i) => {
    const x = 120 + i * 100;
    const y = y0 + NAME_ROWS * ch + 4;
    const sel = cur.r === NAME_ROWS && cur.c === i;
    if (sel) drawCursor(ctx, x - 12, y + 3, t);
    screen.text(x, y, label, { size: 11, color: sel ? '#ffe066' : '#f4f0ff' });
    screen.hits.add({ x: x - 14, y: y - 2, w: 60, h: 16, key: 'ok', hover: () => (cur = { r: NAME_ROWS, c: i }) });
  });
}

// ---------------------------------------------------------------- フィールドの状態

let game: GameState = createGame('');
let slotId = 'slot1';
let createdAt = new Date();
let acc = 0;
const anim: PlayerAnim = { moving: false, walked: 0 };

type Beat = { kind: 'line'; line: Line } | { kind: 'movie'; id: string };
let beats: Beat[] = [];
let lineShown = 0;
/** 長い文の何ページ目か */
let linePage = 0;
/** 会話を下キーで閉じたあと、下キーを離すまで歩き出さない */
let holdAfterDialog = false;

type Menu =
  | { kind: 'task'; spot: Spot; options: TaskOption[]; idx: number }
  | { kind: 'main'; idx: number }
  /** top は、一覧に入りきらないときに、いちばん上に出ている行 */
  | { kind: 'items'; idx: number; act: number | null; top: number }
  | { kind: 'party' };
let menu: Menu | null = null;

let busy: { from: number; to: number; t0: number; dur: number; sleep: boolean; after: () => void } | null = null;
let movie: { id: string; t0: number; real: boolean } | null = null;
let toasts: { text: string; t0: number; key?: string }[] = [];
let saveRequested = false;

function toast(text: string, key?: string): void {
  // 同じ種類の知らせ（もじ・ズーム・選べない理由など）と、同じ文の知らせは、前のを消してから出す
  // （2026-11-20 Ronnie：水やりで Z を連打すると、同じ知らせがいくつも並んでバグっぽく見えた）
  toasts = toasts.filter((m) => m.text !== text && (!key || m.key !== key));
  toasts.push({ text, t0: t, key });
  if (toasts.length > 3) toasts.shift();
}

function queueLines(lines: Line[]): void {
  for (const l of lines) beats.push({ kind: 'line', line: { ...l, text: fillName(l.text, game.playerName) } });
}

function queueStory(id: StoryId): void {
  const m = STORY_MOVIE[id];
  if (m) beats.push({ kind: 'movie', id: m });
  queueLines(STORY[id]);
}

function narrate(texts: string[]): void {
  queueLines(texts.map((text) => ({ speaker: 'narration' as Speaker, text })));
}

function handleEvents(events: GameEvent[]): void {
  for (const e of events) {
    if (e.kind === 'message') toast(e.text);
    else if (e.kind === 'story') queueStory(e.id);
    else if (e.kind === 'autosave') saveRequested = true;
  }
}

async function saveNow(): Promise<void> {
  saveRequested = false;
  const file = newSaveFile(slotId, game, new Date());
  file.createdAt = createdAt.toISOString();
  try {
    await store.save(file);
  } catch {
    toast('セーブできませんでした（ブラウザの保存領域がいっぱいかもしれません）。');
  }
}

function resetField(): void {
  acc = 0;
  beats = [];
  linePage = 0;
  lineShown = 0;
  menu = null;
  busy = null;
  movie = null;
  toasts = [];
}

async function startNewGame(slot: string, name: string): Promise<void> {
  game = createGame(name);
  slotId = slot;
  createdAt = new Date();
  resetField();
  game.flags['story.intro'] = true;
  queueStory('intro');
  await saveNow();
  go('field');
}

async function continueGame(slot: string): Promise<void> {
  const f = await store.load(slot);
  if (!f) {
    toast('日記帳を読めませんでした。');
    return;
  }
  game = f.game;
  // 地形を直したせいで、保存した位置が通れない所の中になっていたら、近くの立てる所へ
  const p = game.player;
  Object.assign(p, nearestFree(p.area, p.x, p.y));
  slotId = slot;
  createdAt = new Date(f.createdAt);
  resetField();
  go('field');
  toast(`${dayOf(game.clock)}日目 ${formatClock(game.clock)} から再開しました。`);
}

// ---------------------------------------------------------------- フィールド：移動と調べる

/** 歩く速さ・走る速さ（px/秒、絵の px）。2026-11-16「倍くらいの速さでも動けるように」→ Shift で走る【仮】 */
const SPEED = 140;
const RUN_SPEED = 280;
const DIRS: Record<Dir, [number, number]> = { down: [0, 1], up: [0, -1], left: [-1, 0], right: [1, 0] };

function blockedAt(x: number, y: number): boolean {
  // 足元の小さな四角（幅16・高さ6。家の中では人物が大きいので広げる）で当たりを取る
  const cs = charScaleAt(game.player.area, y);
  const pts = [
    [x - 8 * cs, y - 6 * cs],
    [x + 8 * cs, y - 6 * cs],
    [x - 8 * cs, y],
    [x + 8 * cs, y],
  ];
  return pts.some(([px, py]) => isBlockedAt(game.player.area, px, py));
}

function movePlayer(dt: number): void {
  let dx = 0;
  let dy = 0;
  if (isHeld('left')) dx -= 1;
  if (isHeld('right')) dx += 1;
  if (isHeld('up')) dy -= 1;
  if (isHeld('down')) dy += 1;
  const p = game.player;
  anim.moving = dx !== 0 || dy !== 0;
  if (!anim.moving) return;
  p.dir = dx !== 0 ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
  const len = Math.hypot(dx, dy);
  // のどが渇いていると走れない（2026-11-19 Ronnie 指示）
  const sp = isHeld('run') && game.body.thirst < BODY.THIRST_NO_RUN ? RUN_SPEED : SPEED;
  // 奥行きのある所では、奥ほど小さく見えるぶん、ゆっくり進む
  const persp = charScaleAt(p.area, p.y) / charScale(p.area);
  const vx = (dx / len) * sp * persp * dt;
  const vy = (dy / len) * sp * persp * dt;
  const before = { x: p.x, y: p.y };
  if (!blockedAt(p.x + vx, p.y)) p.x += vx;
  else if (vx !== 0 && vy === 0) {
    // 横に進めないときは、少し上か下にずらして進む（反り橋の床・斜めの縁に沿って歩けるように）
    const s = Math.abs(vx);
    for (const dyTry of [s * 0.6, -s * 0.6, s * 1.2, -s * 1.2]) {
      if (!blockedAt(p.x + vx, p.y + dyTry)) {
        p.x += vx;
        p.y += dyTry;
        break;
      }
    }
  }
  if (!blockedAt(p.x, p.y + vy)) p.y += vy;
  p.x = Math.max(8, Math.min(AREAS[p.area].w - 8, p.x));
  anim.walked += Math.hypot(p.x - before.x, p.y - before.y);
  autoDoor(dx, dy);
}

/**
 * 建物の入口・出口に歩いて入ったら、Z を押さなくても出入りする（2026-11-17 Ronnie 指示）。
 * 入口は上へ（牛小屋は左へ）、出口は下へ歩いて踏んだときだけ（向きを変えただけでは出入りしない）。
 */
function autoDoor(dx: number, dy: number): void {
  const p = game.player;
  const s = spotAt(p.area, p.x, p.y - 3);
  if (!s) return;
  if (s.kind === 'enter' && (s.dir === 'left' ? dx < 0 : dy < 0)) moveTo(s.id as AreaId, ENTRANCES[s.id as AreaId], 'up');
  else if (s.kind === 'exit' && dy > 0) {
    const from = p.area as Exclude<AreaId, 'village'>;
    moveTo('village', EXIT_TO_VILLAGE[from], 'down');
  }
}

/**
 * 仲間の動き（表示用。2026-11-16 Ronnie「ずっとくっついてこなくていい。家の周りを止まったり動いたり」）。
 * 起きている間は村の小屋のまわりを気ままに飛び回り、眠る時間は小屋の中の寝床へ（行き帰りは core/companion.ts）。
 */
const roam: Record<'moku' | 'momo', { tx: number; ty: number; wait: number }> = {
  moku: { tx: HOME.x + 40, ty: HOME.y + 10, wait: 0 },
  momo: { tx: HOME.x - 40, ty: HOME.y + 10, wait: 0 },
};

function moveCompanions(dt: number): void {
  for (const k of ['moku', 'momo'] as const) {
    const c = game.companions[k];
    if (!c.met) continue;
    const asleep = k === 'moku' ? mokuAsleep(game.clock) : momoAsleep(game.clock);
    const state = stepCompanion(c, k, asleep, dt);
    if (state === 'out') {
      // 家から出たら、少し先まで飛んでいって、外へ出かけていくように見せる
      roam[k] = { tx: HOME.x + (k === 'moku' ? 70 : -70), ty: HOME.y + 70, wait: 3 };
    }
    if (state !== 'free') continue;
    const r = roam[k];
    const dx = r.tx - c.x;
    const dy = r.ty - c.y;
    const d = Math.hypot(dx, dy);
    if (d > 2) {
      const sp = Math.min(d, (k === 'moku' ? 34 : 46) * dt);
      c.x += (dx / d) * sp;
      c.y += (dy / d) * sp;
      // 向き（素材の絵は正面・後ろ・横の3つ）。縦に動くときは正面・後ろの絵が出るよう、横は斜めより横寄りのときだけ
      if (Math.abs(dx) > Math.abs(dy) * 1.3) c.dir = dx < 0 ? 'left' : 'right';
      else c.dir = dy < 0 ? 'up' : 'down';
    } else if (r.wait > 0 && c.dir !== 'down') {
      // 止まったら、こちら（正面）を向く（2026-11-18 Ronnie「正面と背面の画像も盛り込んで」）
      c.dir = 'down';
    } else {
      r.wait -= dt;
      if (r.wait <= 0) {
        // 小屋のまわり（扉の前から半径150ほど）で、次に行く所を決める
        const a = Math.random() * Math.PI * 2;
        const rad = 30 + Math.random() * 120;
        // ときどき縦に大きく動いて、正面・後ろ姿も見せる
        const tall = Math.random() < 0.35;
        r.tx = HOME.x + Math.cos(a) * rad * (tall ? 0.4 : 1.3);
        r.ty = Math.max(HOME.y + 6, HOME.y + 60 + Math.sin(a) * rad * (tall ? 1.0 : 0.6));
        r.wait = 2 + Math.random() * 5;
      }
    }
  }
}

/** 向いている先（足元から少し前）、なければ足元で調べられるもの */
function frontSpot(): Spot | null {
  const p = game.player;
  const [dx, dy] = DIRS[p.dir];
  const fy = p.y - 3;
  const k = 18 * charScaleAt(p.area, p.y);
  return spotAt(p.area, p.x + dx * k, fy + dy * k) ?? spotAt(p.area, p.x, fy);
}

const TALK: Record<'moku' | 'momo', { awake: string[]; asleep: string[] }> = {
  moku: {
    awake: ['畑のマナ、足りてるかな？', '炉に入れた白いマナは、だんだん赤くなるんだって。', '今日もいいお天気だね！', 'コオロギ、どこかにいないかなぁ。', 'ホウホウ、なるほどね。', '世界は、問いを持つことで広がるんだよ。Qで広がる、ってことだね'],
    asleep: ['スゥ……スゥ……'],
  },
  momo: {
    awake: ['夜のほうが元気が出るんだ。', 'モクちゃん、また忘れ物しそう……。', 'この小屋、もう少し広くしたいね。'],
    asleep: ['むにゃ……あと5分……'],
  },
};

function talkTarget(): 'moku' | 'momo' | null {
  const p = game.player;
  const [dx, dy] = DIRS[p.dir];
  const ks = charScaleAt(p.area, p.y);
  const fx = p.x + dx * 16 * ks;
  const fy = p.y + dy * 16 * ks;
  for (const k of ['moku', 'momo'] as const) {
    const c = game.companions[k];
    if (c.met && c.area === p.area && Math.hypot(c.x - fx, c.y - fy) < 22 * ks) return k;
  }
  return null;
}

/** 建物に出入りした時刻（画面を暗転から戻す演出用） */
let enteredAt = -10;

function moveTo(area: AreaId, pos: { x: number; y: number }, dir: Dir): void {
  const p = game.player;
  p.area = area;
  p.x = pos.x;
  p.y = pos.y;
  p.dir = dir;
  enteredAt = t;
}

/** 足元か目の前に落ちている物（村） */
function frontPickup(): number {
  const p = game.player;
  const [dx, dy] = DIRS[p.dir];
  const k = 18 * charScaleAt(p.area, p.y);
  const i = pickupAt(game, p.x + dx * k, p.y - 3 + dy * k);
  return i >= 0 ? i : pickupAt(game, p.x, p.y - 3);
}

function interact(): void {
  const pick = frontPickup();
  if (pick >= 0) {
    const msg = takePickup(game, pick);
    if (msg) toast(msg, 'pickup');
    return;
  }
  const who = talkTarget();
  if (who) {
    const asleep = isResting(game.companions[who], who, who === 'moku' ? mokuAsleep(game.clock) : momoAsleep(game.clock));
    const lines = TALK[who][asleep ? 'asleep' : 'awake'];
    queueLines([{ speaker: who, text: lines[Math.floor(t * 7) % lines.length] }]);
    return;
  }
  const spot = frontSpot();
  if (!spot) return;
  if (spot.kind === 'enter') return moveTo(spot.id as AreaId, ENTRANCES[spot.id as AreaId], 'up');
  if (spot.kind === 'exit') {
    const from = game.player.area as Exclude<AreaId, 'village'>;
    return moveTo('village', EXIT_TO_VILLAGE[from], 'down');
  }
  if (spot.kind === 'look') return queueLines(lookLinesFor(spot.id ?? '', (w) => (w === 'moku' ? mokuAsleep(game.clock) : momoAsleep(game.clock))));
  menu = { kind: 'task', spot, options: optionsFor(game, spot), idx: 0 };
}

function runChosenTask(spot: Spot, opt: TaskOption): void {
  menu = null;
  if (opt.disabled) {
    toast(opt.disabled, 'reason');
    return;
  }
  const before = game.clock;
  const res = runTask(game, spot, opt.id);
  const finish = () => {
    handleEvents(res.events);
    narrate(res.messages);
  };
  if (res.minutes <= 0) {
    finish();
    if (opt.id === 'save') void saveNow();
    return;
  }
  const sleep = opt.id === 'sleep';
  busy = { from: before, to: game.clock, t0: t, dur: sleep ? 2.2 : Math.max(0.5, Math.min(1.6, res.minutes / 60)), sleep, after: finish };
}

// ---------------------------------------------------------------- フィールド：更新

function updateField(dt: number): void {
  if (movie) return updateMovie();
  if (beats.length) return updateDialog(dt);
  if (busy) {
    if (t - busy.t0 >= busy.dur) {
      const after = busy.after;
      if (busy.sleep) {
        for (const k of ['moku', 'momo'] as const) {
          const asleep = k === 'moku' ? mokuAsleep(game.clock) : momoAsleep(game.clock);
          if (asleep && game.companions[k].met) settleInBed(game.companions[k], k);
        }
      }
      busy = null;
      after();
    }
    return;
  }
  if (menu) return updateMenu();

  // 会話を下キーで閉じた直後は、下キーを離すまで歩き出さない
  if (holdAfterDialog && !isHeld('down')) holdAfterDialog = false;
  if (!holdAfterDialog) movePlayer(dt);
  else anim.moving = false;
  moveCompanions(dt);
  updateCows(dt);
  if (wasPressed('zoom')) {
    if (game.player.area === 'village') {
      const z = cycleZoom();
      toast(['ふだんの見え方', '少し引いた見え方', '村全体の見え方'][z] + '（Q で切り替え）', 'zoom');
    } else toast(game.player.area === 'forest' ? '森の中では引いて見られません。' : '建物の中では引いて見られません。', 'zoom');
  }
  if (wasPressed('ok')) interact();
  else if (wasPressed('menu', 'cancel')) menu = { kind: 'main', idx: 0 };

  // 時間はプレイ中だけ進む（会話・メニュー・タスク中のアニメーションでは止まる）
  acc += dt;
  game.playSeconds += dt;
  const mins = Math.floor(acc / TIME.REAL_SECONDS_PER_GAME_MINUTE);
  if (mins > 0) {
    acc -= mins * TIME.REAL_SECONDS_PER_GAME_MINUTE;
    handleEvents(advance(game, mins));
    const bed = checkBedtime(game);
    if (bed.length) {
          busy = { from: game.clock, to: game.clock, t0: t, dur: 2.2, sleep: true, after: () => handleEvents(bed) };
    }
  }
}

function updateDialog(dt: number): void {
  const b = beats[0];
  if (b.kind === 'movie') {
    startMovie(b.id);
    return;
  }
  const pages = dialogPages(b.line);
  const len = [...pages[Math.min(linePage, pages.length - 1)].join('')].length;
  lineShown = Math.min(len, lineShown + dt * 40);
  // 下キー（または Z・X）で、文を最後まで出す → 次のページ → 閉じる（2026-11-17 Ronnie 指示）
  if (wasPressed('ok', 'cancel', 'down')) {
    if (lineShown < len) lineShown = len;
    else if (linePage < pages.length - 1) {
      linePage++;
      lineShown = 0;
    } else {
      beats.shift();
      linePage = 0;
      lineShown = 0;
      if (wasPressed('down')) holdAfterDialog = true;
    }
  }
}

/** 会話枠の配置（話し手がいるときは左に顔） */
function dialogLayout(line: Line): { tx: number; tw: number; name: string; rows: number } {
  const hasFace = line.speaker !== 'narration';
  const name = SPEAKER_NAMES[line.speaker]();
  return { tx: hasFace ? 74 : 8, tw: hasFace ? 302 : 368, name, rows: name ? 3 : 4 };
}

/** 枠に入りきらない長い文は、ページに分けて下キーで送る */
function dialogPages(line: Line): string[][] {
  const { tw, rows } = dialogLayout(line);
  const lines = screen.wrap(line.text, tw - 20, 11);
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += rows) pages.push(lines.slice(i, i + rows));
  return pages.length ? pages : [['']];
}

function startMovie(id: string): void {
  const m = { id, t0: t, real: false };
  movie = m;
  void movieExists(id).then((ok) => {
    if (!ok || movie !== m) return;
    m.real = true;
    void playMovie(id).then(() => endMovie(m));
  });
}

function endMovie(m: typeof movie): void {
  if (movie !== m) return;
  movie = null;
  beats.shift();
  clearInput();
}

function updateMovie(): void {
  if (!movie || movie.real) return;
  if (t - movie.t0 > 0.4 && wasPressed('ok', 'cancel', 'menu')) endMovie(movie);
  else if (t - movie.t0 > 3) endMovie(movie);
}

const MAIN_ITEMS = ['もちもの', 'なかま', 'セーブ', 'もじ', 'タイトルへ', 'とじる'];

function updateMenu(): void {
  if (!menu) return;
  if (menu.kind === 'party') {
    if (wasPressed('ok', 'cancel', 'menu')) menu = { kind: 'main', idx: 1 };
    return;
  }
  if (menu.kind === 'items') return updateItems(menu);
  const n = menu.kind === 'task' ? menu.options.length : MAIN_ITEMS.length;
  if (wasPressed('up')) menu.idx = (menu.idx + n - 1) % n;
  if (wasPressed('down')) menu.idx = (menu.idx + 1) % n;
  if (wasPressed('cancel', 'menu')) {
    menu = null;
    return;
  }
  if (!wasPressed('ok')) return;
  if (menu.kind === 'task') {
    runChosenTask(menu.spot, menu.options[menu.idx]);
    return;
  }
  const item = MAIN_ITEMS[menu.idx];
  if (item === 'もちもの') menu = { kind: 'items', idx: 0, act: null, top: 0 };
  else if (item === 'なかま') menu = { kind: 'party' };
  else if (item === 'もじ') toggleKana();
  else if (item === 'セーブ') {
    void saveNow().then(() => toast('日記帳に記録しました。'));
    menu = null;
  } else if (item === 'タイトルへ') {
    void saveNow();
    menu = null;
    go('title');
  } else menu = null;
}

/** 持ち物：上下で選び、Z でその物でできること（飲む など）を出す。X でもどる */
function updateItems(m: Extract<Menu, { kind: 'items' }>): void {
  const items = inventoryItems(game);
  m.idx = Math.min(m.idx, items.length - 1);
  const it = items[m.idx];
  if (m.act === null) {
    if (wasPressed('up')) m.idx = (m.idx + items.length - 1) % items.length;
    if (wasPressed('down')) m.idx = (m.idx + 1) % items.length;
    if (wasPressed('cancel', 'menu')) menu = { kind: 'main', idx: 0 };
    else if (wasPressed('ok') && it) m.act = 0;
    return;
  }
  const n = it.actions.length;
  if (wasPressed('up')) m.act = (m.act + n - 1) % n;
  if (wasPressed('down')) m.act = (m.act + 1) % n;
  if (wasPressed('cancel', 'menu')) {
    m.act = null;
    return;
  }
  if (!wasPressed('ok')) return;
  const a = it.actions[m.act];
  if (a.disabled) {
    toast(a.disabled, 'reason');
    return;
  }
  const res = runItemAction(game, it.id, a.id);
  menu = null;
  handleEvents(res.events);
  narrate(res.messages);
}

// ---------------------------------------------------------------- フィールド：描画

const MANA_COLORS: Record<ManaId, string> = {
  white: '#f2f0ff',
  earth: '#c08a48',
  water: '#4f9ae6',
  fire: '#ee5a36',
  wind: '#7fd6a8',
};

function displayClock(): number {
  if (!busy) return game.clock;
  const k = Math.min(1, (t - busy.t0) / busy.dur);
  return Math.round(busy.from + (busy.to - busy.from) * k);
}

/** マナの玉（2026-11-16「四角じゃなく丸」） */
function drawOrb(ctx: Ctx, x: number, y: number, color: string): void {
  const cx = x + 3.5;
  const cy = y + 3.5;
  ctx.beginPath();
  ctx.arc(cx, cy, 3.6, 0, Math.PI * 2);
  ctx.fillStyle = '#1d1828';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx - 1, cy - 1, 0.9, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fill();
}

/**
 * のどの渇き（目立たないよう、時計の枠の右下に小さなしずくだけ。2026-11-19 Ronnie「目立たないような表示で」）。
 * しずくの中の水が、渇くほど減る。走れないほど渇くと、しずくがゆっくり点滅する
 */
function drawThirst(ctx: Ctx): void {
  const x = 72;
  const y = 23;
  const left = 1 - game.body.thirst / 100;
  const parched = game.body.thirst >= BODY.THIRST_NO_RUN;
  ctx.globalAlpha = parched ? 0.55 + 0.35 * Math.sin(t * 3) : 0.6;
  // しずくの形（上がとがった丸）
  const shape = [
    [3, 0, 1],
    [2, 1, 3],
    [2, 2, 3],
    [1, 3, 5],
    [1, 4, 5],
    [0, 5, 7],
    [0, 6, 7],
    [1, 7, 5],
    [2, 8, 3],
  ];
  ctx.fillStyle = '#3a3660';
  for (const [dx, dy, w] of shape) ctx.fillRect(x + dx, y + dy, w, 1);
  // 中の水（下から）
  const fillRows = Math.round(left * shape.length);
  ctx.fillStyle = parched ? '#d88a6a' : '#7fb8e8';
  shape.slice(shape.length - fillRows).forEach(([dx, dy, w]) => ctx.fillRect(x + dx, y + dy, w, 1));
  ctx.globalAlpha = 1;
}

function drawHud(ctx: Ctx, clock: number): void {
  drawFrame(ctx, 6, 6, 78, 30, 0.8);
  screen.text(14, 9, `${dayOf(clock)}日目`, { size: 11 });
  const hour = hourFloat(clock);
  const night = darkness(hour) > 0.5;
  if (night) {
    // 三日月
    ctx.fillStyle = '#f0e8a0';
    ctx.fillRect(15, 24, 3, 1);
    ctx.fillRect(14, 25, 2, 4);
    ctx.fillRect(15, 29, 3, 1);
    ctx.fillRect(16, 28, 2, 1);
    ctx.fillRect(16, 25, 1, 1);
  } else {
    // 太陽
    ctx.fillStyle = '#ffb838';
    ctx.fillRect(15, 25, 4, 4);
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(16, 23, 2, 1);
    ctx.fillRect(16, 30, 2, 1);
    ctx.fillRect(13, 26, 1, 2);
    ctx.fillRect(20, 26, 1, 2);
  }
  screen.text(24, 22, formatClock(clock), { size: 10, color: '#e8e2ff' });
  drawThirst(ctx);

  const w = 5 * 30 + 8;
  const x0 = BASE_W - 6 - w;
  drawFrame(ctx, x0, 6, w, 18, 0.8);
  // 枠を5つのます（30px）に分け、各ますの中で「絵＋数」を上下左右とも真ん中に置く（2026-11-21 Ronnie）
  const cy = 6 + 18 / 2;
  const ICON = 13;
  MANA_IDS.forEach((m, i) => {
    const num = String(game.inv.mana[m]);
    const nw = screen.textWidth(num, 9);
    const cx = x0 + 4 + i * 30 + 15;
    const left = cx - (ICON + 1 + nw) / 2;
    // Ronnie のマナの絵（重心が真ん中の正方形。tools/extract_items.py）。読み込み前は色の玉
    const img = itemArt(`mana-${m}`);
    if (img) screen.image(img, ...fitBox(img, left, cy - ICON / 2, ICON, ICON));
    else drawOrb(ctx, left + 2, cy - 4, MANA_COLORS[m]);
    screen.text(left + ICON + 1, cy - 4.5, num, { size: 9 });
  });
}

/** いちばん下の知らせの下端。画面ごとに、読ませたい文字と重ならない所を選ぶ */
function toastBottom(): number {
  if (scene === 'title') return 194; // メニューの枠（〜176）と操作方法（196〜）の間
  if (scene === 'name') return 21; // 「あなたの名前は？」と入れ替わりで出す。下に出すと「けす／けってい」が隠れる
  if (scene === 'field' && menu) return 45; // メニュー（46〜）の上。下に出すと、選んでいる項目が隠れる
  return beats.length && scene === 'field' ? 144 : BASE_H - 6;
}

const TOAST_LINE = 11;

function drawToasts(): void {
  toasts = toasts.filter((m) => t - m.t0 < 4);
  // タイトル・名前入力・メニューの上は空きが少ないので、いちばん新しい知らせだけ出す
  const narrow = scene === 'title' || scene === 'name' || (scene === 'field' && menu);
  // 画面の下側に出す（会話中は会話枠の上）。新しいものほど下
  let bottom = toastBottom();
  // メニューの上に出すときは、左上の時計（〜84）を避けて右に寄せる
  const left = scene === 'field' && menu ? 88 : 22;
  const right = scene === 'field' && menu ? BASE_W - 6 : BASE_W - 22;
  const mid = (left + right) / 2;
  for (const m of (narrow ? toasts.slice(-1) : [...toasts]).reverse()) {
    const age = t - m.t0;
    const a = age > 3.4 ? (4 - age) / 0.6 : 1;
    const lines = screen.wrapLabel(m.text, right - left - 16, 10);
    const w = Math.max(...lines.map((l) => screen.textWidth(l, 10))) + 16;
    const h = 5 + lines.length * TOAST_LINE;
    const y = bottom - h;
    screen.base.globalAlpha = a;
    screen.panel(mid - w / 2, y, w, h, 0.9);
    screen.base.globalAlpha = 1;
    lines.forEach((l, i) => screen.text(mid, y + 3 + i * TOAST_LINE, l, { size: 10, align: 'center', alpha: a }));
    bottom = y - 2;
  }
}

const SPEAKER_NAMES: Record<Speaker, () => string> = {
  narration: () => '',
  player: () => game.playerName,
  moku: () => 'モクちゃん',
  momo: () => 'ももっちゅ',
};

const FALLBACK_FACE: Record<Exclude<Speaker, 'narration'>, SpriteDef> = {
  player: PLAYER.down[0],
  moku: MOKU.idle,
  momo: MOMO.idle,
};

function drawDialog(ctx: Ctx, line: Line): void {
  // 話し手がいるときは、レジェンドオブマナのように文の左に顔を出す
  const hasFace = line.speaker !== 'narration';
  const { tx, tw, name } = dialogLayout(line);
  if (hasFace) {
    drawFrame(ctx, 8, 146, 64, 64, 0.92);
    const img = portrait(line.speaker);
    if (img) screen.image(img, 11, 149, 58, 58);
    else {
      // 顔画像が無いときは、ドット絵の上半分（顔）を大きく出す
      const def = FALLBACK_FACE[line.speaker as Exclude<Speaker, 'narration'>];
      const sh = def.h > 32 ? 26 : def.h;
      const sc = 54 / Math.max(def.w, sh);
      ctx.drawImage(spriteImage(def), 0, 0, def.w, sh, 40 - (def.w * sc) / 2, 178 - (sh * sc) / 2, def.w * sc, sh * sc);
    }
  }
  drawFrame(ctx, tx, 146, tw, 64, 0.92);
  let y = 151;
  if (name) {
    screen.text(tx + 10, y, name, { size: 10, color: '#ffe066' });
    y += 13;
  }
  const pages = dialogPages(line);
  const page = pages[Math.min(linePage, pages.length - 1)];
  // 今のページの文を、1文字ずつ出す（行の区切りはページを作ったときのまま）
  let left = Math.floor(lineShown);
  page.forEach((l, i) => {
    const chars = [...l];
    const part = chars.slice(0, Math.max(0, left)).join('');
    left -= chars.length;
    if (part) screen.text(tx + 10, y + i * 13, part, { size: 11 });
  });
  const pageLen = [...page.join('')].length;
  if (Math.floor(lineShown) >= pageLen && Math.floor(t * 2) % 2 === 0) {
    const ax = tx + tw - 12;
    ctx.fillStyle = '#ffe066';
    ctx.fillRect(ax, 202, 5, 1);
    ctx.fillRect(ax + 1, 203, 3, 1);
    ctx.fillRect(ax + 2, 204, 1, 1);
  }
}

function minutesLabel(o: TaskOption): string {
  if (o.minutes === null) return '朝まで';
  if (o.minutes === 0) return '';
  return o.minutes >= 60 ? `${o.minutes / 60}時間` : `${o.minutes}分`;
}

/** メニューの1行の高さ（項目が折り返したら、そのぶん高くする） */
const rowHeight = (lines: string[]) => 4 + lines.length * 12;

/** 行動の一覧。長い項目は枠を広げ、それでも入らなければ折り返す */
function drawTaskMenu(ctx: Ctx, m: Extract<Menu, { kind: 'task' }>): void {
  const x1 = BASE_W - 10;
  const y = 46;
  // 項目の左の余白 16、右の余白 8、項目と時間の間 8
  const pad = m.options.map((o) => 16 + 8 + (minutesLabel(o) ? screen.textWidth(minutesLabel(o), 9) + 8 : 0));
  const w = Math.ceil(Math.min(250, Math.max(200, ...m.options.map((o, i) => screen.textWidth(o.label, 10) + pad[i]))));
  const rows = m.options.map((o, i) => screen.wrapLabel(o.label, w - pad[i], 10));
  const h = 14 + rows.reduce((n, r) => n + rowHeight(r), 0);
  const x = x1 - w;
  drawFrame(ctx, x, y, w, h);
  screen.hits.add({ x, y, w, h });
  let ry = y + 7;
  m.options.forEach((o, i) => {
    const rh = rowHeight(rows[i]);
    screen.hits.add({ x: x + 3, y: ry - 1, w: w - 6, h: rh, key: 'ok', hover: () => (m.idx = i) });
    const sel = i === m.idx;
    const col = o.disabled ? '#7a74a0' : sel ? '#ffe066' : '#f4f0ff';
    if (sel) drawCursor(ctx, x + 6, ry + 3, t);
    rows[i].forEach((l, k) => screen.text(x + 16, ry + k * 12, l, { size: 10, color: col }));
    screen.text(x + w - 8, ry, minutesLabel(o), { size: 9, color: '#b8b0e0', align: 'right' });
    ry += rh;
  });
}

/** メニューの項目。ひらがなの「もじ：ひらがな」が入るよう、枠の幅は中身に合わせる。枠の左端を返す */
function drawMainMenu(ctx: Ctx, mm: Menu): number {
  const labels = MAIN_ITEMS.map((label) => (label === 'もじ' ? kanaLabel() : label));
  const w = Math.ceil(Math.max(86, ...labels.map((l) => screen.textWidth(l, 10) + 26)));
  const x = BASE_W - 10 - w;
  drawFrame(ctx, x, 46, w, 14 + labels.length * 16);
  labels.forEach((label, i) => {
    const sel = mm.kind === 'main' && i === mm.idx;
    if (sel) drawCursor(ctx, x + 6, 56 + i * 16, t);
    if (mm.kind === 'main') screen.hits.add({ x: x + 2, y: 50 + i * 16, w: w - 4, h: 16, key: 'ok', hover: () => (mm.idx = i) });
    screen.text(x + 16, 53 + i * 16, label, { size: 10, color: sel ? '#ffe066' : '#f4f0ff' });
  });
  return x;
}

/** 一覧の上下に続きがあるしるし（押すと1行送る） */
function drawMore(ctx: Ctx, x: number, y: number, up: boolean, click: () => void): void {
  ctx.fillStyle = '#ffe066';
  for (let i = 0; i < 4; i++) ctx.fillRect(x + (up ? 3 - i : i), y + i, up ? 1 + i * 2 : 7 - i * 2, 1);
  screen.hits.add({ x: x - 6, y: y - 4, w: 19, h: 12, click });
}

/** 持ち物の一覧（選べる）。レイアウトは仮（Ronnie がメニュー画面の絵を用意する） */
function drawItems(ctx: Ctx, m: Extract<Menu, { kind: 'items' }>, right: number): void {
  const items = inventoryItems(game);
  const w = 250;
  const x = Math.min(40, right - 6 - w);
  const forge = `炉 変化中${game.forge.queue.length}・取り出せる火${game.forge.ready}`;
  const water = `樽のきれいな水 ${game.water.barrelPure}/${WATER.BARREL}`;
  const one = `${forge}　${water}`;
  const foot = screen.textWidth(one, 8) <= w - 24 ? [one] : [forge, water];
  // 画面に入る行だけ出し、選んでいる行が見えるように送る
  const footH = 6 + foot.length * 10;
  const rows = Math.min(items.length, Math.floor((BASE_H - 6 - 68 - footH) / 14));
  m.top = Math.max(0, Math.min(items.length - rows, Math.max(m.idx - rows + 1, Math.min(m.idx, m.top))));
  const h = 22 + rows * 14 + footH;
  drawFrame(ctx, x, 46, w, h);
  if (m.act === null) screen.hits.add({ x, y: 46, w, h });
  screen.text(x + 12, 52, 'もちもの', { size: 11, color: '#ffe066' });
  const move = (d: number) => () => (m.idx = Math.max(0, Math.min(items.length - 1, d < 0 ? m.top - 1 : m.top + rows)));
  if (m.top > 0) drawMore(ctx, x + w - 34, 56, true, move(-1));
  if (m.top + rows < items.length) drawMore(ctx, x + w - 20, 56, false, move(1));
  items.slice(m.top, m.top + rows).forEach((it, k) => {
    const i = m.top + k;
    const y = 68 + k * 14;
    const sel = i === m.idx;
    if (sel && m.act === null) drawCursor(ctx, x + 6, y + 3, t);
    const img = it.icon ? itemArt(it.icon) : null;
    // マナの絵は余白つきの正方形なので、ひと回り大きい枠に描く（中心は同じ）
    const big = it.icon?.startsWith('mana-') ? 2 : 0;
    if (img) screen.image(img, ...fitBox(img, x + 16 - big, y - 1 - big, 13 + 2 * big, 13 + 2 * big));
    screen.text(x + 32, y, it.name, { size: 10, color: sel ? '#ffe066' : '#f4f0ff' });
    screen.text(x + w - 10, y, it.count, { size: 10, align: 'right', color: '#b8b0e0' });
    if (m.act === null) screen.hits.add({ x: x + 2, y: y - 2, w: w - 4, h: 14, key: 'ok', hover: () => (m.idx = i) });
  });
  foot.forEach((l, i) => screen.text(x + 12, 68 + rows * 14 + 2 + i * 10, l, { size: 8, color: '#8a84b0' }));

  const it = items[m.idx];
  if (m.act === null || !it) return;
  // できること：持ち物の数を隠さないよう、一覧の枠の右に、メニューの上へ重ねて出す
  const ax = x + w + 2;
  const aw = BASE_W - 4 - ax;
  const labels = it.actions.map((a) => screen.wrapLabel(a.label, aw - 22, 10));
  const ah = 10 + labels.reduce((n, l) => n + rowHeight(l), 0);
  let ay = Math.min(64 + (m.idx - m.top) * 14, BASE_H - 6 - ah);
  screen.panel(ax, ay, aw, ah);
  ay += 5;
  it.actions.forEach((a, i) => {
    const sel = i === m.act;
    const rh = rowHeight(labels[i]);
    if (sel) drawCursor(ctx, ax + 6, ay + 3, t);
    screen.hits.add({ x: ax + 2, y: ay - 1, w: aw - 4, h: rh, key: 'ok', hover: () => (m.act = i) });
    labels[i].forEach((l, k) => screen.text(ax + 16, ay + k * 12, l, { size: 10, color: a.disabled ? '#7a74a0' : sel ? '#ffe066' : '#f4f0ff' }));
    ay += rh;
  });
}

function drawMenu(ctx: Ctx): void {
  if (!menu) return;
  // 枠の外を押すと、ひとつもどる
  screen.hits.add({ x: 0, y: 0, w: BASE_W, h: BASE_H, key: 'cancel' });
  if (menu.kind === 'task') return drawTaskMenu(ctx, menu);
  const right = drawMainMenu(ctx, menu);
  if (menu.kind === 'items') drawItems(ctx, menu, right);
  if (menu.kind === 'party') {
    drawFrame(ctx, 40, 46, 230, 84);
    screen.text(52, 52, 'なかま', { size: 11, color: '#ffe066' });
    const list: [string, SpriteDef, boolean, string][] = [['モクちゃん', MOKU.idle, isResting(game.companions.moku, 'moku', mokuAsleep(game.clock)), '夜になると眠くなる。']];
    if (game.companions.momo.met) list.push(['ももっちゅ', MOMO.idle, isResting(game.companions.momo, 'momo', momoAsleep(game.clock)), '夜でも働けるが、朝に弱い。']);
    list.forEach(([name, def, asleep, note], i) => {
      const y = 70 + i * 28;
      // 会話の欄と同じ顔の絵（2026-11-20 Ronnie「セリフ欄に表示する絵に揃えて」）。読み込み前はドット絵
      const img = portrait(i === 0 ? 'moku' : 'momo');
      if (img) {
        drawFrame(ctx, 47, y - 5, 24, 24, 0.92);
        screen.image(img, 48, y - 4, 22, 22);
      } else ctx.drawImage(spriteImage(def), 50, y - 2, 20, 20);
      screen.text(74, y, `${name}　${asleep ? '（ねている）' : '（おきている）'}`, { size: 10 });
      screen.text(74, y + 13, note, { size: 9, color: '#b8b0e0' });
    });
  }
}

function drawMoviePlaceholder(ctx: Ctx, id: string): void {
  ctx.fillStyle = '#05040c';
  ctx.fillRect(0, 0, BASE_W, BASE_H);
  ctx.fillStyle = '#1a1830';
  ctx.fillRect(0, 30, BASE_W, 1);
  ctx.fillRect(0, BASE_H - 31, BASE_W, 1);
  screen.text(BASE_W / 2, 84, `MOVIE「${id}」`, { size: 14, align: 'center', color: '#fff6d8' });
  screen.text(BASE_W / 2, 108, `ここにムービーが入ります（assets/movies/${id}.mp4）`, { size: 9, align: 'center', color: '#8a84b0' });
  screen.text(BASE_W / 2, 186, 'Z で次へ', { size: 9, align: 'center', color: '#8a84b0' });
}

function drawField(ctx: Ctx): void {
  if (movie) {
    if (!movie.real) drawMoviePlaceholder(ctx, movie.id);
    screen.hits.add({ x: 0, y: 0, w: BASE_W, h: BASE_H, key: 'ok' });
    return;
  }
  const clock = displayClock();
  drawWorld(screen.world, game, anim, t, clock);
  // 建物の出入りのあとは、暗い所からふわっと明るくする
  const fade = 1 - Math.min(1, (t - enteredAt) / 0.45);
  if (fade > 0) {
    ctx.fillStyle = `rgba(4, 3, 12, ${fade})`;
    ctx.fillRect(0, 0, BASE_W, BASE_H);
  }
  drawHud(ctx, clock);

  // 調べられる物の前では、主人公の頭上に案内を出す
  if (!menu && !busy && !beats.length && (frontSpot() || talkTarget() || frontPickup() >= 0)) {
    // フィールド（800x450）の座標を UI（384x216）の座標に直す
    const cam = cameraFor(game);
    const k = BASE_W / (VIEW_W * currentZoom());
    const cx = Math.round((game.player.x - cam.x) * k);
    const ps = charScaleAt(game.player.area, game.player.y);
    const cy = Math.round((game.player.y - cam.y - 66 * ps) * k);
    // 案内の大きさも、画面の上での人物の大きさに合わせる（引いて見たとき・森の奥では小さく。2026-11-20 Ronnie）
    const b = Math.max(0.45, Math.min(1.2, ps / currentZoom()));
    const w = Math.round(20 * b);
    const h = Math.round(12 * b);
    drawFrame(ctx, cx - w / 2, cy - h, w, h, 0.85);
    screen.text(cx, cy - h + b, '！', { size: 9 * b, align: 'center', color: '#ffe066' });
    screen.hits.add({ x: cx - w / 2 - 4, y: cy - h - 4, w: w + 8, h: h + 8, key: 'ok' });
  }

  if (busy) {
    const k = Math.min(1, (t - busy.t0) / busy.dur);
    if (busy.sleep) {
      ctx.fillStyle = `rgba(4, 3, 12, ${Math.sin(k * Math.PI)})`;
      ctx.fillRect(0, 0, BASE_W, BASE_H);
    }
    const dots = '・'.repeat(1 + (Math.floor(t * 4) % 3));
    screen.text(BASE_W / 2, 100, busy.sleep ? `Zzz${dots}` : `作業中${dots}`, { size: 12, align: 'center', color: '#fff6d8' });
  }
  drawMenu(ctx);
  const b = beats[0];
  if (b && b.kind === 'line') {
    drawDialog(ctx, b.line);
    screen.hits.add({ x: 0, y: 0, w: BASE_W, h: BASE_H, key: 'ok' });
  }
  drawToasts();
}

// ---------------------------------------------------------------- ループ

let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  t += dt;
  if (scene === 'title') updateTitle();
  else if (scene === 'slots') updateSlots();
  else if (scene === 'name') updateName();
  else updateField(dt);
  if (saveRequested && scene === 'field') void saveNow();

  const ctx = screen.begin();
  if (scene === 'title') drawTitle(ctx);
  else if (scene === 'slots') drawSlots(ctx);
  else if (scene === 'name') drawName(ctx);
  else drawField(ctx);
  if (scene !== 'field') drawToasts();
  screen.present();
  endFrame();
  requestAnimationFrame(frame);
}

// タブを閉じる・隠すときにも記録する（中断・再開しやすくする）
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && scene === 'field') void saveNow();
});
window.addEventListener('pagehide', () => {
  if (scene === 'field') void saveNow();
});

// 開発中の確認用（ブラウザのコンソールから時間を進める）
(window as unknown as { fq: unknown }).fq = {
  get game() {
    return game;
  },
  advance: (m: number) => handleEvents(advance(game, m)),
  // 文字のはみ出し・重なりの点検用（docs/DESIGN.md「文字の点検」）
  frame: () => frame(performance.now()),
  toast,
  say: (lines: Line[]) => {
    beats = [];
    linePage = 0;
    lineShown = 0;
    queueLines(lines);
  },
  openTask: (spot: Spot) => (menu = { kind: 'task', spot, options: optionsFor(game, spot), idx: 0 }),
  reset: resetField,
};

document.fonts?.load(`12px "DotGothic16"`).finally(() => requestAnimationFrame(frame));
