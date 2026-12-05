import assert from "node:assert/strict";
import { test } from "node:test";
import { botMove, parseMove } from "./opponent.ts";
import { at, explode, fall, grid, landing, redact, sandStep, seat, settle, type Tank, top } from "./sim.ts";

const count = (g: ReturnType<typeof grid>) => g.c.filter(Boolean).length;
const flat = (w: number, h: number, depth: number) => {
  const g = grid(w, h);
  for (let x = 0; x < w; x++) for (let y = h - depth; y < h; y++) g.c[y * w + x] = 0x23;
  return g;
};

test("a column of sand slumps into a pile and keeps every glyph", () => {
  const g = grid(21, 12);
  for (let y = 0; y < 10; y++) g.c[y * 21 + 10] = 0x41 + y;
  for (let i = 0; i < 200 && sandStep(g, i); i++);
  assert.equal(count(g), 10);
  assert.ok(top(g, 10) > 2, "the column spread out");
  assert.ok(at(g, 9, 11) && at(g, 11, 11), "it spread both ways");
});

test("settle stacks on the column top", () => {
  const g = grid(3, 4);
  settle(g, 1, 0, 0x41);
  settle(g, 1, 0, 0x42);
  assert.equal(at(g, 1, 3), 0x41);
  assert.equal(at(g, 1, 2), 0x42);
});

test("a 45° shot lands to the right on flat ground, and the bot can hit", () => {
  const g = flat(120, 36, 4);
  const me: Tank = { x: 10, y: 0, hp: 100, angle: 45, power: 50 };
  const them: Tank = { x: 100, y: 0, hp: 100, angle: 135, power: 50 };
  seat(g, me);
  seat(g, them);
  const hit = landing(g, me, 0, [them]);
  assert.equal(hit?.kind, "ground");
  assert.ok(hit!.x > me.x + 10);
  const m = botMove(g, them, me, 0, 0);
  assert.ok(m.angle > 90, "aims left");
  const shot = landing(g, { ...them, angle: m.angle, power: m.power }, 0, [me]);
  assert.ok(Math.abs(shot!.x - me.x) <= 2, `bot lands near: ${shot!.x} vs ${me.x}`);
});

test("explosions dig, hurt nearby tanks, and debris lands back", () => {
  const g = flat(40, 20, 6);
  const before = count(g);
  const t: Tank = { x: 20, y: 0, hp: 100, angle: 90, power: 50 };
  seat(g, t);
  let debris = explode(g, 20, t.y + 1, [t]);
  assert.ok(debris.length > 0);
  assert.ok(t.hp < 100);
  for (let i = 0; i < 2000 && debris.length; i++) debris = fall(g, debris, 1 / 60);
  assert.ok(count(g) <= before && count(g) > before - 10, "most glyphs came back down");
});

test("parseMove reads a reply and clamps it", () => {
  assert.deepEqual(parseMove('sure: {"angle": 200, "power": 55.4, "taunt": "hi"}'), { angle: 180, power: 55, taunt: "hi" });
  assert.throws(() => parseMove("no idea"));
});

test("redact hides tokens", () => {
  assert.equal(redact("key sk-abcdefghijklmnop1234"), "key " + "*".repeat(23));
  assert.equal(redact("API_KEY=hunter2"), "API_KEY=********");
  assert.equal(redact("hello world"), "hello world");
});

test("the quip dealer says every line once before repeating", async () => {
  const { dealer, QUIPS } = await import("./quips.ts");
  const pick = dealer();
  const said = QUIPS.youMiss.map(() => pick(QUIPS.youMiss));
  assert.equal(new Set(said).size, QUIPS.youMiss.length);
  assert.ok(Object.values(QUIPS).flat().length >= 100);
});

test("render lays out a transcript the way Claude Code shows it", async () => {
  const { render } = await import("./transcript.ts");
  const jsonl = [
    { type: "user", cwd: "/w", message: { content: "fix the login bug" } },
    { type: "user", message: { content: "<command-name>/clear</command-name>" } },
    { type: "assistant", message: { content: [{ type: "text", text: "On it." }, { type: "tool_use", name: "Bash", input: { command: "pnpm test" } }] } },
    { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "hidden" }] } },
  ].map((r) => JSON.stringify(r)).join("\n");
  const { lines, cwd } = render(jsonl);
  assert.equal(cwd, "/w");
  assert.deepEqual(lines.filter(Boolean), ["> fix the login bug", "⏺ On it.", "⏺ Bash(pnpm test)"]);
});
