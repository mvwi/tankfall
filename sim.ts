// Pure game physics: no terminal, so tests can run it.
// Units: x in columns, y in "half rows" (row * 2), since a cell is about twice as tall as wide.

export type Grid = { w: number; h: number; c: Uint32Array }; // 0 = empty, else a code point

export const grid = (w: number, h: number): Grid => ({ w, h, c: new Uint32Array(w * h) });
export const at = (g: Grid, x: number, y: number) =>
  x < 0 || x >= g.w || y < 0 || y >= g.h ? 0 : g.c[y * g.w + x];
const put = (g: Grid, x: number, y: number, ch: number) => {
  g.c[y * g.w + x] = ch;
};

/** Drops a glyph into column x, landing on whatever is below row y. */
export function settle(g: Grid, x: number, y: number, ch: number) {
  if (x < 0 || x >= g.w) return;
  let r = Math.min(Math.max(y, 0), g.h - 1);
  while (r < g.h - 1 && !at(g, x, r + 1)) r++;
  while (r >= 0 && at(g, x, r)) r--;
  if (r >= 0) put(g, x, r, ch);
}

/** One falling-sand step. Returns how many glyphs moved. */
export function sandStep(g: Grid, tick: number): number {
  let moved = 0;
  for (let y = g.h - 2; y >= 0; y--) {
    const flip = (y + tick) & 1; // alternate scan direction so piles stay symmetric
    for (let i = 0; i < g.w; i++) {
      const x = flip ? g.w - 1 - i : i;
      const ch = at(g, x, y);
      if (!ch) continue;
      if (!at(g, x, y + 1)) {
        put(g, x, y, 0);
        put(g, x, y + 1, ch);
        moved++;
        continue;
      }
      const d = ((x + y + tick) & 1) * 2 - 1;
      for (const dx of [d, -d]) {
        const nx = x + dx;
        if (nx < 0 || nx >= g.w || at(g, nx, y) || at(g, nx, y + 1)) continue;
        put(g, x, y, 0);
        put(g, nx, y + 1, ch);
        moved++;
        break;
      }
    }
  }
  return moved;
}

/** First filled row of a column, or h when it's empty. */
export function top(g: Grid, x: number): number {
  let y = 0;
  while (y < g.h && !at(g, x, y)) y++;
  return y;
}

export type Tank = { x: number; y: number; hp: number; angle: number; power: number };

/** A tank is 3 rows tall (`y` is its treads) and 2 * HALF + 1 wide. */
export const HALF = 4;

/** Puts a tank on the ground under it. */
export function seat(g: Grid, t: Tank) {
  let ground = g.h;
  for (let x = t.x - HALF; x <= t.x + HALF; x++) ground = Math.min(ground, top(g, x));
  t.y = ground - 1;
}

/** Whether a cell is part of a tank: treads and hull, or the turret above them. */
export const inTank = (t: Tank, x: number, y: number) => {
  const up = Math.round(t.y) - y;
  return (up >= 0 && up <= 1 && Math.abs(x - t.x) <= HALF) || (up === 2 && Math.abs(x - t.x) <= 2);
};

/** The barrel's tip, in shell units (y in half rows). */
export function muzzle(t: Tank) {
  const a = (t.angle * Math.PI) / 180;
  return { x: t.x + 0.5 + Math.cos(a) * 6.5, y: (Math.round(t.y) - 2) * 2 + 1 - Math.sin(a) * 6.5 };
}

export const GRAVITY = 60;
export const speed = (w: number, power: number) => (Math.sqrt(1.3 * w * GRAVITY) / 100) * power;

export type Shell = { x: number; y: number; vx: number; vy: number };

export function fire(g: Grid, t: Tank): Shell {
  const a = (t.angle * Math.PI) / 180;
  const v = speed(g.w, t.power);
  return { ...muzzle(t), vx: Math.cos(a) * v, vy: -Math.sin(a) * v };
}

export type Hit = { kind: "ground" | "tank" | "out"; x: number; y: number } | null;

