"""Opt-in desktop MCP clients. No credentials, prompts or results are saved on disk."""
import base64
import hashlib
import http.client
import json
import re
import secrets
import ssl
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlencode, urlsplit

# Pin the resources and OAuth issuers separately. Discovery cannot change the destination
# of an access token, a code exchange, or the browser sign-in page.
ISSUERS = {"runway": "https://mcp.runwayml.com", "higgsfield": "https://higgsfield.ai/_clerk"}
RESOURCES = {"runway": "https://mcp.runwayml.com/mcp", "higgsfield": "https://mcp.higgsfield.ai/mcp"}
CIMD = "https://videogen.fun/mcp-client.json"
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")
LIMIT = 4_000_000
_sessions = {}
_guards = {p: threading.Lock() for p in RESOURCES}
_cancel = {p: threading.Event() for p in RESOURCES}


class Problem(Exception):
    """Safe local message with no provider-supplied text."""


def _events(response, request_id):
    """Read a single response from a Streamable HTTP POST, ignoring notifications."""
    size, event = 0, []
    deadline = time.monotonic() + 100
    while size <= LIMIT and time.monotonic() < deadline:
        raw = response.readline(LIMIT + 1 - size)
        size += len(raw)
        line = raw.rstrip(b"\r\n")
        if line.startswith(b"data:"):
            event.append(line[5:].lstrip())
        if not line and event:
            data = json.loads(b"\n".join(event))
            if isinstance(data, dict) and data.get("id") == request_id and "method" not in data:
                return data
            event = []
        if not raw:
            break
    raise Problem("No complete MCP response arrived. Check the provider before retrying.")


def _http(url, data=None, *, headers=None, form=False, request_id=None):
    import certifi
    target = urlsplit(url)
    if (target.scheme != "https" or target.netloc not in ("mcp.runwayml.com", "higgsfield.ai", "mcp.higgsfield.ai")
            or target.query or target.fragment):
        raise Problem("Unexpected provider address.")
    fields = {"Accept": "application/json", "User-Agent": "VideoGenStudio/3.3"}
    fields.update(headers or {})
    body = None
    if data is not None:
        fields["Content-Type"] = "application/x-www-form-urlencoded" if form else "application/json"
        body = (urlencode(data) if form else json.dumps(data, allow_nan=False)).encode()
    ctx = ssl.create_default_context(cafile=certifi.where())
    conn = http.client.HTTPSConnection(target.netloc, timeout=100 if request_id else 18, context=ctx)
    try:
        conn.request("GET" if body is None else "POST", target.path, body, fields)
        with conn.getresponse() as response:
            if response.status not in (200, 201, 202, 204):
                message = {401: "Sign in again.", 403: "Check access on your account.",
                           404: "Reconnect to start a new session.", 429: "Wait before retrying."}
                raise Problem("Provider HTTP %d. %s" % (response.status, message.get(response.status, "Check the request.")))
            sid = response.getheader("Mcp-Session-Id")
            if sid and not re.fullmatch(r"[!-~]{1,1024}", sid):
                raise Problem("Unexpected session identifier.")
            if response.status in (202, 204):
                return {}, sid
            if response.headers.get_content_type() == "text/event-stream" and request_id:
                return _events(response, request_id), sid
            raw = response.read(LIMIT + 1)
            if len(raw) > LIMIT:
                raise Problem("The provider response was too large. Check the provider before retrying.")
            return json.loads(raw) if raw else {}, sid
    finally:
        conn.close()


def _oauth(provider, redirect):
    resource, issuer = RESOURCES[provider], ISSUERS[provider]
    info, _ = _http(resource.removesuffix("/mcp") + "/.well-known/oauth-protected-resource/mcp")
    if info.get("resource") != resource or issuer not in info.get("authorization_servers", []):
        raise Problem("The provider’s authorization service has changed. Check for an app update.")
    meta, _ = _http(issuer + "/.well-known/oauth-authorization-server")
    base = issuer + ("/oauth" if provider == "higgsfield" else "")
    if (meta.get("issuer") != issuer or meta.get("authorization_endpoint") != base + "/authorize"
            or meta.get("token_endpoint") != base + "/token"
            or "S256" not in meta.get("code_challenge_methods_supported", [])):
        raise Problem("Could not verify the provider’s authorization settings.")
    if provider == "higgsfield":
        if meta.get("client_id_metadata_document_supported") is not True:
            raise Problem("Higgsfield did not advertise support for this desktop client.")
        return CIMD, base, "openid email"
    if meta.get("registration_endpoint") != base + "/register":
        raise Problem("Runway registration is unavailable.")
    client, _ = _http(base + "/register", {
        "client_name": "Video Gen Studio", "redirect_uris": [redirect],
        "token_endpoint_auth_method": "none", "grant_types": ["authorization_code"],
        "response_types": ["code"]})
    if not re.fullmatch(r"[!-~]{1,512}", client.get("client_id", "")):
        raise Problem("Runway could not register this desktop client.")
    return client["client_id"], base, "openid api:read_write"


