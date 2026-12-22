/**
 * Compact codemode rendering.
 *
 * A codemode row is large even collapsed: ~10 lines of script, the last 8
 * nested calls, and 5 lines of output. This renderer shrinks it to one line:
 *
 *   collapsed:  codemode (14 lines)          ->  ✓ 12 calls · $0.02
 *   expanded (ctrl+o): full script, every nested call with args/errors, full output.
 *
 * The call line carries a right-aligned start timestamp (time-only for today).
 * Other tools are untouched (delegates to next()).
 */

import type { CodemodeToolDetails, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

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

/** Lines with an optional right-aligned label on the first line, optionally background-filled. */
class TimestampRow implements Component {
	constructor(
		private lines: string[],
		private right: string,
		private bg?: (s: string) => string,
	) {}
	invalidate() {}
	render(width: number): string[] {
		if (!this.right) {
			const out = this.lines.map((line) => truncateToWidth(line, width));
			return this.bg ? out.map((l) => this.bg!(l)) : out;
		}
		const rw = visibleWidth(this.right);
		const out = this.lines.map((line, i) => {
			if (i > 0) return truncateToWidth(line, width);
			const left = truncateToWidth(line, Math.max(0, width - rw - 1));
			const gap = Math.max(1, width - visibleWidth(left) - rw);
			return left + " ".repeat(gap) + this.right;
		});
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
	return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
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
					const lines = [title, ...theme.fg("toolOutput", code.replace(/\r/g, "").trimEnd()).split("\n")];
					return new TimestampRow(lines, right);
				}
				const lines = code.split("\n").filter((l) => l.trim() && !l.trim().startsWith("// @options")).length;
				const label = lines ? `${title} ${theme.fg("muted", `(${lines} lines)`)}` : title;
				return new TimestampRow([label], right);
			},

			renderResult(result: any, options: any, theme: any, context: any) {
				const calls: CodemodeToolDetails["calls"] = result?.details?.calls ?? [];
				if (context && !context.state) context.state = {};
				const state = context?.state;
				const started: number | undefined = state?.startedAt;
				if (!options.isPartial && state && state.endedAt === undefined) {
					state.endedAt = Date.now();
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
					const label = active?.name ?? `(${calls.length} calls)`;
					return new TimestampRow(
						[theme.fg("warning", `… running ${label}${d ? ` · ${d}` : ""}`)],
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
				const outputLines = output ? output.split("\n").length : 0;
				if (outputLines > 0) {
					head += theme.fg("dim", ` · ${outputLines} line${outputLines === 1 ? "" : "s"}`);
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
					if (call.error) parts.push(`    ${theme.fg("error", call.error.split("\n").join("\n    "))}`);
				}
				if (output) {
					parts.push(theme.fg(context?.isError ? "error" : "toolOutput", output));
				}
				const full = result?.details?.fullOutputPath;
				if (full) parts.push(theme.fg("muted", `Full output: ${full}`));
				return new TimestampRow(parts, right);
			},
		};
	});
}
