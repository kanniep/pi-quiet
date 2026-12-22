/**
 * Compact codemode rendering.
 *
 * A codemode row is large even collapsed: ~10 lines of script, the last 8
 * nested calls, and 5 lines of output. This renderer shrinks it to one line:
 *
 *   collapsed:  codemode (14 code lines)     ->  ✓ 12 calls · 34 output lines · $0.02
 *   expanded (ctrl+o): full script, every nested call with args/errors, full output.
 *
 * Call lines carry a right-aligned start timestamp; result lines carry completion time (time-only for today).
 * Other tools are untouched (delegates to next()).
 */

import type { CodemodeToolDetails, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";

const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;

/** Wall time reported by the "Script completed\nWall time X seconds" header, in ms. */
function headerWallTime(result: any): number | undefined {
	const first = result?.content?.[0];
	if (first?.type === "text") {
		const m = first.text.match(/^Script (?:completed|failed)\nWall time ([\d.]+) seconds/);
		if (m) return parseFloat(m[1]) * 1000;
	}
	return undefined;
}

/** Script output without the "Script completed / Wall time / Output:" header. */
function scriptOutput(result: any): string {
	const content: any[] = result?.content ?? [];
	const [first, ...rest] = content;
	const hasHeader = first?.type === "text" && SCRIPT_HEADER.test(first.text);
	return (hasHeader ? rest : content)
		.filter((c) => c.type === "text")
		.map((c) => c.text)
		.join("\n")
		.trim();
}

/** Local timestamp: HH:MM:SS for today, YYYY-MM-DD HH:MM:SS otherwise. */
function fmtTimestamp(ms: number, now: number = Date.now()): string {
	const d = new Date(ms);
	const n = new Date(now);
	const p = (v: number) => String(v).padStart(2, "0");
	const time = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
	const sameDay =
		d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
	return sameDay ? time : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${time}`;
}

/** Reset foreground/text attributes without clearing an outer Box background. */
const SGR_RESET_NO_BG = "\x1b[22;23;24;27;29;39m";
function preserveBg(s: string): string {
	return s.replace(/\x1b\[0?m/g, SGR_RESET_NO_BG);
}

/** Lines with an optional right-aligned label on the first line, optionally background-filled. */
class TimestampRow implements Component {
	constructor(
		private lines: string[],
		private right: string,
		private bg?: (s: string) => string,
	) {}
	invalidate() {}
	render(width: number): string[] {
		const rw = this.right ? visibleWidth(this.right) : 0;
		const out: string[] = [];
		for (let i = 0; i < this.lines.length; i++) {
			const clean = preserveBg(this.lines[i].replace(/\t/g, "   "));
			if (i === 0 && this.right) {
				const left = preserveBg(truncateToWidth(clean, Math.max(0, width - rw - 1)));
				const gap = Math.max(1, width - visibleWidth(left) - rw);
				out.push(left + " ".repeat(gap) + this.right);
			} else if (i === 0) {
				out.push(preserveBg(truncateToWidth(clean, width)));
			} else {
				out.push(...wrapTextWithAnsi(clean, width));
			}
		}
		return this.bg ? out.map((l) => this.bg!(l)) : out;
	}
}

function fmtCost(cost: number): string {
	return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

function fmtDuration(ms?: number): string {
	if (ms === undefined) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
	const totalSec = Math.round(ms / 1000);
	return `${Math.floor(totalSec / 60)}m${totalSec % 60}s`;
}

function statusIcon(status: string, theme: any): string {
	switch (status) {
		case "running":
			return theme.fg("warning", "…");
		case "ok":
			return theme.fg("success", "✓");
		case "error":
			return theme.fg("error", "✗");
		default:
			return theme.fg("muted", "⊘");
	}
}

export default function (pi: ExtensionAPI) {
	const activeTimers = new Set<ReturnType<typeof setInterval>>();
	const clearAllTimers = () => {
		for (const t of activeTimers) clearInterval(t);
		activeTimers.clear();
	};
	pi.on("agent_end", clearAllTimers);
	pi.on("session_shutdown", clearAllTimers);

	pi.registerToolRenderer((toolName, next) => {
		if (toolName !== "codemode") return next();

		return {
			renderCall(args: any, theme: any, context: any) {
				// Shared renderer state per tool row; persisted across call/result renders.
				if (context && !context.state) context.state = {};
				const state = context?.state ?? {};
				if (state.startedAt === undefined) {
					state.startedAt = Date.now();
				}
				const title = theme.fg("toolTitle", theme.bold("codemode"));
				const code: string = args?.code ?? "";
				const right = state.startedAt !== undefined ? theme.fg("dim", fmtTimestamp(state.startedAt)) : "";
				if (context?.expanded && code.trim()) {
					const codeLines = code.replace(/\r/g, "").trimEnd().split("\n").map((l) => theme.fg("toolOutput", l));
					return new TimestampRow([title, ...codeLines], right);
				}
				const lines = code.split("\n").filter((l) => l.trim() && !l.trim().startsWith("// @options")).length;
				// Identity: first nested tools.X call in the script (Law 2: what ran, not just size).
				const identity = code.match(/tools\.([\w.]+)\s*\(/)?.[1];
				const label =
					(lines ? `${title} ${theme.fg("muted", `(${lines} line${lines === 1 ? "" : "s"})`)}` : title) +
					(identity ? theme.fg("muted", ` · tools.${identity}`) : "");
				return new TimestampRow([label], right);
			},

			renderResult(result: any, options: any, theme: any, context: any) {
				const calls: CodemodeToolDetails["calls"] = result?.details?.calls ?? [];
				if (context && !context.state) context.state = {};
				const state = context?.state;
				const started: number | undefined = state?.startedAt;
				if (options.isPartial) {
					if (state && !state.timer && typeof context?.invalidate === "function") {
						const invalidate = context.invalidate;
						const timer = setInterval(() => {
							invalidate();
						}, 250);
						(timer as any).unref?.();
						state.timer = timer;
						activeTimers.add(timer);
					}
				} else if (state) {
					if (state.timer) {
						clearInterval(state.timer);
						activeTimers.delete(state.timer);
						state.timer = undefined;
					}
					if (state.endedAt === undefined) {
						state.endedAt = Date.now();
					}
				}
				const ts = options.isPartial ? Date.now() : (state?.endedAt ?? Date.now());
				const elapsed =
					headerWallTime(result) ??
					context?.durationMs ??
					(started !== undefined ? ts - started : undefined);
				const right = theme.fg("muted", fmtTimestamp(ts));

				if (options.isPartial) {
					const d = fmtDuration(elapsed);
					const active = calls.filter((c) => c.status === "running").pop();
					const done = calls.filter((c) => c.status === "ok" || c.status === "error").length;
					const progress = active && calls.length > 1 ? ` · ${done}/${calls.length}` : "";
					const label = active?.name ?? `(${calls.length} calls)`;
					return new TimestampRow(
						[theme.fg("warning", `… running ${label}${progress}${d ? ` · ${d}` : ""}`)],
						right,
					);
				}

				const output = scriptOutput(result);
				const failed = calls.filter((c) => c.status === "error");
				const cost = calls.reduce((sum, c) => sum + (c.cost ?? 0), 0);
				const isError = Boolean(context?.isError) || failed.length > 0;

				let head = isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
				if (calls.length > 0) {
					head += theme.fg("dim", ` ${calls.length} call${calls.length === 1 ? "" : "s"}`);
				}
				if (failed.length) head += theme.fg("error", ` (${failed.length} failed)`);
				// Outcome (Law 3): the script's return value = last non-empty output line;
				// earlier lines become a dim disclosure instead of a bare count.
				if (!isError && output) {
					const outLines = output.replace(/\r/g, "").trimEnd().split("\n");
					const nonEmpty = outLines.map((l) => l.trim()).filter(Boolean);
					const isPunct = (l: string) => /^[\p{P}\p{S}\s]+$/u.test(l);
					const tail = nonEmpty[nonEmpty.length - 1];
					// Multi-line JSON/inspect returns end in brackets: preview the first
					// informative line instead, disclosed as (+N more).
					const firstInfo = nonEmpty.find((l) => !isPunct(l));
					const useHead = tail !== undefined && isPunct(tail) && firstInfo !== undefined && firstInfo !== tail;
					const shown = useHead ? firstInfo : tail;
					if (shown) {
						head += theme.fg("dim", ` · ${shown}`);
						const hidden = outLines.length - 1;
						if (hidden > 0) head += theme.fg("dim", useHead ? ` (+${hidden} more)` : ` (+${hidden} earlier)`);
					}
				}
				const d = fmtDuration(elapsed);
				if (d) head += theme.fg("dim", ` · ${d}`);
				if (cost > 0) head += theme.fg("dim", ` · ${fmtCost(cost)}`);
				const parts: string[] = [head];

				if (!options.expanded) {
					// Collapsed: one summary line; errors always surface.
					if (isError) {
						const firstErr =
							failed[0]?.error ?? output.split("\n").find((l) => l.trim()) ?? "script failed";
						const name = failed[0]?.name;
						const msg = firstErr.split("\n")[0];
						parts.push(`  ${theme.fg("error", name ? `${name}: ${msg}` : msg)}`);
					}
					return new TimestampRow(parts, right);
				}

				// Expanded: every nested call with args and errors, then full output.
				for (const call of calls) {
					let line = `${statusIcon(call.status, theme)} ${theme.fg("toolTitle", call.name)}`;
					if (call.args) line += ` ${theme.fg("muted", call.args)}`;
					const cd = fmtDuration(call.durationMs);
					if (cd) line += ` ${theme.fg("dim", cd)}`;
					if (call.cost) line += ` ${theme.fg("dim", fmtCost(call.cost))}`;
					parts.push(line);
					if (call.error) {
						for (const errLine of call.error.replace(/\r/g, "").split("\n")) {
							parts.push(`    ${theme.fg("error", errLine)}`);
						}
					}
				}
				if (output) {
					const color = context?.isError ? "error" : "toolOutput";
					for (const outLine of output.replace(/\r/g, "").split("\n")) {
						parts.push(theme.fg(color, outLine));
					}
				}
				const full = result?.details?.fullOutputPath;
				if (full) parts.push(theme.fg("muted", `Full output: ${full}`));
				return new TimestampRow(parts, right);
			},
		};
	});
}
