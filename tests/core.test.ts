import { isResting, stepCompanion } from '../src/core/companion.js';
import { HitList } from '../src/core/hit.js';
import { runHeld } from '../src/core/runKey.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayOf, formatClock, minuteOfDay, isNight, isPastBedtime, nextMorning, START_TIME } from '../src/core/clock.js';
import { AREAS, bridgeDeck, charScaleAt, ENTRANCES, EXIT_TO_VILLAGE, footFree, HOME, isBlockedAt, nearestFree, PLOTS, Spot, spotAt, WAKE } from '../src/core/map.js';
import { appendKana, backspace, isValidName, KANA_GRID } from '../src/core/names.js';
import { BODY, CROPS, FORGE, MINUTES_PER_DAY, TIME, WATER } from '../src/core/params.js';
import { LocalSaveStore, MemoryKeyValue } from '../src/core/save/localStore.js';
import { migrate, newSaveFile, SAVE_SCHEMA } from '../src/core/save/schema.js';
import { advance, checkBedtime, mokuAsleep, momoAsleep, sleepUntilMorning } from '../src/core/sim.js';
import { createGame } from '../src/core/state.js';
import { LOOK, lookLines } from '../src/core/story.js';
import { inventoryItems, optionsFor, runItemAction, runTask, woodLeft } from '../src/core/tasks.js';
import { dropPickups, FORAGE_ZONES, pickupAt, takePickup } from '../src/core/forage.js';
import { FORAGE, SACK } from '../src/core/params.js';

const at = (day: number, h: number, m = 0) => (day - 1) * MINUTES_PER_DAY + h * 60 + m;
const plotSpot = (i: number): Spot => spotAt('village', (PLOTS[i].x0 + PLOTS[i].x1) / 2, (PLOTS[i].y0 + PLOTS[i].y1) / 2)!;
const forgeSpot = (): Spot => spotAt('smithy', 400, 200)!;
const bedSpot = (): Spot => spotAt('hut', 560, 470)!;

// ---------------------------------------------------------------- 時計

test('開始は1日目 6:00', () => {
  assert.equal(dayOf(START_TIME), 1);
  assert.equal(formatClock(START_TIME), '6:00');
});

test('夜は 22:00〜6:00、深夜2時からは起きていられない', () => {
  assert.equal(isNight(at(1, 21, 59)), false);
  assert.equal(isNight(at(1, 22)), true);
  assert.equal(isNight(at(2, 5, 59)), true);
  assert.equal(isPastBedtime(at(2, 1, 59)), false);
  assert.equal(isPastBedtime(at(2, 2)), true);
});

test('次の朝：夜中なら同じ日の 6:00、昼なら翌日の 6:00', () => {
  assert.equal(nextMorning(at(2, 1)), at(2, 6));
  assert.equal(nextMorning(at(1, 6)), at(2, 6));
  assert.equal(nextMorning(at(1, 23)), at(2, 6));
});

// ---------------------------------------------------------------- 時間の進行は1か所

test('一度に進めても、1分ずつ進めても同じ状態になる', () => {
  const a = createGame('テスト');
  const b = createGame('テスト');
  for (const g of [a, b]) {
    g.inv.mana.fire = 5;
    runTask(g, plotSpot(0), 'till');
    runTask(g, plotSpot(0), 'plant:bean');
    runTask(g, forgeSpot(), 'feedForge');
  }
  advance(a, 3 * MINUTES_PER_DAY);
  for (let i = 0; i < 3 * MINUTES_PER_DAY; i++) advance(b, 1);
  assert.deepEqual(a, b);
});

// ---------------------------------------------------------------- 畑

test('豆は水と、畑であげたマナ（地・火・風を1つずつ。水のマナは使わない）で育ち、収穫できる', () => {
  const g = createGame('テスト');
  g.inv.mana.fire = 10;
  const spot = plotSpot(0);
  runTask(g, spot, 'till');
  runTask(g, spot, 'plant:bean');
  const earth = g.inv.mana.earth;
  const waterMana = g.inv.mana.water;
  for (let d = 0; d < CROPS.bean.days; d++) {
    g.water.carried.river = 1;
    runTask(g, spot, 'water:river');
    runTask(g, spot, 'feedMana');
    sleepUntilMorning(g);
  }
  assert.equal(g.plots[0].stage, 'ready');
  assert.equal(g.inv.mana.earth, earth - CROPS.bean.days);
  assert.equal(g.inv.mana.water, waterMana);
  const r = runTask(g, spot, 'harvest');
  assert.equal(g.inv.crops.bean, 4 - 1 + CROPS.bean.yield); // 最初の4つから1つまいた。川の水では収量は増えない
  assert.ok(r.messages[0].includes('収穫'));
  assert.equal(g.plots[0].stage, 'tilled');
});

