// 文の折り返し。文字の幅は measure で受け取る（画面では DotGothic16 の実際の幅）。

/** 行の頭に置かない字（句読点・閉じかっこ・小さい字・のばす棒） */
const NO_HEAD = '、。，．・：！？」』）】…ー〜ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ';
/** 行の終わりに置かない字（開きかっこ） */
const NO_TAIL = '「『（【';

/** 切り離さないかたまりに分ける（数字・英字の続き、行頭・行末に置けない字は、となりの字とくっつける） */
function chunks(text: string): string[] {
  const out: string[] = [];
  for (const part of text.match(/[!-~]+|[^!-~]/gu) ?? []) {
    const prev = out[out.length - 1];
    if (prev !== undefined && (NO_HEAD.includes(part) || NO_TAIL.includes([...prev].pop()!))) out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

/** 幅 maxW に必ず収まるように折り返す。改行（\n）はそのまま行の区切りにする */
export function wrapText(text: string, maxW: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const chunk of chunks(para)) {
      if (measure(line + chunk) <= maxW) {
        line += chunk;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      // かたまりだけで幅を超えるときは、しかたなく途中で切る
      for (const ch of measure(chunk) <= maxW ? [chunk] : [...chunk]) {
        if (line && measure(line + ch) > maxW) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** 短い見出し・知らせ用。1行に入らなければ、まず「（」の前で分け、それでも長い行だけ折り返す */
export function wrapLabel(text: string, maxW: number, measure: (s: string) => number): string[] {
  if (measure(text) <= maxW) return [text];
  const at = text.lastIndexOf('（');
  return wrapText(at > 0 ? `${text.slice(0, at)}\n${text.slice(at)}` : text, maxW, measure);
}