class _Redirect(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        server = self.server
        path = urlsplit(self.path)
        try:
            params = parse_qs(path.query, max_num_fields=12)
            valid = (self.headers.get("Host") == server.host and path.path == server.path
                     and len(params.get("state", [])) == 1
                     and secrets.compare_digest(params["state"][0], server.state)
                     and params.get("iss", [server.issuer]) == [server.issuer])
        except (ValueError, TypeError):
            valid = False
        if valid:
            codes = params.get("code", [])
            server.code = codes[0] if len(codes) == 1 and len(codes[0]) <= 8192 else ""
        self.send_response(200 if valid else 400)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(b"Return to Video Gen Studio to check your connection. You can close this tab."
                         if valid else b"Invalid sign-in response.")


class _Listener(HTTPServer):
    allow_reuse_address = False

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(2)
        return sock, address

    def handle_error(self, request, client_address):
        pass  # Never log a callback containing an authorization code.


def _listener(provider):
    for port in ((48451, 48452, 48453) if provider == "higgsfield" else (0,)):
        try:
            return _Listener(("127.0.0.1", port), _Redirect)
        except OSError:
            continue
    raise Problem("The local sign-in ports are busy. Close other sign-in windows and try again.")


def _sign_in(provider):
    cancel = _cancel[provider]
    resource = RESOURCES[provider]
    with _listener(provider) as server:
        server.host = "127.0.0.1:%d" % server.server_port
        server.path = "/" + provider + "/callback"
        server.state, server.issuer = secrets.token_urlsafe(32), ISSUERS[provider]
        server.timeout, server.code = .25, None
        redirect = "http://" + server.host + server.path
        client, base, scope = _oauth(provider, redirect)
        verifier = secrets.token_urlsafe(48)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        params = dict(client_id=client, resource=resource, redirect_uri=redirect)
        query = urlencode(dict(params, response_type="code", state=server.state, scope=scope,
                               code_challenge=challenge, code_challenge_method="S256"))
        if cancel.is_set() or not webbrowser.open(base + "/authorize?" + query):
            raise Problem("Sign-in closed. Check your default browser and try again.")
        deadline = time.monotonic() + 180
        while not cancel.is_set() and server.code is None and time.monotonic() < deadline:
            server.handle_request()
        if not server.code or cancel.is_set():
            raise Problem("Sign-in was declined, cancelled or timed out.")
    grant, _ = _http(base + "/token", dict(params, grant_type="authorization_code",
                                            code=server.code, code_verifier=verifier), form=True)
    token = grant.get("access_token", "")
    if not re.fullmatch(r"[-._~+/a-zA-Z0-9]{8,32768}=*", token) or grant.get("token_type", "Bearer").lower() != "bearer":
        raise Problem("Sign-in did not return a usable access token.")
    return _Session(provider, token, min(86400, int(grant.get("expires_in", 3600))))


def _tool_allowed(tool):
    name = tool.get("name", "")
    return (isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,128}", name)
            and not re.search("delete|destroy|upload|publish|share|invite|revoke|purchase|checkout|payment|password|secret|api.key",
                              name, re.I)
            and tool.get("annotations", {}).get("destructiveHint") is not True
            and isinstance(tool.get("inputSchema"), dict))


def _arguments(value, schema):
    # Never read local paths or accept binary uploads. Jumps to links are never automated.
    if not isinstance(value, dict) or len(json.dumps(value, allow_nan=False)) > 32_768:
        raise Problem("Enter an input object up to 32 KB.")
    def validate(item, depth=0):
        if depth > 12:
            raise Problem("The request is too deeply nested.")
        if isinstance(item, dict):
            for key, entry in item.items():
                if key in ("__proto__", "prototype", "constructor") or re.search(
                        r"(password|access_token|api_key|authorization|client_secret|refresh_token)", key, re.I):
                    raise Problem("Remove credentials and reserved fields from your request.")
                validate(entry, depth + 1)
        if isinstance(item, list):
            for entry in item:
                validate(entry, depth + 1)
        if isinstance(item, str) and re.search(r"\b(file://|data:[\w.+/-]+[;,])", item, re.I):
            raise Problem("Local files and inline media cannot be sent from this panel.")
    validate(value)
    if any(name not in value for name in schema.get("required", [])):
        raise Problem("Fill in the required fields first.")
    return value