/** Moves a shell by dt seconds; returns what it hit, if anything. */
export function fly(g: Grid, s: Shell, wind: number, dt: number, tanks: Tank[]): Hit {
  s.vx += wind * 2 * dt;
  s.vy += GRAVITY * dt;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  const cx = Math.floor(s.x);
  const cy = Math.floor(s.y / 2);
  if (cx < 0 || cx >= g.w) return { kind: "out", x: cx, y: cy };
  if (cy >= g.h) return { kind: "ground", x: cx, y: g.h - 1 };
  if (cy < 0) return null;
  if (tanks.some((t) => inTank(t, cx, cy))) return { kind: "tank", x: cx, y: cy };
  if (at(g, cx, cy)) return { kind: "ground", x: cx, y: cy };
  return null;
}

/**
 * Sideways offsets that move each word toward a random anchor, so the text piles into hills of
 * random count, size and steepness. A quarter of the words land anywhere, as rolling ground.
 * `spans` are each word's [first, last] filled column.
 */
export function offsets(spans: [number, number][], w: number, rand = Math.random): number[] {
  const anchors = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => ({
    x: w * (0.05 + rand() * 0.9),
    weight: rand() ** 2, // squared: a few big hills, more small ones
    spread: w * (0.02 + rand() * 0.12),
  }));
  const total = anchors.reduce((n, a) => n + a.weight, 0);
  return spans.map(([a, b]) => {
    const len = b - a + 1;
    let center = rand() * w;
    if (rand() > 0.25) {
      let r = rand() * total;
      const pick = anchors.find((an) => (r -= an.weight) <= 0) ?? anchors[0];
      center = pick.x + (rand() + rand() + rand() - 1.5) * pick.spread * 2;
    }
    const start = Math.round(Math.min(Math.max(center - len / 2, 0), Math.max(0, w - len)));
    return start - a;
  });
}

/** Where a shot lands, without changing anything: for the bot and for tests. */
export function landing(g: Grid, t: Tank, wind: number, tanks: Tank[]): Hit {
  const s = fire(g, t);
  for (let i = 0; i < 240 * 10; i++) {
    const hit = fly(g, s, wind, 1 / 240, tanks);
    if (hit) return hit;
  }
  return null;
}

export const RADIUS = 8;

export type Debris = { ch: number; x: number; y: number; vx: number; vy: number };

/** Blows a hole: glyphs in the blast become debris, tanks nearby lose hp. */
export function explode(g: Grid, hx: number, hy: number, tanks: Tank[], r = RADIUS, rand = Math.random): Debris[] {
  const out: Debris[] = [];
  for (let y = Math.floor(hy - r / 2); y <= hy + r / 2; y++) {
    for (let x = hx - r; x <= hx + r; x++) {
      const dx = x - hx;
      const dy = (y - hy) * 2;
      if (dx * dx + dy * dy > r * r) continue;
      const ch = at(g, x, y);
      if (!ch) continue;
      put(g, x, y, 0);
      const len = Math.hypot(dx, dy) || 1;
      out.push({
        ch,
        x: x + 0.5,
        y: y * 2 + 1,
        vx: (dx / len) * (4 + rand() * 10),
        vy: -(15 + rand() * 25),
      });
    }
  }
  for (const t of tanks) {
    const d = Math.hypot(t.x - hx, (t.y - 1 - hy) * 2); // from the hull's middle row
    t.hp = Math.max(0, t.hp - Math.round(Math.max(0, 50 * (1 - d / (r + 3)))));
  }
  return out;
}

/** Moves debris; glyphs that land go back into the grid. Returns what's still flying. */
export function fall(g: Grid, debris: Debris[], dt: number): Debris[] {
  return debris.filter((d) => {
    d.vy += GRAVITY * dt;
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    const cx = Math.floor(d.x);
    const cy = Math.floor(d.y / 2);
    if (cx < 0 || cx >= g.w) return false;
    if (d.vy > 0 && (cy >= g.h - 1 || at(g, cx, cy + 1))) {
      settle(g, cx, cy, d.ch);
      return false;
    }
    return true;
  });
}

/** Strips things that look like secrets before a screen goes on display. */
export function redact(line: string): string {
  return line
    .replace(/\b(sk|pk|rk|ghp|gho|ghs|github_pat|xox[abp]|AKIA)[-_A-Za-z0-9]{12,}/g, (m) => "*".repeat(m.length))
    .replace(/\b([A-Z][A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*\s*[=:]\s*)\S+/g, (_, k) => `${k}********`)
    .replace(/[A-Za-z0-9+_-]{32,}/g, (m) => "*".repeat(m.length));
}
