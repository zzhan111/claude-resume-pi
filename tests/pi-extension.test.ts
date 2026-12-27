// Checks the pi half (pi/claude.ts) with a fake pi API: no pi, Claude or herdr needed.
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import claude, { helperPath } from "../pi/claude.ts";

type Handler = (event: any, ctx: any) => any;

function load() {
	const commands = new Map<string, { description: string; handler: Handler }>();
	const events = new Map<string, Handler>();
	claude({
		registerCommand: (name: string, spec: any) => commands.set(name, spec),
		on: (name: string, handler: Handler) => events.set(name, handler),
	} as any);
	return { commands, events };
}

function session(): string {
	const file = join(mkdtempSync(join(tmpdir(), "resume-pi-")), "s.jsonl");
	writeFileSync(file, [
		{ type: "session", version: 3, id: "s1", timestamp: "t", cwd: "/tmp" },
		{ type: "message", id: "u1", parentId: null, timestamp: "t", message: { role: "user", content: [{ type: "text", text: "hi" }] } },
	].map(row => JSON.stringify(row)).join("\n") + "\n");
	return file;
}

function ctx(file: string, known: string[]) {
	const notes: string[] = [];
	let editor = "";
	return {
		notes,
		editor: () => editor,
		value: {
			mode: "tui",
			sessionManager: { getSessionFile: () => file, getEntry: (id: string) => (known.includes(id) ? {} : undefined) },
			ui: { setEditorText: (text: string) => { editor = text; }, notify: (text: string) => notes.push(text), setStatus: () => {} },
		},
	};
}

test("registers /claude and /claude-sync", () => {
	const { commands, events } = load();
	assert.deepEqual([...commands.keys()].sort(), ["claude", "claude-sync"]);
	for (const name of ["session_start", "session_shutdown", "input"]) assert.ok(events.has(name), name);
});

test("finds the helper shipped beside it, or RESUME_PI_HELPER", () => {
	assert.match(helperPath({}), /scripts[\\/]pi_sessions\.py$/);
	assert.equal(helperPath({ RESUME_PI_HELPER: "/x/pi_sessions.py" }), "/x/pi_sessions.py");
});

test("input passes when Claude wrote nothing pi has not loaded", () => {
	const { events } = load();
	const file = session();
	const c = ctx(file, ["s1", "u1"]);
	assert.deepEqual(events.get("input")!({ text: "go on", source: "interactive" }, c.value), { action: "continue" });
});

test("input is held and put back in the editor after Claude wrote back", () => {
	const { events } = load();
	const file = session();
	appendFileSync(file, JSON.stringify({ type: "custom", id: "c1", parentId: "u1", customType: "resume-pi-claude-work", data: {} }) + "\n");
	const c = ctx(file, ["s1", "u1"]);
	assert.deepEqual(events.get("input")!({ text: "go on", source: "interactive" }, c.value), { action: "handled" });
	assert.equal(c.editor(), "go on");
	assert.match(c.notes[0], /claude-sync/);
});

test("input from rpc is never held", () => {
	const { events } = load();
	const file = session();
	appendFileSync(file, JSON.stringify({ type: "custom", id: "c1", parentId: "u1", customType: "resume-pi-claude-work", data: {} }) + "\n");
	const c = ctx(file, ["s1", "u1"]);
	assert.deepEqual(events.get("input")!({ text: "x", source: "rpc" }, c.value), { action: "continue" });
});
