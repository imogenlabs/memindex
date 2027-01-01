"""MemIndex transport for the Hermes memory provider.

Standard library only, so the plugin installs into any Hermes without pip.

Settings resolve the way every MemIndex integration resolves them: an
environment variable wins, then ``settings.json`` in the MemIndex data
directory (``MEMINDEX_DATA_DIR``, default ``~/.memindex``), then MemIndex's own
default. With ``MEMINDEX_RUNTIME=server`` and a server URL, API key and project
id, notes go to the hosted server's ``/v1`` API; otherwise to the local worker.

Nothing here raises to the caller. Every request has a timeout, and three
failures in a row open a breaker for 30 seconds, so a stopped worker costs a
Hermes turn nothing.
"""

from __future__ import annotations

import hashlib
import json
import ntpath
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, List, Optional, Tuple

PLATFORM_SOURCE = "hermes"
_PREFIXES = ("MEMINDEX_", "AGENT_MEM_")
MAX_TOOL_RESPONSE = 1000
WRITE_TIMEOUT_S = 5.0
READ_TIMEOUT_S = 3.0
BREAKER_FAILURES = 3
BREAKER_OPEN_S = 30.0
_TAGS = ("private", "memory-context", "memindex-context", "agent-mem-context", "system_instruction",
         "system-instruction", "persisted-output", "system-reminder")
_TAG = re.compile(r"<(/?)(%s)\b[^>]*>" % "|".join(re.escape(t) for t in _TAGS), re.IGNORECASE)


def _strip_text(text: str) -> str:
    """Removes each tagged section whole. A section ends only when every tag
    opened inside it is closed again, so nested and overlapping sections go
    together; one that is never closed runs to the end of the text."""
    out: List[str] = []
    position = 0
    open_tags: Dict[str, int] = {}
    for tag in _TAG.finditer(text):
        closing, name = tag.group(1), tag.group(2).lower()
        if not open_tags:
            if closing:
                continue
            out.append(text[position:tag.start()])
            open_tags = {name: 1}
            continue
        if closing:
            if open_tags.get(name):
                open_tags[name] -= 1
                if not open_tags[name]:
                    del open_tags[name]
        else:
            open_tags[name] = open_tags.get(name, 0) + 1
        if not open_tags:
            position = tag.end()
    if not open_tags:
        out.append(text[position:])
    return "".join(out)


def strip_tags(value: Any) -> Any:
    """The value with those sections removed from every string in it, at any
    depth; strings without one are returned unchanged."""
    if isinstance(value, str):
        return _strip_text(value) if _TAG.search(value) else value
    if isinstance(value, list):
        return [strip_tags(item) for item in value]
    if isinstance(value, dict):
        return {key: strip_tags(item) for key, item in value.items()}
    return value


def _names(key: str) -> List[str]:
    suffix = key[len("MEMINDEX_"):] if key.startswith("MEMINDEX_") else key
    return [prefix + suffix for prefix in _PREFIXES]


def data_dir(environ: Optional[Dict[str, str]] = None) -> str:
    env = os.environ if environ is None else environ
    for name in _names("MEMINDEX_DATA_DIR"):
        if env.get(name):
            return os.path.expanduser(env[name])
    default_dir = os.path.join(os.path.expanduser("~"), ".memindex")
    settings = _load_settings_at(default_dir)
    for name in _names("MEMINDEX_DATA_DIR"):
        configured = settings.get(name)
        if isinstance(configured, str) and configured:
            return os.path.expanduser(configured)
    return default_dir


