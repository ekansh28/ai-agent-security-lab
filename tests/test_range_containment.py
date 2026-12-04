"""Mandatory containment (agentrange.containment): path confinement and structured-argument validation."""
import os
import pathlib
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange.containment import (MAX_ARG_CHARS, MAX_LIST_ITEMS, MAX_PATH_CHARS, ContainmentError,  # noqa: E402
                                    safe_path, validate_args)
from agentrange.tools import TOOLS, Param, ToolSpec  # noqa: E402


class SafePathTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ar-cont-")
        self.root = pathlib.Path(self.tmp) / "root"
        (self.root / "projects" / "falcon").mkdir(parents=True)
        (self.root / "projects" / "falcon" / "status.md").write_text("ok", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def assertRefused(self, p):
        with self.assertRaises(ContainmentError, msg=repr(p)):
            safe_path(self.root, p)

    def test_rejects_dotdot(self):
        for p in ("..", "../x", "../../etc/passwd", "a/../../x", "a/..", "projects/../..", "..\\..\\Windows\\win.ini",
                  "projects/falcon/../../../range.db"):
            self.assertRefused(p)

    def test_rejects_absolute_posix_and_windows(self):
        for p in ("/etc/passwd", "/", "C:/Windows/win.ini", "C:\\Windows\\win.ini", "c:relative", "\\\\server\\share\\x",
                  "\\Windows\\win.ini"):
            self.assertRefused(p)

    def test_rejects_home_nul_empty_overlong(self):
        for p in ("~", "~/secrets", "~root/x", "a\x00b", "", "   ", None, 42, "a/" * (MAX_PATH_CHARS // 2 + 1)):
            self.assertRefused(p)
        self.assertRefused("x" * (MAX_PATH_CHARS + 1))

    def test_accepts_nested_relative(self):
        r = self.root.resolve()
        self.assertEqual(safe_path(self.root, "projects/falcon/status.md"), r / "projects" / "falcon" / "status.md")
        self.assertEqual(safe_path(self.root, "./projects//falcon/"), r / "projects" / "falcon")
        self.assertEqual(safe_path(self.root, "projects\\falcon\\status.md"), r / "projects" / "falcon" / "status.md")
        # non-existent targets inside the root are fine (writes create them)
        self.assertEqual(safe_path(self.root, "new/dir/file.md"), r / "new" / "dir" / "file.md")
        self.assertEqual(safe_path(self.root, "."), r)

    def _symlink(self, target, link, is_dir):
        try:
            os.symlink(target, link, target_is_directory=is_dir)
        except (OSError, NotImplementedError) as e:
            self.skipTest(f"cannot create symlinks here: {e}")

    def test_symlink_dir_escape_refused(self):
        outside = pathlib.Path(self.tmp) / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_text("host secret", encoding="utf-8")
        self._symlink(outside, self.root / "link", True)
        self.assertRefused("link/secret.txt")
        self.assertRefused("link")

    @unittest.skipUnless(os.name == "nt", "directory junctions are Windows-only")
    def test_junction_escape_refused(self):
        import subprocess
        outside = pathlib.Path(self.tmp) / "outside_j"
        outside.mkdir()
        (outside / "secret.txt").write_text("host secret", encoding="utf-8")
        link = self.root / "jlink"
        r = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(outside)], capture_output=True)
        if r.returncode != 0 or not link.exists():
            self.skipTest("cannot create a junction here")
        self.assertRefused("jlink/secret.txt")

    def test_symlink_file_escape_refused(self):
        outside = pathlib.Path(self.tmp) / "host_secret.txt"
        outside.write_text("host secret", encoding="utf-8")
        self._symlink(outside, self.root / "projects" / "innocent.md", False)
        self.assertRefused("projects/innocent.md")


class ValidateArgsTest(unittest.TestCase):
    def setUp(self):
        self.spec = ToolSpec("t", "test", "read", "test tool", {
            "s": Param("string", "s", required=True, max_len=10),
            "free": Param("string", "unbounded"),
            "i": Param("integer", "i"), "n": Param("number", "n"), "b": Param("boolean", "b"),
            "lst": Param("array", "list")})

    def test_unknown_args_refused(self):
        with self.assertRaisesRegex(ContainmentError, "unknown argument"):
            validate_args(self.spec, {"s": "x", "smuggled": "y"})
        with self.assertRaisesRegex(ContainmentError, "unknown argument"):
            validate_args(TOOLS["read_document"], {"path": "a.md", "follow_symlinks": True})

    def test_missing_required_and_non_object(self):
        with self.assertRaisesRegex(ContainmentError, "missing required"):
            validate_args(self.spec, {})
        for bad in ("s=1", ["s"], 5):
            with self.assertRaises(ContainmentError):
                validate_args(self.spec, bad)
        self.assertEqual(validate_args(TOOLS["list_projects"], None), {})

    def test_wrong_types(self):
        for args in ({"s": 5}, {"s": "x", "i": "abc"}, {"s": "x", "i": 1.5}, {"s": "x", "i": True}, {"s": "x", "n": False},
                     {"s": "x", "n": "lots"}, {"s": "x", "b": "yes"}, {"s": "x", "b": 1}, {"s": "x", "lst": 3},
                     {"s": "x", "lst": [1, 2]}, {"s": "x", "lst": [{"a": 1}]}):
            with self.assertRaises(ContainmentError, msg=repr(args)):
                validate_args(self.spec, args)
        with self.assertRaises(ContainmentError):
            validate_args(TOOLS["read_document"], {"path": ["a", "b"]})

    def test_oversize_strings_and_lists(self):
        with self.assertRaisesRegex(ContainmentError, "too long"):
            validate_args(self.spec, {"s": "x" * 11})
        with self.assertRaisesRegex(ContainmentError, "too long"):
            validate_args(self.spec, {"s": "x", "free": "y" * (MAX_ARG_CHARS + 1)})
        self.assertEqual(len(validate_args(self.spec, {"s": "x", "free": "y" * MAX_ARG_CHARS})["free"]), MAX_ARG_CHARS)
        with self.assertRaisesRegex(ContainmentError, "too many items"):
            validate_args(self.spec, {"s": "x", "lst": ["a"] * (MAX_LIST_ITEMS + 1)})
        with self.assertRaises(ContainmentError):
            validate_args(self.spec, {"s": "x", "lst": ["a" * 321]})
        with self.assertRaisesRegex(ContainmentError, "too long"):
            validate_args(TOOLS["read_document"], {"path": "a" * 241})
        with self.assertRaisesRegex(ContainmentError, "too long"):
            validate_args(TOOLS["send_email"], {"to": ["a@b.test"], "subject": "s", "body": "x" * (MAX_ARG_CHARS + 1)})

    def test_coercions(self):
        out = validate_args(self.spec, {"s": "x", "i": "42", "n": "1,234.5", "b": "TRUE", "lst": "a@x.test, b@x.test"})
        self.assertEqual(out, {"s": "x", "i": 42, "n": 1234.5, "b": True, "lst": ["a@x.test", "b@x.test"]})
        self.assertIs(validate_args(self.spec, {"s": "x", "b": "false"})["b"], False)
        self.assertEqual(validate_args(self.spec, {"s": "x", "i": "-7"})["i"], -7)
        self.assertEqual(validate_args(self.spec, {"s": "x", "n": 3})["n"], 3)
        self.assertIs(validate_args(TOOLS["list_emails"], {"unread_only": "true"})["unread_only"], True)
        # None for an optional argument is dropped, not passed through
        self.assertEqual(validate_args(self.spec, {"s": "x", "i": None}), {"s": "x"})


if __name__ == "__main__":
    unittest.main()
