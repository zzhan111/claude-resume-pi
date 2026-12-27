<div align="center">

# claude-resume-pi

**Hand a [pi](https://pi.dev) session to Claude Code and back, without losing a turn.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

English · [中文](README.zh-CN.md)

</div>

<!-- TODO: GIF of /resume-pi taking over a pi session, then /pi going back -->

You work in pi, then want Claude Code on the same problem, or the other way round. Copying context by hand loses tool calls and leaves two diverging histories.

claude-resume-pi makes the hand-off two-way:

- **pi → Claude:** `/resume-pi` in Claude Code lists your pi sessions. Enter loads the chosen session's current branch, tool calls included and thinking left out, into a fresh Claude session.
- **Claude → pi:** after every Claude turn, the new messages are appended to the original pi session file in pi's own format. `pi --session` carries on from where Claude stopped.
- **One command each way:** `/claude` in pi opens Claude beside the pane and hands it the session. `/pi` in Claude opens pi on the same session.

It comes in two halves:

| Half | Where it runs | What it adds |
|---|---|---|
| Claude Code plugin (`.claude-plugin`, `hooks/`, `scripts/`) | Claude Code | `/resume-pi` picker, takeover, write-back, `/pi` |
| pi extension (`pi/claude.ts`) | pi | `/claude`, `/claude-sync`, a footer hint when Claude wrote back |

## Requirements

- Claude Code with plugin directories (`--plugin-dir` / `CLAUDE_CODE_PLUGIN_DIRS`)
- pi, `python3` 3.8+, `git`
- Optional: [herdr](https://herdr.dev) or tmux. New panes open in herdr, then tmux, then a new terminal (`xdg-terminal-exec`); with none of them the command is copied to the clipboard.

## Install

Clone the repository once:

```bash
git clone https://github.com/zzhan111/claude-resume-pi ~/claude-resume-pi
```

**Claude Code half.** Add the folder to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of your user-level `~/.claude/settings.json` (project settings do not work for this), then start a new Claude Code session:

```json
{
  "env": {
    "CLAUDE_CODE_PLUGIN_DIRS": "~/claude-resume-pi"
  }
}
```

Separate several plugin folders with `:` (`;` on Windows). To try it once: `claude --plugin-dir ~/claude-resume-pi`.

**pi half.**

```bash
pi install git:github.com/zzhan111/claude-resume-pi
```

Or without installing: `pi -e ~/claude-resume-pi/pi/claude.ts`. Then `/reload`.

## Use it

In Claude Code, `/resume-pi` opens the picker:

| Key | Action |
|---|---|
| `:` | Start searching (⌫ on the `:` leaves search) |
| ↑ ↓ | Pick a session |
| ⏎ | Run the highlighted action (default: Claude takes over) |
| ⇧Tab | Cycle the highlighted action |
| `p` | Open the session in pi instead |
| `w` | Fork it into an isolated git worktree |

Taking over starts a fresh Claude session (`/resume` gets the old one back) and loads the pi branch with a compaction step named `resume-pi takeover`. The branch is trimmed from the oldest messages to fit about 70% of the model's window, keeping pi's own compaction summaries, and the first message says how many were left out.

In pi, `/claude` hands the current session to Claude beside the pane. If you come back to that pi pane and type, the input is held and put back in the editor until you run `/claude-sync`, so pi does not branch off the old position and strand Claude's turns.

## Safety rails

- **Write-back only continues where it left off.** If pi, or another Claude session, went on with the file meanwhile, Claude stops writing back and the status bar shows `π ⇸ pi moved on`. `/resume-pi` selects that session again so you can take over its latest state.
- **Stale prompts are held once.** In a Claude session that took over, a prompt sent after pi continued the file is held, with its text kept, and points you to `/resume-pi`.
- **A pi session already open in a herdr pane** is marked `●`. Enter asks before taking it over, and `p` focuses that pane instead of opening a second pi.
- **Tool names are translated** (`bash/read/write/edit` ⇄ `Bash/Read/Write/Edit`). Calls with no counterpart keep their names.
- **Sessions in another folder** open Claude in that folder, in a new herdr tab, tmux window or terminal.

After each batch of write-back the pi session gets a name badge like `my-task ⇄ claude*3t*2f` (3 turns, 2 files changed), visible in pi's own session picker.

## Files it keeps

- Session index cache: `~/.cache/resume-pi/index-v2.json` (safe to delete)
- One-shot takeover notes for other folders: `~/.cache/resume-pi/pending/`, deleted once read
- The link between a Claude session and its pi file: the plugin's own store

## Develop

```bash
npm test                                   # pi half + the Python helper
claude plugin validate ~/claude-resume-pi  # plugin manifest and hooks
claude plugin test ~/claude-resume-pi      # tests/pane.test.tsx, the picker UI
```

CI runs `npm test`. The picker UI tests need the Claude Code CLI and run locally.

## License

MIT
