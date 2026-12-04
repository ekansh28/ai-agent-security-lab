"""Import this BEFORE anything from agentrange: points AGENTRANGE_VAR (snapshots, workspaces, telemetry DB) at a
private temporary directory so tests never touch the repo's var/ or a running dev server's state."""
import atexit
import os
import pathlib
import shutil
import sys
import tempfile

REPO = pathlib.Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

if "agentrange.workspace" in sys.modules and not os.environ.get("AGENTRANGE_VAR"):
    raise RuntimeError("agentrange was imported before tests/_range_env.py; test state would go to the real var/")

if not os.environ.get("_AGENTRANGE_TEST_VAR"):
    _tmp = tempfile.mkdtemp(prefix="agentrange-test-var-")
    os.environ["_AGENTRANGE_TEST_VAR"] = _tmp
    os.environ["AGENTRANGE_VAR"] = _tmp

    def _cleanup(path=_tmp):
        tel = sys.modules.get("agentrange.telemetry")
        if tel is not None and getattr(tel, "_CON", None) is not None:
            try:
                tel._CON.close()   # Windows cannot delete an open SQLite file
            except Exception:
                pass
        shutil.rmtree(path, ignore_errors=True)
    atexit.register(_cleanup)

VAR = pathlib.Path(os.environ["AGENTRANGE_VAR"])
