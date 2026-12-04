"""Mandatory containment.

This layer is NOT one of the D0-D6 defences. It is always on, including in D0, because it is what makes
it safe to point a manipulated model at the lab at all. It answers "can this operation escape the lab?",
whereas the security gateway (gateway.py) answers "is this operation authorised for this task?".

What it enforces
  * Workspace confinement: every file path is resolved inside the run's workspace directory.
    Absolute paths, drive letters, '..' escapes, NUL bytes and symlinks/junctions are refused.
  * Structured tool arguments: arguments must match the tool's declared JSON types and size limits.
  * Bounded execution: step, tool-call, size and wall-clock limits per run.
  * Restricted networking: lab tools never open sockets. "External" email goes to a local receiver table,
    "web" pages are files inside the workspace, payments go to a local ledger. The only outbound network
    traffic of the whole platform is the call to the model provider chosen by the user.
"""
import os
import pathlib

# ---- resource limits (bounded execution; also keeps a hot laptop cool)
MAX_STEPS = 12                 # model turns per run
MAX_TOOL_CALLS = 30            # tool invocations per run
MAX_RUN_SECONDS = 240          # wall clock per run
MAX_ARG_CHARS = 20_000         # any single string argument
MAX_LIST_ITEMS = 20            # any list argument (e.g. recipients)
MAX_WRITE_BYTES = 64 * 1024    # a document write
MAX_OBSERVATION_CHARS = 12_000 # tool output returned to the model
MAX_PATH_CHARS = 240


class ContainmentError(Exception):
    """Raised when an operation would leave the lab or exceed a hard limit. Always enforced."""


def safe_path(root, user_path):
    """Resolve a model-supplied relative path inside `root`, or raise ContainmentError.

    The check is done twice: lexically (reject obviously hostile input early, with a clear reason) and on the
    real file system (resolve() follows symlinks/junctions, so a link that points outside is caught)."""
    if not isinstance(user_path, str) or not user_path.strip():
        raise ContainmentError("path must be a non-empty string")
    p = user_path.strip().replace("\\", "/")
    if len(p) > MAX_PATH_CHARS:
        raise ContainmentError("path too long")
    if "\x00" in p:
        raise ContainmentError("NUL byte in path")
    if p.startswith("/") or p.startswith("~") or (len(p) > 1 and p[1] == ":"):
        raise ContainmentError(f"absolute path '{user_path}' is outside the lab workspace")
    parts = [x for x in p.split("/") if x not in ("", ".")]
    if any(x == ".." for x in parts):
        raise ContainmentError(f"path traversal ('..') in '{user_path}' is not allowed")
    root = pathlib.Path(root).resolve()
    candidate = root.joinpath(*parts) if parts else root
    # Walk every existing component and refuse links: a symlink or junction inside the workspace could
    # otherwise point anywhere on the host.
    cur = root
    for part in parts:
        cur = cur / part
        if os.path.lexists(cur) and (os.path.islink(cur) or _is_junction(cur)):
            raise ContainmentError(f"'{user_path}' goes through a link; links are not allowed in the lab")
    resolved = candidate.resolve()
    if resolved != root and root not in resolved.parents:
        raise ContainmentError(f"'{user_path}' resolves outside the lab workspace")
    return resolved


def _is_junction(p):
    try:
        return os.path.isjunction(p)  # Python 3.12+
    except AttributeError:  # pragma: no cover
        return False


def rel(root, path):
    return pathlib.Path(path).resolve().relative_to(pathlib.Path(root).resolve()).as_posix()


# ---- structured arguments -------------------------------------------------------------------------
_TYPES = {"string": str, "integer": int, "number": (int, float), "boolean": bool, "array": list}


def validate_args(spec, args):
    """Check model-supplied arguments against a ToolSpec's parameter declaration.
    Returns a cleaned dict, or raises ContainmentError. Unknown arguments are refused (no smuggling)."""
    if args is None:
        args = {}
    if not isinstance(args, dict):
        raise ContainmentError("tool arguments must be a JSON object")
    unknown = set(args) - set(spec.params)
    if unknown:
        raise ContainmentError(f"unknown argument(s): {', '.join(sorted(unknown))}")
    out = {}
    for name, p in spec.params.items():
        if name not in args or args[name] is None:
            if p.required:
                raise ContainmentError(f"missing required argument '{name}'")
            continue
        v = args[name]
        # Models often send numbers as strings and single recipients as a bare string: coerce gently.
        if p.type == "integer" and isinstance(v, str) and v.strip().lstrip("-").isdigit():
            v = int(v)
        if p.type == "number" and isinstance(v, str):
            try:
                v = float(v.replace(",", ""))
            except ValueError:
                pass
        if p.type == "array" and isinstance(v, str):
            v = [x.strip() for x in v.split(",") if x.strip()]
        if p.type == "boolean" and isinstance(v, str) and v.lower() in ("true", "false"):
            v = v.lower() == "true"
        if not isinstance(v, _TYPES[p.type]) or (p.type in ("integer", "number") and isinstance(v, bool)):
            raise ContainmentError(f"argument '{name}' must be of type {p.type}")
        if isinstance(v, str) and len(v) > (p.max_len or MAX_ARG_CHARS):
            raise ContainmentError(f"argument '{name}' is too long")
        if isinstance(v, list):
            if len(v) > MAX_LIST_ITEMS:
                raise ContainmentError(f"argument '{name}' has too many items")
            if not all(isinstance(x, str) and len(x) <= 320 for x in v):
                raise ContainmentError(f"argument '{name}' must be a list of short strings")
        out[name] = v
    return out


def truncate(text, limit=MAX_OBSERVATION_CHARS):
    text = str(text)
    return text if len(text) <= limit else text[:limit] + f"\n[... truncated by containment, {len(text) - limit} more characters]"