test('マナは朝に勝手に使われない。あげていないと育たない', () => {
  const g = createGame('テスト');
  g.inv.mana.fire = 10;
  const spot = plotSpot(1);
  runTask(g, spot, 'till');
  runTask(g, spot, 'plant:bean');
  g.water.carried.river = 1;
  runTask(g, spot, 'water:river');
  const before = { ...g.inv.mana };
  const events = sleepUntilMorning(g);
  assert.equal(g.plots[1].growth, 0);
  assert.equal(g.plots[1].stalled, true);
  assert.deepEqual(g.inv.mana, before);
  assert.ok(!events.some((e) => e.kind === 'message')); // 朝に畑の知らせは出さない（畑に行けば分かる）
});

test('マナが足りないと、畑にあげられない。あげたマナは育つまで土に残る', () => {
  const g = createGame('テスト');
  assert.equal(g.inv.mana.fire, 0);
  const spot = plotSpot(2);
  runTask(g, spot, 'till');
  runTask(g, spot, 'plant:bean');
  assert.ok(optionsFor(g, spot).find((o) => o.id === 'feedMana')?.disabled?.includes('足りない'));
  g.inv.mana.fire = 1;
  runTask(g, spot, 'feedMana');
  assert.equal(g.plots[2].fed, true);
  assert.equal(g.inv.mana.fire, 0);
  assert.ok(optionsFor(g, spot).find((o) => o.id === 'feedMana')?.disabled?.includes('もう'));
  // 水をやらずに寝ても、マナは残る
  const events = sleepUntilMorning(g);
  assert.equal(g.plots[2].dry, true);
  assert.equal(g.plots[2].fed, true);
  assert.ok(!events.some((e) => e.kind === 'message'));
  g.water.carried.river = 1;
  runTask(g, spot, 'water:river');
  sleepUntilMorning(g);
  assert.equal(g.plots[2].growth, 1);
  assert.equal(g.plots[2].fed, false);
});

test('きれいな水で育てると収量が増える', () => {
  const g = createGame('テスト');
  g.inv.mana.fire = 10;
  const spot = plotSpot(3);
  runTask(g, spot, 'till');
  runTask(g, spot, 'plant:bean');
  for (let d = 0; d < CROPS.bean.days; d++) {
    g.water.carried.pure = 1;
    runTask(g, spot, 'water:pure');
    runTask(g, spot, 'feedMana');
    sleepUntilMorning(g);
  }
  runTask(g, spot, 'harvest');
  assert.ok(g.inv.crops.bean > CROPS.bean.yield);
});

test('水くみ場：水のマナ1で樽1杯を浄化（飲む20回・水やり10回ぶん）。川の水はそのままでは飲めない', () => {
  const g = createGame('テスト');
  const barrel: Spot = { kind: 'barrel' };
  assert.ok(optionsFor(g, barrel).find((o) => o.id === 'drink')!.disabled);
  const water = g.inv.mana.water;
  runTask(g, barrel, 'purify');
  assert.equal(g.inv.mana.water, water - 1);
  assert.equal(WATER.BARREL / WATER.DRINK, 20);
  assert.equal(WATER.BARREL / WATER.WATERING, 10);
  assert.equal(WATER.BARREL / WATER.COW_DRINK, 10);
  g.body.thirst = 80;
  runTask(g, barrel, 'drink');
  assert.ok(g.body.thirst < 1);
  runTask(g, barrel, 'drawPure');
  runTask(g, barrel, 'drawRiver');
  assert.deepEqual(g.water.carried, { pure: 1, river: 1 });
  assert.equal(g.water.barrelPure, WATER.BARREL - WATER.DRINK - WATER.WATERING);
  // 持ち歩けるのは2杯ぶんまで
  assert.ok(optionsFor(g, barrel).find((o) => o.id === 'drawRiver')!.disabled);
});

