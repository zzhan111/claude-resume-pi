"""Unit tests for scripts/pi_sessions.py: python3 -I tests/test_pi_sessions.py"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, "..", "scripts", "pi_sessions.py")
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
import pi_sessions as pi  # noqa: E402

USAGE = {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "totalTokens": 0,
         "cost": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0}}


def session_file(folder, name=None):
    """A small pi session: header, model, one user turn and pi's answer."""
    rows = [
        {"type": "session", "version": 3, "id": "s1", "timestamp": "2026-10-01T00:00:00.000Z", "cwd": folder},
        {"type": "model_change", "id": "m1", "parentId": None, "timestamp": "t", "provider": "openai-codex", "modelId": "gpt-5.6-luna"},
        {"type": "message", "id": "u1", "parentId": "m1", "timestamp": "t",
         "message": {"role": "user", "content": [{"type": "text", "text": "find the config"}], "timestamp": 1}},
        {"type": "message", "id": "a1", "parentId": "u1", "timestamp": "t",
         "message": {"role": "assistant", "content": [{"type": "text", "text": "here"}], "provider": "openai-codex",
                     "model": "gpt-5.6-luna", "usage": USAGE, "stopReason": "stop", "timestamp": 2}},
    ]
    if name:
        rows.append({"type": "session_info", "id": "n1", "parentId": "a1", "timestamp": "t", "name": name})
    path = os.path.join(folder, "s.jsonl")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("".join(json.dumps(r, separators=(",", ":")) + "\n" for r in rows))
    return path


def append(path, payload):
    run = subprocess.run([sys.executable, "-I", SCRIPT, "append", path], input=json.dumps(payload),
                         capture_output=True, text=True, check=True)
    return json.loads(run.stdout)


def rows_of(path):
    with open(path, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle]


TURN = {"model": "claude-haiku-5-5", "messages": [
    {"role": "user", "text": "fix it", "toolUses": []},
    {"role": "assistant", "text": "", "toolUses": [
        {"tool_use_id": "t1", "tool": "Edit", "input": {"file_path": "/w/a", "old_string": "1", "new_string": "2", "replace_all": False}, "text": "ok"},
        {"tool_use_id": "t2", "tool": "Bash", "input": {"command": "ls", "description": "list"}, "text": "a"},
    ]},
    {"role": "assistant", "text": "done", "toolUses": []},
]}


class MapTool(unittest.TestCase):
    def test_inert_claude_args_do_not_block_the_mapping(self):
        self.assertEqual(pi.map_tool("Bash", {"command": "ls", "description": "d"}, pi.TOOLS_BACK), ("bash", {"command": "ls"}))
        self.assertEqual(pi.map_tool("Edit", {"file_path": "/f", "old_string": "a", "new_string": "b", "replace_all": False}, pi.TOOLS_BACK),
                         ("edit", {"path": "/f", "oldText": "a", "newText": "b"}))

    def test_calls_pi_cannot_express_stay_as_they_were(self):
        call = {"file_path": "/f", "old_string": "a", "new_string": "b", "replace_all": True}
        self.assertEqual(pi.map_tool("Edit", call, pi.TOOLS_BACK), ("Edit", call))
        call = {"command": "x", "run_in_background": True}
        self.assertEqual(pi.map_tool("Bash", call, pi.TOOLS_BACK), ("Bash", call))
        self.assertEqual(pi.map_tool("Grep", {"pattern": "x"}, pi.TOOLS_BACK), ("Grep", {"pattern": "x"}))

    def test_pi_calls_map_to_claude(self):
        self.assertEqual(pi.map_tool("read", {"path": "/f"}, pi.TOOLS), ("Read", {"file_path": "/f"}))


class Badge(unittest.TestCase):
    def test_files_are_left_out_when_none_changed(self):
        self.assertEqual(pi.badge({"turns": 4, "tools": 0, "files": []}), "claude*4t")
        self.assertEqual(pi.badge({"turns": 4, "tools": 3, "files": ["/a", "/b"]}), "claude*4t*2f")

    def test_tally_adds_to_what_came_before(self):
        bodies = pi.to_pi(TURN["messages"], "m")
        work = pi.tally(bodies, {"turns": 2, "tools": 1, "files": ["/w/a"]})
        self.assertEqual(work, {"turns": 3, "tools": 3, "files": ["/w/a"]})


