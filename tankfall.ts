import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { codePointWidth, type Frame, type Key, runApp, setCell, text } from "tui";
import { blocks, blockWidth, type Sound, sounds } from "./arcade.ts";
import { botMove, claudeOpponent, type Move, prompt } from "./opponent.ts";
import { dealer, QUIPS } from "./quips.ts";
import {
  at,
  type Debris,
  explode,
  fall,
  fire,
  fly,
  type Grid,
  grid,
  HALF,
  RADIUS,
  inTank,
  offsets,
  redact,
  sandStep,
  seat,
  type Shell,
  type Tank,
  top,
} from "./sim.ts";

const { values: opts } = parseArgs({
  options: {
    screen: { type: "string" }, // a file of text to collapse
    session: { type: "string" }, // Claude Code session to fork as the opponent
    bot: { type: "boolean" }, // play the built-in bot instead of Claude
    demo: { type: "boolean" }, // collapse sample text, not your screen
    mute: { type: "boolean" }, // no sound (m toggles it in game)
    model: { type: "string", default: "haiku" },
  },
});

const DEMO = `> the login form double-submits when you hit enter twice

⏺ Reading src/components/LoginForm.tsx (84 lines)
⏺ Found it. onSubmit fires on every Enter and nothing blocks a second
  request while the first is in flight.
⏺ Update(src/components/LoginForm.tsx)
  ⎿  Updated with 6 additions and 2 removals
        const [pending, setPending] = useState(false)
        async function onSubmit(event: FormEvent) {
          event.preventDefault()
          if (pending) return
          setPending(true)
⏺ Bash(pnpm test)
  ⎿  42 passed, 0 failed
⏺ Fixed. The button now disables itself while the request runs.

> nice. ship it`;

/** The text to collapse: a file, this pane's screen from Rex, or the demo. */
function source(): string[] {
  if (opts.demo) return DEMO.split("\n");
  if (opts.screen) return readFileSync(opts.screen, "utf8").split("\n");
  if (process.env.REX_BLOCK) {
    try {
      return execFileSync("rex", ["capture", "--trim"], { encoding: "utf8" }).split("\n");
    } catch {
      // not in a live Rex pane: fall through to the demo
    }
  }
  return DEMO.split("\n");
}

const HUD = 4;
const raw = source();
const lines = raw.map(redact);
// spinner words from the captured screen ("Wandering…"), so the opponent thinks in this session's words
const seen = [...new Set(raw.join("\n").match(/\b[A-Z][a-z]{3,}ing(?=…)/g) ?? [])];
const VERBS = seen.length ? seen : ["Wandering", "Osmosing", "Scheming", "Triangulating", "Calibrating", "Lobbing"];
let verb = VERBS[0];
const vs = opts.bot ? "BOT" : "CLAUDE";
const ask = opts.bot ? null : claudeOpponent(opts.session ?? null, opts.model!);
if (ask) process.on("exit", ask.cleanup);

type Phase = "intro" | "slide" | "barrage" | "collapse" | "drop" | "aim" | "think" | "flight" | "boom" | "finale" | "over";
type Particle = { ch: number; x: number; y: number; word: number };
type Blast = { x: number; y: number; at: number; r: number };
type Popup = { x: number; y: number; text: string; at: number };
type Point = { x: number; y: number };

const CHARGE_MS = 1400; // empty to full power while Space is held
const TAP_MS = 150; // shorter than this is a tap: fire at the power set with the arrows

let g: Grid;
let particles: Particle[] = [];
let shift: number[] = [];
let debris: Debris[] = [];
let you: Tank;
let foe: Tank;
let phase: Phase = "intro";
let phaseAt = 0;
let now = 0;
let turn: "you" | "foe" = "you";
let wind = 0;
let shell: Shell | null = null;
let path: Point[] = [];
let ghost: Point[] = [];
let blasts: Blast[] = [];
let popups: Popup[] = [];
let calm = 0;
let tick = 0;
let freezeUntil = 0;
let shake = { until: 0, power: 0 };
let charge: { at: number; from: number } | null = null;
let pending: { move: Move; at: number; from: number } | null = null;
let message = "";
type Bubble = { text: string; at: number; until: number; typed: boolean };
let bubbles: { you: Bubble | null; foe: Bubble | null } = { you: null, foe: null };
let clouds: { x: number; y: number; w: number }[] = [];
let colorAt = -1;
let lastFoe = "";
let lastYou = "";
let firstAsk = true;
let foeShots = 0;

const rnd = (n: number) => Math.floor(Math.random() * n);
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function go(next: Phase) {
  phase = next;
  phaseAt = now;
}

