"""Text-only optional assistants. Access limited to the authenticated desktop bridge."""
import http.client
import json
import re
import ssl
import sys
import threading

SERVICE = "Video Gen Studio"
PROVIDERS = {
    "openai": ("api.openai.com", "/v1/responses"),
    "anthropic": ("api.anthropic.com", "/v1/messages"),
    "xai": ("api.grok.com", "/v1/responses"),
}
INSTRUCTIONS = {
    "prompt": ("Rewrite the user's film idea as one clear visual video-generation prompt. Preserve "
               "intent, names, timing and style. Describe specific motion, camera and light. Use the "
               "input language. Output just the prompt, no commentary, maximum 1800 characters."),
    "plan": ("Act as a storyboard director. Turn the supplied film script into 3 to 12 sequential "
             "five-second shots. Maintain identity, environment and visual continuity. Use the original "
             "language. Respond with ONLY a JSON array. Each item must have two string properties "
             "called camera (shot type and movement) and text (specific visible action, up to 400 characters)."),
}
_session = {}
_lock = threading.RLock()
_sending = threading.Lock()


class UserError(Exception):
    pass


def _vault():
    # Select the OS service explicitly. Never fall back to a third-party or plaintext backend.
    if sys.platform == "win32":
        from keyring.backends.Windows import WinVaultKeyring
        return WinVaultKeyring()
    if sys.platform == "darwin":
        from keyring.backends.macOS import Keyring
        return Keyring()
    raise UserError("Secure key storage requires Windows or macOS.")


def _access(provider, action, key=None):
    with _lock:
        if action == "session":
            _session[provider] = key
            return "session"
        if action == "clear":
            _session.pop(provider, None)
            return "cleared"
        if action == "get" and provider in _session:
            return _session[provider]
        if action == "status" and provider in _session:
            return "session"
        try:
            vault = _vault()
            if action == "save":
                vault.set_password(SERVICE, provider, key)
                _session.pop(provider, None)
                return "saved"
            saved = vault.get_password(SERVICE, provider)
            if action == "remove":
                _session.pop(provider, None)
                if saved:
                    vault.delete_password(SERVICE, provider)
                return "removed"
            if action == "status":
                return "saved" if saved else "empty"
            if action == "get":
                return saved
        except Exception:
            raise UserError("Could not access the OS credential store. Use a session key or unlock the store.") from None
    raise UserError("Unknown key operation.")


def _grok_models():
    """Check only the supplied Grok credential, without sending a chat or any project data."""
    key = _access("xai", "get")
    if not key:
        raise UserError("Add a Grok API key first.")
    import certifi
    conn = http.client.HTTPSConnection(PROVIDERS["xai"][0], timeout=15,
                                      context=ssl.create_default_context(cafile=certifi.where()))
    try:
        conn.request("GET", "/v1/language-models", headers={"Authorization": "Bearer " + key})
        with conn.getresponse() as reply:
            if reply.status != 200:
                reason = {401: "Check your Grok API key.", 403: "Check permission to list models.",
                          429: "Wait a moment before checking again."}.get(reply.status, "Try again later.")
                raise UserError(f"Grok returned HTTP {reply.status}. {reason}")
            raw = reply.read(1_000_001)
            if len(raw) > 1_000_000:
                raise UserError("Grok returned too much model data.")
            data = json.loads(raw)
            entries = data.get("models", data.get("data"))
            if not isinstance(entries, list):
                raise UserError("Could not verify the Grok model list.")
            models = []
            for entry in entries:
                if not isinstance(entry, dict) or "text" not in entry.get("output_modalities", ["text"]):
                    continue
                aliases = entry.get("aliases", [])
                for name in [entry.get("id"), *(aliases if isinstance(aliases, list) else [])]:
                    if (isinstance(name, str) and re.fullmatch(r"grok-[a-zA-Z0-9._:-]{1,105}", name)
                            and key not in name and name not in models and not name.endswith("-latest")
                            and not name.startswith(("grok-imagine", "grok-voice"))):
                        models.append(name)
                if len(models) >= 40:
                    break
            return {"models": models[:40]}
    finally:
        conn.close()


