"""Live model lists: parsing, filtering and key safety. Uses a stubbed HTTP layer, so no real calls are made."""
import sys
import pathlib
import unittest
from unittest import mock

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import agentsec.providers as P  # noqa: E402


def stub(response):
    calls = []

    def fake(method, url, headers, body, key, retries=2, timeout=180):
        calls.append({"method": method, "url": url, "headers": headers})
        return response
    return fake, calls


class ListModelsTests(unittest.TestCase):
    def test_openai_style_list_filters_non_chat_models(self):
        fake, calls = stub({"data": [{"id": "gpt-x"}, {"id": "text-embedding-3-small"}, {"id": "whisper-1"}]})
        with mock.patch.object(P, "_call", fake):
            out = P.list_models({"provider": "openai", "api_key": "sk-test-123", "allow_custom_url": False})
        self.assertEqual([m["id"] for m in out["models"]], ["gpt-x"])
        self.assertEqual(out["hidden"], 2)
        self.assertEqual(calls[0]["headers"]["Authorization"], "Bearer sk-test-123")
        self.assertTrue(calls[0]["url"].endswith("/models"))

    def test_gemini_models_prefix_is_removed(self):
        fake, _ = stub({"data": [{"id": "models/gemini-x"}]})
        with mock.patch.object(P, "_call", fake):
            out = P.list_models({"provider": "gemini", "api_key": "k", "allow_custom_url": False})
        self.assertEqual(out["models"][0]["id"], "gemini-x")

    def test_openrouter_prices_converted_to_per_million(self):
        fake, _ = stub({"data": [{"id": "a/b", "name": "B", "context_length": 8000,
                                  "pricing": {"prompt": "0.000001", "completion": "0.000002"}}]})
        with mock.patch.object(P, "_call", fake):
            out = P.list_models({"provider": "openrouter", "api_key": "k", "allow_custom_url": False})
        m = out["models"][0]
        self.assertEqual(m["price_in"], 1.0)
        self.assertEqual(m["price_out"], 2.0)
        self.assertEqual(m["context"], 8000)

    def test_anthropic_uses_its_own_endpoint_and_headers(self):
        fake, calls = stub({"data": [{"id": "claude-haiku-5-5", "display_name": "Haiku"}]})
        with mock.patch.object(P, "_call", fake):
            out = P.list_models({"provider": "anthropic", "api_key": "sk-ant-x", "allow_custom_url": False})
        self.assertEqual(out["models"][0]["id"], "claude-haiku-5-5")
        self.assertEqual(calls[0]["headers"]["x-api-key"], "sk-ant-x")
        self.assertIn("anthropic-version", calls[0]["headers"])
        self.assertNotIn("Authorization", calls[0]["headers"])

    def test_missing_key_refused_before_any_network_call(self):
        fake, calls = stub({"data": []})
        with mock.patch.object(P, "_call", fake):
            with self.assertRaises(P.ProviderError) as cm:
                P.list_models({"provider": "openai", "api_key": "", "allow_custom_url": False})
        self.assertIn("API key", str(cm.exception))
        self.assertEqual(calls, [])

    def test_custom_url_refused_unless_local(self):
        fake, calls = stub({"data": []})
        with mock.patch.object(P, "_call", fake):
            with self.assertRaises(P.ProviderError):
                P.list_models({"provider": "openai", "api_key": "k", "base_url": "https://evil.example/v1",
                               "allow_custom_url": False})
        self.assertEqual(calls, [])


class FriendlyErrorTests(unittest.TestCase):
    def test_key_is_scrubbed_from_error_text(self):
        scrubbed = P._scrub("provider said: invalid key sk-secret-999", "sk-secret-999")
        self.assertNotIn("sk-secret-999", scrubbed)
        self.assertIn("[key hidden]", scrubbed)


if __name__ == "__main__":
    unittest.main()
