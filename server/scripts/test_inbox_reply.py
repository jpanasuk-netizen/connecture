"""Regression tests for the bus reply worker (no network calls)."""
import importlib.util
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("inbox_reply", Path(__file__).with_name("inbox-reply.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class InboxReplyTests(unittest.TestCase):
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
