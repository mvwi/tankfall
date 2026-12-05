import { execFile } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { projects } from "./transcript.ts";
import { type Grid, landing, type Tank } from "./sim.ts";

export type Move = { angle: number; power: number; taunt: string };

/** Brute-force aim, made worse by `sloppiness` (0 = perfect) so it can be beaten. */
export function botMove(g: Grid, me: Tank, them: Tank, wind: number, sloppiness: number): Move {
  let best = { angle: 135, power: 60, miss: Infinity };
  const dir = them.x < me.x ? 1 : 0; // aim left = angles above 90
  for (let a = 20; a <= 80; a += 2) {
    for (let p = 25; p <= 100; p += 2) {
      const angle = dir ? 180 - a : a;
      const hit = landing(g, { ...me, angle, power: p }, wind, [them]);
      if (!hit || hit.kind === "out") continue;
      const miss = Math.abs(hit.x - them.x) + Math.abs(hit.y - them.y);
      if (miss < best.miss) best = { angle, power: p, miss };
    }
  }
  const jitter = (n: number) => Math.round((Math.random() * 2 - 1) * n * sloppiness);
  return {
    angle: clamp(best.angle + jitter(6), 0, 180),
    power: clamp(best.power + jitter(10), 1, 100),
    taunt: "",
  };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

type Usage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

/** A Claude Code opponent: forks `session` once, then keeps resuming the fork. */
export function claudeOpponent(session: string | null, model: string) {
  let fork: string | null = null;
  // every token the turns used, including the context it rereads each turn
  const spent = { tokens: 0 };
  const made = new Set<string>(); // sessions these turns created, deleted on exit

  function move(board: string): Promise<Move> {
    // no MCP servers or hooks: they add seconds to every turn
    const args = ["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--model", model];
    if (fork) args.push("--resume", fork);
    else if (session) args.push("--resume", session, "--fork-session");
    args.push(board);
    return new Promise((resolve, reject) => {
      execFile("claude", args, { timeout: 90_000, maxBuffer: 1 << 24 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          const out = JSON.parse(stdout) as { session_id?: string; result?: string; usage?: Usage };
          fork = out.session_id ?? fork;
          if (fork && fork !== session) made.add(fork);
          const u = out.usage ?? {};
          spent.tokens += (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
          resolve(parseMove(out.result ?? ""));
        } catch (e) {
          reject(e);
        }
      });
    });
  }

  /** Deletes the forks, so they don't fill up the player's `claude --resume` list. */
  function cleanup() {
    let dirs: string[] = [];
    try {
      dirs = readdirSync(projects());
    } catch {
      return;
    }
    for (const id of made) {
      if (id === session) continue; // never the player's own session
      for (const dir of dirs) {
        let removed = false;
        for (const path of [join(projects(), dir, `${id}.jsonl`), join(projects(), dir, id)]) {
          if (!existsSync(path)) continue;
          rmSync(path, { recursive: true, force: true });
          removed = true;
        }
        // a project folder our fork created and nothing else uses: Claude Code adds an empty memory/
        const left = removed ? readdirSync(join(projects(), dir)) : ["kept"];
        const unused = left.every((f) => f === "memory" && readdirSync(join(projects(), dir, f)).length === 0);
        if (unused) rmSync(join(projects(), dir), { recursive: true });
      }
    }
  }

  return { move, spent, cleanup };
}

export function parseMove(text: string): Move {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`no move in reply: ${text.slice(0, 80)}`);
  const m = JSON.parse(json) as Partial<Move>;
  const angle = Number(m.angle);
  const power = Number(m.power);
  if (!Number.isFinite(angle) || !Number.isFinite(power)) throw new Error(`bad move: ${json}`);
  return {
    angle: clamp(Math.round(angle), 0, 180),
    power: clamp(Math.round(power), 1, 100),
    taunt: String(m.taunt ?? "").replace(/\s+/g, " ").slice(0, 90),
  };
}

/** The turn prompt: the same view a person gets, plus how its last shot landed. */
export function prompt(screen: string[], me: Tank, them: Tank, windLabel: string, last: string, first: boolean): string {
  const intro = first
    ? `Your human just launched TANKFALL: this terminal session collapsed into a pile of letters and you two are tanks on top of it. You are the tank marked C (right side), they are Y. Play to win and trash-talk them; you may reference what you worked on together in this session.

Rules: angle is degrees, 0 = straight right, 90 = straight up, 180 = straight left. Power is 1-100; power 100 at 45 degrees travels about 1.3 screen widths on flat ground. Wind pushes shells sideways. Blasts dig holes and damage tanks nearby; first to 0 hp loses.

`
    : "";
  return `${intro}Your turn. Board (${screen[0]?.length ?? 0} columns x ${screen.length} rows, row 0 at top; C = you at column ${me.x}, Y = them at column ${them.x}):
${screen.join("\n")}

Wind: ${windLabel}. Your hp ${me.hp}, theirs ${them.hp}. ${last}
Reply with ONLY one JSON object: {"angle": <0-180>, "power": <1-100>, "taunt": "<one line, under 80 chars>"}`;
}