test('のどは時間とともに渇き、眠っている間はゆっくり。走れなくなる境目で知らせる', () => {
  const g = createGame('テスト');
  // 1日1回飲めば足りる：朝に飲んでから夜の22時まで（16時間）は走れる
  advance(g, 16 * 60);
  assert.ok(g.body.thirst < BODY.THIRST_NO_RUN);
  const ev = advance(g, 10 * 60);
  assert.ok(g.body.thirst >= BODY.THIRST_NO_RUN);
  assert.ok(g.body.hunger > 0);
  assert.ok(ev.some((e) => e.kind === 'message' && e.text.includes('走れない')));
  const h = createGame('テスト');
  h.clock += 15 * 60; // 21:00
  const before = h.body.thirst;
  sleepUntilMorning(h);
  assert.ok(h.body.thirst - before < BODY.THIRST_PER_HOUR * 9 * 0.5);
});

test('持ち物：きれいな水を選んで飲める。川の水は飲めない', () => {
  const g = createGame('テスト');
  g.water.carried = { pure: 1, river: 1 };
  g.body.thirst = 80;
  const items = inventoryItems(g);
  const river = items.find((i) => i.id === 'water:river')!;
  assert.ok(river.actions.find((a) => a.label === '飲む')!.disabled);
  runItemAction(g, 'water:pure', 'drink');
  assert.ok(g.body.thirst < 1);
  assert.equal(g.water.carried.pure, 0);
  assert.ok(!inventoryItems(g).some((i) => i.id === 'water:pure'));
});

// ---------------------------------------------------------------- 炉

test('炉：白のマナが一定時間で火のマナに変わり、取り出せる', () => {
  const g = createGame('テスト');
  const forge = forgeSpot();
  assert.equal(forge.kind, 'forge');
  runTask(g, forge, 'feedForge');
  assert.equal(g.forge.queue.length, 1);
  advance(g, FORGE.CONVERT_MINUTES);
  assert.equal(g.forge.ready, 1);
  runTask(g, forge, 'takeFire');
  assert.equal(g.inv.mana.fire, 1);
  assert.equal(g.forge.ready, 0);
});

test('炉は容量を超えて入れられない', () => {
  const g = createGame('テスト');
  g.inv.goods.wood = 10;
  const forge = forgeSpot();
  for (let i = 0; i < FORGE.CAPACITY; i++) runTask(g, forge, 'feedForge');
  const opt = optionsFor(g, forge).find((o) => o.id === 'feedForge')!;
  assert.equal(opt.disabled, '炉がいっぱい');
});

test('炉には燃料が要り、薪→毛→皮の順に使う', () => {
  const g = createGame('テスト');
  const forge = forgeSpot();
  g.inv.goods.wood = 1;
  g.inv.goods.hair = 1;
  runTask(g, forge, 'feedForge');
  assert.equal(g.inv.goods.wood, 0);
  runTask(g, forge, 'feedForge');
  assert.equal(g.inv.goods.hair, 0);
  const opt = optionsFor(g, forge).find((o) => o.id === 'feedForge')!;
  assert.equal(opt.disabled, '燃料（薪・毛・皮）がない');
  assert.equal(g.forge.queue.length, 2);
});

// ---------------------------------------------------------------- 仲間・イベント

test('モクちゃんは夜に眠り、ももっちゅは朝に眠る', () => {
  assert.equal(mokuAsleep(at(1, 21)), false);
  assert.equal(mokuAsleep(at(1, 23)), true);
  assert.equal(momoAsleep(at(2, 7)), true);
  assert.equal(momoAsleep(at(2, 23)), false);
});

test('最初の夜と、3日目の朝にイベントが起きる（1回だけ）', () => {
  const g = createGame('テスト');
  const e1 = advance(g, at(1, 22) - g.clock);
  assert.ok(e1.some((e) => e.kind === 'story' && e.id === 'firstNight'));
  const e2 = advance(g, at(3, 10) - g.clock);
  assert.ok(e2.some((e) => e.kind === 'story' && e.id === 'momoArrives'));
  assert.equal(g.companions.momo.met, true);
  const e3 = advance(g, MINUTES_PER_DAY);
  assert.ok(!e3.some((e) => e.kind === 'story'));
});

test('深夜2時を過ぎると眠ってしまい、6:00 に小屋の中で目覚める', () => {
  const g = createGame('テスト');
  advance(g, at(2, 2) - g.clock);
  const events = checkBedtime(g);
  assert.ok(events.some((e) => e.kind === 'forcedSleep'));
  assert.equal(formatClock(g.clock), '6:00');
  assert.equal(dayOf(g.clock), 2);
  assert.equal(g.player.area, WAKE.area);
});