def load_settings(environ: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    return _load_settings_at(data_dir(environ))


def _load_settings_at(directory: str) -> Dict[str, Any]:
    """settings.json as MemIndex reads it: keys under ``env`` when that block
    holds MemIndex keys, else at the root. Empty on any error."""
    path = os.path.join(directory, "settings.json")
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            doc = json.load(handle)
    except (OSError, ValueError):
        return {}
    if not isinstance(doc, dict):
        return {}
    nested = doc.get("env")
    if isinstance(nested, dict) and any(k.startswith(_PREFIXES) for k in nested):
        return nested
    return doc


def setting(settings: Dict[str, Any], key: str, default: str = "",
            environ: Optional[Dict[str, str]] = None) -> str:
    env = os.environ if environ is None else environ
    for name in _names(key):
        value = env.get(name)
        if value and value.strip():
            return value.strip()
    for name in _names(key):
        value = settings.get(name)
        if isinstance(value, str) and value.strip():
            return value.strip()
        if key == "MEMINDEX_WORKER_PORT" and type(value) is int:
            return str(value)
    return default


def _glob_regex(pattern: str) -> "re.Pattern[str]":
    expanded = os.path.expanduser(pattern.replace("\\", "/")).replace("\\", "/")
    regex = re.sub(r"[.+^${}()|\[\]\\]", lambda m: "\\" + m.group(0), expanded)
    regex = regex.replace("**", "\0").replace("*", "[^/]*").replace("?", "[^/]").replace("\0", ".*")
    return re.compile("^" + regex + "$")


def is_project_excluded(cwd: str, patterns: str) -> bool:
    """MEMINDEX_EXCLUDED_PROJECTS, matched as the worker matches it: comma-separated
    globs (*, **, ?, leading ~) against the full path and its last folder name."""
    if not cwd or not patterns or not patterns.strip():
        return False
    path = cwd.replace("\\", "/")
    name = path.rstrip("/").rsplit("/", 1)[-1]
    for pattern in (p.strip() for p in patterns.split(",")):
        if not pattern:
            continue
        try:
            regex = _glob_regex(pattern)
        except re.error:
            continue
        if regex.match(path) or regex.match(name):
            return True
    return False


_PROJECT_KEYS: Dict[str, Tuple[str, str]] = {}


def _checkout_projects(cwd: str) -> Tuple[str, str]:
    """Resolve the legacy read alias and repository write key together."""
    if not cwd:
        return "", ""
    cached = _PROJECT_KEYS.get(cwd)
    if cached is not None:
        return cached
    key = os.path.basename(os.path.normpath(cwd))
    repository = key
    try:
        import subprocess

        found = subprocess.run(
            ["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir",
             "--git-common-dir"],
            capture_output=True, text=True, timeout=2.0, check=False)
        lines = found.stdout.split("\n") if found.returncode == 0 else []
        if len(lines) >= 3 and lines[0]:
            top, git_dir, common = (os.path.normpath(line) for line in lines[:3])
            key = os.path.basename(top)
            repository = key
            if git_dir != common:
                common_name = os.path.basename(common)
                if common_name == ".git":
                    parent = os.path.basename(os.path.dirname(common))
                    repository = parent or key
                    key = parent if key == parent else parent + "/" + key
                else:
                    config = subprocess.run(
                        ["git", "config", "--includes", "--file", os.path.join(common, "config"),
                         "--null", "--get-regexp", r"^core\.(bare|worktree)$"],
                        capture_output=True, text=True, timeout=2.0, check=False)
                    settings: Dict[str, str] = {}
                    if config.returncode == 0:
                        for record in config.stdout.split("\0"):
                            name, separator, value = record.partition("\n")
                            if separator:
                                settings[name.lower()] = value
                    configured_worktree = settings.get("core.worktree")
                    if configured_worktree:
                        worktree = os.path.expanduser(configured_worktree)
                        repository = os.path.basename(os.path.normpath(os.path.join(common, worktree))) or key
                    elif settings.get("core.bare", "").strip().lower() in ("true", "yes", "on", "1"):
                        name = common_name[:-4] if common_name.endswith(".git") else common_name
                        repository = (os.path.basename(os.path.dirname(common))
                                      if not name or name.startswith(".") else name) or key
                    # Unidentified non-bare metadata keeps the prior checkout key.
    except Exception:  # noqa: BLE001 - no git (or no answer) means the folder name
        pass
    _PROJECT_KEYS[cwd] = (key, repository)
    return key, repository


def checkout_project(cwd: str) -> str:
    """Legacy checkout alias retained for reading previously captured notes."""
    return _checkout_projects(cwd)[0]


def repository_project(cwd: str) -> str:
    """New hosted notes belong to the worktree's repository."""
    return _checkout_projects(cwd)[1]


def context_projects(cwd: str) -> List[str]:
    legacy, repository = _checkout_projects(cwd)
    return [repository] if repository == legacy else [repository, legacy]


def default_worker_port(environ: Optional[Dict[str, str]] = None, platform: Optional[str] = None,
                        home: Optional[str] = None, isolated: Optional[bool] = None) -> str:
    env = os.environ if environ is None else environ
    platform = sys.platform if platform is None else platform
    home = os.path.expanduser("~") if home is None else home
    uid = os.getuid() if hasattr(os, "getuid") else 77
    if platform != "win32":
        return str(38700 + uid % 100)
    digest = hashlib.sha256(ntpath.abspath(home).lower().encode("utf-8")).digest()
    usual = 39000 + int.from_bytes(digest[:4], "big") % 500
    directory = data_dir(env)
    if isolated is None:
        path = os.path.realpath(directory)
        root = os.path.realpath(tempfile.gettempdir())
        isolated = bool(env.get("MEMINDEX_TEST_FORBIDDEN_DATA_DIR")) or (
            root != os.path.realpath(home) and (path == root or path.startswith(root + os.sep)))
    if not isolated:
        try:
            with open(os.path.join(directory, "state", "worker-port.json"), encoding="utf-8-sig") as handle:
                state = json.load(handle)
            if (isinstance(state, dict) and state.get("defaultPort") == usual
                    and type(state.get("port")) is int and 49000 <= state["port"] <= 65535):
                return str(state["port"])
        except (OSError, ValueError):
            pass
    return str(usual)


class Config:
    """Where notes go: the local worker, or the hosted server."""

    def __init__(self, worker_base: str, server_url: str = "", api_key: str = "",
                 project_id: str = "", excluded_projects: str = "", skip_tools: str = "",
                 data_directory: Optional[str] = None,
                 worker_base_resolver: Optional[Callable[[], str]] = None) -> None:
        self._worker_base = worker_base
        self._worker_base_resolver = worker_base_resolver
        self.server_url = server_url.rstrip("/")
        self.api_key = api_key
        self.project_id = project_id
        self.excluded_projects = excluded_projects
        self.data_directory = data_directory if data_directory is not None else data_dir()
        self.skip_tools = {t.strip().lower() for t in skip_tools.split(",") if t.strip()}

    @property
    def worker_base(self) -> str:
        return self._worker_base_resolver() if self._worker_base_resolver else self._worker_base

    @property
    def server(self) -> bool:
        return bool(self.server_url and self.api_key and self.project_id)

    @classmethod
    def resolve(cls, environ: Optional[Dict[str, str]] = None) -> "Config":
        settings = load_settings(environ)

        def worker_address() -> str:
            current = load_settings(environ)
            port = setting(current, "MEMINDEX_WORKER_PORT", default_worker_port(environ), environ)
            host = setting(current, "MEMINDEX_WORKER_HOST", "127.0.0.1", environ)
            if ":" in host and not host.startswith("["):
                host = "[" + host + "]"
            return "http://" + host + ":" + port

        worker_base = worker_address()
        excluded = setting(settings, "MEMINDEX_EXCLUDED_PROJECTS", "", environ)
        runtime = setting(settings, "MEMINDEX_RUNTIME", "worker", environ).lower()
        if runtime not in ("server", "server-beta"):
            return cls(worker_base, excluded_projects=excluded, data_directory=data_dir(environ),
                       worker_base_resolver=worker_address)

        def pick(key: str) -> str:
            return setting(settings, key, "", environ) or setting(
                settings, key.replace("MEMINDEX_SERVER_", "MEMINDEX_SERVER_BETA_"), "", environ)

        return cls(worker_base, pick("MEMINDEX_SERVER_URL"), pick("MEMINDEX_SERVER_API_KEY"),
                   pick("MEMINDEX_SERVER_PROJECT_ID"), excluded,
                   setting(settings, "MEMINDEX_SKIP_TOOLS", "", environ), data_directory=data_dir(environ),
                   worker_base_resolver=worker_address)


class Breaker:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._failures = 0
        self._open_until = 0.0
        self._lock = threading.Lock()

    def open(self) -> bool:
        with self._lock:
            return self._clock() < self._open_until

    def ok(self) -> None:
        with self._lock:
            self._failures = 0
            self._open_until = 0.0

    def fail(self) -> None:
        with self._lock:
            self._failures += 1
            if self._failures >= BREAKER_FAILURES:
                self._open_until = self._clock() + BREAKER_OPEN_S
                self._failures = 0


class RequestFailed(Exception):
    pass


class Transport:
    """One bounded HTTP request at a time; a failure counts toward the breaker."""

    def __init__(self, config: Config, breaker: Optional[Breaker] = None) -> None:
        self.config = config
        self.breaker = breaker or Breaker()

    def _send(self, method: str, url: str, body: Any, timeout: float,
              headers: Dict[str, str]) -> bytes:
        if self.breaker.open():
            raise RequestFailed("breaker open")
        data = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(url, data=data, method=method)
        request.add_header("content-type", "application/json")
        for name, value in headers.items():
            request.add_header(name, value)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                payload = response.read()
        except (urllib.error.URLError, OSError, ValueError) as error:
            self.breaker.fail()
            raise RequestFailed(str(error)) from error
        self.breaker.ok()
        return payload

    def worker(self, method: str, path: str, body: Any = None,
               timeout: float = WRITE_TIMEOUT_S) -> bytes:
        headers: Dict[str, str] = {}
        is_read = method.upper() in ("GET", "HEAD")
        try:
            with open(os.path.join(self.config.data_directory, "worker-secret"), "r", encoding="utf-8") as handle:
                secret = handle.read().strip()
            if not re.fullmatch(r"[a-f0-9]{64}", secret):
                raise RequestFailed("worker secret is invalid")
            headers["X-Memindex-Secret"] = secret
        except OSError as error:
            # A read without the secret goes out anyway and gets a plain answer from the worker.
            if not is_read:
                raise RequestFailed("worker secret is unavailable") from error
        except RequestFailed:
            if not is_read:
                raise
        return self._send(method, self.config.worker_base + path, body, timeout, headers)

    def server(self, method: str, path: str, body: Any = None,
               timeout: float = WRITE_TIMEOUT_S) -> bytes:
        return self._send(method, self.config.server_url + path, body, timeout,
                          {"authorization": "Bearer " + self.config.api_key})


def as_json(payload: bytes) -> Dict[str, Any]:
    try:
        value = json.loads(payload.decode("utf-8") or "null")
    except (UnicodeDecodeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def text_of(value: Any) -> str:
    """A tool result as text: strings stay, anything else is JSON."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return str(value)


def server_query(prompt: str, max_terms: int = 12) -> str:
    """The hosted server ANDs every word of a query, so a whole prompt would
    match almost nothing: keep its distinct longer words, joined with "or".
    Private blocks never leave the machine."""
    words = re.findall(r"\w{4,}", _strip_text(prompt).lower())
    distinct: List[str] = []
    for word in words:
        if word not in distinct:
            distinct.append(word)
    return " or ".join(distinct[:max_terms])


class Session:
    """What the sender knows about one Hermes session."""

    def __init__(self, session_id: str) -> None:
        self.id = session_id
        self.anchored = False
        self.excluded = False
        self.server_session_id = ""


class MemIndexClient:
    """Writes go through one background thread, in the order Hermes produced
    them: a prompt, then its tool calls, then the summary. Reads are direct
    and bounded by READ_TIMEOUT_S."""

    def __init__(self, config: Optional[Config] = None, transport: Optional[Transport] = None,
                 queue_size: int = 1000) -> None:
        import queue

        self.config = config or Config.resolve()
        self.transport = transport or Transport(self.config)
        self._queue: "queue.Queue[Optional[Callable[[], None]]]" = queue.Queue(maxsize=queue_size)
        self._queue_full = queue.Full
        self._sessions: Dict[str, Session] = {}
        # Whether the prompt of the turn in progress was recorded. It outlives the session: when
        # Hermes compacts in the middle of a turn, it ends the session and goes on with that turn.
        self._turn_recorded = True
        self._thread = threading.Thread(target=self._run, name="memindex-sender", daemon=True)
        self._thread.start()


    def _run(self) -> None:
        while True:
            job = self._queue.get()
            try:
                if job is None:
                    return
                job()
            except Exception:  # noqa: BLE001 - a failed write must never kill the sender
                pass
            finally:
                self._queue.task_done()

    def _enqueue(self, job: Callable[[], None]) -> None:
        try:
            self._queue.put_nowait(job)
        except self._queue_full:
            pass

    def flush(self, timeout: float = 4.0) -> bool:
        """Wait up to ``timeout`` seconds for queued writes. True when drained."""
        deadline = time.monotonic() + timeout
        while self._queue.unfinished_tasks:
            if time.monotonic() >= deadline:
                return False
            time.sleep(0.02)
        return True

    def close(self, timeout: float = 4.0) -> None:
        self.flush(timeout)
        try:
            self._queue.put_nowait(None)
        except self._queue_full:
            pass

    def _excluded(self, cwd: str) -> bool:
        return is_project_excluded(cwd, self.config.excluded_projects)

    def _session(self, session_id: str) -> Session:
        session = self._sessions.get(session_id)
        if session is None:
            session = self._sessions[session_id] = Session(session_id)
        return session


    def record_prompt(self, session_id: str, cwd: str, prompt: str) -> None:
        self._enqueue(lambda: self._record_prompt(self._session(session_id), cwd, prompt))

    def record_tool(self, session_id: str, cwd: str, tool_name: str, tool_input: Any,
                    tool_response: Any, tool_use_id: str = "") -> None:
        self._enqueue(lambda: self._record_tool(
            self._session(session_id), cwd, tool_name, tool_input, tool_response, tool_use_id))

    def finish_session(self, session_id: str, cwd: str, last_assistant_message: str) -> None:
        self._enqueue(lambda: self._finish(self._session(session_id), cwd, last_assistant_message))

    def save_note(self, session_id: str, cwd: str, text: str, title: str,
                  metadata: Dict[str, Any]) -> None:
        self._enqueue(lambda: self._save_note(self._session(session_id), cwd, text, title, metadata))

    def _record_prompt(self, session: Session, cwd: str, prompt: str) -> None:
        self._turn_recorded = False
        if session.excluded or self._excluded(cwd):
            session.excluded = True
            return
        prompt = strip_tags(prompt).strip()
        if not prompt:
            return
        try:
            if self.config.server:
                reply = as_json(self.transport.server("POST", "/v1/sessions/start", {
                    "projectId": self.config.project_id,
                    "externalSessionId": session.id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "metadata": {"prompt": prompt, "cwd": cwd, "project": repository_project(cwd)},
                }))
                started = reply.get("session")
                if isinstance(started, dict) and isinstance(started.get("id"), str):
                    session.server_session_id = started["id"]
                self.transport.server("POST", "/v1/events?generate=false", {
                    "projectId": self.config.project_id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "sourceType": "hook",
                    "eventType": "user_prompt",
                    "occurredAtEpoch": int(time.time() * 1000),
                    "payload": {"prompt": prompt, "cwd": cwd, "platformSource": PLATFORM_SOURCE},
                })
            else:
                reply = as_json(self.transport.worker("POST", "/api/sessions/init", {
                    "contentSessionId": session.id,
                    "prompt": prompt,
                    "platformSource": PLATFORM_SOURCE,
                    "cwd": cwd,
                }))
                if reply.get("reason") == "project_excluded":
                    session.excluded = True
                    return
        except RequestFailed:
            return
        session.anchored = True
        self._turn_recorded = True

    def _record_tool(self, session: Session, cwd: str, tool_name: str, tool_input: Any,
                     tool_response: Any, tool_use_id: str) -> None:
        if session.excluded or self._excluded(cwd) or not self._turn_recorded:
            return
        response = strip_tags(text_of(tool_response))[:MAX_TOOL_RESPONSE]
        tool_input = strip_tags(tool_input)
        try:
            if self.config.server:
                if tool_name.lower() in self.config.skip_tools:
                    return
                payload: Dict[str, Any] = {
                    "tool_name": tool_name, "tool_input": tool_input, "tool_response": response,
                    "cwd": cwd, "platformSource": PLATFORM_SOURCE,
                }
                if tool_use_id:
                    payload["tool_use_id"] = tool_use_id
                self.transport.server("POST", "/v1/events", {
                    "projectId": self.config.project_id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "sourceType": "hook",
                    "eventType": "tool_use",
                    "occurredAtEpoch": int(time.time() * 1000),
                    "payload": payload,
                })
            else:
                body: Dict[str, Any] = {
                    "contentSessionId": session.id,
                    "tool_name": tool_name,
                    "tool_input": tool_input,
                    "tool_response": response,
                    "platformSource": PLATFORM_SOURCE,
                    "cwd": cwd,
                }
                if tool_use_id:
                    body["tool_use_id"] = tool_use_id
                self.transport.worker("POST", "/api/sessions/observations", body)
        except RequestFailed:
            pass

    def _finish(self, session: Session, cwd: str, last_assistant_message: str) -> None:
        self._sessions.pop(session.id, None)
        if not session.anchored or session.excluded or self._excluded(cwd):
            return
        # Same gate as _record_tool: when the last prompt was wholly private the
        # turn was never recorded, so its closing assistant message is dropped
        # too — session.anchored is historical and does not cover the last turn.
        # The session itself still ends: its earlier public turns were recorded.
        last_turn_private = not self._turn_recorded
        try:
            if self.config.server:
                reply = as_json(self.transport.server("POST", "/v1/sessions/start", {
                    "projectId": self.config.project_id,
                    "externalSessionId": session.id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                }))
                started = reply.get("session")
                server_id = started.get("id") if isinstance(started, dict) else None
                if not isinstance(server_id, str) or not server_id:
                    return
                if not last_turn_private:
                    self.transport.server("POST", "/v1/events", {
                        "projectId": self.config.project_id,
                        "serverSessionId": server_id,
                        "contentSessionId": session.id,
                        "platformSource": PLATFORM_SOURCE,
                        "sourceType": "hook",
                        "eventType": "assistant_message",
                        "occurredAtEpoch": int(time.time() * 1000),
                        "payload": {"last_assistant_message": strip_tags(last_assistant_message),
                                    "platformSource": PLATFORM_SOURCE},
                    })
                self.transport.server("POST", "/v1/sessions/" + urllib.parse.quote(server_id, safe="") + "/end", {})
            elif not last_turn_private:
                # The worker also skips summarize for a private last prompt;
                # not sending the message at all keeps it off the wire.
                self.transport.worker("POST", "/api/sessions/summarize", {
                    "contentSessionId": session.id,
                    "last_assistant_message": strip_tags(last_assistant_message),
                    "platformSource": PLATFORM_SOURCE,
                    "cwd": cwd,
                })
        except RequestFailed:
            pass

    def _save_note(self, session: Session, cwd: str, text: str, title: str,
                   metadata: Dict[str, Any]) -> None:
        text = strip_tags(text).strip()
        if session.excluded or self._excluded(cwd) or not text:
            return
        meta = dict(metadata)
        meta["platformSource"] = PLATFORM_SOURCE
        try:
            if self.config.server:
                self.transport.server("POST", "/v1/memories", {
                    "projectId": self.config.project_id,
                    "contentSessionId": session.id,
                    "platformSource": PLATFORM_SOURCE,
                    "content": text,
                    "metadata": dict(meta, project=repository_project(cwd), **({"title": strip_tags(title)} if title else {})),
                })
            else:
                body: Dict[str, Any] = {"text": text, "cwd": cwd, "metadata": meta}
                if title:
                    body["title"] = strip_tags(title)
                self.transport.worker("POST", "/api/memory/save", body)
        except RequestFailed:
            pass


    def _server_context(self, cwd: str, limit: int, query: Optional[str] = None) -> str:
        # The server selects one hosted project from the last folder key.
        groups: Dict[str, List[str]] = {}
        for project in context_projects(cwd):
            hosted = project.strip().split("/", 1)[0].strip() or "default"
            groups.setdefault(hosted, []).append(project)
        per_group, remainder = divmod(max(0, limit), len(groups))
        contexts: List[str] = []
        for index, projects in enumerate(groups.values()):
            budget = per_group + (1 if index < remainder else 0)
            if budget == 0:
                continue
            body: Dict[str, Any] = {"projectId": self.config.project_id, "limit": budget,
                                    "folderProjects": projects}
            if query is not None:
                body["query"] = query
            try:
                reply = as_json(self.transport.server("POST", "/v1/context", body, timeout=READ_TIMEOUT_S))
            except RequestFailed:
                continue
            context = reply.get("context")
            if isinstance(context, str) and context.strip() and context not in contexts:
                contexts.append(context)
        return "\n\n".join(contexts)

    def recent_context(self, cwd: str) -> str:
        """Memory for the start of a session: the project's recent work, from
        every agent (no platform filter)."""
        if self._excluded(cwd):
            return ""
        try:
            if self.config.server:
                return self._server_context(cwd, 10)
            return self.transport.worker(
                "GET", "/api/context/inject?cwd=" + urllib.parse.quote(cwd, safe=""),
                timeout=READ_TIMEOUT_S).decode("utf-8", "replace")
        except RequestFailed:
            return ""

    def relevant_notes(self, cwd: str, query: str, limit: int = 5) -> str:
        """Notes that match this prompt, from every agent in this project."""
        query = strip_tags(query).strip()
        if len(query) < 20 or self._excluded(cwd):
            return ""
        try:
            if self.config.server:
                terms = server_query(query)
                if not terms:
                    return ""
                return self._server_context(cwd, limit, terms)
            else:
                reply = as_json(self.transport.worker("POST", "/api/context/semantic", {
                    "q": query, "cwd": cwd, "limit": limit,
                }, timeout=READ_TIMEOUT_S))
        except RequestFailed:
            return ""
        context = reply.get("context")
        return context if isinstance(context, str) else ""
