// The player's most recent Claude Code session, laid out the way Claude Code shows it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type Transcript = { id: string; cwd: string; at: Date; lines: string[] };

type Block = { type: string; text?: string; name?: string; input?: Record<string, unknown> };
type Rec = { type?: string; cwd?: string; isMeta?: boolean; isSidechain?: boolean; message?: { content?: string | Block[] } };

export const projects = () => join(homedir(), ".claude", "projects");

/** The newest session file across every project, or null when there is none. */
export function latest(): Transcript | null {
  let best: { path: string; at: Date } | null = null;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(projects());
  } catch {
    return null;
  }
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = readdirSync(join(projects(), dir)).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const f of files) {
      const path = join(projects(), dir, f);
      const at = statSync(path).mtime;
      if (!best || at > best.at) best = { path, at };
    }
  }
  if (!best) return null;
  const { lines, cwd } = render(readFileSync(best.path, "utf8"));
  return { id: basename(best.path, ".jsonl"), cwd, at: best.at, lines };
}

/** Turns a session's JSONL into the lines a person saw: prompts, replies, tool calls. */
export function render(jsonl: string, width = 100): { lines: string[]; cwd: string } {
  const out: string[] = [];
  let cwd = "";
  for (const raw of jsonl.split("\n")) {
    let rec: Rec;
    try {
      rec = JSON.parse(raw);
    } catch {
      continue;
    }
    if (rec.cwd) cwd = rec.cwd;
    if ((rec.type !== "user" && rec.type !== "assistant") || rec.isMeta || rec.isSidechain) continue;
    const content = rec.message?.content;
    if (typeof content === "string") {
      if (rec.type === "user" && !content.startsWith("<")) say(out, "> ", content, width);
      continue;
    }
    for (const b of content ?? []) {
      if (b.type === "text" && b.text) say(out, rec.type === "user" ? "> " : "⏺ ", b.text, width);
      if (b.type === "tool_use" && b.name) {
        const i = b.input ?? {};
        const arg = String(i.description ?? i.command ?? i.file_path ?? i.pattern ?? Object.values(i)[0] ?? "");
        out.push(`⏺ ${b.name}(${arg.replace(/\s+/g, " ").slice(0, 60)})`);
      }
    }
  }
  return { lines: out, cwd };
}

function say(out: string[], mark: string, text: string, width: number) {
  out.push("");
  text.split("\n").forEach((line, i) => {
    let rest = (i ? "  " : mark) + line;
    while (rest.length > width) {
      const cut = rest.lastIndexOf(" ", width) > 20 ? rest.lastIndexOf(" ", width) : width;
      out.push(rest.slice(0, cut));
      rest = `  ${rest.slice(cut).trimStart()}`;
    }
    out.push(rest);
  });
}

/** "14 min ago", for the launch message. */
export function ago(at: Date): string {
  const m = Math.round((Date.now() - at.getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