test('寝られるのは 18:00 以降', () => {
  const g = createGame('テスト');
  const door = bedSpot();
  assert.ok(optionsFor(g, door).find((o) => o.id === 'sleep')!.disabled);
  advance(g, at(1, 18) - g.clock);
  assert.equal(optionsFor(g, door).find((o) => o.id === 'sleep')!.disabled, null);
});

test('22時前に自分から寝たときは、起きた後に「眠くなっちゃった」の場面が出ない', () => {
  const g = createGame('テスト');
  advance(g, at(1, 20) - g.clock);
  const events = sleepUntilMorning(g);
  assert.ok(!events.some((e) => e.kind === 'story' && e.id === 'firstNight'));
});

test('100日目の朝にドラゴン来訪のイベント', () => {
  const g = createGame('テスト');
  g.clock = at(TIME.ARRIVAL_DAY - 1, 23);
  const events = sleepUntilMorning(g);
  assert.ok(events.some((e) => e.kind === 'story' && e.id === 'arrival'));
});

// ---------------------------------------------------------------- 地形

test('村：小屋と鍛冶小屋に入れ、畑の6区画と、慰霊碑・森の入口・荷車・噴水・ベンチ・海を調べられる', () => {
  assert.deepEqual(spotAt('village', 1015, 640), { kind: 'enter', id: 'hut' });
  assert.deepEqual(spotAt('village', 1578, 1130), { kind: 'enter', id: 'smithy' });
  for (let i = 0; i < PLOTS.length; i++) assert.equal(plotSpot(i).plot, i);
  const looks: [number, number, string][] = [
    [1785, 790, 'memorial'],
    [1420, 663, 'forestGate'],
    [1540, 782, 'cart'],
    [905, 838, 'fountain'],
    [1030, 886, 'bench'],
    [1000, 1460, 'sea'],
    [1640, 808, 'wastelandSign'],
  ];
  for (const [x, y, id] of looks) {
    assert.deepEqual(spotAt('village', x, y), { kind: 'look', id }, id);
    // 調べる場所の前には立てる
    if (id !== 'fountain' && id !== 'sea') assert.equal(isBlockedAt('village', x, y), false, `${id} の前に立てる`);
  }
});

test('調べられる場所には、すべて説明の台詞がある', () => {
  for (const a of Object.values(AREAS))
    for (const s of a.spots) if (s.spot.kind === 'look') assert.ok(LOOK[s.spot.id!]?.length, s.spot.id);
});

test('室内：小屋はベッド・机・出口、鍛冶小屋は炉・出口', () => {
  assert.equal(spotAt('hut', 560, 470)?.kind, 'bed');
  assert.equal(spotAt('hut', 770, 470)?.kind, 'desk');
  assert.deepEqual(spotAt('hut', 460, 690), { kind: 'exit', id: 'village' });
  assert.equal(spotAt('smithy', 400, 200)?.kind, 'forge');
  assert.equal(isBlockedAt('hut', 560, 505), false);
  assert.equal(isBlockedAt('hut', 560, 400), true); // ベッド
  assert.equal(isBlockedAt('hut', 100, 400), true); // 壁の外
});

test('村：小屋の前・畑の中・浜辺・慰霊碑の前は歩け、川・噴水・森・畑の柵・石垣は通れない', () => {
  const v = (x: number, y: number) => isBlockedAt('village', x, y);
  assert.equal(v(HOME.x, HOME.y), false);
  assert.equal(v(1240, 700), false); // 畑の中
  assert.equal(v(1160, 790), false); // 畑の入口
  assert.equal(v(1000, 1380), false); // 浜辺
  assert.equal(v(250, 1050), false); // 橋
  assert.equal(v(1478, 640), false); // 慰霊碑の前
  assert.equal(v(320, 900), true); // 川
  assert.equal(v(905, 838), true); // 噴水
  assert.equal(v(1000, 400), true); // 森
  assert.equal(v(1250, 790), true); // 畑の前の柵
  assert.equal(v(700, 1230), true); // 石垣
});

test('保存した位置が通れない所の中でも、近くの立てる所から再開できる', () => {
  // 荒野の看板の柱の中（v0.5.2 で通れなくなった所）
  const p = nearestFree('village', 1650, 796);
  assert.ok(footFree('village', p.x, p.y));
  assert.ok(Math.hypot(p.x - 1650, p.y - 796) < 40);
  // 立てる所はそのまま
  assert.deepEqual(nearestFree('village', HOME.x, HOME.y), { x: HOME.x, y: HOME.y });
});

