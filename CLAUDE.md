# tqdm-claude

A Claude Code mod: a plugin whose `hooks/register.tsx` hooks module draws live
progress bars for shell tasks and subagents. Read README.md for what it does,
PROTOCOL.md for the formats it reads, CONTRIBUTING.md for adding one.

## Commands

```bash
claude plugin validate .   # manifest + hooks module, as the engine and the directory read them
claude plugin test .       # every tests/*.test.ts(x), in the engine's own test kit
```

Type-check with TypeScript 5.4+ against the engine's declarations (the editor
gets them in `.claude-plugin/types/` once the mod has loaded from a folder it
watches; that folder is git-ignored and must never be committed).

## Layout

- `hooks/parse.ts`: pure. Output text → bars. One regex per tool, each with a
  comment quoting a real line and the version it came from.
- `hooks/render.ts`: pure. Bars → cells, figures, labels, notices.
- `hooks/charset.ts`: glyph sets and terminal cell widths.
- `hooks/register.tsx`: the hooks. All engine calls live here.
- `tests/fixtures/`: real tool output, captured with no terminal attached.

## Things that are not obvious (each one cost a debugging round)

**Plugin identity**
- Plugin names may not start with `claude-`, `anthropic-` or `cc-plugin-`:
  `claude plugin validate` rejects them as reserved.
- Never rename `name` in `plugin.json` while the mod is hot-loaded: the engine
  keeps the old identity, every `$.state` call is refused, the band vanishes
  silently. Restart the session after a rename.
- Never load a dev copy beside the installed plugin (same name): unloading one
  breaks the other's state for a moment.
- Users receive an update only when `version` in `plugin.json` changes. Bump it
  on every release; the directory's checklist requires the field.

**Sharing the screen**
- `AbovePrompt`: `await next(e)` first and draw it below our tree. Never return
  only our tree: that erases other plugins' bands.
- `PromptHint.tail`: append to the tail we were handed, never replace it.
- `SessionMode` (right of the hint line) is never cut; `tail` is; `$.ui.status`
  draws as a yellow plugin warning.
- The tasks list: its subagent rows are the `AgentRow` render site (2.1.326,
  in the types but not in the web docs). A hook may change `label`, `body` and
  `isHidden` only; we append to `label` and call `next`, so the row, its time
  and tokens stay Claude Code's. The `● main` row is not an `AgentRow`. Rows
  are about 34 cells besides the text: clip the text, or the bar is cut.
- Never emit OSC 9;4: Claude Code drives the terminal's progress indicator.

**Code Mode (`CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=1`, 2.1.323+)**
- Up to 2.1.326 Code Mode refused to start while any installed mod hooked
  `tool.call`, `agent.spawn` and a few others. Since 2.1.327 it starts (checked
  on 2.1.332 with this mod loaded, in an interactive session: `claude -p` never
  starts Code Mode, with or without a mod).
- In Code Mode, Claude's JavaScript calls Bash itself: `run_in_background` is
  refused ("not available in the async REPL"). Foreground calls still write
  live to `<tasks>/b????????.output`. `session.append` gets the `REPL` row when
  the code starts, and the inner `Bash` rows only once it has settled.

**Where output comes from**
- Background shells: the path is in the result text (`Output is being written
  to: …`); `backgroundOutputPath` is `@internal` and usually absent.
- Foreground shells also write live to `<tasks>/b????????.output` (checked by
  watching the file grow); the API alone says otherwise (`ToolUse.output` is
  undefined while running). We list the folder before the call and claim the
  file that appears next.
