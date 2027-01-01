"""Offline tests. No accounts, callbacks, network traffic or external tools."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

ROOT = (Path(__file__).resolve().parents[1] / 'site')
sys.path.insert(0, str(ROOT / 'studio'))
import connectors as c


class ConnectorsTests(unittest.TestCase):
    def setUp(self):
        self.sessions = self.enterContext(patch.object(c, "_sessions", {}))
        self.socket = self.enterContext(patch.object(c.http.client, "HTTPSConnection"))
        self.open = self.enterContext(patch.object(c.webbrowser, "open"))
        self.listener = self.enterContext(patch.object(c, "_listener"))
        self.http = self.enterContext(patch.object(c, "_http", side_effect=self.exchange))
        self.key = "fake-provider-auth-for-tests"
        self.sid = "fake-mcp-session"
        self.calls = []
        self.result_text = "queued"
        self.session = self.listener.return_value.__enter__.return_value
        self.session.server_port = 48452
        self.session.handle_request.side_effect = lambda: setattr(self.session, "code", "fake-code")
        self.listing = {"name": "generate_video", "description": "<img src=bad>",
                        "inputSchema": {"type": "object", "required": ["prompt"]}}

    def exchange(self, url, data=None, **kw):
        if url.endswith("protected-resource/mcp"):
            self.current = "runway" if "runwayml.com" in url else "higgsfield"
            self.issuer = c.ISSUERS[self.current]
            self.resource = c.RESOURCES[self.current]
            return {"resource": self.resource, "authorization_servers": [self.issuer]}, None
        if url.endswith("oauth-authorization-server"):
            base = self.issuer + ("/oauth" if self.current == "higgsfield" else "")
            return {"issuer": self.issuer, "authorization_endpoint": base+"/authorize",
                    "token_endpoint": base+"/token", "registration_endpoint": base+"/register",
                    "code_challenge_methods_supported": ["S256"],
                    "client_id_metadata_document_supported": True}, None
        if url.endswith("/register"):
            self.registered = data
            return {"client_id": "test-id"}, None
        if url.endswith("/token"):
            self.grant_request = data
            return {"access_token": self.key, "refresh_token": "no-persistent-authorization"}, None
        if url != self.resource or kw["headers"]["Authorization"] != "Bearer " + self.key:
            raise AssertionError("wrong host or header")
        method = data["method"]
        args = data.get("params")
        self.calls.append((method, args, kw["headers"]))
        if method == "notifications/initialized":
            return {}, None
        if method == "initialize":
            result = {"protocolVersion": "2025-06-18"}
        elif method == "tools/list":
            if args.get("cursor"):
                result = {"tools": [dict(self.listing, name="estimate_cost")]}
            else:
                result = {"tools": [self.listing, dict(self.listing, name="upload_image"),
                                    dict(self.listing, name="delete_me"), dict(self.listing, name="mutation",
                                    annotations={"destructiveHint": True})], "nextCursor": "p2"}
        elif method == "tools/call":
            result = {"content": [{"type": "text", "text": self.result_text},
                                  {"type": "image", "data": "hidden"}]}
        else:
            raise AssertionError("unknown method")
        return {"jsonrpc": "2.0", "id": data["id"], "result": result}, self.sid

    def request(self, action, provider="runway", **kw):
        response = c.handle(dict(provider=provider, action=action, **kw))
        for secret in (self.key, self.sid, "no-persistent-authorization"):
            self.assertNotIn(secret, str(response))
        return response

    def connect(self, provider="runway"):
        result = self.request("connect", provider, confirmed=True)
        self.assertTrue(result.get("connected"), result)
        self.assertEqual([tool["name"] for tool in result["tools"]], ["generate_video", "estimate_cost"])
        return result

    def test_authorization_and_discovery(self):
        metadata = json.loads((ROOT / "mcp-client.json").read_text(encoding="utf-8"))
        self.assertEqual(metadata["client_id"], c.CIMD)
        for provider in c.RESOURCES:
            self.calls.clear()
            with self.subTest(provider=provider):
                self.connect(provider)
                grant = self.grant_request
                query = parse_qs(urlsplit(self.open.call_args.args[0]).query)
                for k in ("redirect_uri", "client_id", "resource"):
                    self.assertEqual(query[k][0], grant[k])
                self.assertEqual(grant["resource"], c.RESOURCES[provider])
                self.assertEqual(query["state"], [self.session.state])
                digest = hashlib.sha256(grant["code_verifier"].encode()).digest()
                self.assertEqual(query["code_challenge"], [base64.urlsafe_b64encode(digest).decode().rstrip("=")])
                if provider == "higgsfield":
                    self.assertEqual(grant["client_id"], metadata["client_id"])
                    self.assertIn(grant["redirect_uri"], metadata["redirect_uris"])
                else:
                    self.assertEqual(self.registered["redirect_uris"], [grant["redirect_uri"]])
                self.assertEqual([entry[0] for entry in self.calls],
                                 ["initialize", "notifications/initialized", "tools/list", "tools/list"])
                self.assertEqual(self.calls[-1][2]["MCP-Session-Id"], self.sid)
                self.assertEqual(self.calls[-1][2]["MCP-Protocol-Version"], "2025-06-18")
                self.assertFalse(self.request("disconnect", provider)["connected"])
                self.assertFalse(self.sessions)

    def test_opt_in_only_and_pinned_authorization(self):
        self.assertFalse(self.request("status")["connected"])
        self.assertIn("error", self.request("connect"))
        self.assertIn("error", self.request("connect", "https://other.invalid/", confirmed=True))
        self.assertIn("error", self.request("call", confirmed=True))
        self.http.assert_not_called()
        self.http.side_effect = lambda url: ({"authorization_servers": ["https://other.invalid/"],
                                             "resource": c.RESOURCES["runway"]}, None)
        self.assertIn("error", self.request("connect", confirmed=True))
        self.open.assert_not_called()
        self.socket.assert_not_called()

    def test_one_time_review_and_no_parameter_swap(self):
        self.connect()
        args = {"prompt": "A bird"}
        def ticket():
            return self.request("review", name="generate_video", arguments=args)["ticket"]
        self.assertIn("error", self.request("call", ticket=ticket(), confirmed=1))
        self.assertIn("error", self.request("call", ticket="fake", confirmed=True))
        self.assertEqual(len(self.calls), 4)
        approved = ticket()
        args["prompt"] = "Changed"
        self.assertEqual(self.request("call", ticket=approved, confirmed=True, name="other", arguments=args),
                         {"text": "queued", "failed": False})
        self.assertEqual(self.calls[-1][1], {"name": "generate_video", "arguments": {"prompt": "A bird"}})
        self.assertIn("error", self.request("call", ticket=approved, confirmed=True))
        self.assertEqual(len(self.calls), 5)
        with c._guards["runway"]:
            self.assertIn("error", self.request("call", confirmed=True))

    def test_reject_local_uploads_and_undiscovered_tools(self):
        self.connect()
        for args in ({}, {"prompt": "file:///s.png"}, {"prompt": "data:image/png;base64,abc"},
                     {"prompt": "x" * 33000}, {"prompt": "test", "headers": {"authorization": "fake"}}):
            self.assertIn("error", self.request("review", name="generate_video", arguments=args))
        self.assertIn("error", self.request("review", name="delete_me", arguments={}))
        self.assertEqual(len(self.calls), 4)
        self.sessions["runway"].until = 0
        self.assertFalse(self.request("status")["connected"])

    def test_redact_and_no_retry(self):
        self.connect()
        for leak in (self.key, self.sid):
            self.result_text = leak
            t = self.request("review", name="generate_video", arguments={"prompt": "A bird"})["ticket"]
            self.assertIn("error", self.request("call", ticket=t, confirmed=True))
        self.assertEqual(len(self.calls), 6)
        self.http.side_effect = OSError(self.key)
        self.assertIn("error", self.request("refresh"))

    def test_streamable_http(self):
        stream = io.BytesIO(b': alive\n\ndata: {"method":"notification"}\n\ndata: {"id":3,"result":{}}\n\n')
        self.assertEqual(c._events(stream, 3), {"id": 3, "result": {}})
        with self.assertRaises(c.Problem):
            c._events(io.BytesIO(), 3)

    def test_redirect_checks(self):
        handler = MagicMock()
        handler.server = SimpleNamespace(host="127.0.0.1:48451", path="/callback", issuer="https://issuer.invalid",
                                         state="expected", code=None)
        handler.headers = {"Host": handler.server.host}
        for query in ("state=wrong", "state=expected&state=extra", "state=expected&iss=other"):
            handler.path = "/callback?code=secret&"+query
            c._Redirect.do_GET(handler)
            self.assertIsNone(handler.server.code)
        handler.path = "/callback?code=secret&state=expected"
        c._Redirect.do_GET(handler)
        self.assertEqual(handler.server.code, "secret")
        self.assertNotIn("secret", str(handler.wfile.write.call_args_list))


if __name__ == "__main__":
    unittest.main()
