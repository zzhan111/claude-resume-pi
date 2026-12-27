#!/usr/bin/env python3
"""Helper for the resume-pi mod: index pi sessions, preview one, fork one
into an isolated git worktree, and launch pi in a new terminal tab.

Every subcommand prints one JSON document on stdout.
"""

import hashlib
import json
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone

HOME = os.path.expanduser("~")
AGENT_DIR = os.environ.get("PI_CODING_AGENT_DIR") or os.path.join(HOME, ".pi", "agent")
SESSIONS = os.environ.get("PI_CODING_AGENT_SESSION_DIR") or os.path.join(AGENT_DIR, "sessions")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.join(HOME, ".cache"), "resume-pi", "index-v2.json")
TEXT_MAX = 160


def out(value):
    json.dump(value, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


def fail(message):
    out({"error": message})
    sys.exit(0)


def squash(text, limit=TEXT_MAX):
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= limit else text[: limit - 1] + "…"


def user_text(message):
    content = message.get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = " ".join(b.get("text", "") for b in content if isinstance(b, dict) and b.get("type") == "text")
    else:
        return ""
    # A skill invocation expands to its whole body; show it as `/skill rest`.
    text = re.sub(r'<skill name="([^"]+)"[^>]*>.*?</skill>', r"/\1 ", text, flags=re.S)
    return re.sub(r"</?[a-zA-Z][\w-]*(\s[^<>]*)?>", " ", text)


def uuid7():
    # pi names sessions with UUIDv7; uuid.uuid7 only exists from Python 3.14.
    if hasattr(uuid, "uuid7"):
        return str(uuid.uuid7())
    import time
    value = (int(time.time() * 1000) << 80) | int.from_bytes(os.urandom(10), "big")
    value = (value & ~(0xF << 76)) | (0x7 << 76)
    value = (value & ~(0x3 << 62)) | (0x2 << 62)
    return str(uuid.UUID(int=value))


def encode_dir(cwd):
    return "--" + re.sub(r"[/\\:]", "-", cwd.lstrip("/\\")) + "--"


# ---------------------------------------------------------------- index


def summarize(path):
    info = {"path": path, "id": "", "cwd": "", "name": "", "first": "", "last": "", "turns": 0, "model": "", "created": "", "parent": "", "goal": None}
    with open(path, "r", encoding="utf-8", errors="replace") as handle:
        for number, line in enumerate(handle):
            if number == 0:
                try:
                    header = json.loads(line)
                except ValueError:
                    return None
                if header.get("type") != "session":
                    return None
                info.update(id=header.get("id", ""), cwd=header.get("cwd", ""), created=header.get("timestamp", ""), parent=header.get("parentSession") or "")
                continue
            # Cheap prefilters keep multi-megabyte tool outputs from being parsed.
            head = line[:120]
            if '"type":"message"' in head and '"role":"user"' in line[:400]:
                try:
                    message = json.loads(line).get("message", {})
                except ValueError:
                    continue
                text = squash(user_text(message))
                if not text:
                    continue
                info["turns"] += 1
                info["last"] = text
                if not info["first"]:
                    info["first"] = text
            elif '"type":"session_info"' in head:
                try:
                    info["name"] = squash(json.loads(line).get("name") or "", 80)
                except ValueError:
                    pass
            elif '"type":"custom"' in head and '"customType":"goal-state"' in line[:300]:
                # pi-agent-goal keeps the session's goal; the last state written is the current one.
                try:
                    state = (json.loads(line).get("data") or {}).get("state") or {}
                except ValueError:
                    continue
                if state.get("objective"):
                    info["goal"] = {"objective": squash(state["objective"], 160), "status": state.get("status") or ""}
            elif '"type":"model_change"' in head:
                try:
                    info["model"] = json.loads(line).get("modelId") or info["model"]
                except ValueError:
                    pass
    return info


def is_subagent(info):
    return info["name"].startswith("subagent-")


def index():
    try:
        with open(CACHE, "r", encoding="utf-8") as handle:
            cache = json.load(handle)
    except (OSError, ValueError):
        cache = {}
    fresh, changed = {}, False
    try:
        projects = os.listdir(SESSIONS)
    except OSError:
        projects = []
    for project in projects:
        folder = os.path.join(SESSIONS, project)
        if not os.path.isdir(folder):
            continue
        for name in os.listdir(folder):
            if not name.endswith(".jsonl"):
                continue
            path = os.path.join(folder, name)
            try:
                stat = os.stat(path)
            except OSError:
                continue
            stamp = [stat.st_mtime, stat.st_size]
            hit = cache.get(path)
            if hit and hit.get("stamp") == stamp:
                fresh[path] = hit
                continue
            try:
                info = summarize(path)
            except OSError:
                continue
            if info is None:
                continue
            info["stamp"] = stamp
            info["modified"] = stat.st_mtime
            info["size"] = stat.st_size
            fresh[path] = info
            changed = True
    if changed or len(fresh) != len(cache):
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        temp = CACHE + ".tmp"
        with open(temp, "w", encoding="utf-8") as handle:
            json.dump(fresh, handle, ensure_ascii=False)
        os.replace(temp, CACHE)
    return [s for s in fresh.values() if s["turns"] > 0 and not is_subagent(s)]


def cmd_list(args):
    scope = args[0] if args else "all"
    cwd = os.path.realpath(args[1]) if len(args) > 1 else ""
    sessions = index()
    if scope == "here":
        def inside(s):
            c = s["cwd"].rstrip("/")
            return c == cwd or (cwd != HOME and c.startswith(cwd + "/"))
        sessions = [s for s in sessions if inside(s)]
    sessions.sort(key=lambda s: s["modified"], reverse=True)
    rows = [{k: s.get(k) for k in ("path", "id", "cwd", "name", "first", "last", "turns", "model", "modified", "parent", "goal")} for s in sessions]
    panes = live_panes()
    for row in rows:
        pane = panes.get(os.path.realpath(row["path"]))
        if pane:
            row["live"] = pane
    out({"sessions": rows, "home": HOME})


def herdr_call(method, params):
    """One request over herdr's socket (the CLI focuses panes only by direction); True on success."""
    endpoint = os.environ.get("HERDR_SOCKET_PATH")
    if not endpoint:
        return False
    try:
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(3)
            conn.connect(endpoint)
            conn.sendall((json.dumps({"id": f"resume-pi:{uuid.uuid4().hex[:8]}", "method": method, "params": params}) + "\n").encode())
            reply = json.loads(conn.makefile("r", encoding="utf-8").readline() or "{}")
    except (OSError, ValueError):
        return False
    return "result" in reply


def live_panes():
    """Session path -> the herdr pane running pi on it right now; empty outside herdr."""
    if not (os.environ.get("HERDR_ENV") and shutil.which("herdr")):
        return {}
    try:
        listed = subprocess.run(["herdr", "pane", "list"], capture_output=True, text=True, timeout=5)
        panes = json.loads(listed.stdout)["result"]["panes"]
    except (ValueError, KeyError, TypeError, subprocess.SubprocessError, OSError):
        return {}
    live = {}
    for pane in panes:
        session = pane.get("agent_session") or {}
        if pane.get("agent") == "pi" and session.get("kind") == "path" and session.get("value"):
            live[os.path.realpath(session["value"])] = {
                "pane": pane.get("pane_id", ""), "tab": pane.get("tab_id", ""),
                "label": pane.get("label") or "", "status": pane.get("agent_status") or "",
            }
    return live


# ---------------------------------------------------------------- preview


def cmd_preview(args):
    path = args[0]
    turns = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                if '"type":"message"' not in line[:120]:
                    continue
                role_zone = line[:400]
                if '"role":"user"' not in role_zone and '"role":"assistant"' not in role_zone:
                    continue
                try:
                    message = json.loads(line).get("message", {})
                except ValueError:
                    continue
                text = squash(user_text(message), 220)
                if text:
                    turns.append({"role": message.get("role"), "text": text})
                    turns = turns[-6:]
    except OSError as error:
        fail(str(error))
    out({"path": path, "turns": turns})


# ---------------------------------------------------------------- worktree


def git(cwd, *argv):
    result = subprocess.run(["git", "-C", cwd, *argv], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout).strip() or f"git {' '.join(argv)} failed")
    return result.stdout


