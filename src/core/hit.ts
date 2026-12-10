// マウス（指）で選べる範囲の一覧。描くたびに作り直し、後から足したものほど手前にある。

export interface Zone {
  x: number;
  y: number;
  w: number;
  h: number;
  /** マウスを乗せたとき（その項目にカーソルを移す） */
  hover?: () => void;
  /** 左クリックで押したことにするキー。無ければ何もしない（下の範囲へのクリックを止めるだけ） */
  key?: 'ok' | 'cancel';
}

export class HitList {
  private zones: Zone[] = [];

  clear(): void {
    this.zones = [];
  }

  add(zone: Zone): void {
    this.zones.push(zone);
  }

  at(x: number, y: number): Zone | null {
    for (let i = this.zones.length - 1; i >= 0; i--) {
      const z = this.zones[i];
      if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) return z;
    }
    return null;
  }
}
