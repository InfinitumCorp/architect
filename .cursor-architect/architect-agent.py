# Architect 8h coding agent via OmniRoute auto/best-coding. Do not print secrets.
import json, os, re, subprocess, sys, time, traceback, urllib.request, urllib.error, uuid
from pathlib import Path

ROOT = Path(r"C:\Users\1\Documents\github\_wt-claude-architect-8h")
BRIEF = ROOT / "ARCHITECT-8H-QWEN-BRIEF.md"
LOG = ROOT / ".cursor-architect" / "agent.log"
KEY_PATH = Path(os.environ.get("OMNIROUTE_KEY_PATH", r"C:\Users\1\AppData\Roaming\omniroute\_agent_secrets\OMNIROUTE_API_KEY"))
BASE = os.environ.get("OPENAI_BASE_URL", "http://127.0.0.1:20128/v1").rstrip("/")
MODEL = os.environ.get("ARCHITECT_MODEL", "auto/best-coding")
HOURS = float(os.environ.get("ARCHITECT_HOURS", "8"))
SKIP_WRITE_PARTS = {".cursor-architect", ".git", "node_modules", ".vscode"}
DENY_CMD = re.compile(
    r"\b(git\s+(merge|pull|rebase|cherry-pick)|gh\s+pr\s+merge|wrangler|terraform\s+apply|kubectl\s+apply|\bdeploy\b|wsl(?:\.exe)?|FABRIC_HRVST_URL)\b",
    re.I,
)
ALLOWED_TOOLS = ("list_dir", "read_file", "write_file", "run_cmd")
TOOL_ALIASES = {
    "list_packages": "list_dir",
    "search_packages": "list_dir",
    "list": "list_dir",
    "ls": "list_dir",
    "dir": "list_dir",
    "read": "read_file",
    "open": "read_file",
    "cat": "read_file",
    "write": "write_file",
    "edit": "write_file",
    "bash": "run_cmd",
    "shell": "run_cmd",
    "command": "run_cmd",
}

def log(msg: str) -> None:
    line = time.strftime("%Y-%m-%d %H:%M:%S") + " " + msg
    print(line, flush=True)
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with LOG.open("a", encoding="utf-8") as f:
        f.write(line + "\n")

def load_key() -> str:
    key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not key and KEY_PATH.exists():
        key = KEY_PATH.read_text(encoding="utf-8").strip()
    if not key:
        raise SystemExit("BLOCKER: OmniRoute API key not available")
    return key

def allowed_path(p: Path) -> bool:
    try:
        rp = p.resolve()
        root = ROOT.resolve()
    except Exception:
        return False
    if rp != root and root not in rp.parents:
        return False
    parts = set(rp.parts)
    if parts & SKIP_WRITE_PARTS and rp != root:
        # allow reading/listing skipped dirs, but write_file checks separately
        return True
    return True

def blocked_write(p: Path) -> bool:
    try:
        rp = p.resolve()
        root = ROOT.resolve()
    except Exception:
        return True
    if rp == root or (root not in rp.parents and rp != root):
        return True
    rel_parts = rp.relative_to(root).parts
    if rel_parts and rel_parts[0] in SKIP_WRITE_PARTS:
        return True
    name = rp.name
    if name in {"ARCHITECT-8H-QWEN-BRIEF.md"}:
        return True
    return False

def normalize_list_path(path: str) -> str:
    raw = (path or "").strip().replace("\\", "/")
    low = raw.lower().strip("/")
    if not raw or low in (".", "hrvst", "repo", "root"):
        return "."
    return raw