function reset(w: number, h: number) {
  g = grid(w, h);
  // words, not lines, slide to the anchors: a line nearly as wide as the screen lands flat
  type Word = { y: number; cells: { ch: number; x: number }[] };
  let words: Word[] = [];
  lines.slice(-h).forEach((line, y) => {
    let x = 0;
    let word: Word | null = null;
    for (const ch of line) {
      if (x >= w) break;
      const cp = ch.codePointAt(0)!;
      if (ch === " " || ch === "\t") word = null;
      else {
        if (!word) words.push((word = { y, cells: [] }));
        word.cells.push({ ch: codePointWidth(cp) === 1 ? cp : 0x23, x });
      }
      x += Math.max(1, codePointWidth(cp));
    }
  });
  // too much text buries the sky: keep a random share of the words
  const total = words.reduce((n, wd) => n + wd.cells.length, 0);
  const most = Math.floor(w * h * 0.2);
  if (total > most) words = words.filter(() => Math.random() < most / total);
  particles = words.flatMap((wd, i) => wd.cells.map((c) => ({ ch: c.ch, x: c.x, y: wd.y, word: i })));
  const spans = words.map((wd): [number, number] => [wd.cells[0].x, wd.cells[wd.cells.length - 1].x]);
  if (!particles.length) {
    message = "nothing on screen to collapse, so here's some sand";
    for (let x = 0; x < w; x++) for (let y = h - 4; y < h; y++) particles.push({ ch: 0x2e, x, y, word: 0 });
    spans.splice(0, spans.length, [0, w - 1]);
  } else message = "";
  shift = offsets(spans, w);
  debris = [];
  you = { x: HALF + 1 + rnd(Math.max(1, Math.floor(w * 0.2))), y: -4, hp: 100, angle: 45, power: 60 };
  foe = { x: w - HALF - 2 - rnd(Math.max(1, Math.floor(w * 0.2))), y: -4, hp: 100, angle: 135, power: 60 };
  turn = "you";
  wind = rnd(7) - 3;
  clouds = Array.from({ length: 3 + rnd(3) }, () => ({ x: rnd(w), y: 1 + rnd(Math.max(1, Math.floor(h * 0.35))), w: 6 + rnd(9) }));
  shell = null;
  path = ghost = [];
  blasts = popups = [];
  charge = pending = null;
  bubbles = { you: null, foe: null };
  colorAt = -1;
  cheated = false;
  lastFoe = lastYou = "";
  foeShots = 0;
  go("intro");
}

function step(frame: Frame) {
  now = frame.time;
  if (now < freezeUntil) return; // hit-stop: hold the frame on a hit
  const dt = Math.min(frame.delta, 50) / 1000;
  const since = now - phaseAt;
  tick++;

  if (phase === "intro" && since > 600) go("slide");
  if (phase === "slide" && since > 700) {
    // the text hangs in the grid while the opening barrage hits it
    for (const p of particles) {
      const x = p.x + shift[p.word];
      if (x >= 0 && x < g.w && !at(g, x, p.y)) g.c[p.y * g.w + x] = p.ch;
    }
    particles = [];
    const filled = [...g.c.keys()].filter((i) => g.c[i]);
    for (let i = 0; i < 5 && filled.length; i++) {
      const c = filled[rnd(filled.length)];
      blasts.push({ x: c % g.w, y: Math.floor(c / g.w), at: now + 200 + i * 170, r: 7 });
    }
    go("barrage");
  }
  if (phase === "barrage") {
    for (const b of blasts) {
      if (b.at > now || b.at < now - dt * 1000) continue;
      debris.push(...explode(g, b.x, b.y, [], b.r));
      sfx.play("boom");
      jolt(1, 120);
    }
    if (since > 200 + 5 * 170 + 250) {
      calm = 0;
      go("collapse");
    }
  }

  debris = fall(g, debris, dt);
  const loose = phase !== "intro" && phase !== "slide" && phase !== "barrage";
  let moved = 0;
  if (loose) for (let i = 0; i < (phase === "collapse" ? 4 : 2); i++) moved += sandStep(g, tick + i);
  calm = moved || debris.length ? 0 : calm + 1;

  if (phase === "collapse" && calm > 15) {
    you.x = flattest(HALF + 1, Math.floor(g.w * 0.28));
    foe.x = flattest(Math.ceil(g.w * 0.72), g.w - HALF - 2);
    plant(you);
    plant(foe);
    go("drop");
  }
  if (phase === "drop") {
    for (const t of [you, foe]) {
      const was = t.y;
      t.y = Math.min(settled(t), t.y + dt * 30);
      if (was !== t.y && t.y === settled(t)) sfx.play("thud");
    }
    if ([you, foe].every((t) => t.y === settled(t))) {
      colorAt = now;
      announce(`ROUND ${round}`, 1100, "start", 500);
      announce("FIRE!", 700);
      go("aim");
    }
  }
  if (phase !== "drop" && phase !== "intro" && phase !== "slide" && phase !== "barrage" && phase !== "collapse") {
    for (const t of [you, foe]) if (t.hp > 0) seat(g, t);
  }

  if (phase === "aim" && charge) {
    const held = now - charge.at;
    if (frame.held("space")) {
      const before = you.power;
      if (held > TAP_MS) you.power = clamp(Math.round(((held - TAP_MS) / CHARGE_MS) * 100), 1, 100);
      if (Math.floor(you.power / 10) !== Math.floor(before / 10)) sfx.play("blip");
      if (you.power >= 100 && held > TAP_MS) release();
    } else {
      if (held <= TAP_MS) you.power = charge.from;
      release();
    }
  }

  if (phase === "think") {
    if (!pending) foe.angle = Math.round(135 + Math.sin(now / 260) * 28); // scanning while it thinks
    else {
      const t = Math.min(1, (now - pending.at) / 450);
      foe.angle = Math.round(pending.from + (pending.move.angle - pending.from) * ease(t));
      if (t >= 1) {
        foe.power = pending.move.power;
        if (pending.move.taunt) say("foe", pending.move.taunt, 8000, true);
        pending = null;
        shoot(foe);
      }
    }
  }

  if (phase === "flight" && shell) {
    for (let i = 0; i < 8; i++) {
      const hit = fly(g, shell, wind, dt / 8, [you, foe]);
      if (i % 4 === 0) path.push({ x: shell.x, y: shell.y });
      if (!hit) continue;
      land(hit.kind === "out" ? null : { x: hit.x, y: hit.y });
      break;
    }
  }

  if (phase === "boom" && since > 450 && calm > 10) {
    const loser = you.hp <= 0 ? you : foe.hp <= 0 ? foe : null;
    if (loser) {
      for (let i = 0; i < 3; i++) blasts.push({ x: loser.x + rnd(7) - 3, y: Math.round(loser.y) - 1 - rnd(2), at: now + i * 260, r: 11 });
      endLine = cheated ? "you cheated. it's in the git log." : pick(you.hp <= 0 ? QUIPS.youLose : QUIPS.youWin);
      announce("K.O.", 1500);
      go("finale");
    } else {
      turn = turn === "you" ? "foe" : "you";
      wind = clamp(wind + rnd(5) - 2, -6, 6);
      if (turn === "foe") think();
      else go("aim");
    }
  }

  if (phase === "finale") {
    for (const b of blasts) {
      if (b.r !== 11 || b.at > now || b.at < now - dt * 1000) continue;
      debris.push(...explode(g, b.x, b.y, [], b.r));
      sfx.play("hit");
      jolt(3, 260);
    }
    if (since > 1800 && calm > 10) {
      const won = foe.hp <= 0;
      if (!cheated) award(won ? "you" : "foe", 2000);
      sfx.play(won ? "win" : "lose");
      announces = [];
      go("over");
    }
  }

  popups = popups.filter((p) => now - p.at < 1000);
  for (const c of clouds) {
    c.x += (wind ? wind * 1.2 : 0.3) * dt; // clouds show the wind
    if (c.x > g.w) c.x = -c.w;
    if (c.x < -c.w) c.x = g.w;
  }
  blasts = blasts.filter((b) => now - b.at < 450 || b.at > now);
}