def slugify(text):
    import unicodedata
    text = unicodedata.normalize("NFKD", text).lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:32] or "session"


def cmd_worktree(args):
    source = args[0]
    try:
        with open(source, "r", encoding="utf-8") as handle:
            lines = [line for line in handle.read().splitlines() if line.strip()]
        header = json.loads(lines[0])
        entries = [json.loads(line) for line in lines[1:]]
    except (OSError, ValueError, IndexError) as error:
        fail(f"Cannot read session: {error}")
    cwd = header.get("cwd") or ""
    if not os.path.isdir(cwd):
        fail(f"Session directory no longer exists: {cwd}")
    try:
        root = os.path.realpath(git(cwd, "rev-parse", "--show-toplevel").strip())
    except RuntimeError:
        fail(f"Not a git repository: {cwd}")
    try:
        common = os.path.realpath(git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir").strip())
        main = next(l[9:] for l in git(root, "worktree", "list", "--porcelain").splitlines() if l.startswith("worktree "))
        base = git(root, "rev-parse", "HEAD").strip()
        dirty = bool(git(root, "status", "--porcelain").strip())
    except (RuntimeError, StopIteration) as error:
        fail(str(error))

    info = summarize(source) or {}
    title = info.get("name") or info.get("first") or "session"
    topic = f"{slugify(title)}-{uuid.uuid4().hex[:8]}"
    branch = f"pi/{topic}"
    storage = os.path.join(os.path.dirname(main), ".pi-worktrees", f"{os.path.basename(main)}-{hashlib.sha256(common.encode()).hexdigest()[:8]}")
    path = os.path.join(storage, topic)
    os.makedirs(storage, exist_ok=True)
    try:
        git(root, "-c", f"core.hooksPath={os.devnull}", "worktree", "add", "-b", branch, path, base)
    except RuntimeError as error:
        fail(str(error))
    rel = os.path.relpath(os.path.realpath(cwd), root)
    new_cwd = os.path.normpath(os.path.join(path, rel))
    if not os.path.isdir(new_cwd):
        new_cwd = path

    now = datetime.now(timezone.utc)
    stamp = now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
    session_id = uuid7()
    folder = os.path.join(SESSIONS, encode_dir(new_cwd))
    os.makedirs(folder, exist_ok=True)
    child = os.path.join(folder, f"{stamp.replace(':', '-').replace('.', '-')}_{session_id}.jsonl")

    version = header.get("version", 1)
    new_header = {"type": "session", "version": version, "id": session_id, "timestamp": stamp, "cwd": new_cwd, "parentSession": source}
    rows = [new_header, *entries]
    leaf = entries[-1].get("id") if entries and version >= 2 else None
    if leaf:
        def entry_id():
            return uuid.uuid4().hex[:8]
        name_id, note_id = entry_id(), entry_id()
        rows.append({"type": "session_info", "id": name_id, "parentId": leaf, "timestamp": stamp, "name": f"{squash(title, 60)} · {branch}"})
        note = "\n".join([
            "This conversation continues in an isolated Git worktree.",
            f"Working directory: {new_cwd}",
            f"Branch: {branch}",
            f"Base commit: {base}",
            f"Previous directory: {cwd}",
            "Uncommitted changes in the previous directory were not copied." if dirty else "The previous directory had no uncommitted changes.",
            "Prior absolute paths and tool output refer to the previous directory. Recheck the current files before acting. Ignored files were not copied; dependencies were not installed.",
        ])
        rows.append({"type": "custom_message", "id": note_id, "parentId": name_id, "timestamp": stamp, "customType": "resume-pi-worktree", "content": note, "display": True,
                     "details": {"parent": source, "cwd": new_cwd, "root": path, "branch": branch, "base": base}})
    with open(child, "x", encoding="utf-8") as handle:
        handle.write("\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows) + "\n")
    os.chmod(child, 0o600)
    out({"cwd": new_cwd, "session": child, "branch": branch, "root": path, "dirty": dirty, "title": title})


# ---------------------------------------------------------------- launch


def open_terminal(cwd, command, label):
    """Run `command` in `cwd` in a new herdr tab, tmux window or terminal; how it went, or None."""
    if os.environ.get("HERDR_ENV") and shutil.which("herdr"):
        try:
            created = subprocess.run(["herdr", "tab", "create", "--cwd", cwd, "--label", label, "--focus"], capture_output=True, text=True, timeout=10)
            pane = json.loads(created.stdout)["result"]["root_pane"]["pane_id"]
            subprocess.run(["herdr", "pane", "run", pane, command], capture_output=True, text=True, timeout=10, check=True)
            return "herdr"
        except (ValueError, KeyError, subprocess.SubprocessError, OSError):
            pass
    if os.environ.get("TMUX") and shutil.which("tmux"):
        result = subprocess.run(["tmux", "new-window", "-c", cwd, "-n", label, command], capture_output=True, text=True)
        if result.returncode == 0:
            return "tmux"
    terminal = shutil.which("xdg-terminal-exec")
    if terminal:
        subprocess.Popen([terminal, f"--dir={cwd}", "--", "sh", "-lc", command], cwd=cwd, start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return "terminal"
    return None


def cmd_launch(args):
    """launch <cwd> <session> [label] [--split]: pi on the session; --split beside the caller's pane."""
    beside = "--split" in args
    args = [a for a in args if a != "--split"]
    cwd, session, label = args[0], args[1], (args[2] if len(args) > 2 else "pi")
    command = f"pi --session {shlex.quote(session)}"
    # Already open in a herdr pane: go there instead of starting a second pi on the same file.
    open_in = live_panes().get(os.path.realpath(session))
    if open_in and herdr_call("tab.focus", {"tab_id": open_in["tab"]}) and herdr_call("pane.focus", {"pane_id": open_in["pane"]}):
        out({"via": "herdr-focus", "command": command, "pane": open_in["pane"]})
        return
    via = "herdr-split" if beside and split_right(cwd, command) else open_terminal(cwd, command, squash(label, 24))
    out({"via": via or "none", "command": command if via else f"cd {shlex.quote(cwd)} && {command}"})


# ---------------------------------------------------------------- claude elsewhere
#
# A session from another project is taken over by a Claude started in its folder:
# `launch-claude` leaves a one-shot note naming it, the new Claude's `pending`
# reads and deletes it, so a later /clear or --resume does not take it over again.

PENDING = os.path.join(os.path.dirname(CACHE), "pending")


def split_right(cwd, command):
    """Run `command` in a herdr pane split off to the right of the caller's own; True if it did."""
    pane = os.environ.get("HERDR_PANE_ID")
    if not (pane and os.environ.get("HERDR_ENV") and shutil.which("herdr")):
        return False
    try:
        made = subprocess.run(["herdr", "pane", "split", pane, "--direction", "right", "--cwd", cwd, "--focus"],
                              capture_output=True, text=True, timeout=10)
        new = json.loads(made.stdout)["result"]["pane"]["pane_id"]
        subprocess.run(["herdr", "pane", "run", new, command], capture_output=True, text=True, timeout=10, check=True)
        return True
    except (ValueError, KeyError, subprocess.SubprocessError, OSError):
        return False


def cmd_launch_claude(args):
    """launch-claude <cwd> <session> [label] [--split]: --split opens beside the caller's herdr pane."""
    beside = "--split" in args
    args = [a for a in args if a != "--split"]
    cwd, session, label = args[0], args[1], (args[2] if len(args) > 2 else "claude")
    os.makedirs(PENDING, exist_ok=True)
    for name in os.listdir(PENDING):
        # A note nobody ran within a day was left behind (a copied command never pasted).
        stale = os.path.join(PENDING, name)
        try:
            if time.time() - os.stat(stale).st_mtime > 86400:
                os.remove(stale)
        except OSError:
            pass
    # The note's whole path rides along: the new terminal's environment may place caches elsewhere.
    note = os.path.join(PENDING, uuid.uuid4().hex[:12] + ".json")
    with open(note, "w", encoding="utf-8") as handle:
        json.dump({"session": session}, handle)
    command = f"RESUME_PI_PENDING={shlex.quote(note)} claude"
    via = "herdr-split" if beside and split_right(cwd, command) else open_terminal(cwd, command, squash(label, 24))
    if not via:
        # Nowhere to start it: the caller takes over in place, and nobody will read the note.
        os.remove(note)
    out({"via": via or "none", "command": command})


def cmd_pending(args):
    """The session this Claude was started to take over, once; {} for any other start."""
    note = os.environ.get("RESUME_PI_PENDING", "")
    if not re.fullmatch(r".*/resume-pi/pending/[0-9a-f]{12}\.json", note) or not os.path.exists(note):
        out({})
        return
    try:
        with open(note, encoding="utf-8") as handle:
            session = json.load(handle).get("session") or ""
        os.remove(note)
    except (OSError, ValueError):
        out({})
        return
    info = summarize(session) if os.path.exists(session) else None
    out({"session": {k: info.get(k) for k in ("path", "id", "cwd", "name", "first", "last", "turns", "model", "parent", "goal")}} if info else {})


# ---------------------------------------------------------------- claude bridge
#
# `context` turns a pi session's active branch into the SessionMessage list a
# Claude Code `session.compact` hook hands back; `append` writes Claude's turns
# onto the same branch, so pi (or a later Claude) resumes where Claude stopped.

RESULT_MAX = 20_000
CONTEXT_MAX = 3_500_000  # stay under $.process.run's 4 MiB stdout
REMINDER = re.compile(r"<(system-reminder|local-command-[\w-]+)>.*?</\1>", re.S)
SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# pi tool name -> (Claude tool name, pi arg -> Claude arg); used both ways.
TOOLS = {
    "bash": ("Bash", {"command": "command"}),
    "read": ("Read", {"path": "file_path", "offset": "offset", "limit": "limit"}),
    "write": ("Write", {"path": "file_path", "content": "content"}),
    "edit": ("Edit", {"path": "file_path", "oldText": "old_string", "newText": "new_string"}),
}
TOOLS_BACK = {claude: (pi, {v: k for k, v in args.items()}) for pi, (claude, args) in TOOLS.items()}
# Claude args that change nothing pi would do: arg -> the values it may be dropped at (None: any).
INERT = {"Bash": {"description": None}, "Edit": {"replace_all": (False,)}}


def map_tool(name, args, table):
    """Rename a call for the other agent; a call whose args don't all map stays as it was."""
    hit = table.get(name)
    if not hit or not isinstance(args, dict):
        return name, args
    inert = INERT.get(name, {})
    kept = {k: v for k, v in args.items() if not (k in inert and (inert[k] is None or v in inert[k]))}
    if not set(kept) <= set(hit[1]):
        return name, args
    return hit[0], {hit[1][k]: v for k, v in kept.items()}


def read_session(path):
    with open(path, "r", encoding="utf-8") as handle:
        rows = [json.loads(line) for line in handle if line.strip()]
    if not rows or rows[0].get("type") != "session":
        raise ValueError("not a pi session file")
    return rows[0], rows[1:]


def active_branch(entries):
    """pi's leaf is the last entry; walk parents to the root, honouring the latest compaction."""
    by_id = {e.get("id"): e for e in entries}
    branch, node = [], entries[-1] if entries else None
    while node is not None:
        branch.append(node)
        node = by_id.get(node.get("parentId"))
    branch.reverse()
    cut = max((i for i, e in enumerate(branch) if e.get("type") == "compaction"), default=None)
    if cut is None:
        return branch
    comp = branch[cut]
    kept = next((i for i, e in enumerate(branch[:cut]) if e.get("id") == comp.get("firstKeptEntryId")), cut)
    before = [e for e in branch[kept:cut] if not (e.get("type") == "message" and e["message"].get("role") == "system")]
    return [comp, *before, *branch[cut + 1:]]


def block_text(content):
    if isinstance(content, str):
        return content
    parts = []
    for b in content or []:
        if not isinstance(b, dict):
            continue
        if b.get("type") == "text":
            parts.append(b.get("text", ""))
        elif b.get("type") == "image":
            parts.append("[image omitted]")
    return "\n".join(p for p in parts if p)


def clip(text, limit=RESULT_MAX):
    return text if len(text) <= limit else text[:limit] + f"\n[… {len(text) - limit} characters cut by resume-pi]"


def safe_id(raw, ids):
    if raw in ids:
        return ids[raw]
    ids[raw] = raw if SAFE_ID.match(raw or "") else "toolu_pi_" + hashlib.sha1((raw or "").encode()).hexdigest()[:20]
    return ids[raw]


def to_claude(branch):
    """pi entries -> [{role, text, toolUses, toolResults}], thinking dropped, tool calls paired."""
    edits = {e["targetId"]: e.get("replacement") for e in branch if e.get("type") == "context_edit"}
    ids, out_msgs = {}, []

    def push(role, text="", uses=(), results=()):
        out_msgs.append({"role": role, "text": text, "toolUses": list(uses), "toolResults": list(results)})

    for e in branch:
        kind = e.get("type")
        if kind == "compaction":
            push("user", "The earlier part of this conversation was compacted. Summary:\n\n" + (e.get("summary") or ""))
        elif kind == "branch_summary":
            push("user", "Summary of a branch explored and abandoned earlier:\n\n" + (e.get("summary") or ""))
        elif kind == "custom_message":
            push("user", f"<{e.get('customType', 'note')}>\n{block_text(e.get('content'))}\n</{e.get('customType', 'note')}>")
        elif kind == "message":
            if e.get("id") in edits and edits[e["id"]] is None:
                continue
            m = dict(e["message"])
            if e.get("id") in edits:
                m["content"] = edits[e["id"]]
            role = m.get("role")
            if role == "user":
                push("user", block_text(m.get("content")))
            elif role == "assistant":
                blocks = m.get("content") if isinstance(m.get("content"), list) else []
                text = "\n".join(b.get("text", "") for b in blocks if b.get("type") == "text")
                uses = []
                for b in blocks:
                    if b.get("type") == "toolCall":
                        name, args = map_tool(b.get("name", "tool"), b.get("arguments") or {}, TOOLS)
                        uses.append({"tool_use_id": safe_id(b.get("id"), ids), "tool": name, "input": args})
                if text or uses:
                    push("assistant", text, uses)
            elif role == "toolResult":
                push("user", results=[{"tool_use_id": safe_id(m.get("toolCallId"), ids),
                                       "text": clip(block_text(m.get("content"))) or "(no output)",
                                       "isError": bool(m.get("isError"))}])
            elif role == "bashExecution" and not m.get("excludeFromContext"):
                push("user", f"I ran `{m.get('command', '')}`:\n{clip(m.get('output') or '')}")
            elif role == "custom" and m.get("content"):
                push("user", block_text(m.get("content")))

    # Merge same-role neighbours, pair every tool call with a result, drop orphans.
    merged = []
    for msg in out_msgs:
        if merged and merged[-1]["role"] == msg["role"] and not (msg["role"] == "assistant" and merged[-1]["toolUses"]):
            last = merged[-1]
            last["text"] = "\n\n".join(t for t in (last["text"], msg["text"]) if t)
            last["toolUses"] += msg["toolUses"]
            last["toolResults"] += msg["toolResults"]
        else:
            merged.append(msg)
    final = []
    for i, msg in enumerate(merged):
        if msg["role"] == "user":
            asked = {u["tool_use_id"] for u in (final[-1]["toolUses"] if final and final[-1]["role"] == "assistant" else [])}
            msg["toolResults"] = [r for r in msg["toolResults"] if r["tool_use_id"] in asked]
            if not msg["text"] and not msg["toolResults"]:
                continue
        final.append(msg)
        if msg["role"] == "assistant" and msg["toolUses"]:
            nxt = merged[i + 1] if i + 1 < len(merged) else None
            have = {r["tool_use_id"] for r in (nxt["toolResults"] if nxt and nxt["role"] == "user" else [])}
            missing = [{"tool_use_id": u["tool_use_id"], "text": "(no result was recorded)", "isError": True}
                       for u in msg["toolUses"] if u["tool_use_id"] not in have]
            if missing:
                if nxt and nxt["role"] == "user":
                    nxt["toolResults"] = missing + nxt["toolResults"]
                else:
                    final.append({"role": "user", "text": "", "toolUses": [], "toolResults": missing})
    for msg in final:
        if not msg["toolResults"]:
            del msg["toolResults"]
    return final


def weigh(msg):
    """Tokens a message may cost, guessed high: 1.5 characters a token (CJK-heavy pi sessions run ~1.8)."""
    size = len(msg.get("text") or "")
    size += sum(len(json.dumps(u.get("input"), ensure_ascii=False)) for u in msg.get("toolUses") or [])
    size += sum(len(r.get("text") or "") for r in msg.get("toolResults") or [])
    return size / 1.5


COMPACTED = "The earlier part of this conversation was compacted. Summary:"


def fit(messages, budget):
    """Keep the newest messages within `budget` tokens and one helper reply, starting on a plain
    user prompt; say at the top how many older ones were left out. pi's compaction summary, the
    first message when there is one, stays: it is what the dropped part came to.

    Returns the messages kept and how many were left out."""
    head = messages[0] if messages and (messages[0].get("text") or "").startswith(COMPACTED) else None
    if head:
        rest, dropped = fit(messages[1:], budget - weigh(head))
        if not dropped:
            return messages, 0
        merged = dict(rest[0]) if rest else {"role": "user", "text": "", "toolUses": []}
        merged["text"] = f"{head['text']}\n\n{merged['text']}".strip()
        return [merged] + rest[1:], dropped
    start, total = len(messages), 0
    while start > 0 and total + weigh(messages[start - 1]) <= budget:
        start -= 1
        total += weigh(messages[start])
    while start < len(messages) and len(json.dumps(messages[start:], ensure_ascii=False)) > CONTEXT_MAX:
        start += max(1, (len(messages) - start) // 8)
    while start < len(messages) and (messages[start]["role"] != "user" or messages[start].get("toolResults")):
        start += 1
    if start == 0:
        return messages, 0
    kept = [dict(m) for m in messages[start:]]
    if kept:
        note = f"[resume-pi] The {start} oldest messages of this pi session were left out to fit Claude's context window."
        kept[0]["text"] = f"{note}\n\n{kept[0]['text']}".strip()
    return kept, start


def cmd_context(args):
    path = args[0]
    try:
        header, entries = read_session(path)
    except (OSError, ValueError) as error:
        fail(f"Cannot read session: {error}")
    messages = to_claude(active_branch(entries))
    if not messages:
        fail("This session has no conversation to take over")
    # args[1]: the tokens Claude can take; without it only the reply's size bounds the context.
    messages, dropped = fit(messages, float(args[1]) if len(args) > 1 else float("inf"))
    if not messages:
        fail("Not even the latest turn of this session fits Claude's context window")
    info = summarize(path) or {}
    out({"path": path, "cwd": header.get("cwd", ""), "leaf": entries[-1].get("id") if entries else None,
         "title": info.get("name") or info.get("first") or "", "messages": messages, "dropped": dropped})


def cmd_info(args):
    """One session's index row (cwd, name, turns, …), read afresh."""
    info = summarize(args[0]) if os.path.exists(args[0]) else None
    if not info:
        fail("No pi session at that path")
    out({k: info.get(k) for k in ("path", "id", "cwd", "name", "first", "last", "turns", "model", "parent", "goal")})


def cmd_leaf(args):
    """The id of the session file's last entry, read from its tail: a check before each prompt."""
    try:
        with open(args[0], "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - 65536))
            lines = [line for line in handle.read().splitlines() if line.strip()]
        out({"leaf": json.loads(lines[-1]).get("id") if lines else None})
    except (OSError, ValueError) as error:
        fail(f"Cannot read session: {error}")


def entry_id(taken):
    while True:
        value = uuid.uuid4().hex[:8]
        if value not in taken:
            taken.add(value)
            return value


def iso_now():
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z", int(now.timestamp() * 1000)


def to_pi(messages, model):
    """Claude SessionMessages -> pi message bodies (no ids yet), thinking never present."""
    bodies = []
    for msg in messages:
        text = REMINDER.sub("", msg.get("text") or "").strip()
        if msg.get("role") == "user":
            if text:
                bodies.append({"role": "user", "content": [{"type": "text", "text": text}]})
            continue
        calls, results = [], []
        for use in msg.get("toolUses") or []:
            name, args = map_tool(use.get("tool", "tool"), use.get("input") or {}, TOOLS_BACK)
            calls.append({"type": "toolCall", "id": use.get("tool_use_id"), "name": name, "arguments": args})
            if use.get("text") is not None:
                results.append({"role": "toolResult", "toolCallId": use.get("tool_use_id"), "toolName": name,
                                "content": [{"type": "text", "text": use.get("text") or ""}], "isError": bool(use.get("isError"))})
        content = ([{"type": "text", "text": text}] if text else []) + calls
        if not content:
            continue
        bodies.append({"role": "assistant", "content": content, "api": "anthropic-messages", "provider": "anthropic",
                       "model": model, "stopReason": "toolUse" if calls else "stop",
                       "usage": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0,
                                 "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}}})
        bodies.extend(results)
    return bodies


WORK = "resume-pi-claude-work"
# Separates the person's own session name from the badge this mod keeps after it.
BADGE = " ⇄ "
EDITS = {"write", "edit", "Write", "Edit", "NotebookEdit"}


def tally(bodies, before):
    """Claude's work so far: prompts it answered, tool calls, files it wrote or edited."""
    work = {"turns": 0, "tools": 0, "files": [], **(before or {})}
    files = set(work["files"])
    for body in bodies:
        if body["role"] == "user":
            work["turns"] += 1
        for block in body.get("content") or []:
            if isinstance(block, dict) and block.get("type") == "toolCall":
                work["tools"] += 1
                args = block.get("arguments") or {}
                target = args.get("path") or args.get("file_path") or args.get("notebook_path")
                if block.get("name") in EDITS and target:
                    files.add(target)
    work["files"] = sorted(files)
    return work


def named(entries, work):
    """The session's name with the badge renewed: the person's own name, else its first prompt."""
    name = next((e.get("name") or "" for e in reversed(entries) if e.get("type") == "session_info"), "")
    base = name.split(BADGE)[0] if name else ""
    if not base:
        first = next((e for e in entries if e.get("type") == "message" and e["message"].get("role") == "user"), None)
        base = squash(user_text(first["message"]), 40) if first else ""
    mark = badge(work)
    return f"{base}{BADGE}{mark}" if mark else base


def badge(work):
    """How much Claude did, short enough to sit after a session name."""
    files = len(work["files"])
    return f"claude*{work['turns']}t" + (f"*{files}f" if files else "")


def cmd_append(args):
    """stdin: {"messages": [...SessionMessage], "model": str, "note": {...}?, "leaf": str?}; appends to the pi leaf.

    With `leaf`, nothing is appended unless the file still ends there; the reply says `moved`.
    """
    path = args[0]
    try:
        payload = json.load(sys.stdin)
        _, entries = read_session(path)
    except (OSError, ValueError) as error:
        fail(f"Cannot append to session: {error}")
    taken = {e.get("id") for e in entries}
    parent = entries[-1].get("id") if entries else None
    # Someone else (pi, another Claude) continued the session: appending would chain unseen turns.
    if payload.get("leaf") and payload["leaf"] != parent:
        out({"appended": 0, "leaf": parent, "moved": True})
        return
    rows = []
    if payload.get("note"):
        stamp, _ = iso_now()
        rows.append({"type": "custom", "customType": "resume-pi-claude", "data": payload["note"],
                     "id": entry_id(taken), "parentId": parent, "timestamp": stamp})
        parent = rows[-1]["id"]
    for body in to_pi(payload.get("messages") or [], payload.get("model") or "claude"):
        stamp, millis = iso_now()
        rows.append({"type": "message", "id": entry_id(taken), "parentId": parent, "timestamp": stamp,
                     "message": {**body, "timestamp": millis}})
        parent = rows[-1]["id"]
    bodies = [r["message"] for r in rows if r["type"] == "message"]
    if bodies:
        # Running totals of Claude's work, and a name that shows them in pi's picker and this pane.
        work = tally(bodies, next((e.get("data") for e in reversed(entries) if e.get("customType") == WORK), None))
        stamp, _ = iso_now()
        rows.append({"type": "custom", "customType": WORK, "data": work,
                     "id": entry_id(taken), "parentId": parent, "timestamp": stamp})
        rows.append({"type": "session_info", "name": named(entries, work),
                     "id": entry_id(taken), "parentId": rows[-1]["id"], "timestamp": stamp})
        parent = rows[-1]["id"]
    # pi resumes on the last assistant's model, which it lacks for Claude's: hand it back its own.
    switch = next((e for e in reversed(entries) if e.get("type") == "model_change"), None)
    if switch and any(r.get("message", {}).get("role") == "assistant" for r in rows):
        stamp, _ = iso_now()
        rows.append({"type": "model_change", "id": entry_id(taken), "parentId": parent, "timestamp": stamp,
                     "provider": switch.get("provider"), "modelId": switch.get("modelId")})
        parent = rows[-1]["id"]
    if rows:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write("".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows))
    out({"appended": len(rows), "leaf": parent})


COMMANDS = {"list": cmd_list, "preview": cmd_preview, "worktree": cmd_worktree, "launch": cmd_launch,
            "launch-claude": cmd_launch_claude, "pending": cmd_pending, "leaf": cmd_leaf, "info": cmd_info, "context": cmd_context, "append": cmd_append}

if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
        fail("usage: pi_sessions.py list|preview|worktree|launch|launch-claude|pending|leaf|info|context|append ...")
    COMMANDS[sys.argv[1]](sys.argv[2:])
