import test from "node:test";
import assert from "node:assert/strict";
import { Box } from "@earendil-works/pi-tui";
import { jiti, theme, makePi, sleep, assertBoxLines, localTime, stripAnsi } from "./helpers.mjs";

const mod = await jiti.import("../compact-codemode.ts");

function setup() {
	const pi = makePi();
	mod.default(pi);
	return { pi, r: pi.renderers.codemode };
}

const okResult = { content: [{ type: "text", text: "ok" }], details: { calls: [{ status: "ok" }] } };

test("collapsed call label counts code lines, pluralizes, skips @options/blank", () => {
	const { r } = setup();
	const ctx = {};
	const one = r.renderCall({ code: "return 1;" }, theme, ctx).render(80)[0];
	assert.match(one, /\(1 code line\)/);
	assert.ok(ctx.state.startedAt > 0);
	const two = r.renderCall({ code: "// @options: {}\n\nconst a = 1;\nreturn a;" }, theme, {}).render(80)[0];
	assert.match(two, /\(2 code lines\)/);
});

test("result timestamp is completion time, frozen across re-renders", async () => {
	const { r } = setup();
	const ctx = {};
	r.renderCall({ code: "return 1;" }, theme, ctx);
	const started = ctx.state.startedAt;
	await sleep(30);
	const a = stripAnsi(r.renderResult(okResult, { isPartial: false, expanded: false }, theme, ctx).render(80)[0]);
	const ended = ctx.state.endedAt;
	assert.ok(ended > started);
	assert.ok(a.endsWith(localTime(ended)));
	await sleep(20);
	const b = stripAnsi(r.renderResult(okResult, { isPartial: false, expanded: true }, theme, ctx).render(80)[0]);
	assert.equal(ctx.state.endedAt, ended);
	assert.ok(b.endsWith(localTime(ended)));
});

test("elapsed prefers header wall time, strips header from output count", () => {
	const { r } = setup();
	const ctx = {};
	r.renderCall({ code: "x" }, theme, ctx);
	const res = {
		content: [
			{ type: "text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" },
			{ type: "text", text: "hello" },
		],
		details: { calls: [{ status: "ok" }] },
	};
	const line = r.renderResult(res, { isPartial: false, expanded: false }, theme, ctx).render(80)[0];
	assert.match(line, /· 200ms/);
	assert.match(line, /1 output line/);
	assert.doesNotMatch(line, /Script completed/);
});

test("elapsed falls back to context.durationMs", () => {
	const { r } = setup();
	const line = r.renderResult(okResult, { isPartial: false, expanded: false }, theme, { durationMs: 1500 }).render(80)[0];
	assert.match(line, /· 1\.5s/);
});

test("collapsed errors surface failing call name and first error line", () => {
	const { r } = setup();
	const res = {
		content: [{ type: "text", text: "boom line1\nline2" }],
		details: { calls: [{ name: "bash", status: "error", error: "boom line1\nline2" }] },
	};
	const lines = r.renderResult(res, { isPartial: false, expanded: false }, theme, {}).render(120).map(stripAnsi);
	assert.match(lines[0], /✗/);
	assert.match(lines[0], /1 call \(1 failed\)/);
	assert.match(lines[1], /bash: boom line1/);
	assert.doesNotMatch(lines.join("\n"), /line2/);
});

test("partial row ticks live and timer stops on completion", async () => {
	const { r } = setup();
	let ticks = 0;
	const context = { invalidate: () => { ticks++; } };
	r.renderCall({ code: "x" }, theme, context);
	const partial = { details: { calls: [{ name: "bash", status: "running" }] } };
	const line = r.renderResult(partial, { isPartial: true }, theme, context).render(80)[0];
	assert.match(line, /… running bash/);
	assert.ok(context.state.timer, "timer started");
	await sleep(600);
	assert.ok(ticks >= 2, `expected live ticks, got ${ticks}`);
	r.renderResult(okResult, { isPartial: false }, theme, context);
	assert.equal(context.state.timer, undefined);
	const frozen = ticks;
	await sleep(350);
	assert.equal(ticks, frozen, "no ticks after completion");
});

test("agent_end clears active timers", async () => {
	const { pi, r } = setup();
	let ticks = 0;
	const context = { invalidate: () => { ticks++; } };
	r.renderCall({ code: "x" }, theme, context);
	r.renderResult({ details: { calls: [] } }, { isPartial: true }, theme, context);
	await sleep(300);
	await pi.emit("agent_end", {});
	const frozen = ticks;
	await sleep(350);
	assert.equal(ticks, frozen);
});

test("minute boundary rounds to 2m0s, never 1m60s", () => {
	const { r } = setup();
	const context = { state: { startedAt: Date.now() - 119_600 } };
	const line = r.renderResult({ details: { calls: [] } }, { isPartial: true }, theme, context).render(80)[0];
	assert.match(line, /2m0s/);
	assert.doesNotMatch(line, /60s/);
});

test("expanded rows inside Box: exact width, bg preserved, long lines wrap", () => {
	const { r } = setup();
	const ctx = { expanded: true };
	const box = new Box(1, 1, (s) => theme.bg("toolSuccessBg", s));
	const longCode = 'const res = await tools.bash({ command: "echo hello world from a very long command line that exceeds box width" });';
	box.addChild(r.renderCall({ code: longCode }, theme, ctx));
	box.addChild(r.renderResult(
		{
			content: [{ type: "text", text: "out1\x1b[0mreset\n" + "x".repeat(90) }],
			details: { calls: [{ name: "bash", args: '{"command":"' + "a".repeat(80) + '"}', status: "error", error: "e1\ne2", durationMs: 100 }] },
		},
		{ isPartial: false, expanded: true }, theme, ctx,
	));
	const lines = box.render(60);
	assertBoxLines(lines, 60);
	assert.ok(lines.length > 8, "long lines wrapped, not truncated");
	assert.ok(lines.some((l) => l.includes("xxxxx")), "wrapped tail of long output present");
});

test("collapsed narrow Box: truncation keeps ellipsis, width, and bg", () => {
	const { r } = setup();
	const ctx = { expanded: false };
	const box = new Box(1, 1, (s) => theme.bg("toolErrorBg", s));
	box.addChild(r.renderCall({ code: "return 1;" }, theme, ctx));
	box.addChild(r.renderResult(
		{
			content: [{ type: "text", text: "err" }],
			details: { calls: [{ name: "very_long_tool_name", status: "error", error: "some really long error message that will definitely truncate", durationMs: 10 }] },
		},
		{ isPartial: false, expanded: false }, theme, ctx,
	));
	const lines = box.render(35);
	assertBoxLines(lines, 35);
	assert.ok(lines.some((l) => l.includes("...")), "ellipsis present");
});