- The tasks folder is `<tmp>/claude/<project>/<session id>/tasks`. `<project>`
  was the working folder's slug (`C--Users-…`) up to 2.1.326 and is a hash of
  16 characters on 2.1.332: never compute it, look for the session's id in each
  project folder. And the folder does not exist when a session's first shell
  call starts (Claude Code makes it, with the call's file, as the call runs):
  look for it again when claiming the file, and then take only a file born after
  the call (`mtimeMs`), as older ones belong to tasks that ended.
- Subagents' tool calls carry `agentId`: their shells are followed with
  `owner` set, never shown as rows of their own (`isShown`), drawn on the
  subagent's row and track, never notified, and dropped when the subagent
  stops running. Subagent transcripts are named otherwise (not `b` + 8
  characters), so they are never claimed as a shell's output.
- Tools a mod registers reach subagents too, with no permission prompt (seen
  for subagents in auto mode, for the main conversation in manual mode). Their
  prompt does not get our `prompt.compose` section (that hook runs once, for
  the main conversation), and the tool's description alone never made one call
  `progress` (0.4.0: zero calls in three long runs). Its description is an
  order, and `agent.spawn` appends one line to the brief: `next({ ...e, prompt })`
  works there and the subagent reads it.
- Do not rewrite the `Agent` call's input in a `tool.call` hook: the engine
  applies it, but in auto mode the classifier refuses the call (a hook changed
  the input after its review). A tool call's result can be rewritten, but only
  in the tool's own shape (`result.stdout` for Bash; `text` is not what the
  model reads), and the model treats the added line as foreign.
- To check a subagent change in the real engine: `claude -p --plugin-dir . --settings
  '{"enabledPlugins":{"tqdm-claude@tqdm-claude":false}}' --output-format stream-json
  --verbose`, then count the `progress` calls with a `parent_tool_use_id` in the stream.
  Compare with the previous version's folder, as a control.
- On Windows the engine spells paths with `\` whatever we joined them with:
  compare file names, not full paths (and make test fixtures use `\`).

**Parsing**
- Output files use `\r` (tqdm), `\b` (7-Zip) or `\n` to update in place; split
  on all three. Claude Code appends `[exited with code N]`: ignore it.
- A clean exit short of the total is flagged only for tqdm and `##progress`
  bars (`isExact`): other tools stop short on success (Spark ends at 48/50,
  7-Zip and HandBrake at 99 %).
- Under Claude Code, `CLAUDECODE` is set: jest and vitest switch to their terse
  agent reporters. Test both forms.

**Code and tests**
- In `.tsx`, a `*/` inside a comment (`claude*/…`) ends the comment and breaks
  the whole module: every test then fails at once.
- Test-kit hooks that stand for an engine operation (`fs.*`, `ui.notify`,
  `agent.list`) answer `{ value }` or `{ deny }`, not the bare value.
- `session.append` and `classic.Stop` work is deferred with `$.clock.after(0)`:
  tests `await clock.advance(0)` after raising them. Notifications are batched
  for 1.5 s: advance past that before checking them.
- Prove a regression test guards something: revert the fix, see it fail.
- Interactive behavior (the band, Code Mode, anything `claude -p` does not
  run) can be driven in a pseudo-terminal: `pywinpty` on Windows. Answer the
  trust dialog once for the test folder (it starts on "No"), strip OSC titles
  (they end in ESC `\`, not BEL) before searching the screen, and keep
  `CLAUDE_CODE_CHILD_SESSION` out of the environment or the session saves no
  transcript.

**The directory review**
- README's "What it reads, writes and sends" is what clears the review's data
  holds. Any new `$.fs`, `$.env`, `$.process`, `$.http` or `$.ui.notify` use
  must be listed there, and the README must stay true (no network; one
  process, `tail` or PowerShell, only for an output past 4 MiB).
- No binaries in the repo (`__pycache__`, images other than the icon), no file
  over 256 KiB, no local paths or names in fixtures.

## Conventions

- Match the surrounding code: comments say why, in full sentences; names read
  as English (`isShortOfTotal`, `barParts`).
- Every parser change ships with a test on real output (see CONTRIBUTING.md).
- Commits: one subject line in the imperative, a body saying why.