/** The column in [lo, hi] where a hull sits most level, so tanks don't perch on peaks. */
function flattest(lo: number, hi: number) {
  let best = lo;
  let score = Infinity;
  for (let x = lo; x <= hi; x++) {
    let a = g.h;
    let b = 0;
    for (let i = x - HALF; i <= x + HALF; i++) {
      a = Math.min(a, top(g, i));
      b = Math.max(b, top(g, i));
    }
    const s = b - a + Math.random() * 0.5; // break ties at random
    if (s < score) [best, score] = [x, s];
  }
  return best;
}

/** Digs a level pad for a tank: glyphs above the median ground under its hull get knocked loose. */
function plant(t: Tank) {
  const tops: number[] = [];
  for (let x = t.x - HALF; x <= t.x + HALF; x++) tops.push(top(g, x));
  const level = [...tops].sort((a, b) => a - b)[HALF];
  for (let x = t.x - HALF; x <= t.x + HALF; x++) {
    for (let y = top(g, x); y < level; y++) {
      debris.push({ ch: at(g, x, y), x: x + 0.5, y: y * 2, vx: (x < t.x ? -1 : 1) * (6 + Math.random() * 8), vy: -10 - Math.random() * 10 });
      g.c[y * g.w + x] = 0;
    }
  }
}

function settled(t: Tank) {
  const c = { ...t };
  seat(g, c);
  return c.y;
}

function jolt(power: number, ms: number) {
  shake = { until: now + ms, power };
}

const pick = dealer();
const sfx = sounds(!!opts.mute);

// the arcade layer: big block-letter announcements, a score that rolls up, rounds
type Announce = { text: string; at: number; ms: number; sound?: Sound; played?: boolean };
let announces: Announce[] = [];
const score = { you: 0, foe: 0 };
const shown = { you: 0, foe: 0 };
let hi = 10000;
let cheated = false;
let modalOpen = false;
let button = { x: -1, y: -1, columns: 0 }; // the modal's follow button, for clicks
let round = 1;

/** Queues a block-letter announcement after the ones already waiting. */
function announce(text: string, ms: number, sound?: Sound, delay = 0) {
  const last = announces[announces.length - 1];
  const at = Math.max(now + delay, last ? last.at + last.ms : 0);
  announces.push({ text, at, ms, sound });
}

function award(who: "you" | "foe", points: number) {
  score[who] += points;
  hi = Math.max(hi, score[who]);
}
let endLine = "";

function say(who: "you" | "foe", text: string, ms: number, typed = false) {
  bubbles[who] = { text, at: now, until: now + ms + (typed ? text.length * 28 : 0), typed };
}

function release() {
  charge = null;
  shoot(you);
}

