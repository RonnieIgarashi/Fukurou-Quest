import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toKana } from '../src/core/kana.js';
import { fillName, LOOK, LOOK_NIGHT, STORY } from '../src/core/story.js';
import { wrapLabel, wrapText } from '../src/core/wrap.js';

/** DotGothic16 と同じく、全角1・半角0.5 */
const measure = (s: string) => [...s].reduce((n, c) => n + (/[!-~ ]/.test(c) ? 0.5 : 1), 0);

test('折り返し：句読点・閉じかっこ・小さい字を行の頭に、開きかっこを行の終わりに置かない', () => {
  assert.deepEqual(wrapText('あいうえ。お', 4, measure), ['あいう', 'え。お']);
  assert.deepEqual(wrapText('あいうしょ', 4, measure), ['あいう', 'しょ']);
  assert.deepEqual(wrapText('あいう（え）', 4, measure), ['あいう', '（え）']);
});

test('折り返し：数字は途中で切らない', () => {
  assert.deepEqual(wrapText('いまは18:00です', 5, measure), ['いまは', '18:00です']);
});

test('折り返し：短い見出しは、まず「（」の前で分ける', () => {
  assert.deepEqual(wrapLabel('みずをやる（1）', 10, measure), ['みずをやる（1）']);
  assert.deepEqual(wrapLabel('みずをじょうかする（みずのマナ1）', 10, measure), ['みずをじょうかする', '（みずのマナ1）']);
});

test('折り返し：台本のすべての文が、漢字でもひらがなでも幅に収まり、字が欠けない', () => {
  for (const l of [STORY, LOOK, LOOK_NIGHT].flatMap((o) => Object.values(o).flat())) {
    const kanji = fillName(l.text, 'ヴァヴァヴァ');
    for (const text of [kanji, toKana(kanji)])
      for (const w of [8, 25, 31]) {
        const lines = wrapText(text, w, measure);
        assert.ok(lines.every((x) => measure(x) <= w), `${w}: ${lines.join('/')}`);
        assert.equal(lines.join(''), text);
      }
  }
});
