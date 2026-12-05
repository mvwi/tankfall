// The arcade layer: a block font for announcements, and square-wave sound effects.
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 3x5 bitmaps, rows top to bottom, 3 bits each
const FONT: Record<string, string> = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110",
  E: "111100110100111", F: "111100110100100", G: "011100101101011", H: "101101111101101",
  I: "111010010010111", J: "001001001101010", K: "101101110101101", L: "100100100100111",
  M: "101111111101101", N: "110101101101101", O: "010101101101010", P: "110101110100100",
  Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101",
  Y: "101101010010010", Z: "111001010100111", "0": "111101101101111", "1": "010110010010111",
  "2": "110001010100111", "3": "110001010001110", "4": "101101111001001", "5": "111100110001110",
  "6": "011100111101111", "7": "111001010010010", "8": "111101111101111", "9": "111101111001110",
  "!": "010010010000010", "?": "110001010000010", ".": "000000000000010", " ": "000000000000000",
};

/** The filled cells of `text` in the block font, `px` columns per pixel. */
export function blocks(text: string, px: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  [...text.toUpperCase()].forEach((ch, i) => {
    const bits = FONT[ch] ?? FONT["?"];
    for (let r = 0; r < 5; r++)
      for (let c = 0; c < 3; c++)
        if (bits[r * 3 + c] === "1") for (let k = 0; k < px; k++) out.push({ x: i * 4 * px + c * px + k, y: r });
  });
  return out;
}

export const blockWidth = (text: string, px: number) => text.length * 4 * px - px;

// --- sound ---

const RATE = 22050;
type Part = { f0: number; f1?: number; ms: number; wave?: "square" | "noise"; vol?: number };

/** Square waves and crunchy noise, one part after another, as an 8-bit WAV. */
function wav(parts: Part[]): Buffer {
  const samples: number[] = [];
  let phase = 0;
  let held = 0;
  for (const p of parts) {
    const n = Math.floor((p.ms / 1000) * RATE);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      const f = p.f0 + ((p.f1 ?? p.f0) - p.f0) * t;
      const env = (p.vol ?? 0.5) * (1 - t) ** 1.5;
      let v: number;
      if (p.wave === "noise") {
        // sample-and-hold noise, held longer as it decays: a rumble, not a hiss
        if (i % Math.max(1, Math.round(RATE / f)) === 0) held = Math.random() * 2 - 1;
        v = held;
      } else {
        phase = (phase + f / RATE) % 1;
        v = phase < 0.5 ? 1 : -1;
      }
      samples.push(v * env);
    }
  }
  const data = Buffer.from(samples.map((v) => Math.round(128 + v * 127)));
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

const note = (f: number, ms = 70): Part => ({ f0: f, ms, vol: 0.35 });

const SOUNDS = {
  fire: [{ f0: 900, f1: 180, ms: 160, vol: 0.4 }],
  boom: [{ f0: 1800, f1: 120, ms: 450, wave: "noise", vol: 0.7 }],
  hit: [{ f0: 2400, f1: 80, ms: 700, wave: "noise", vol: 0.85 }, { f0: 70, ms: 120, vol: 0.4 }],
  thud: [{ f0: 110, f1: 50, ms: 90, vol: 0.5 }],
  blip: [{ f0: 1200, ms: 25, vol: 0.25 }],
  start: [note(523), note(659), note(784), note(1047, 180)],
  win: [note(523), note(659), note(784), note(1047), note(784), note(1047), note(1319, 300)],
  lose: [note(392, 120), note(330, 120), note(262, 120), note(196, 400)],
} satisfies Record<string, Part[]>;

export type Sound = keyof typeof SOUNDS;

/** A player for the sounds: afplay on macOS, paplay or aplay on Linux, silent elsewhere. */
export function sounds(muted: boolean) {
  const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
  const player =
    process.platform === "darwin" ? ["afplay", "-v", "0.4"] : has("paplay") ? ["paplay"] : has("aplay") ? ["aplay", "-q"] : null;
  let dir = "";
  const last = new Map<Sound, number>();
  const state = { muted: muted || !player };
  return {
    state,
    play(name: Sound) {
      if (state.muted || !player) return;
      const now = Date.now();
      if (now - (last.get(name) ?? 0) < 40) return; // a burst of the same sound plays once
      last.set(name, now);
      if (!dir) {
        dir = mkdtempSync(join(tmpdir(), "tankfall-"));
        for (const [k, parts] of Object.entries(SOUNDS)) writeFileSync(join(dir, `${k}.wav`), wav(parts as Part[]));
      }
      const [cmd, ...args] = player;
      spawn(cmd, [...args, join(dir, `${name}.wav`)], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
    },
  };
}
