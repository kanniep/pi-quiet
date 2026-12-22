/**
 * Round summary.
 *
 * When the agent finishes a round and control returns to you, appends a
 * display-only entry (never sent to the model) with:
 *
 *   ⟲ 3 turns · 42.3s · in 12.5k · out 1.2k · cache 97% (156k) · $0.42
 *
 * Usage accumulates from every assistant message and every tool result that
 * reports usage (nested model calls inside codemode scripts count too).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";

interface RoundData {
	turns: number;
	startedAt: number | null;
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

function freshRound(): RoundData {
	return { turns: 0, startedAt: null, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function fmtTokens(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return `${n}`;
}

function fmtCost(cost: number): string {
	if (cost === 0) return "$0";
	if (cost < 0.01) return `$${cost.toPrecision(2)}`;
	return `$${cost.toFixed(2)}`;
}

/** Local ISO-style timestamp, e.g. 2026-12-22 14:32:07. */
function fmtTimestamp(ms: number): string {
	const d = new Date(ms);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** One shaded strip: left summary, right-aligned timestamp, filled edge to edge. */
class SummaryStrip implements Component {
	constructor(
		private left: string,
		private right: string,
		private bg: (s: string) => string,
	) {}
	invalidate() {}
	render(width: number): string[] {
		const rw = visibleWidth(this.right);
		const left = truncateToWidth(this.left, Math.max(0, width - rw - 1));
		const gap = Math.max(1, width - visibleWidth(left) - rw);
		return [this.bg(left + " ".repeat(gap) + this.right)];
	}
}

function fmtDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`;
	const s = ms / 1000;
	if (s < 60) return `${s.toFixed(1)}s`;
	return `${Math.floor(s / 60)}m${Math.round(s % 60)}s`;
}

export default function (pi: ExtensionAPI) {
	let round = freshRound();

	pi.registerEntryRenderer("round-summary", (entry: any, _options: any, theme: any) => {
		const d = entry.data as {
			turns: number;
			durationMs: number;
			timestamp?: number;
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			cost: number;
			aborted: boolean;
		};

		const sep = theme.fg("muted", " · ");
		const parts: string[] = [];
		parts.push(theme.fg("muted", theme.bold(`⟲ ${d.turns} turn${d.turns === 1 ? "" : "s"}`)));
		parts.push(theme.fg("muted", fmtDuration(d.durationMs)));
		parts.push(theme.fg("muted", `in ${fmtTokens(d.input)}`));
		parts.push(theme.fg("muted", `out ${fmtTokens(d.output)}`));
		const cacheTotal = d.cacheRead + d.input;
		if (cacheTotal > 0 && d.cacheRead > 0) {
			const hit = Math.round((d.cacheRead / cacheTotal) * 100);
			parts.push(theme.fg("muted", `cache ${hit}% (${fmtTokens(d.cacheRead)})`));
		}
		if (d.cacheWrite > 0) parts.push(theme.fg("muted", `cache+write ${fmtTokens(d.cacheWrite)}`));
		parts.push(theme.fg("accent", fmtCost(d.cost)));
		if (d.aborted) parts.push(theme.fg("warning", "aborted"));

		// Shaded block so it reads as a status strip, not agent prose.
		const ts = d.timestamp ?? Date.now();
		return new SummaryStrip(
			` ${parts.join(sep)}`,
			`${theme.fg("dim", fmtTimestamp(ts))} `,
			(text) => theme.bg("customMessageBg", text),
		);
	});

	pi.on("agent_start", async (_event: any, _ctx: any) => {
		if (round.startedAt === null) round.startedAt = Date.now();
	});

	pi.on("message_end", async (event: any, _ctx: any) => {
		const message = event?.message;
		if (!message) return;
		if (message.role === "assistant") round.turns++;
		const usage = message.usage;
		if (!usage) return;
		round.input += usage.input ?? 0;
		round.output += usage.output ?? 0;
		round.cacheRead += usage.cacheRead ?? 0;
		round.cacheWrite += usage.cacheWrite ?? 0;
		round.cost += usage.cost?.total ?? 0;
	});

	pi.on("agent_settled", async (event: any, _ctx: any) => {
		if (round.startedAt === null || round.turns === 0) return;
		pi.appendEntry("round-summary", {
			turns: round.turns,
			timestamp: round.startedAt,
			durationMs: Date.now() - round.startedAt,
			input: round.input,
			output: round.output,
			cacheRead: round.cacheRead,
			cacheWrite: round.cacheWrite,
			cost: round.cost,
			aborted: Boolean(event?.aborted),
		});
		round = freshRound();
	});
}