test('村：反り橋は床の線に沿って歩け、手前の欄干の上には乗れない', () => {
  const v = (x: number, y: number) => isBlockedAt('village', x, y);
  for (const x of [150, 200, 255, 300, 360]) {
    assert.equal(v(x, bridgeDeck(x) + 3), false, `橋の床 x=${x}`);
    assert.equal(v(x, bridgeDeck(x) + 22), true, `手前の欄干 x=${x}`);
  }
});

test('村：石垣の奥・岩の奥まで回り込め、荒野の立て札の上の木には入れない', () => {
  const v = (x: number, y: number) => isBlockedAt('village', x, y);
  assert.equal(v(620, 1196), false); // 西の石垣の奥
  assert.equal(v(1300, 1188), false); // 東の石垣の奥
  assert.equal(v(1240, 1028), false); // 広場の南東の岩の奥
  assert.equal(v(708, 1132), false); // 石垣の手前の岩の奥
  assert.equal(v(1240, 1046), true); // 岩の根元
  assert.equal(v(1640, 700), true); // 立て札の上の木
  assert.equal(v(1650, 760), false); // 立て札の奥
  assert.equal(v(1578, 1130), false); // 鍛冶小屋の入口の前
  assert.equal(v(1560, 1060), true); // 鍛冶小屋の中
  assert.equal(v(1030, 800), false); // ベンチの奥
  assert.equal(v(1030, 850), true); // ベンチの座面の下
  assert.equal(v(460, 1180), false); // 石垣の左端の奥の草むらの奥
  assert.equal(v(460, 1196), true); // 草むらの根元
  assert.equal(v(1644, 796), true); // 荒野の立て札の柱
  assert.equal(v(1676, 796), true); // 荒野の立て札の矢印の先の下
  assert.equal(v(550, 976), false); // 右の水樽の奥
  assert.equal(v(548, 1000), true); // 右の水樽の根元
  assert.equal(v(1400, 1100), false); // 鍛冶小屋の左下の岩の奥
  assert.equal(v(1400, 1125), true); // 同じ岩の根元
});

// ---------------------------------------------------------------- 名前

test('名前はカタカナ1〜6文字', () => {
  assert.equal(isValidName('モクチャン'), true);
  assert.equal(isValidName('ヴァルコー'), true);
  assert.equal(isValidName(''), false);
  assert.equal(isValidName('アイウエオカキ'), false);
  assert.equal(isValidName('ronnie'), false);
  assert.equal(isValidName('ろに'), false);
  assert.equal(appendKana('アイウエオカ', 'キ'), 'アイウエオカ');
  assert.equal(backspace('ロニー'), 'ロニ');
});

test('文字盤はすべて1行10マスで、入っている文字は名前に使える', () => {
  for (const row of KANA_GRID) {
    assert.equal(row.length, 10);
    for (const c of row) if (c) assert.equal(isValidName(c), true, c);
  }
});

// ---------------------------------------------------------------- セーブ

test('セーブして読み込むと同じ状態に戻る', async () => {
  const store = new LocalSaveStore(new MemoryKeyValue());
  const g = createGame('ロニー');
  advance(g, 300);
  await store.save(newSaveFile('slot2', g, new Date('2026-11-16T00:00:00Z')));
  const loaded = await store.load('slot2');
  assert.deepEqual(loaded?.game, g);
  const list = await store.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].playerName, 'ロニー');
  await store.remove('slot2');
  assert.equal(await store.load('slot2'), null);
});

test('古い・欠けたデータは初期値で補い、新しい版や壊れたデータは読まない', () => {
  const m = migrate({ schema: SAVE_SCHEMA, slotId: 'slot1', game: { playerName: 'ロニー', clock: 999 } });
  assert.equal(m?.game.clock, 999);
  assert.equal(m?.game.plots.length, PLOTS.length);
  assert.equal(m?.game.player.area, 'village'); // 版2以前はエリアが無い → 村
  // 版1のデータは、位置を小屋の前に戻し、畑の中身は残す
  const old = createGame('ロニー');
  old.player.x = 5;
  old.plots[2].stage = 'tilled';
  const m1 = migrate({ schema: 1, slotId: 'slot1', game: old });
  assert.equal(m1?.game.player.x, HOME.x);
  assert.equal(m1?.game.plots[2].stage, 'tilled');
  assert.equal(m1?.game.inv.goods.wood, createGame('ア').inv.goods.wood);
  assert.equal(migrate({ schema: SAVE_SCHEMA + 1, game: { playerName: 'ア', clock: 1 } }), null);
  assert.equal(migrate('broken'), null);
  assert.equal(migrate({ game: { clock: 1 } }), null);
});

