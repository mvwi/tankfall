# tankfall

![A Claude Code session collapsing into mountains, two tanks landing on them](media/collapse.gif)

Your last Claude Code session collapses into mountains of its own words. Then you fight it.

```sh
npx tankfall
```

An artillery duel in the terminal. The opponent is a fork of that session, so it knows exactly what you were working on, and it trash-talks accordingly. Your real session is never touched, and the fork is deleted when you quit.

## Play

- `←` `→` angle, `↑` `↓` power
- `space` fires; hold it to charge
- `m` mute, `f` follow, `q` quit
- `c` …you'll figure it out

## Options

```
--bot          play the built-in bot instead of Claude (no tokens)
--demo         collapse sample text instead of your session
--model <m>    Claude model for the opponent (default haiku)
--mute         no sound
```

## Needs

- Node 24 or newer
- [Claude Code](https://claude.com/claude-code) for the Claude opponent (it asks first, and uses your tokens). Without it you play the bot.
- Sound plays through `afplay` on macOS and `paplay` or `aplay` on Linux.

Built with [tui](https://tui-sdk.dev). Made by [@mvwi](https://x.com/mvwi).