function land(spot: Point | null) {
  const shooter = turn === "you" ? you : foe;
  const target = turn === "you" ? foe : you;
  shell = null;
  if (turn === "you") ghost = path;
  path = [];
  let report: string;
  if (spot) {
    blasts.push({ x: spot.x, y: spot.y, at: now, r: RADIUS });
    const hp = [you.hp, foe.hp];
    debris.push(...explode(g, spot.x, spot.y, [you, foe]));
    [you, foe].forEach((t, i) => {
      const lost = hp[i] - t.hp;
      if (lost) popups.push({ x: t.x - 1, y: Math.round(t.y) - 6, text: `-${lost}`, at: now });
    });
    const dmg = hp[turn === "you" ? 1 : 0] - target.hp;
    sfx.play(dmg ? "hit" : "boom");
    if (dmg) {
      award(turn, dmg * 10 + (dmg >= 30 ? 500 : 0) + (Math.abs(shooter.x - target.x) > g.w * 0.6 ? 300 : 0));
      if (dmg >= 30 && target.hp > 0) announce("DIRECT HIT", 900);
    }
    const self = hp[turn === "you" ? 0 : 1] - shooter.hp;
    const off = spot.x - target.x;
    if (dmg) {
      say(target === you ? "you" : "foe", pick(target === you ? QUIPS.youHurt : opts.bot ? QUIPS.botHurt : QUIPS.claudeHurt), 2600);
      if (shooter === you) setTimeout(() => say("you", pick(QUIPS.youHit), 2200), 500);
      else if (opts.bot) say("foe", pick(QUIPS.botHit), 2200);
    } else if (shooter === you) say("you", pick(self ? QUIPS.youSelf : Math.abs(off) < 10 ? QUIPS.youNear : QUIPS.youMiss), 2200);
    else if (opts.bot && Math.random() < 0.6) say("foe", pick(QUIPS.botMiss), 2200);
    if (hp[0] !== you.hp || hp[1] !== foe.hp) {
      freezeUntil = now + 110;
      jolt(2, 220);
    } else jolt(1, 140);
    report = dmg
      ? `hit for ${dmg} damage`
      : `landed at column ${spot.x}, ${Math.abs(off)} columns ${(off < 0) === (shooter.x > target.x) ? "past" : "short of"} the target`;
  } else {
    report = "flew off the screen";
    if (shooter === you) say("you", pick(QUIPS.youMiss), 2200);
  }
  const shot = `angle ${shooter.angle} power ${shooter.power}: ${report}`;
  if (turn === "you") lastYou = `Their last shot (${shot}).`;
  else lastFoe = `Your last shot (${shot}).`;
  calm = 0;
  go("boom");
}

let firedAt = -1e9;

function shoot(t: Tank) {
  firedAt = now;
  sfx.play("fire");
  shell = fire(g, t);
  path = [];
  go("flight");
}

/** Claude Code's status line, at this turn's real elapsed time. */
function status() {
  const glyph = "·✢✳✶✻✽✻✶✳✢"[Math.floor(now / 120) % 10];
  const secs = Math.floor((now - phaseAt) / 1000);
  return `${glyph} ${verb}… (${secs}s · ${secs >= 10 ? "thinking some more" : "thinking"})`;
}

function think() {
  go("think");
  verb = VERBS[rnd(VERBS.length)];
  const move: Promise<Move> = ask
    ? ask.move(prompt(board(), foe, you, windLabel(), `${lastFoe} ${lastYou}`.trim(), firstAsk))
    : new Promise((r) => setTimeout(() => r(botMove(g, foe, you, wind, Math.max(0.15, 1 - foeShots * 0.25))), 900));
  firstAsk = false;
  move
    .then((m) => {
      message = "";
      return m;
    })
    .catch((err: Error) => {
      message = `claude fumbled (${String(err.message).split("\n")[0].slice(0, 50)}), the bot fires for it`;
      return botMove(g, foe, you, wind, 0.5);
    })
    .then((m) => {
      if (phase !== "think") return;
      foeShots++;
      pending = { move: m, at: now, from: foe.angle };
    });
}

/** What the opponent sees: terrain as #, tanks as Y and C. */
function board(): string[] {
  const out: string[] = [];
  for (let y = 0; y < g.h; y++) {
    let row = "";
    for (let x = 0; x < g.w; x++) {
      if (inTank(you, x, y)) row += "Y";
      else if (inTank(foe, x, y)) row += "C";
      else row += at(g, x, y) ? "#" : " ";
    }
    out.push(row.trimEnd());
  }
  return out;
}

function windLabel() {
  if (!wind) return "calm";
  const s = Math.abs(wind) <= 2 ? "light" : Math.abs(wind) <= 4 ? "moderate" : "strong";
  return `${s}, blowing ${wind < 0 ? "left" : "right"}`;
}

const windArrows = () => (wind ? (wind < 0 ? "◀" : "▶").repeat(Math.ceil(Math.abs(wind) / 2)) : "calm");

// colors are 0xrrggbb numbers so the world can be lit and mixed per cell
const mix = (a: number, b: number, t: number) => {
  const ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};
