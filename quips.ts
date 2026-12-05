// What the tanks say. Bubbles hold 28 characters; win/lose subtitles hold 40.

export const QUIPS = {
  youHit: [
    "LGTM", "git blame that", "rm -rf you", "that's a breaking change", "nit: you're on fire",
    "deployed on a friday", "kill -9", "you've been deprecated", "consider that a code review",
    "squash and merge", "added you to the changelog", "resolved your merge conflict",
    "git push --force", "ship it", "no rollback for that",
  ],
  youHurt: [
    "who approved this", "paging on-call", "that's a regression", "git revert, git revert",
    "that wasn't in the diff", "sev1. it's me. i'm the sev1", "prod is down. i am prod",
    "segfault (emotional)", "postmortem at 10, i guess", "blameless my ass", "status page: degraded",
    "i had tests for this", "exit code 1", "ow. filing an issue", "it's 3am and i'm on call",
  ],
  youMiss: [
    "flaky test", "off by one", "TODO: aim", "it compiled though", "works in staging",
    "the docs were wrong", "passes locally", "that was a dry run", "can't repro the hit",
    "wrong branch", "timezone bug, probably", "rerun the job", "shipped to the wrong env",
    "known issue, wontfix", "i'll fix it in a follow-up",
  ],
  youNear: [
    "within tolerance", "LGTM-ish", "close enough for a demo", "approved with nits",
    "three nines of a hit", "passes if you squint", "off by one pixel", "one more push to fix CI",
  ],
  youSelf: ["git blame says me", "rm -rf ./me", "reviewed my own PR", "force-pushed over myself", "i was the root cause"],
  claudeHurt: [
    "You're absolutely right… ow", "Great catch!", "Apologies for the confusion",
    "Compacting conversation…", "Perfect! I've been hit.", "I see the issue now: you",
    "Tests pass! (I'm on fire)", "Let me try another approach", "This is a pre-existing hole",
    "Hull is now production-ready", "Want me to fix that? [y/n]", "I'll note that in CLAUDE.md",
    "Excellent point. Ow.", "Context left: 3%", "That damage is out of scope",
  ],
  botHurt: ["core dumped", "kernel panic", "exit code 137", "NaN hp", "SIGSEGV", "assert(alive)", "damage logged", "hp--"],
  botHit: ["as computed", "trajectory nominal", "no LLM required", "0 tokens spent", "deterministic", "return hit;", "beep. hit.", "just a for loop"],
  botMiss: ["recalibrating", "float precision", "undefined behavior", "wind was not mocked", "bad seed", "beep?", "angle = NaN", "rerunning sim"],
  youWin: [
    "human 1, model 0", "approved without comments", "your fork has been closed",
    "you out-aimed your own context window", "the transcript is yours", "merged. no notes.",
  ],
  youLose: [
    "changes requested", "reverted.", "your own session beat you",
    "you've been replaced by a fork of you", "it read your whole transcript. it knew.",
    "better luck next session",
  ],
};

/** Deals a category's lines in a shuffled order, so none repeats until all have been said. */
export function dealer(rand = Math.random) {
  const bags = new Map<string[], string[]>();
  return (lines: string[]) => {
    let bag = bags.get(lines);
    if (!bag?.length) {
      bag = [...lines].sort(() => rand() - 0.5);
      bags.set(lines, bag);
    }
    return bag.pop()!;
  };
}
