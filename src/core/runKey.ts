/**
 * 走るキー（Shift）を押しているか。左右どちらの Shift でもよい。
 * キーの番号（e.code）は、キーボードや設定によって右 Shift のとき空や別の値になることがあるので、
 * 番号ではなく「Shift が押されている」という印（shiftKey）で見る（2026-12-18 Ronnie「右の Shift でも」）。
 * 片方を離しても、もう片方を押していれば走り続ける
 */
export function runHeld(e: { key: string; shiftKey: boolean }, type: 'keydown' | 'keyup'): boolean {
  return e.shiftKey || (type === 'keydown' && e.key === 'Shift');
}
