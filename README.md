# pi-quiet

Two display-only extensions that make the pi TUI quieter. Neither touches tool execution or LLM context.

## compact-codemode.ts
Shrinks each `codemode` row from ~25 lines to one:
- call: `codemode (14 code lines)` + right-aligned start timestamp (`dim`)
- result: `✓ 12 calls · 34 output lines · 1.4s · $0.02` + right-aligned completion timestamp (`muted`; errors always surface, prefixed with the failing call name)
- running: `… running tools.grep · 1.2s` (active nested call + live elapsed)
- `ctrl+o` expands the full script, every nested call, and full output.

## round-summary.ts
When a round settles, appends a shaded status strip (never sent to the model):

`⟲ 3 turns · 42.3s · in 12.5k · out 1.2k · cache 97% (156k) · $0.42` with the round's completion timestamp right-aligned.

Usage sums every assistant message and any tool result reporting usage (nested codemode model calls included).

Timestamps are local: `HH:MM:SS` for today, `YYYY-MM-DD HH:MM:SS` for older entries. Restored rows without a recorded time omit the timestamp.

## Install
As a pi package (add to `~/.pi/agent/settings.json` `packages`):

```json
"git:github.com/kanniep/pi-quiet"
```

Or clone into the extensions dir (auto-discovered via `package.json` → `pi.extensions`):

```bash
git clone git@github.com:kanniep/pi-quiet.git ~/.pi/agent/extensions/pi-quiet
```

## Sync across machines (yadm)
The dotfiles bootstrap clones/pulls this repo into `~/.pi/agent/extensions/pi-quiet`.
After `yadm clone` it runs automatically; after `yadm pull` run `yadm bootstrap`.

## Development

```sh
npm install
npm run check   # tsc --noEmit + node --test test/*.test.mjs
```

Tests load the extensions through `jiti` and render against real `pi-tui`
components with a fake ANSI theme, asserting width/background invariants,
timestamp semantics, live-tick timer lifecycle, and label formatting.
