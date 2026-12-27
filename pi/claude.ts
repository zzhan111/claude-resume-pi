/**
 * /claude — hand this pi session to Claude Code (the resume-pi mod's other end).
 *
 * Starts `claude` beside this pane (a herdr split; else a new tab, tmux window or
 * terminal) in this session's folder. The resume-pi mod in that Claude takes the
 * session over on start and writes each turn back here, so `pi --session` (or
 * this pane, once Claude is done) goes on from where Claude stopped.
 *
 * Install: pi install npm:claude-resume-pi (or pi -e <checkout>/pi/claude.ts to try it).
 */

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readSync, realpathSync, unwatchFile, watchFile } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * The helper script: RESUME_PI_HELPER when set, else the one shipped beside this file
 * (found even when this file is reached through a symlink).
 */
export function helperPath(env: NodeJS.ProcessEnv = process.env): string {
	if (env.RESUME_PI_HELPER) return env.RESUME_PI_HELPER;
	let here: string;
	try {
		here = dirname(realpathSync(fileURLToPath(import.meta.url)));
	} catch {
		here = dirname(fileURLToPath(import.meta.url));
	}
	return join(here, "..", "scripts", "pi_sessions.py");
}

type Known = { sessionManager: { getEntry(id: string): unknown } };

/**
 * What was appended to the file after this pi loaded it: entries it has never seen, read
 * back from the end (only the tail: sessions run to many megabytes and this runs on every
 * input). `byClaude` when they hold Claude's turns (write-back's running tally; a takeover's
 * note alone carries none), with the badge write-back put on the name.
 *
 * Unseen, not "the last entry is not pi's leaf": /tree without a summary moves the leaf back
 * and writes nothing, and that is pi's own choice, not Claude's turns.
 */
function appended(path: string, ctx: Known): { byClaude: boolean; badge?: string } {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const size = fstatSync(fd).size;
		const length = Math.min(size, 256 * 1024);
		const buffer = Buffer.alloc(length);
		readSync(fd, buffer, 0, length, size - length);
		const lines = buffer.toString("utf8").split("\n").filter(line => line.trim());
		let byClaude = false;
		let badge: string | undefined;
		for (const line of lines.reverse()) {
			let entry: { id?: string; type?: string; customType?: string; name?: string };
			try {
				entry = JSON.parse(line);
			} catch {
				break; // the chunk's cut first line: everything newer was read
			}
			if (entry.id && ctx.sessionManager.getEntry(entry.id)) break;
			if (entry.customType === "resume-pi-claude-work") byClaude = true;
			// The name write-back keeps ends in a badge of Claude's work: "<name> ⇄ claude*4t*2f".
			if (entry.type === "session_info" && badge === undefined) badge = entry.name?.split(" ⇄ ")[1];
		}
		return { byClaude, badge };
	} catch {
		return { byClaude: false };
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

const WHERE: Record<string, string> = {
	"herdr-split": "in a pane to the right",
	herdr: "in a new herdr tab",
	tmux: "in a new tmux window",
	terminal: "in a new terminal",
};

export default function claude(pi: ExtensionAPI) {
	pi.registerCommand("claude", {
		description: "Hand this session to Claude Code beside this pane; Claude writes its turns back here",
		handler: async (_args, ctx) => {
			const session = ctx.sessionManager.getSessionFile?.();
			if (!session || !existsSync(session)) {
				ctx.ui.notify("This session is not saved to a file yet: say something first, then /claude", "warning");
				return;
			}
			// A turn still streaming would land in the file after Claude read it: hand over once pi is idle.
			if (!ctx.isIdle()) ctx.ui.notify("Handing over once pi finishes this turn…", "info");
			await ctx.waitForIdle();
			const run = spawnSync("python3", ["-I", helperPath(), "launch-claude", ctx.cwd, session, "claude", "--split"], {
				encoding: "utf8",
				timeout: 30_000,
			});
			let reply: { via?: string; command?: string; error?: string } = {};
			try {
				reply = JSON.parse(run.stdout || "{}");
			} catch {
				reply = { error: (run.stderr || run.stdout || "the resume-pi helper failed").trim().split("\n").pop() };
			}
			if (reply.error) {
				ctx.ui.notify(`Could not start Claude: ${reply.error}`, "error");
				return;
			}
			const where = WHERE[reply.via ?? ""];
			if (!where) {
				ctx.ui.notify(`No terminal to start Claude in; run it yourself: cd ${ctx.cwd} && claude, then /resume-pi`, "warning");
				return;
			}
			ctx.ui.notify(`Claude takes this session over ${where}. Before typing here again, /claude-sync loads its turns.`, "info");
		},
	});

	// Say in the footer, as soon as it happens, that Claude wrote turns pi has not loaded yet.
	let watched: string | undefined;
	const stopWatching = () => {
		if (watched) unwatchFile(watched);
		watched = undefined;
	};
	pi.on("session_start", (_event, ctx) => {
		stopWatching();
		const session = ctx.sessionManager.getSessionFile?.();
		const check = () => {
			const fresh = session ? appended(session, ctx) : { byClaude: false };
			ctx.ui.setStatus("claude", fresh.byClaude ? `⇄ /claude-sync · ${fresh.badge ?? "Claude"} wrote back` : undefined);
		};
		check();
		if (!session || !existsSync(session)) return;
		watched = session;
		watchFile(session, { interval: 2000 }, check);
	});
	pi.on("session_shutdown", () => stopWatching());

	// pi keeps its leaf in memory: input sent after Claude wrote back would branch off the
	// pre-Claude leaf and leave Claude's turns on a dead branch. Hold it until /claude-sync.
	pi.on("input", (event, ctx) => {
		const session = ctx.sessionManager.getSessionFile?.();
		// Only the editor can take the text back; elsewhere (rpc) holding it would lose it.
		if (!session || event.source !== "interactive" || ctx.mode !== "tui") return { action: "continue" };
		if (!appended(session, ctx).byClaude) return { action: "continue" };
		ctx.ui.setEditorText(event.text);
		ctx.ui.notify("Claude wrote turns to this session after pi loaded it: /claude-sync loads them, then send again.", "warning");
		return { action: "handled" };
	});

	pi.registerCommand("claude-sync", {
		description: "Reload this session from its file, with the turns Claude wrote back since pi loaded it",
		handler: async (_args, ctx) => {
			const session = ctx.sessionManager.getSessionFile?.();
			if (!session) return;
			await ctx.switchSession(session, {
				withSession: async next => next.ui.notify("Loaded Claude's turns; this pane goes on from them. Claude's own write-back stops once you send.", "info"),
			});
		},
	});
}