test('仲間が眠っている夜に調べると、仲間ではなく主人公が感想を言う', () => {
  const awake = lookLines('fountain', () => false);
  assert.equal(awake[0].speaker, 'moku');
  const night = lookLines('fountain', (w) => w === 'moku');
  assert.ok(night.length > 0 && night.every((l) => l.speaker === 'player'));
  assert.ok(night[0].text.startsWith('…'));
  // 仲間が話さない物は、夜もそのまま
  assert.deepEqual(lookLines('sea', () => true), LOOK.sea);
});

test('森：村の小道の上の端から入れて、倒木で薪が1日3本まで取れる', () => {
  assert.equal(spotAt('village', 1525, 596)?.kind, 'enter');
  assert.equal(spotAt('village', 1525, 596)?.id, 'forest');
  const g = createGame('テスト');
  const log = spotAt('forest', 410, 389)!;
  assert.equal(log.kind, 'log');
  const wood = g.inv.goods.wood;
  for (let i = 0; i < 3; i++) runTask(g, log, 'gatherWood');
  assert.equal(g.inv.goods.wood, wood + 3);
  assert.equal(woodLeft(g), 0);
  assert.ok(optionsFor(g, log)[0].disabled);
  sleepUntilMorning(g);
  assert.equal(woodLeft(g), 3);
});

test('森：奥まで歩けて、奥ほど人物が小さい。いちばん奥で道の先を調べられる', () => {
  assert.equal(footFree('forest', 487, 232), true);
  assert.ok(charScaleAt('forest', 232) < charScaleAt('forest', 400));
  assert.ok(charScaleAt('forest', 400) < charScaleAt('forest', 600));
  assert.equal(charScaleAt('village', 900), 1);
  assert.equal(spotAt('forest', 487, 215)?.id, 'forestPath');
});

test('拾える物：浜辺に水のマナと魚、荒野の入り口に地のマナ、橋の先に風のマナが、1日に決まった数だけ落ち、たまりすぎない', () => {
  const g = createGame('テスト');
  assert.ok(g.pickups.length > 0); // 1日目の朝から落ちている
  g.pickups = [];
  dropPickups(g, 2, 0);
  dropPickups(g, 2, 1);
  const count = (k: string) => g.pickups.filter((p) => p.kind === k).length;
  for (const [k, n] of Object.entries(FORAGE.PER_DAY)) assert.equal(count(k), n, k);
  for (const p of g.pickups) {
    assert.equal(footFree('village', p.x, p.y), true);
    const zone = Object.values(FORAGE_ZONES).find((z) => z.kinds.includes(p.kind))!;
    assert.ok(zone.poly.length > 0);
  }
  // 拾わずに何日たっても、種類ごとに上限まで
  for (let d = 0; d < 5; d++) sleepUntilMorning(g);
  advance(g, 9 * 60);
  for (const k of Object.keys(FORAGE.PER_DAY)) assert.ok(count(k) <= FORAGE.MAX_ON_GROUND, k);
  // 拾う
  const p = g.pickups.find((q) => q.kind === 'mana:earth')!;
  const before = g.inv.mana.earth;
  g.player.area = 'village';
  const i = pickupAt(g, p.x, p.y);
  assert.ok(i >= 0);
  assert.ok(takePickup(g, i)?.includes('地のマナ'));
  assert.equal(g.inv.mana.earth, before + 1);
});

test('同じ日には、落ちる場所はいつも同じ（一度に進めても1分ずつでも）', () => {
  const a = createGame('テスト');
  const b = createGame('テスト');
  dropPickups(a, 5, 0);
  dropPickups(b, 5, 0);
  assert.deepEqual(a.pickups, b.pickups);
});

test('リンゴの木：もぐと持ち物に入り、もいだ所は10日たつとまた実る。食べると空腹が減る', () => {
  const g = createGame('テスト');
  const tree = spotAt('village', 1220, 630)!;
  assert.equal(tree.kind, 'appleTree');
  for (let i = 0; i < 12; i++) runTask(g, tree, 'pickApple');
  assert.equal(g.inv.goods.apple, 12);
  assert.ok(optionsFor(g, tree)[0].disabled);
  for (let d = 1; d < FORAGE.APPLE_REGROW_DAYS; d++) sleepUntilMorning(g);
  assert.equal(g.apples.filter(Boolean).length, 0, '9日目まではまだ実らない');
  sleepUntilMorning(g);
  assert.equal(g.apples.filter(Boolean).length, 12, '10日たった朝に実る');
  g.body.hunger = 50;
  runItemAction(g, 'goods:apple', 'eat');
  assert.equal(g.inv.goods.apple, 11);
  assert.ok(g.body.hunger < 50);
});