def tool_list(path: str) -> str:
    path = normalize_list_path(path)
    p = (ROOT / path).resolve() if not Path(path).is_absolute() else Path(path).resolve()
    if not allowed_path(p):
        return "ERROR: path not in the Architect worktree"
    if not p.exists():
        return "ERROR: not found"
    if p.is_file():
        return p.name
    items = []
    for child in sorted(p.iterdir(), key=lambda x: (not x.is_dir(), x.name.lower())):
        if child.name in SKIP_WRITE_PARTS:
            continue
        items.append(("d " if child.is_dir() else "f ") + child.name)
        if len(items) >= 200:
            items.append("...truncated")
            break
    return "\n".join(items) or "(empty)"

def tool_read(path: str, max_chars: int = 20000) -> str:
    p = (ROOT / path).resolve() if not Path(path).is_absolute() else Path(path).resolve()
    if not allowed_path(p) or blocked_write(p) and ".cursor-architect" in p.parts:
        if not allowed_path(p):
            return "ERROR: path not allowed"
    if not allowed_path(p):
        return "ERROR: path not allowed"
    if not p.is_file():
        return "ERROR: not a file"
    text = p.read_text(encoding="utf-8", errors="replace")
    if len(text) > max_chars:
        return text[:max_chars] + "\n...truncated..."
    return text

def tool_write(path: str, content: str) -> str:
    p = (ROOT / path).resolve() if not Path(path).is_absolute() else Path(path).resolve()
    if not allowed_path(p) or blocked_write(p):
        return "ERROR: path not allowed"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding="utf-8")
    return f"WROTE {p} ({len(content)} chars)"

def tool_run(cmd: str) -> str:
    if DENY_CMD.search(cmd or ""):
        return "ERROR: command blocked (no merge/deploy; do not set FABRIC_HRVST_URL)"
    normalized = normalize_cmd(cmd)
    try:
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                normalized,
            ],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=180,
        )
        out = (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else "")
        if len(out) > 16000:
            out = out[:16000] + "\n...truncated..."
        return f"exit={proc.returncode}\n{out}"
    except Exception as e:
        return f"ERROR: {e}"

def arg_value(args: dict, *keys, default=""):
    for k in keys:
        if not k:
            continue
        v = args.get(k)
        if v is not None and str(v).strip():
            return str(v).strip()
    return default

def arg_path(args: dict, default=""):
    return arg_value(
        args,
        "path", "file", "file_path", "filepath", "filePath", "filename",
        "target", "src", "source", "name",
        default=default,
    )

def normalize_cmd(cmd: str) -> str:
    s = (cmd or "").strip()
    if not s:
        return s
    # Translate common Unix / cmd forms that break under cmd.exe or bare PowerShell.
    m = re.match(r"^ls(?:\s+-\w+)*\s*(.*)$", s)
    if m:
        path = (m.group(1) or "").strip().strip('"') or "."
        return f'Get-ChildItem -Force -LiteralPath "{path}"'
    m = re.match(r"^(?:cat|type)\s+(.+)$", s, re.I)
    if m:
        path = m.group(1).strip().strip('"')
        return f'Get-Content -Raw -LiteralPath "{path}"'
    m = re.match(r"^dir\s+(.+)$", s, re.I)
    if m:
        path = m.group(1).strip().strip('"')
        return f'Get-ChildItem -Force -LiteralPath "{path}"'
    return s

def run_tool(name: str, args: dict) -> str:
    name = TOOL_ALIASES.get((name or "").strip(), (name or "").strip())
    if name == "list_dir":
        return tool_list(arg_path(args, default=".") or arg_value(args, "package_name", "query", "dir", "directory", "folder", default="."))
    if name == "read_file":
        return tool_read(arg_path(args))
    if name == "write_file":
        return tool_write(arg_path(args), arg_value(args, "content", "file content", "body", "text", "data", default=""))
    if name == "run_cmd":
        return tool_run(arg_value(args, "cmd", "command", "shell", "bash", default=""))
    return (
        f"ERROR: unknown tool {name}. Allowed tools are only list_dir, read_file, write_file, run_cmd. "
        'Retry immediately with {"tool":"list_dir","path":"src"}'
    )