def _request(provider, key, model, operation, text, instruction=None):
    host, path = PROVIDERS[provider]
    headers = {"Content-Type": "application/json"}
    if operation != "conversation":
        instruction = INSTRUCTIONS[operation]
    if provider in ("openai", "xai"):
        headers["Authorization"] = "Bearer " + key
        if provider == "xai":
            messages = text if operation == "conversation" else [{"role": "user", "content": text}]
            body = dict(model=model, input=[{"role": "system", "content": instruction}, *messages],
                        store=False, max_output_tokens=5000)
        else:
            body = dict(model=model, instructions=instruction, input=text,
                        store=False, max_output_tokens=5000)
    else:
        headers.update({"x-api-key": key, "anthropic-version": "2023-06-01"})
        body = dict(model=model, system=instruction, max_tokens=3600,
                    messages=text if operation == "conversation" else [{"role": "user", "content": text}])
    import certifi
    conn = http.client.HTTPSConnection(host, timeout=100, context=ssl.create_default_context(cafile=certifi.where()))
    try:
        conn.request("POST", path, body=json.dumps(body).encode(), headers=headers)
        with conn.getresponse() as reply:
            if reply.status != 200:
                reason = {400: "Check the model ID and text.", 401: "Check your API key.",
                          402: "Check API billing or credits.", 403: "Check model permissions and API credits.", 404: "Check the model ID.",
                          429: "Check the account quota and rate limits."}.get(reply.status, "Try later.")
                raise UserError(f"Provider returned HTTP {reply.status}. {reason}")
            raw = reply.read(2_000_001)
            if len(raw) > 2_000_000:
                raise UserError("The provider response was too large.")
            response = json.loads(raw)
    finally:
        conn.close()
    if provider in ("openai", "xai"):
        if response.get("error") or response.get("status", "completed") != "completed":
            raise UserError("The provider returned an incomplete answer. Try a shorter request.")
        parts = [c for item in response.get("output", []) if item.get("type") == "message"
                 for c in item.get("content", []) if c.get("type") == "output_text"]
    else:
        parts = [c for c in response.get("content", []) if c.get("type") == "text"]
    result = "\n".join(p["text"] for p in parts).strip()
    if not result or key in result:
        raise UserError("No usable text was returned. Check your model choice.")
    if operation == "conversation":
        return result
    if operation == "prompt":
        if len(result) > 2400:
            raise UserError("The revised prompt was too long. Try a shorter description.")
        return {"text": result}
    try:
        payload = json.loads(re.sub(r"^```(?:json)?\s*|\s*```$", "", result))
        if not isinstance(payload, list) or not 1 <= len(payload) <= 60:
            raise ValueError()
        shots = []
        for item in payload:
            if not all(isinstance(item[k], str) and item[k].strip() for k in ("camera", "text")):
                raise ValueError()
            shots.append(dict(camera=item["camera"].strip()[:100], text=item["text"].strip()[:700]))
        return {"shots": shots}
    except (KeyError, ValueError, TypeError):
        raise UserError("The response did not contain a valid shot list. Your previous plan is intact.") from None


def conversation(provider, model, instruction, messages, cancelled):
    """Internal only. The desktop bridge checks intent and limits inputs before dispatch."""
    if provider not in PROVIDERS or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{1,119}", model):
        raise UserError("Check your assistant provider and model ID.")
    if not _sending.acquire(blocking=False):
        raise UserError("Wait for the previous provider request to finish.")
    try:
        key = _access(provider, "get")
        if not key:
            raise UserError("Add a provider key in Cloud API keys first.")
        if cancelled():
            raise UserError("Request cancelled.")
        return _request(provider, key, model, "conversation", messages, instruction)
    except UserError:
        raise
    except Exception:
        raise UserError("Unable to contact the provider. Check the connection and try again.") from None
    finally:
        _sending.release()


def handle(p):
    # Neither exception details nor request/response bodies are logged or returned.
    try:
        provider, action = p["provider"], p["action"]
        if provider not in PROVIDERS:
            raise UserError("Unknown provider.")
        if provider == "xai" and p.get("confirmed") is True:
            if action == "console":
                import webbrowser
                if not webbrowser.open("https://console.x.ai/team/default/api-keys"):
                    raise UserError("Open console.x.ai in your browser and choose API Keys.")
                return {"opened": True}
            if action == "check":
                return _grok_models()
        if action in ("session", "save", "status", "remove", "clear"):
            key = p.get("key", "").strip()
            if action in ("session", "save") and not re.fullmatch(r"[!-~]{12,512}", key):
                raise UserError("Paste a valid API key without spaces.")
            if action in ("session", "save") and (
                    (provider == "xai" and key.startswith("sk-")) or
                    (provider != "xai" and key.startswith("xai-"))):
                raise UserError("This key appears to belong to another provider. Check the selected tab.")
            return {"state": _access(provider, action, key)}
        if action not in INSTRUCTIONS or p.get("confirmed") is not True:
            raise UserError("Confirm sending this text first.")
        text, model = p["text"].strip(), p["model"].strip()
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:-]{1,119}", model):
            raise UserError("Check the provider model ID.")
        if not 1 <= len(text) <= (6000 if action == "plan" else 2400):
            raise UserError("Enter a script or prompt within the character limit.")
        if not _sending.acquire(blocking=False):
            raise UserError("Wait for the previous request to finish.")
        try:
            key = _access(provider, "get")
            if not key:
                raise UserError("Add an API key for this provider first.")
            return _request(provider, key, model, action, text)
        finally:
            _sending.release()
    except UserError as exc:
        return {"error": str(exc)}
    except Exception:
        return {"error": "The assistant could not complete this request. Check the connection and provider."}
