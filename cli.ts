#!/usr/bin/env node
// The entry point: checks Node before loading the game (tui needs 24+), finds the text to
// collapse, and asks before spending the player's Claude tokens.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";

const major = Number(process.versions.node.split(".")[0]);
if (major < 24) {
  console.error(`tankfall needs Node 24 or newer (you have ${process.versions.node}).`);
  process.exit(1);
}

const args = process.argv.slice(2);
const has = (flag: string) => args.includes(flag);
const { ago, latest } = await import("./transcript.ts");

if (has("--help") || has("-h")) {
  console.log(`tankfall: your last Claude Code session, collapsed into mountains. Then you fight it.

  npx tankfall            play (asks before using Claude)
  --bot                   play the built-in bot, no Claude
  --demo                  collapse sample text instead of your session
  --model <name>          Claude model for the opponent (default haiku)
  --mute                  no sound (m toggles it in game)`);
  process.exit(0);
}

// The text: a file or Rex's live screen if given, else the newest Claude Code session
const session = !has("--screen") && !has("--demo") && !has("--session") ? latest() : null;
if (session && !process.env.REX_BLOCK) {
  const dir = mkdtempSync(join(tmpdir(), "tankfall-"));
  const file = join(dir, "screen.txt");
  writeFileSync(file, session.lines.join("\n"));
  args.push("--screen", file);
  console.log(`collapsing your last Claude Code session: ${session.cwd.replace(process.env.HOME ?? "~", "~")} (${ago(session.at)})`);
} else if (!session && !has("--screen") && !has("--session") && !process.env.REX_BLOCK) {
  console.log("no Claude Code session found, so here's some sample text");
  args.push("--demo");
}

// The opponent: Claude only if it's installed and the player says yes
if (!has("--bot") && !has("--session")) {
  const claude = spawnSync("claude", ["--version"], { stdio: "ignore" }).status === 0;
  let yes = false;
  if (claude && process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(
      `play against Claude? it forks ${session ? "that session (yours stays untouched)" : "a fresh session"} and uses your Claude tokens. [Y/n] `,
    );
    rl.close();
    yes = !/^n/i.test(answer.trim());
  }
  if (yes && session) args.push("--session", session.id);
  if (!yes) args.push("--bot");
}

process.argv = [process.argv[0], process.argv[1], ...args];
await import("./tankfall.ts");