def pack_messages(messages: list) -> list:
    # CFP demo chats: 10 messages max, sticky first prompt, and 6000-char prompt cap.
    # Unique salt starts a new chat; keep the whole packed prompt under the cap.
    system = (messages[0].get("content") if messages else "") or ""
    if len(system) > 1800:
        system = system[:1800] + "\n...truncated..."
    salt = "cfp_session=" + uuid.uuid4().hex
    system_out = system + "\n" + salt
    prefix = "Local conversation so far (fresh model call; use this context):\n\n"
    suffix = "\n\nReply with ONE allowed tool JSON only. Allowed: list_dir, read_file, write_file, run_cmd. Stay in this Architect worktree. read_file accepts path, file, or file_path."
    budget = 5400 - len(system_out) - len(prefix) - len(suffix)
    if budget < 400:
        budget = 400
    parts = []
    used = 0
    for m in reversed(messages[1:]):
        role = m.get("role") or "user"
        content = (m.get("content") or "").strip()
        max_item = 700
        if len(content) > max_item:
            content = content[:max_item] + "\n...truncated..."
        piece = f"[{role}]\n{content}"
        if used + len(piece) + 2 > budget:
            break
        parts.append(piece)
        used += len(piece) + 2
        if len(parts) >= 8:
            break
    parts.reverse()
    user = prefix + "\n\n".join(parts) + suffix
    packed = [
        {"role": "system", "content": system_out},
        {"role": "user", "content": user},
    ]
    total = sum(len(m["content"]) for m in packed)
    if total > 5900:
        packed[1]["content"] = user[: max(200, 5900 - len(system_out) - 20)]
    return packed

def chat(key: str, messages: list) -> dict:
    payload = {"model": MODEL, "messages": pack_messages(messages), "temperature": 0.2, "max_tokens": 2048}
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        BASE + "/chat/completions",
        data=data,
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")[:1000]
        body = re.sub(r"(sk-|Bearer )[^\s\"]+", r"\1[redacted]", body)
        raise RuntimeError(f"HTTP {e.code}: {body}")

FENCE_RE = re.compile(r"```(?:json)?\s*(\{.*?\})\s*```", re.S)
WRITE_RE = re.compile(
    r"TOOL:\s*write_file\s*PATH:\s*(.+?)\n```(?:[a-zA-Z0-9_+-]+)?\n(.*?)```",
    re.S,
)

def _loads_maybe(text: str):
    try:
        obj = json.loads(text)
        if isinstance(obj, dict) and obj.get("tool"):
            return obj
    except Exception:
        return None
    return None

def extract_actions(text: str) -> list:
    actions = []
    for m in WRITE_RE.finditer(text or ""):
        actions.append({"tool": "write_file", "path": m.group(1).strip(), "content": m.group(2)})
    for m in FENCE_RE.finditer(text or ""):
        obj = _loads_maybe(m.group(1))
        if obj:
            actions.append(obj)
    if not actions:
        decoder = json.JSONDecoder()
        s = text or ""
        i = 0
        while True:
            j = s.find("{", i)
            if j < 0:
                break
            try:
                obj, end = decoder.raw_decode(s, j)
            except Exception:
                i = j + 1
                continue
            if isinstance(obj, dict) and obj.get("tool"):
                actions.append(obj)
            i = end
    return actions