const scale = (c: number, k: number) => {
  const ch = (sh: number) => Math.min(255, Math.round(((c >> sh) & 255) * k));
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
const hex = (c: number): `#${string}` => `#${c.toString(16).padStart(6, "0")}`;

function sky(y: number) {
  const t = clamp(y / Math.max(1, g.h - 1), 0, 1);
  return t < 0.55 ? mix(0x0b1020, 0x251c47, t / 0.55) : mix(0x251c47, 0x7a3550, (t - 0.55) / 0.45);
}

/** Rock under the surface: grass on top, darker with depth, lighter on slopes facing the sun. */
function rock(x: number, y: number): [number, number] {
  const d = y - top(g, x);
  if (d === 0) {
    const bg = scale(0x3f6b2a, light(x) * (0.92 + hash(x, y) * 0.16));
    return [mix(bg, 0xc8f08f, 0.6), bg];
  }
  const base = d < 2 ? 0x5b4126 : d < 5 ? mix(0x5b4126, 0x4a3320, (d - 2) / 3) : mix(0x4a3320, 0x1f150e, Math.min(1, (d - 5) / 10));
  const bg = scale(base, (d < 4 ? light(x) : 1) * (0.9 + hash(x, y) * 0.2));
  return [mix(bg, 0xf5e6c8, 0.32), bg];
}

const light = (x: number) => clamp(1 + 0.09 * (top(g, x - 1) - top(g, x + 1)), 0.65, 1.4);

const WAVE_MS = 1100;

function draw(frame: Frame) {
  const st = frame.styles;
  const label = (c: number) => st.style({ fg: hex(c), bold: true });
  const green = label(0x4ade80);
  const orange = label(0xd97757);
  const yellow = label(0xfacc15);
  const dim = st.style({ fg: 240 });

  // the world shakes; the HUD stays put
  const s = now < shake.until ? shake.power : 0;
  const ox = s ? rnd(s * 2 + 1) - s : 0;
  const oy = s > 1 ? rnd(3) - 1 : 0;

  // the color wave: 0 = still black and white, 1 = lit, in between = its bright front
  const front = colorAt < 0 ? -1 : ((now - colorAt) / WAVE_MS) * (g.w + g.h * 0.5 + 6);
  const lit = (sx: number, sy: number) => {
    const d = front - (sx + (g.h - sy) * 0.5);
    return d <= 0 ? 0 : d >= 4 ? 1 : 1 - d / 4 + 0.001;
  };
  const glow = (c: number, l: number) => (l >= 1 ? c : mix(c, 0xfff3d0, (1 - l) * 0.85));
  const bgs = new Uint32Array(g.w * g.h);
  const lits = new Float32Array(g.w * g.h);
  if (front > 0) {
    for (let sy = 0; sy < g.h; sy++)
      for (let sx = 0; sx < g.w; sx++) {
        const l = lit(sx, sy);
        if (!l) continue;
        const wx = sx - ox;
        const wy = sy - oy;
        const solid = wy >= 0 && wy < g.h && at(g, wx, wy) > 0;
        const bg = glow(solid ? rock(wx, wy)[1] : sky(wy), l);
        bgs[sy * g.w + sx] = bg;
        lits[sy * g.w + sx] = l;
        const star = !solid && wy < g.h * 0.45 && hash(wx, wy) < 0.012;
        const twinkle = 0.55 + 0.45 * Math.sin(now / 400 + hash(wy, wx) * 20);
        setCell(frame.cells, sx, sy, star ? 0xb7 : 0x20, st.rgb(mix(bg, 0xdbe2ff, twinkle), bg));
      }
  }

  /** Draws one glyph: gray before the wave reaches it, `color` after. */
  const cell = (x: number, y: number, ch: number, gray: number, color = gray, bg?: number) => {
    const sx = x + ox;
    const sy = y + oy;
    if (sy < 0 || sy >= g.h || sx < 0 || sx >= g.w) return;
    const l = lits[sy * g.w + sx];
    if (bg !== undefined) setCell(frame.cells, sx, sy, ch, st.rgb(color, bg));
    else if (l) setCell(frame.cells, sx, sy, ch, st.rgb(glow(color, l), bgs[sy * g.w + sx]));
    else setCell(frame.cells, sx, sy, ch, st.style({ fg: hex(gray) }));
  };

  for (const c of clouds) {
    const tint = mix(sky(c.y), 0xe9d5ff, 0.3);
    for (let i = 2; i < c.w - 2; i++) cell(Math.round(c.x) + i, c.y, 0x2584, 0x3a3a3a, tint);
    for (let i = 0; i < c.w; i++) cell(Math.round(c.x) + i, c.y + 1, i === 0 || i === c.w - 1 ? 0x2580 : 0x2588, 0x3a3a3a, tint);
  }

  if (phase === "intro" || phase === "slide") {
    const t = phase === "slide" ? ease(Math.min(1, (now - phaseAt) / 700)) : 0;
    for (const p of particles) cell(Math.round(p.x + shift[p.word] * t), p.y, p.ch, 0x808080);
  } else {
    for (let x = 0; x < g.w; x++) {
      const ridgeY = top(g, x);
      for (let y = ridgeY; y < g.h; y++) {
        const ch = at(g, x, y);
        if (ch) cell(x, y, ch, y === ridgeY ? 0xdadada : 0x808080, rock(x, y)[0]);
      }
    }
    for (const d of debris) cell(Math.floor(d.x), Math.floor(d.y / 2), d.ch, 0xdadada, 0xe8d5b0);
  }

  if (phase === "aim" && ghost.length) {
    for (const p of ghost) cell(Math.floor(p.x), Math.floor(p.y / 2), 0xb7, 0x3a3a3a, 0x6a6a90);
    const end = ghost[ghost.length - 1];
    cell(Math.floor(end.x), Math.floor(end.y / 2), 0xd7, 0x585858, 0xa0a0c8);
  }

  if (phase !== "intro" && phase !== "slide" && phase !== "barrage" && phase !== "collapse") {
    const aiming = phase === "aim" && turn === "you";
    if (you.hp > 0 || phase === "boom") drawTank(cell, you, 0x4ade80, aiming, charge ? you.power : 0);
    if (foe.hp > 0 || phase === "boom") drawTank(cell, foe, 0xd97757, false, 0);
  }

  for (const p of path.slice(-30)) cell(Math.floor(p.x), Math.floor(p.y / 2), 0xb7, 0x585858, 0xb0a0c0);
  if (shell) cell(Math.floor(shell.x), Math.floor(shell.y / 2), 0x25cf, 0xfacc15);

  for (const b of blasts) {
    const age = now - b.at;
    if (age < 0) continue;
    if (age < 70) {
      // one bright frame or two: the impact flash
      for (let y = -Math.ceil(b.r / 2); y <= b.r / 2; y++)
        for (let x = -b.r; x <= b.r; x++) if (x * x + 4 * y * y <= b.r * b.r) cell(b.x + x, b.y + y, 0x20, 0, 0x1c1917, 0xfef3c7);
      continue;
    }
    const r = 1 + (age / 450) * b.r;
    for (let a = 0; a < 20; a++) {
      const ang = (a / 20) * Math.PI * 2;
      cell(Math.round(b.x + Math.cos(ang) * r), Math.round(b.y + Math.sin(ang) * r * 0.5), r < b.r / 2 ? 0x2737 : 0x2a, 0xfacc15, CYCLE[(Math.floor(now / 50) + a) % CYCLE.length]);
    }
  }

  for (const p of popups) {
    const age = (now - p.at) / 1000;
    const y = Math.round(p.y - age * 3);
    if (y + oy >= 0) text(frame, p.x + ox, y + oy, p.text, st.style({ fg: age < 0.6 ? "#ffffff" : 245, bg: age < 0.15 ? "#dc2626" : "default", bold: true }));
  }

  const tanksUp = phase !== "intro" && phase !== "slide" && phase !== "barrage" && phase !== "collapse" && phase !== "drop";
  if (tanksUp && phase !== "over") {
    if (phase === "think" && !pending) bubble(frame, foe, status(), orange, null);
    for (const who of ["you", "foe"] as const) {
      const b = bubbles[who];
      if (!b || now > b.until || (who === "foe" && phase === "think" && !pending)) continue;
      bubble(frame, who === "you" ? you : foe, b.text, who === "you" ? green : orange, b.typed ? Math.floor((now - b.at) / 28) : null);
    }
  }

  const pad = (n: number) => String(n).padStart(6, "0");
  const red = st.style({ fg: "#ef4444", bold: true });
  const white = st.style({ fg: "#ffffff", bold: true });

  // block-letter announcements, colors cycling down the rows
  const live = phase === "over" ? { text: foe.hp <= 0 ? "YOU WIN" : "GAME OVER", at: 0, ms: Infinity } : announces.find((a) => a.at <= now && now < a.at + a.ms);
  if (live) {
    if ("sound" in live && live.sound && !live.played) {
      live.played = true;
      sfx.play(live.sound);
    }
    const px = blockWidth(live.text, 2) <= g.w - 4 ? 2 : 1;
    const bx = Math.floor((g.w - blockWidth(live.text, px)) / 2);
    const by = Math.max(1, Math.floor(g.h * 0.2));
    for (const p of blocks(live.text, px)) cell(bx + p.x + 1, by + p.y + 1, 0x2588, 0x111111, 0x111111);
    for (const p of blocks(live.text, px)) {
      const c = ARCADE[(p.y + Math.floor(now / 70)) % ARCADE.length];
      cell(bx + p.x, by + p.y, 0x2588, c, c);
    }
    if (phase === "over") {
      const sub = endLine;
      text(frame, Math.floor((g.w - sub.length) / 2), by + 7, sub, st.style({ fg: 252 }));
      const lines: [string, number][] = [[`YOUR SCORE  ${pad(score.you)}`, white]];
      if (ask) lines.push([`${vs} (${opts.model!.toUpperCase()}) BURNED ${ask.spent.tokens.toLocaleString("en-US")} TOKENS`, orange]);
      lines.push(
        ["", 0],
        [Math.floor(now / 500) % 2 ? "PRESS R TO PLAY" : "", yellow],
        ["", 0],
        ["", 0], // the follow button goes here
      );
      // a dark plate behind the lines, so they read over the terrain
      const plate = Math.max(...lines.map(([t]) => t.length)) + 6;
      const px0 = Math.floor((g.w - plate) / 2);
      lines.forEach(([t, style], i) => {
        text(frame, px0, by + 9 + i, " ".repeat(plate), st.style({ bg: "#111111" }));
        if (t) text(frame, Math.floor((g.w - t.length) / 2), by + 9 + i, t, style);
      });
      const label = "   Follow @mvwi on X ↗   ";
      button = { x: Math.floor((g.w - label.length) / 2), y: by + 9 + lines.length - 1, columns: label.length };
      text(frame, button.x, button.y, label, st.style({ fg: "#000000", bg: "#facc15", bold: true, link: FOLLOW }));
    }
  }
  announces = announces.filter((a) => now < a.at + a.ms);

  // the score row, rolling up like a cabinet's
  for (const who of ["you", "foe"] as const) shown[who] += Math.ceil((score[who] - shown[who]) * 0.25);
  // hidden during the intro, where it would cover the session's first line
  if (colorAt >= 0) {
    text(frame, 2, 0, "1UP", red);
    text(frame, 6, 0, pad(shown.you), white);
    const hiText = `HI ${pad(Math.max(hi, shown.you, shown.foe))}`;
    text(frame, Math.floor((g.w - hiText.length) / 2), 0, hiText, yellow);
    text(frame, g.w - 13, 0, "2UP", red);
    text(frame, g.w - 9, 0, pad(shown.foe), white);
  }

  // the HUD
  const y0 = g.h;
  text(frame, 0, y0, "─".repeat(g.w), dim);
  const bar = (n: number) => "█".repeat(Math.ceil(n / 10)) + "░".repeat(10 - Math.ceil(n / 10));
  text(frame, 1, y0 + 1, `YOU ${bar(you.hp)} ${String(you.hp).padStart(3)}`, green);
  const aiming = turn === "you" && phase === "aim";
  const x1 = text(frame, 21, y0 + 1, `angle ${String(you.angle).padStart(3)}°  power `, aiming ? yellow : dim);
  const x2 = text(frame, x1, y0 + 1, `${bar(you.power)} ${String(you.power).padStart(3)}`, charge ? st.style({ fg: "#f87171", bold: true }) : aiming ? yellow : dim);
  const theirs = `${vs} ${bar(foe.hp)} ${String(foe.hp).padStart(3)}`;
  const x3 = g.w - theirs.length - 1;
  text(frame, x3, y0 + 1, theirs, orange);
  const wl = `wind ${windArrows()}`;
  text(frame, Math.floor((x2 + x3 - wl.length) / 2), y0 + 1, wl, st.style({ fg: 117 }));

  if (message) text(frame, 1, y0 + 2, message, st.style({ fg: 250 }));

  const help =
    phase === "aim"
      ? "←→ angle  ↑↓ power  space fire (hold to charge)  c cheat  f follow  m mute  q quit"
      : phase === "over"
        ? "r rematch  f follow  q quit"
        : "c cheat  f follow  m mute  q quit";
  text(frame, 1, y0 + 3, help, dim);
  if (modalOpen) drawModal(frame);
}

/** The "made by" panel: the name in block letters and a follow button. */
function drawModal(frame: Frame) {
  const st = frame.styles;
  const W = 38;
  const H = 13;
  const x0 = Math.floor((frame.rect.columns - W) / 2);
  const y0 = Math.max(0, Math.floor((frame.rect.rows - H) / 2));
  const PANEL = 0x111827;
  const panel = st.rgb(0xe5e7eb, PANEL);
  const border = st.rgb(ARCADE[Math.floor(now / 120) % ARCADE.length], PANEL);
  for (let r = 0; r < H; r++) text(frame, x0, y0 + r, " ".repeat(W), panel);
  text(frame, x0, y0, `╭${"─".repeat(W - 2)}╮`, border);
  for (let r = 1; r < H - 1; r++) {
    text(frame, x0, y0 + r, "│", border);
    text(frame, x0 + W - 1, y0 + r, "│", border);
  }
  text(frame, x0, y0 + H - 1, `╰${"─".repeat(W - 2)}╯`, border);
  const center = (t: string, y: number, style: number) => text(frame, x0 + Math.floor((W - t.length) / 2), y, t, style);
  center("made by", y0 + 1, st.rgb(0x9ca3af, PANEL));
  const bx = x0 + Math.floor((W - blockWidth("MVWI", 2)) / 2);
  for (const p of blocks("MVWI", 2)) setCell(frame.cells, bx + p.x, y0 + 2 + p.y, 0x2588, st.rgb(ARCADE[(p.y + Math.floor(now / 70)) % ARCADE.length], PANEL));
  const label = "   Follow @mvwi on X ↗   ";
  button = { x: x0 + Math.floor((W - label.length) / 2), y: y0 + 8, columns: label.length };
  text(frame, button.x, button.y, label, st.style({ fg: "#000000", bg: "#facc15", bold: true, link: FOLLOW }));
  center("click or enter · esc to close", y0 + 10, st.rgb(0x6b7280, PANEL));
}

/** A speech bubble over a tank; `shown` types it out a character at a time. */
function bubble(frame: Frame, t: Tank, said: string, border: number, shown: number | null) {
  const max = Math.max(12, Math.min(30, Math.floor(g.w / 3)));
  const rows: string[] = [];
  for (const word of said.split(" ")) {
    const last = rows.length - 1;
    if (last >= 0 && rows[last].length + 1 + word.length <= max) rows[last] += ` ${word}`;
    else rows.push(word.slice(0, max));
  }
  const bw = Math.max(...rows.map((r) => r.length)) + 4;
  const ty = Math.round(t.y);
  const bx = clamp(t.x - Math.floor(bw / 2), 0, Math.max(0, g.w - bw));
  const by = Math.max(0, ty - 7 - rows.length - 1);
  const body = frame.styles.style({ fg: 252 });
  text(frame, bx, by, `╭${"─".repeat(bw - 2)}╮`, border);
  let left = shown ?? Infinity;
  rows.forEach((r, i) => {
    const part = r.slice(0, Math.max(0, left));
    left -= r.length + 1;
    text(frame, bx, by + 1 + i, `│ ${part.padEnd(bw - 4)} │`, border);
    text(frame, bx + 2, by + 1 + i, part, body);
  });
  const tail = clamp(t.x, bx + 1, bx + bw - 2) - bx;
  text(frame, bx, by + rows.length + 1, `╰${"─".repeat(tail - 1)}┬${"─".repeat(bw - tail - 2)}╯`, border);
  if (by + rows.length + 2 < ty - 1) text(frame, bx + tail, by + rows.length + 2, "│", border);
}

const FOLLOW = "https://x.com/intent/follow?screen_name=mvwi";
const ARCADE = [0xff3355, 0xff9933, 0xffdd33, 0x33ff88, 0x33ccff, 0xcc66ff];
const CYCLE = [0xffffff, 0xfde047, 0xfb923c, 0xef4444];

type Cell = (x: number, y: number, ch: number, gray: number, color?: number) => void;

/** A 9x3 tank: turret, hull, treads; a barrel along its angle; recoil after a shot. */
function drawTank(cell: Cell, t: Tank, color: number, aiming: boolean, charging: number) {
  const shudder = charging > 70 ? rnd(3) - 1 : 0;
  const x = t.x + shudder;
  const y = Math.round(t.y);
  const dark = mix(color, 0x111111, 0.45);
  [..."(ooooooo)"].forEach((ch, i) => cell(x - HALF + i, y, ch.codePointAt(0)!, 0x6b7280, i === 0 || i === 8 ? 0x6b7280 : 0x9ca3af));
  [0x259f, 0x2588, 0x2588, 0x2588, 0x2588, 0x2588, 0x2588, 0x2588, 0x2599].forEach((ch, i) => cell(x - HALF + i, y - 1, ch, color));
  [0x2597, 0x2588, 0x2588, 0x2588, 0x2596].forEach((ch, i) => cell(x - 2 + i, y - 2, ch, i === 2 ? dark : color));

  const a = (t.angle * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = -Math.sin(a) / 2; // a row is two units tall
  const bar = t.angle < 22 || t.angle > 158 ? 0x2501 : t.angle < 68 ? 0x2571 : t.angle <= 112 ? 0x2503 : 0x2572;
  const mine = turn === "you" ? t === you : t === foe;
  const kick = now - firedAt < 140 && mine ? 1 : 0;
  for (let k = 2; k <= 5 - kick; k++) cell(Math.round(x + dx * k * 1.2), Math.round(y - 2 + dy * k * 1.2), bar, color);
  if (now - firedAt < 90 && mine) cell(Math.round(x + dx * 7.5), Math.round(y - 2 + dy * 7.5), 0x2738, 0xfacc15, 0xfff1a8);

  if (!aiming) return;
  // the guide: direction from the angle, length from the power, hotter as it charges
  const n = 2 + Math.round(t.power / 10);
  const hot = charging ? mix(0xfacc15, 0xef4444, charging / 100) : 0x9ca3af;
  for (let k = 0; k < n; k++) {
    const d = 8 + k * 1.6;
    cell(Math.round(x + dx * d), Math.round(y - 2 + dy * d), k === n - 1 ? 0x2022 : 0xb7, charging ? 0xa3a3a3 : 0x585858, hot);
  }
}

function follow() {
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(opener, [FOLLOW], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

/** C: the enemy tank just explodes. Whatever was in flight is dropped. */
function cheat() {
  cheated = true;
  charge = pending = shell = null;
  path = [];
  turn = "you";
  const y = Math.round(foe.y) - 1;
  foe.hp = 0;
  blasts.push({ x: foe.x, y, at: now, r: RADIUS });
  debris.push(...explode(g, foe.x, y, [], RADIUS));
  popups.push({ x: foe.x - 1, y: Math.round(foe.y) - 6, text: "-∞", at: now });
  say("foe", "Wait, that's not allowed", 2500);
  announce("CHEAT!", 900);
  sfx.play("hit");
  jolt(3, 300);
  freezeUntil = now + 150;
  calm = 0;
  go("boom");
}

function keys(key: Key): boolean {
  const m = key.mouse;
  if (key.text === "q") {
    app.exit(0);
    return true;
  }
  if (key.text === "m") {
    sfx.state.muted = !sfx.state.muted;
    return true;
  }
  if (modalOpen) {
    const clicked = key.name === "mouse" && m?.action === "press" && m.y === button.y && m.x >= button.x && m.x < button.x + button.columns;
    if (key.name === "escape" || key.text === "f") modalOpen = false;
    else if (key.name === "enter" || clicked) follow();
    return true;
  }
  if (phase === "over" && key.name === "mouse" && m?.action === "press" && m.y === button.y && m.x >= button.x && m.x < button.x + button.columns) {
    follow();
    return true;
  }
  if (key.text === "f") {
    modalOpen = true;
    return true;
  }
  if (key.text === "c" && you.hp > 0 && foe.hp > 0 && (phase === "aim" || phase === "think" || phase === "flight" || phase === "boom")) {
    cheat();
    return true;
  }
  if (phase === "over" && key.text === "r") {
    round++;
    reset(g.w, g.h);
    return true;
  }
  if (phase !== "aim" || turn !== "you" || charge) return false;
  const n = key.shift ? 5 : 1;
  if (key.name === "left") you.angle = Math.min(180, you.angle + n);
  else if (key.name === "right") you.angle = Math.max(0, you.angle - n);
  else if (key.name === "up") you.power = Math.min(100, you.power + n);
  else if (key.name === "down") you.power = Math.max(1, you.power - n);
  else if (key.base === "space") charge = { at: now, from: you.power };
  else if (key.name === "enter") shoot(you);
  else return false;
  return true;
}

const app = runApp({
  fps: 30,
  heldKeys: true,
  mouse: true,
  keys,
  view: (frame) => {
    const w = frame.rect.columns;
    const h = frame.rect.rows - HUD;
    if (!g || g.w !== w || g.h !== h) reset(w, h);
    step(frame);
    draw(frame);
  },
});
