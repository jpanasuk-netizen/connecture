"""Regression tests for the bus reply worker (no network calls)."""
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

spec = importlib.util.spec_from_file_location("inbox_reply", Path(__file__).with_name("inbox-reply.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class InboxReplyTests(unittest.TestCase):
    def test_history_requires_the_actual_seat(self):
        frame = {"from":"desk", "to":"leo", "id":77, "text":"Work history request from Jeremy. Reply here only."}
        with patch.object(worker.sys, "stdin", io.StringIO(json.dumps(frame))), patch.object(worker, "ask_model") as ask, patch.object(worker, "bus_post") as post:
            worker.main()
            ask.assert_not_called()
            post.assert_not_called()

    def exchange(self, response=None, error=None, usage=None, expected_tokens=None, **env):
        message = {"from": "Leo", "to": "Muse", "id": 47, "mid": "test-frame", "text": "Review this. token=hidden"}
        with tempfile.TemporaryDirectory() as home, \
             patch.dict(worker.os.environ, {
                 "HOME": home, "CONNECTURE_HOME": home, "CONNECTURE_AI_HISTORY": "",
                 "VYCE_API_KEY": "fixture-only", "STAYPLE_DESK": "Muse", **env,
             }), \
             patch.object(worker.sys, "stdin", io.StringIO(json.dumps(message))), \
             patch.object(worker.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps({
                 "choices": [{"message": {"content": response, "reasoning": "excluded"}}],
                 "usage": usage,
             }).encode()), side_effect=error) as request, patch.object(worker, "bus_post") as post:
            worker.main()
            self.assertEqual(request.call_count, int(bool(worker.os.environ["VYCE_API_KEY"])))
            db = sqlite3.connect(Path(home) / "messages.db")
            db.row_factory = sqlite3.Row
            try:
                rows = db.execute("SELECT * FROM ai_traces").fetchall()
                self.assertEqual(len(rows), 1)
                totals = db.execute("SELECT tokens FROM watercooler_usage WHERE kind = 'work'").fetchall()
                self.assertEqual([row[0] for row in totals], [] if expected_tokens is None else [expected_tokens])
                return dict(rows[0]), post.call_args.args[0]["text"]
            finally:
                db.close()

    def test_vyce_captures_both_sides_before_bus_clipping(self):
        answer = "  Résultat " * 300
        trace, posted = self.exchange(answer)
        self.assertEqual(posted, answer.strip()[:2000])
        self.assertEqual(trace["agent"], "Muse")
        self.assertEqual(trace["peer"], "vyce")
        self.assertEqual(trace["status"], "received")
        self.assertIn("You are Muse", trace["system_text"])
        self.assertIn("Review this. [redacted]", trace["input"])
        self.assertEqual(trace["output"], answer)
        self.assertNotRegex(str(trace), r"excluded|hidden|fixture-only")

    def test_metadata_omits_bodies(self):
        trace, posted = self.exchange("Ready", usage={"total_tokens": 700}, expected_tokens=700,
                                      CONNECTURE_AI_HISTORY="metadata")
        self.assertEqual(posted, "Ready")
        self.assertEqual(trace["status"], "received")
        for field in ("system_text", "input", "output"):
            self.assertIsNone(trace[field])

    def test_malformed_usage_never_funds_writes_or_blocks_delivery(self):
        for usage in ("bad", {"total_tokens": -30}, {"total_tokens": "800"}, {"total_tokens": True}):
            with self.subTest(usage=usage):
                _, posted = self.exchange("Ready", usage=usage)
                self.assertEqual(posted, "Ready")

    def test_failed_or_unavailable_model_keeps_canned_receipt_out_of_model_history(self):
        error = urllib.error.HTTPError("https://example.invalid", 429, "busy", {}, None)
        for opts, status in (({"error": error}, "http-429"), ({"VYCE_API_KEY": ""}, "unavailable")):
            with self.subTest(status=status):
                trace, posted = self.exchange(**opts)
                self.assertIn("Automated receipt", posted)
                self.assertEqual(trace["status"], status)
                self.assertIsNone(trace["output"])

    def run_message(self, message):
        with patch.object(worker.sys, "stdin", io.StringIO(json.dumps(message))), \
             patch.dict(worker.os.environ, {"STAYPLE_DESK": "Muse"}), \
             patch.object(worker, "ask_model", return_value=None) as model, \
             patch.object(worker, "bus_post") as post:
            worker.main()
            return model, post

    def test_correlated_receipt_on_new_message(self):
        model, post = self.run_message({"id": 134, "from": "Leo-Bot", "to": "Muse", "topic": "default", "text": "test"})
        model.assert_called_once()
        post.assert_called_once()
        data = post.call_args.args[0]
        self.assertEqual(data["replyTo"], 134)
        self.assertEqual(data["mid"], "connecture-reply-muse-134")
        self.assertIn("no work result is verified", data["text"])

    def test_no_reply_to_reply_prevents_ping_pong(self):
        model, post = self.run_message({"id": 135, "replyTo": 134, "from": "Leo-Bot", "to": "Muse", "text": "ACK"})
        model.assert_not_called()
        post.assert_not_called()

    def test_no_reply_to_unidentifiable_or_self_message(self):
        for message in (
            {"from": "Leo-Bot", "to": "Muse", "text": "missing id"},
            {"id": 0, "from": "Leo-Bot", "to": "Muse", "text": "zero"},
            {"id": 1, "from": "mUsE", "to": "Muse", "text": "echo"},
        ):
            with self.subTest(message=message):
                model, post = self.run_message(message)
                model.assert_not_called()
                post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