def main() -> int:
    os.chdir(ROOT)
    deadline = time.time() + HOURS * 3600
    key = load_key()
    brief = BRIEF.read_text(encoding="utf-8") if BRIEF.exists() else "Build SCALVS completely and mirror open-source OpenBot into SCALVS, keeping Infinitum/SCALVS branding."
    log("=" * 72)
    log("Architect 8h build starting")
    log(f"worktree={ROOT}")
    log(f"model={MODEL} via {BASE}")
    log("qwen_route=auto/best-coding via OmniRoute http://127.0.0.1:20128/v1 (8h; do not use :8080 or a 32B pin)")
    log(f"deadline_hours={HOURS}")
    system = (
        brief
        + "\n\nYou are a coding agent in a local git worktree of Architect (feat/architect-coding-suite). "
        "Just build. Do not pause for questions. Stay in this worktree. "
        "Do not invent production secrets or hosts. "
        "Do not merge PRs, including PR #70. Do not deploy. Commit on feat/architect-coding-suite when a coherent change is ready, then push. "
        "Do not commit .cursor-architect, .vscode, or ARCHITECT-8H-QWEN-BRIEF.md. Keep working until the hours are done.\n"
        "ALLOWED TOOLS (use only these names):\n"
        '{"tool":"list_dir","path":"src"}\n'
        '{"tool":"list_dir","path":"test"}\n'
        '{"tool":"read_file","path":"README.md"}\n'
        '{"tool":"read_file","file_path":"package.json"}\n'
        "read_file/write_file/list_dir accept path, file, or file_path. run_cmd runs in Windows PowerShell; ls, cat, and dir are translated.\n"
        "Do NOT use wsl.exe or install Ubuntu. Use Windows-native tools or Git Bash at C:/Program Files/Git/bin/bash.exe.\n"
        "For writing files, use:\n"
        "TOOL: write_file\nPATH: src/relative/path\n```\nfile content\n```\n"
        'or {"tool":"write_file","path":"src/file.ts","content":"..."}\n'
        "Do not use web_search, github_search, list_packages, search_packages, fetch_url_content, or any other tool name. "
        "Start by listing src and test and reading README.md and package.json, then implement the next most useful increment. "
        "After you have listed a folder once, write the next code increment. Emit one complete tool JSON only."
    )
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": "Begin the 8-hour Architect SCALVS + OpenBot build now. List the repo, read README.md and current SCALVS/OpenBot work, then implement. Reply with a tool JSON."},
    ]
    turns = 0
    last_beat = 0
    while time.time() < deadline:
        remain = int(deadline - time.time())
        if time.time() - last_beat >= 60:
            log(f"heartbeat turns={turns} remaining_sec={remain}")
            last_beat = time.time()
        try:
            resp = chat(key, messages)
        except Exception as e:
            err = str(e)[:400]
            log("chat_error " + err)
            if "429" in err or "Start a new chat" in err:
                time.sleep(1)
            else:
                time.sleep(8)
            continue
        choice = (resp.get("choices") or [{}])[0]
        msg = choice.get("message") or {}
        model_echo = resp.get("model")
        if model_echo:
            log("upstream_model=" + str(model_echo))
        content = (msg.get("content") or "").strip()
        if content:
            log("assistant: " + content[:800].replace("\n", " / "))
            messages.append({"role": "assistant", "content": content})
        actions = extract_actions(content)
        if actions:
            results = []
            for args in actions[:3]:
                name = args.get("tool") or ""
                log(f"tool {name} {json.dumps({k:v for k,v in args.items() if k!='content'})[:300]}")
                result = run_tool(name, args)
                log("tool_result " + result[:400].replace("\n", " / "))
                results.append(f"{name}: {result}")
            messages.append({"role": "user", "content": "Tool results:\n" + "\n\n".join(results) + f"\n\nContinue. Remaining about {remain//60} minutes. Reply with the next allowed tool JSON."})
        else:
            messages.append({"role": "user", "content": f'No allowed tool JSON was parsed. Reply with one of list_dir, read_file, write_file, or run_cmd only. Example: {{"tool":"list_dir","path":"src"}}. Remaining about {remain//60} minutes. Continue the Architect SCALVS + OpenBot build.'})
        turns += 1
        if len(messages) > 80:
            messages = [messages[0]] + messages[-50:]
        time.sleep(1)
    log("Architect 8h build time elapsed; exiting.")
    return 0

if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception:
        log("FATAL " + traceback.format_exc()[:2000])
        raise