class _Session:
    def __init__(self, provider, token, seconds):
        self.url = RESOURCES[provider]
        self.token = token
        self.until = time.monotonic() + seconds
        self.version = self.sid = self.pending = None
        self.tools = {}

    def rpc(self, method, params=None):
        notify = method.startswith("notifications/")
        packet = {"jsonrpc": "2.0", "method": method}
        if not notify:
            packet["id"] = secrets.randbelow(2**31 - 1) + 1
        if params is not None:
            packet["params"] = params
        headers = {"Authorization": "Bearer " + self.token, "Accept": "application/json, text/event-stream"}
        if self.version:
            headers["MCP-Protocol-Version"] = self.version
        if self.sid:
            headers["MCP-Session-Id"] = self.sid
        reply, sid = _http(self.url, packet, headers=headers, request_id=packet.get("id"))
        if method == "initialize":
            self.sid = sid
        if notify:
            return
        if (reply.get("jsonrpc") != "2.0" or reply.get("id") != packet["id"]
                or not isinstance(reply.get("result"), dict)):
            raise Problem("MCP rejected the request. Check your inputs and account before retrying.")
        result = reply["result"]
        raw = json.dumps(result, ensure_ascii=False, allow_nan=False)
        if self.token in raw or (self.sid and json.dumps(self.sid)[1:-1] in raw):
            raise Problem("A response containing session data was blocked.")
        return result

    def discover(self):
        if not self.version:
            init = self.rpc("initialize", {"protocolVersion": PROTOCOLS[0], "capabilities": {},
                                           "clientInfo": {"name": "video-gen-studio", "version": "3.3"}})
            if init.get("protocolVersion") not in PROTOCOLS:
                raise Problem("This MCP version is unsupported. Check for a studio update.")
            self.version = init["protocolVersion"]
            self.rpc("notifications/initialized")
        tools = {}
        cursor = None
        for _ in range(12):
            page = self.rpc("tools/list", {"cursor": cursor} if cursor else {})
            for item in page["tools"]:
                if _tool_allowed(item):
                    name = item["name"]
                    tools[name] = {"name": name, "description": str(item.get("description", ""))[:1800],
                                   "schema": item["inputSchema"]}
            cursor = page.get("nextCursor")
            if not cursor:
                break
        if not tools:
            raise Problem("No compatible tools were available to this account.")
        self.pending, self.tools = None, tools

    def review(self, payload):
        self.pending = None
        name = payload.get("name")
        if name not in self.tools:
            raise Problem("Choose a tool from this account first.")
        args = _arguments(payload.get("arguments"), self.tools[name]["schema"])
        ticket = secrets.token_urlsafe(32)
        request = json.dumps({"name": name, "arguments": args}, ensure_ascii=False, indent=2)
        self.pending = (ticket, time.monotonic() + 120, request)
        return {"ticket": ticket, "request": request}

    def call(self, payload):
        pending, self.pending = self.pending, None
        if (not pending or payload.get("confirmed") is not True or time.monotonic() >= pending[1]
                or payload.get("ticket") != pending[0]):
            raise Problem("Review this request and confirm it before sending.")
        result = self.rpc("tools/call", json.loads(pending[2]))
        parts = [part["text"] for part in result.get("content", [])
                 if part.get("type") == "text" and isinstance(part.get("text"), str)]
        structured = result.get("structuredContent")
        if structured:
            parts.append(json.dumps(structured, ensure_ascii=False, indent=2))
        text = "\n".join(parts) or "No text returned. Check this request in your provider account."
        if len(text) > 100_000:
            text = text[:100_000] + "\n… Response shortened."
        return {"text": text, "failed": result.get("isError") is True}


def handle(payload):
    """Only called by the authenticated native bridge. Never expose grants or URLs to JS."""
    try:
        p, action = payload["provider"], payload["action"]
        if p not in RESOURCES:
            raise Problem("Select a supported provider.")
        if action == "cancelSignIn":
            _cancel[p].set()
            return {"cancelled": True}
        if not _guards[p].acquire(blocking=False):
            raise Problem("A request is in progress for this provider.")
        try:
            session = _sessions.get(p)
            if action == "disconnect" or (session and time.monotonic() >= session.until):
                _sessions.pop(p, None)
                session = None
            if action == "connect":
                if payload.get("confirmed") is not True:
                    raise Problem("Confirm opening your browser to sign in.")
                _cancel[p].clear()
                session = _sign_in(p)
                session.discover()
                if _cancel[p].is_set():
                    raise Problem("Sign-in cancelled.")
                _sessions[p] = session
            if action in ("status", "connect", "disconnect"):
                return {"connected": bool(session), "tools": list(session.tools.values()) if session else []}
            if not session:
                raise Problem("Sign in to this provider to continue.")
            if action == "refresh":
                session.discover()
                return {"connected": True, "tools": list(session.tools.values())}
            if action == "review":
                return session.review(payload)
            if action == "call":
                return session.call(payload)
            raise Problem("Unknown connector action.")
        finally:
            _guards[p].release()
    except Problem as exc:
        return {"error": str(exc)}
    except Exception:
        return {"error": "Could not complete this request. Check your connection and provider account."}
