/**
 * Compact codemode rendering.
 *
 * A codemode row is large even collapsed: ~10 lines of script, the last 8
 * nested calls, and 5 lines of output. This renderer shrinks it to one line:
 *
 *   collapsed:  codemode (14 lines)          ->  ✓ 12 calls · $0.02
 *   expanded (ctrl+o): full script, every nested call with args/errors, full output.
 *
 * Other tools are untouched (delegates to next()).
 */

import type { CodemodeToolDetails, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;

/** Start of each run, by tool-call id, for elapsed display while a script runs. */
const startTimes = new Map<string, number>();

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
				if (context?.id && !startTimes.has(context.id)) {
					startTimes.set(context.id, Date.now());
				}
				const title = theme.fg("toolTitle", theme.bold("codemode"));
				const code: string = args?.code ?? "";
				if (context?.expanded && code.trim()) {
					return new Text(`${title}\n${theme.fg("toolOutput", code.replace(/\r/g, "").trimEnd())}`, 0, 0);
				}
				const lines = code.split("\n").filter((l) => l.trim() && !l.trim().startsWith("// @options")).length;
				return new Text(lines ? `${title} ${theme.fg("muted", `(${lines} lines)`)}` : title, 0, 0);
			},

			renderResult(result: any, options: any, theme: any, context: any) {
				const calls: CodemodeToolDetails["calls"] = result?.details?.calls ?? [];
				const started = context?.id !== undefined ? startTimes.get(context.id) : undefined;
				const elapsed = headerWallTime(result) ?? (started !== undefined ? Date.now() - started : undefined);

				if (options.isPartial) {
					const d = fmtDuration(elapsed);
					return new Text(
						theme.fg("warning", `… running (${calls.length} calls)${d ? ` · ${d}` : ""}`),
						0,
						0,
					);
				}
				if (context?.id !== undefined) startTimes.delete(context.id);

				const output = scriptOutput(result);
				const failed = calls.filter((c) => c.status === "error");
				const cost = calls.reduce((sum, c) => sum + (c.cost ?? 0), 0);
				const isError = Boolean(context?.isError) || failed.length > 0;

				let head = isError ? theme.fg("error", "✗") : theme.fg("success", "✓");
				head += theme.fg("dim", ` ${calls.length} call${calls.length === 1 ? "" : "s"}`);
				if (failed.length) head += theme.fg("error", ` (${failed.length} failed)`);
				const d = fmtDuration(elapsed);
				if (d) head += theme.fg("dim", ` · ${d}`);
				if (cost > 0) head += theme.fg("dim", ` · ${fmtCost(cost)}`);
				const parts: string[] = [head];

				if (!options.expanded) {
					// Collapsed: one summary line; errors always surface.
					if (isError) {
						const firstErr =
							failed[0]?.error ?? output.split("\n").find((l) => l.trim()) ?? "script failed";
						parts.push(`  ${theme.fg("error", firstErr.split("\n")[0])}`);
					}
					return new Text(parts.join("\n"), 0, 0);
				}

				// Expanded: every nested call with args and errors, then full output.
				for (const call of calls) {
					let line = `${statusIcon(call.status, theme)} ${theme.fg("toolTitle", call.name)}`;
					if (call.args) line += ` ${theme.fg("muted", call.args)}`;
					const d = fmtDuration(call.durationMs);
					if (d) line += ` ${theme.fg("dim", d)}`;
					if (call.cost) line += ` ${theme.fg("dim", fmtCost(call.cost))}`;
					parts.push(line);
					if (call.error) parts.push(`    ${theme.fg("error", call.error.split("\n").join("\n    "))}`);
				}
				if (output) {
					parts.push(theme.fg(context?.isError ? "error" : "toolOutput", output));
				}
				const full = result?.details?.fullOutputPath;
				if (full) parts.push(theme.fg("muted", `Full output: ${full}`));
				return new Text(parts.join("\n"), 0, 0);
			},
		};
	});
}