class Summarize(unittest.TestCase):
    def test_the_last_goal_state_is_the_sessions_goal(self):
        with tempfile.TemporaryDirectory() as folder:
            path = session_file(folder)
            with open(path, "a", encoding="utf-8") as handle:
                for status in ("active", "complete"):
                    row = {"type": "custom", "customType": "goal-state", "id": status, "parentId": "a1", "timestamp": "t",
                           "data": {"action": "update", "state": {"objective": "ship the plugin", "status": status}}}
                    handle.write(json.dumps(row, separators=(",", ":")) + "\n")
            self.assertEqual(pi.summarize(path)["goal"], {"objective": "ship the plugin", "status": "complete"})

    def test_sessions_without_a_goal_have_none(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertIsNone(pi.summarize(session_file(folder))["goal"])


class Fit(unittest.TestCase):
    CONVO = [
        {"role": "user", "text": "a" * 300, "toolUses": []},
        {"role": "assistant", "text": "", "toolUses": [{"tool_use_id": "t1", "tool": "Bash", "input": {"command": "ls"}}]},
        {"role": "user", "text": "", "toolUses": [], "toolResults": [{"tool_use_id": "t1", "text": "b" * 300}]},
        {"role": "assistant", "text": "c" * 300, "toolUses": []},
        {"role": "user", "text": "latest", "toolUses": []},
        {"role": "assistant", "text": "done", "toolUses": []},
    ]

    def test_everything_fits_without_a_budget(self):
        self.assertEqual(pi.fit(self.CONVO, float("inf")), (self.CONVO, 0))

    def test_the_oldest_go_first_and_the_rest_starts_on_a_prompt(self):
        kept, dropped = pi.fit(self.CONVO, 250)
        self.assertEqual(dropped, 4)
        self.assertEqual([m["role"] for m in kept], ["user", "assistant"])
        self.assertTrue(kept[0]["text"].startswith("[resume-pi] The 4 oldest messages"))
        self.assertTrue(kept[0]["text"].endswith("latest"))

    def test_a_tool_result_never_opens_the_kept_part(self):
        # A budget that would cut between a call and its result moves on to the next prompt.
        kept, _ = pi.fit(self.CONVO, 450)
        self.assertFalse(kept[0].get("toolResults"))
        self.assertEqual(kept[0]["role"], "user")

    def test_pis_compaction_summary_stays_ahead_of_the_note(self):
        summary = {"role": "user", "text": pi.COMPACTED + "\n\nthe goal", "toolUses": []}
        kept, dropped = pi.fit([summary] + self.CONVO, 300)
        self.assertEqual(dropped, 4)
        self.assertTrue(kept[0]["text"].startswith(pi.COMPACTED))
        self.assertIn("[resume-pi] The 4 oldest messages", kept[0]["text"])
        self.assertTrue(kept[0]["text"].endswith("latest"))
        self.assertEqual(pi.fit([summary] + self.CONVO, float("inf"))[0][0], summary)

    def test_the_input_is_left_untouched(self):
        before = json.dumps(self.CONVO)
        pi.fit(self.CONVO, 250)
        self.assertEqual(json.dumps(self.CONVO), before)


class Pending(unittest.TestCase):
    def run_pending(self, note):
        env = {**os.environ, "RESUME_PI_PENDING": note}
        run = subprocess.run([sys.executable, "-I", SCRIPT, "pending"], capture_output=True, text=True, env=env, check=True)
        return json.loads(run.stdout)

    def test_the_note_is_taken_once(self):
        with tempfile.TemporaryDirectory() as folder:
            session = session_file(folder)
            pending = os.path.join(folder, "resume-pi", "pending")
            os.makedirs(pending)
            note = os.path.join(pending, "0123456789ab.json")
            with open(note, "w", encoding="utf-8") as handle:
                json.dump({"session": session}, handle)
            self.assertEqual(self.run_pending(note)["session"]["path"], session)
            self.assertEqual(self.run_pending(note), {})

    def test_other_paths_are_not_read(self):
        with tempfile.TemporaryDirectory() as folder:
            stray = os.path.join(folder, "note.json")
            with open(stray, "w", encoding="utf-8") as handle:
                json.dump({"session": session_file(folder)}, handle)
            self.assertEqual(self.run_pending(stray), {})
            self.assertTrue(os.path.exists(stray))


class Append(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def test_turns_chain_onto_the_leaf_and_end_on_pis_model(self):
        path = session_file(self.dir.name)
        reply = append(path, TURN)
        rows = rows_of(path)
        for before, row in zip(rows[1:], rows[2:]):
            self.assertEqual(row["parentId"], before["id"])
        self.assertEqual(rows[-1]["type"], "model_change")
        self.assertEqual((rows[-1]["provider"], rows[-1]["modelId"]), ("openai-codex", "gpt-5.6-luna"))
        self.assertEqual(reply["leaf"], rows[-1]["id"])

    def test_every_assistant_message_carries_usage(self):
        # pi's interactive view reads usage.input from each assistant message and crashes without it.
        path = session_file(self.dir.name)
        append(path, TURN)
        for row in rows_of(path):
            message = row.get("message") or {}
            if message.get("role") == "assistant":
                self.assertIn("input", message.get("usage") or {}, row["id"])

    def test_the_badge_follows_the_name_set_in_pi(self):
        path = session_file(self.dir.name, name="herdr config")
        append(path, TURN)
        names = [r["name"] for r in rows_of(path) if r["type"] == "session_info"]
        self.assertEqual(names[-1], "herdr config ⇄ claude*1t*1f")
        append(path, TURN)
        names = [r["name"] for r in rows_of(path) if r["type"] == "session_info"]
        self.assertEqual(names[-1], "herdr config ⇄ claude*2t*1f")

    def test_unnamed_sessions_are_named_after_their_first_prompt(self):
        path = session_file(self.dir.name)
        append(path, TURN)
        names = [r["name"] for r in rows_of(path) if r["type"] == "session_info"]
        self.assertEqual(names[-1], "find the config ⇄ claude*1t*1f")

    def test_nothing_is_appended_once_the_file_moved_past_the_leaf(self):
        path = session_file(self.dir.name)
        before = rows_of(path)
        reply = append(path, {**TURN, "leaf": "u1"})
        self.assertTrue(reply.get("moved"))
        self.assertEqual(reply["leaf"], "a1")
        self.assertEqual(rows_of(path), before)

    def test_the_matching_leaf_appends(self):
        path = session_file(self.dir.name)
        reply = append(path, {**TURN, "leaf": "a1"})
        self.assertFalse(reply.get("moved"))
        self.assertGreater(reply["appended"], 0)


class RoundTrip(unittest.TestCase):
    """Claude takes over, writes back, pi goes on, Claude takes over again: what does it read?"""

    def context(self, path):
        run = subprocess.run([sys.executable, "-I", SCRIPT, "context", path], capture_output=True, text=True, check=True)
        return json.loads(run.stdout)

    def test_claudes_tools_come_back_as_claudes_and_pis_turn_follows(self):
        with tempfile.TemporaryDirectory() as folder:
            path = session_file(folder)
            first = self.context(path)
            wrote = append(path, {**TURN, "leaf": first["leaf"]})
            with open(path, "a", encoding="utf-8") as handle:
                for row in (
                    {"type": "message", "id": "pu", "parentId": wrote["leaf"], "timestamp": "t",
                     "message": {"role": "user", "content": [{"type": "text", "text": "pi again"}], "timestamp": 3}},
                    {"type": "message", "id": "pa", "parentId": "pu", "timestamp": "t",
                     "message": {"role": "assistant", "content": [{"type": "text", "text": "pi answers"}], "provider": "openai-codex",
                                 "model": "gpt-5.6-luna", "usage": USAGE, "stopReason": "stop", "timestamp": 4}},
                ):
                    handle.write(json.dumps(row, separators=(",", ":")) + "\n")
            again = self.context(path)
            self.assertEqual(again["leaf"], "pa")
            texts = [m["text"] for m in again["messages"]]
            self.assertEqual(texts[0], "find the config")
            self.assertIn("fix it", texts)
            self.assertEqual(texts[-2:], ["pi again", "pi answers"])
            uses = [u for m in again["messages"] for u in m["toolUses"]]
            self.assertEqual([(u["tool"], sorted(u["input"])) for u in uses],
                             [("Edit", ["file_path", "new_string", "old_string"]), ("Bash", ["command"])])
            # Every call is answered, and none of write-back's bookkeeping reads as conversation.
            asked = {u["tool_use_id"] for u in uses}
            answered = {r["tool_use_id"] for m in again["messages"] for r in m.get("toolResults") or []}
            self.assertEqual(asked, answered)
            self.assertFalse(any("resume-pi-claude" in t or "claude*" in t for t in texts))


if __name__ == "__main__":
    unittest.main()
