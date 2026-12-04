"""Frontend smoke tests (offline, no browser needed).

Checks that the single-page interface is served intact: every ES module that index.html/app.js import exists and is
served as JavaScript, every navigation route has a view, the security rules for the client code hold (no HTML
injection sinks, no credentials in browser storage, CSP present), and - when Node.js is installed - every module
parses. A visual/keyboard check in a real browser is a separate, manual step (see SEMINAR_QUICKSTART.md).
"""
import http.client
import pathlib
import re
import shutil
import subprocess
import sys
import threading
import unittest
from http.server import ThreadingHTTPServer

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _range_env  # noqa: E402,F401  (must come before any agentrange import)

from agentrange import server  # noqa: E402

WEB = pathlib.Path(__file__).resolve().parent.parent / "web"
MODULES = sorted(p for p in (WEB / "js").glob("*.js"))
ROUTES = ["overview", "demo", "lab", "defenses", "compare", "results", "recordings", "settings"]


def imports_of(path):
    return re.findall(r"""^\s*import\s[^'"]*['"](\.{1,2}/[^'"]+)['"]""", path.read_text(encoding="utf-8"), re.M)


class StaticFilesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.srv.daemon_threads = True
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def get(self, path):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.request("GET", path)
        try:
            r = c.getresponse()
            return r.status, r.getheader("Content-Type") or "", r.read().decode("utf-8", "replace")
        finally:
            c.close()

    def test_index_has_shell_and_csp(self):
        st, ctype, body = self.get("/")
        self.assertEqual(st, 200)
        self.assertIn("text/html", ctype)
        self.assertIn("Content-Security-Policy", body)
        self.assertIn("script-src 'self'", body)
        for el in ('id="sidebar"', 'id="nav"', 'id="main"', 'id="modetoggle"', 'id="presentbtn"', 'id="fsbtn"', 'class="skip"', 'id="sr-status"', 'id="toasts"'):
            self.assertIn(el, body, el)
        self.assertNotRegex(body, r"<script(?![^>]*\bsrc=)[^>]*>", "no inline scripts (CSP forbids them)")
        for css in re.findall(r'href="([^"]+\.css)"', body):
            st, ctype, _ = self.get("/" + css)
            self.assertEqual((st, "text/css" in ctype), (200, True), css)

    def test_every_imported_module_is_served_as_javascript(self):
        seen, todo = set(), [WEB / "app.js"]
        while todo:
            f = todo.pop()
            if f in seen:
                continue
            seen.add(f)
            rel = "/" + f.relative_to(WEB).as_posix()
            st, ctype, _ = self.get(rel)
            self.assertEqual(st, 200, rel)
            self.assertIn("javascript", ctype, rel)
            for imp in imports_of(f):
                target = (f.parent / imp).resolve()
                self.assertTrue(target.is_file(), f"{rel} imports missing {imp}")
                todo.append(target)
        self.assertGreaterEqual(len(seen), 12)

    def test_every_route_has_a_view(self):
        app = (WEB / "app.js").read_text(encoding="utf-8")
        for r in ROUTES:
            self.assertRegex(app, r"\['%s', '[^']+', '[a-z]+', '[^']+', \w+View\]" % r, r)
        for view in re.findall(r"(\w+View)\]", app):
            self.assertRegex(app, r"import \{[^}]*\b%s\b" % view, view)

    def test_path_traversal_is_refused(self):
        st, _, _ = self.get("/../agentrange/server.py")
        self.assertNotEqual(st, 200)


class ClientCodeRulesTest(unittest.TestCase):
    def test_no_html_injection_sinks(self):
        for f in MODULES + [WEB / "app.js"]:
            src = f.read_text(encoding="utf-8")
            for sink in (".innerHTML", ".outerHTML =", "insertAdjacentHTML", "document.write", "eval(", "new Function("):
                self.assertNotIn(sink, src, f"{f.name} uses {sink}")

    def test_no_credentials_in_browser_storage(self):
        for f in MODULES + [WEB / "app.js"]:
            src = f.read_text(encoding="utf-8")
            for m in re.finditer(r"prefs\.set\(\s*['\"]([^'\"]+)['\"]", src):
                self.assertNotRegex(m.group(1).lower(), r"key|token|secret|password|auth", f"{f.name} stores {m.group(1)}")
            self.assertNotRegex(src, r"(localStorage|sessionStorage)\.setItem\([^)]*(api_?key|token|secret)", f.name)

    def test_api_key_field_is_a_password_input(self):
        src = (WEB / "js" / "views.js").read_text(encoding="utf-8")
        self.assertRegex(src, r"type: 'password', autocomplete: 'off'")

    def test_reduced_motion_and_themes_exist(self):
        css = (WEB / "app.css").read_text(encoding="utf-8")
        self.assertIn('[data-theme="dark"]', css)
        self.assertIn("prefers-reduced-motion", css)
        self.assertIn(":focus-visible", css)
        self.assertIn("html.present", css)

    @unittest.skipUnless(shutil.which("node"), "Node.js not installed")
    def test_modules_parse(self):
        for f in MODULES + [WEB / "app.js"]:
            r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, f"{f.name}: {r.stderr[:400]}")


if __name__ == "__main__":
    unittest.main()