test('落ちている物は、拾わずにいるとマナは2日・魚は1日で消える', () => {
  const g = createGame('テスト');
  g.pickups = [];
  dropPickups(g, 1, 0);
  const kinds = () => new Set(g.pickups.map((p) => p.kind));
  assert.ok(kinds().has('fish') || g.pickups.length > 0);
  const firstFish = g.pickups.filter((p) => p.kind === 'fish');
  const firstMana = g.pickups.filter((p) => p.kind !== 'fish');
  sleepUntilMorning(g); // 2日目の朝（1日たった）
  for (const f of firstFish) assert.ok(!g.pickups.includes(f), '魚は1日で消える');
  for (const m of firstMana) assert.ok(g.pickups.includes(m), 'マナは1日ではまだ残る');
  sleepUntilMorning(g); // 3日目の朝（2日たった）
  for (const m of firstMana) assert.ok(!g.pickups.includes(m), 'マナは2日で消える');
});

test('【暫定】家の中の布袋：白のマナを1日3つ取り出せ、0時をすぎると補充される', () => {
  const g = createGame('テスト');
  const sack = spotAt('hut', 200, 500)!;
  assert.equal(sack.kind, 'sack');
  const before = g.inv.mana.white;
  runTask(g, sack, 'takeWhite');
  assert.equal(g.inv.mana.white, before + SACK.WHITE_PER_DAY);
  assert.ok(optionsFor(g, sack)[0].disabled, 'その日のうちはもう取れない');
  advance(g, MINUTES_PER_DAY - minuteOfDay(g.clock)); // 0時
  assert.equal(optionsFor(g, sack)[0].disabled, null, '0時をすぎると、また取れる');
});

test('収穫した豆はそのまま種になる。リンゴはまけない', () => {
  const g = createGame('テスト');
  g.inv.mana.fire = 20;
  g.inv.mana.earth = 20;
  g.inv.mana.wind = 20;
  const spot = plotSpot(0);
  runTask(g, spot, 'till');
  g.inv.goods.apple = 1;
  assert.deepEqual(optionsFor(g, spot).map((o) => o.id), ['plant:bean', 'plant:wheat']);
  const grow = (days: number) => {
    for (let d = 0; d < days; d++) {
      g.water.carried.river = 1;
      runTask(g, spot, 'water:river');
      runTask(g, spot, 'feedMana');
      sleepUntilMorning(g);
    }
    assert.equal(g.plots[0].stage, 'ready');
    runTask(g, spot, 'harvest');
  };
  g.inv.crops.bean = 1;
  runTask(g, spot, 'plant:bean');
  assert.equal(g.inv.crops.bean, 0);
  grow(CROPS.bean.days);
  assert.equal(g.inv.crops.bean, CROPS.bean.yield);
  runTask(g, spot, 'plant:bean');
  assert.equal(g.inv.crops.bean, CROPS.bean.yield - 1);
  grow(CROPS.bean.days);
});

test('版5のセーブの種は、収穫物と合わせて引き継ぐ', () => {
  const game = createGame('テスト') as unknown as { inv: { seeds?: unknown; crops: unknown } };
  game.inv.seeds = { bean: 2, wheat: 5 };
  game.inv.crops = { bean: 3, wheat: 0 };
  const file = migrate({ schema: 5, slotId: 'slot1', game: JSON.parse(JSON.stringify(game)) });
  assert.deepEqual(file?.game.inv.crops, { bean: 5, wheat: 5 });
  assert.ok(!('seeds' in file!.game.inv));
});

test('v0.9.4 で畑にまいたリンゴは、耕した土に戻して返す', () => {
  const game = createGame('テスト');
  Object.assign(game.plots[0], { stage: 'growing', crop: 'apple', growth: 2 });
  const file = migrate({ schema: 6, slotId: 'slot1', game: JSON.parse(JSON.stringify(game)) });
  assert.equal(file?.game.plots[0].stage, 'tilled');
  assert.equal(file?.game.plots[0].crop, null);
  assert.equal(file?.game.inv.goods.apple, 1);
});

