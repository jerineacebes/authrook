function phase(v: number, a: number, b: number) {
  return Math.min(1, Math.max(0, (v - a) / (b - a)));
}
export function pose(p: number) {
  const lift = phase(p, 0.2, 0.85),
    approach = phase(p, 0, 0.2);
  return {
    lift,
    turn: approach * 0.28 + lift * 0.55,
    scale: 1 + approach * 0.08 - lift * 0.63,
    reveal: phase(p, 0.55, 0.95),
  };
}
export function mode(active: boolean, compact: boolean, near: boolean) {
  return !active ? 'still' : compact ? 'light' : near ? 'scene' : 'idle';
}