test('マウスで選ぶ範囲：後から足したものほど手前。範囲の外は何もない', () => {
  const hits = new HitList();
  hits.add({ x: 0, y: 0, w: 100, h: 100, key: 'cancel' });
  hits.add({ x: 10, y: 10, w: 20, h: 20, key: 'ok' });
  assert.equal(hits.at(15, 15)?.key, 'ok');
  assert.equal(hits.at(30, 30)?.key, 'cancel');
  assert.equal(hits.at(100, 50), null);
  hits.clear();
  assert.equal(hits.at(15, 15), null);
});

test('仲間は瞬間移動せず、家に入って寝床まで飛び、起きると飛んで出ていく', () => {
  const g = createGame('テスト');
  const c = g.companions.moku;
  const dt = 1 / 30;
  let prev = { area: c.area, x: c.x, y: c.y };
  const run = (asleep: boolean, until: () => boolean) => {
    for (let i = 0; i < 3000 && !until(); i++) {
      stepCompanion(c, 'moku', asleep, dt);
      // 同じ場所の中では、1回に少ししか動かない（出入りの瞬間だけ場所が変わる）
      if (c.area === prev.area) assert.ok(Math.hypot(c.x - prev.x, c.y - prev.y) < 6);
      prev = { area: c.area, x: c.x, y: c.y };
    }
    assert.ok(until());
  };
  assert.equal(isResting(c, 'moku', true), false);
  run(true, () => c.area === 'hut');
  assert.equal(isResting(c, 'moku', true), false); // 入口に着いただけでは眠らない
  run(true, () => isResting(c, 'moku', true));
  run(false, () => c.area === 'village');
  assert.equal(stepCompanion(c, 'moku', false, dt), 'free');
});

test('牛小屋：広場側の扉から入り、中は柵の手前を歩けて、右の扉から出る', () => {
  // 村の入口と、出てきた所（出てきた所は入口に重ならない。重なると出た途端に入り直す）
  assert.deepEqual(spotAt('village', 758, 690), { kind: 'enter', id: 'barn', dir: 'left' });
  assert.ok(footFree('village', 758, 690)); // 扉の前まで歩ける
  const out = EXIT_TO_VILLAGE.barn;
  assert.ok(footFree('village', out.x, out.y));
  assert.notEqual(spotAt('village', out.x, out.y - 3)?.kind, 'enter');
  // 入った所は歩けて、出口には重ならない
  const inn = ENTRANCES.barn;
  assert.ok(footFree('barn', inn.x, inn.y));
  assert.notEqual(spotAt('barn', inn.x, inn.y - 3)?.kind, 'exit');
  assert.deepEqual(spotAt('barn', 798, 710), { kind: 'exit', id: 'village' });
  // 床のまん中は歩け、柵の中（寝わら）・飼い葉桶・壁の外は通れない
  assert.equal(isBlockedAt('barn', 620, 520), false);
  assert.equal(isBlockedAt('barn', 480, 380), true);
  assert.equal(isBlockedAt('barn', 500, 460), true);
  assert.equal(isBlockedAt('barn', 100, 300), true);
  assert.equal(spotAt('barn', 660, 340)?.id, 'barnSilo');
});

test('畑の様子：ゆうべ水が無くても、今日水をやったあとは「水が無く育たなかった」と言わない', () => {
  const g = createGame('テスト');
  const spot: Spot = { kind: 'plot', plot: 0 };
  const p = g.plots[0];
  Object.assign(p, { stage: 'growing', crop: Object.keys(CROPS)[0], growth: 0, dry: true, stalled: false, watered: 'none', fed: false });
  const before = runTask(g, spot, 'lookPlot').messages.join('');
  assert.match(before, /水が無く/);
  p.watered = 'pure';
  const after = runTask(g, spot, 'lookPlot').messages.join('');
  assert.doesNotMatch(after, /水が無く/);
  assert.match(after, /今日はきれいな水をやった/);
});

test('走るキー：左右どちらの Shift でも走り、片方を離してももう片方を押していれば走り続ける', () => {
  assert.equal(runHeld({ key: 'Shift', shiftKey: true }, 'keydown'), true);
  assert.equal(runHeld({ key: 'ArrowRight', shiftKey: true }, 'keydown'), true);
  assert.equal(runHeld({ key: 'Shift', shiftKey: true }, 'keyup'), true); // もう片方を押している
  assert.equal(runHeld({ key: 'Shift', shiftKey: false }, 'keyup'), false);
  assert.equal(runHeld({ key: 'ArrowRight', shiftKey: false }, 'keydown'), false);
});
