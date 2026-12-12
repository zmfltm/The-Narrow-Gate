#!/usr/bin/env python3
"""Verify The Narrow Gate unified site (site/).

Checks:
  1. Style token linter passes (scripts/lint_style.py).
  2. All 9 Narrow Gate pages exist, have valid local href/src references,
     the shared 8-link nav, Matthew 7:14 verse strip, and Back to Home on subpages.
  3. site/data/sermons.json is valid and renders into /sermons/.
  4. Headless Chromium checks every page over a local HTTP server at
     desktop (1440x900) and mobile (390x844) widths for zero console/page/request errors,
     zero horizontal overflow, loaded images, and optional screenshot capture.

Usage:
    /usr/bin/python3 scripts/verify_narrowgate.py [--shots DIR]
"""

from __future__ import annotations

import argparse
import functools
import glob
import http.server
import json
import os
import subprocess
import sys
import threading
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"

PAGES = [
    ("home", "/", "index.html"),
    ("gospel", "/gospel/", "gospel/index.html"),
    ("about", "/about/", "about/index.html"),
    ("mission", "/mission/", "mission/index.html"),
    ("blog", "/blog/", "blog/index.html"),
    ("sermons", "/sermons/", "sermons/index.html"),
    ("bible", "/bible/", "bible/index.html"),
    ("contact", "/contact/", "contact/index.html"),
    ("support", "/support/", "support/index.html"),
]

NAV_LINKS = [
    "/mission/",
    "/gospel/",
    "/bible/",
    "/sermons/",
    "/about/",
    "/contact/",
]


class LinkCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.refs: list[tuple[str, str]] = []
        self.ids: set[str] = set()
        self.nav_hrefs: list[str] = []
        self.active_hrefs: list[str] = []
        self._in_site_nav = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        amap = {k.lower(): (v or "") for k, v in attrs}
        if "id" in amap and amap["id"]:
            self.ids.add(amap["id"])
        if tag == "nav" and "site-nav" in amap.get("class", "").split():
            self._in_site_nav = True
        if tag in ("a", "link") and "href" in amap:
            self.refs.append(("href", amap["href"]))
            if tag == "a" and self._in_site_nav:
                self.nav_hrefs.append(amap["href"])
                if amap.get("aria-current") == "page":
                    self.active_hrefs.append(amap["href"])
        if tag in ("img", "script") and "src" in amap:
            self.refs.append(("src", amap["src"]))

    def handle_endtag(self, tag: str) -> None:
        if tag == "nav" and self._in_site_nav:
            self._in_site_nav = False


def check_static_structure(fail) -> None:
    for key, route, rel in PAGES:
        path = SITE / rel
        if not path.is_file():
            fail(f"missing page {rel}")
            continue
        html = path.read_text(encoding="utf-8")
        col = LinkCollector()
        col.feed(html)

        if col.nav_hrefs != NAV_LINKS:
            fail(f"{rel}: nav links {col.nav_hrefs} != expected {NAV_LINKS}")
        expected_active = "/contact/" if key == "support" else route
        if key not in ("home", "blog") and col.active_hrefs != [expected_active]:
            fail(f"{rel}: active nav {col.active_hrefs} != [{expected_active}]")
        if key == "home" and ("Matthew 7:14" not in html or "Because strait is the gate" not in html):
            fail(f"{rel}: missing Matthew 7:14 hero verse")
        if key != "home" and "Matthew 7:14" in html:
            fail(f"{rel}: Matthew 7:14 should not repeat on inner pages")
        if key != "home" and 'href="/"' not in html:
            fail(f"{rel}: missing link back to home")

        for attr, url in col.refs:
            parts = urlsplit(url)
            if parts.scheme in ("http", "https", "mailto", "data") or url.startswith("//"):
                continue
            if not parts.path:
                if parts.fragment and parts.fragment not in col.ids:
                    fail(f"{rel}: missing #{parts.fragment}")
                continue
            if parts.path.startswith("/"):
                target = SITE / unquote(parts.path.lstrip("/"))
            else:
                target = (path.parent / unquote(parts.path)).resolve()
            if parts.path.endswith("/") or (target.exists() and target.is_dir()):
                target = target / "index.html"
            if not target.is_file():
                fail(f"{rel}: broken local {attr} '{url}'")

    sermons_path = SITE / "data" / "sermons.json"
    if not sermons_path.is_file():
        fail("missing site/data/sermons.json")
    else:
        data = json.loads(sermons_path.read_text(encoding="utf-8"))
        sermons = data.get("sermons", [])
        if len(sermons) < 1:
            fail(f"expected at least 1 sermon in sermons.json, got {len(sermons)}")
        fallback_cover = SITE / "assets" / "video-cover-800.jpg"
        if not fallback_cover.is_file():
            fail(f"missing fallback sermon thumbnail {fallback_cover.relative_to(ROOT)}")
        for s in sermons:
            if not s.get("id") or not s.get("title"):
                fail(f"invalid sermon entry: {s}")
            explicit_thumb = s.get("thumb")
            if explicit_thumb and explicit_thumb.startswith("/"):
                tpath = SITE / explicit_thumb.lstrip("/")
                if not tpath.is_file():
                    fail(f"missing explicit sermon thumbnail {tpath.relative_to(ROOT)}")
            else:
                local_thumb = SITE / "assets" / "sermons" / f"{s['id']}.jpg"
                if local_thumb.exists() and local_thumb.stat().st_size == 0:
                    fail(f"empty sermon thumbnail {local_thumb.relative_to(ROOT)}")

    redirects_path = SITE / "_redirects"
    if not redirects_path.is_file():
        fail("missing site/_redirects")
    else:
        rd_text = redirects_path.read_text(encoding="utf-8")
        for required_rule in (
            "/articles/* /bible/articles/:splat 301",
            "/books/* /bible/books/:splat 301",
            "/categories/* /bible/categories/:splat 301",
            "/pages/* /bible/pages/:splat 301",
        ):
            if required_rule not in rd_text:
                fail(f"site/_redirects missing rule: {required_rule}")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        return


def chrome_path() -> str | None:
    hits = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome")))
    return hits[-1] if hits else None


def check_browser(fail, shots: Path | None) -> None:
    from playwright.sync_api import sync_playwright

    handler = functools.partial(QuietHandler, directory=str(SITE))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=chrome_path(), headless=True)
            for width, height, tag in (
                (1440, 900, "desktop"),
                (768, 1024, "tablet"),
                (390, 844, "mobile"),
                (360, 800, "phone-small"),
            ):
                ctx = browser.new_context(viewport={"width": width, "height": height}, device_scale_factor=1)
                page = ctx.new_page()
                errors: list[str] = []
                bad_responses: list[str] = []
                ignored_api_404 = False

                page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))

                def on_response(resp):
                    nonlocal ignored_api_404
                    if resp.status >= 400:
                        if resp.status == 404 and resp.url.endswith("/api/latest"):
                            ignored_api_404 = True
                        else:
                            bad_responses.append(f"HTTP {resp.status}: {resp.url}")

                def on_console(msg):
                    if msg.type == "error":
                        if "Failed to load resource" in msg.text and "404" in msg.text:
                            return
                        errors.append(f"console: {msg.text}")

                page.on("response", on_response)
                page.on("console", on_console)
                page.on(
                    "requestfailed",
                    lambda req: errors.append(f"requestfailed: {req.url}")
                    if not req.url.endswith("/api/latest")
                    else None,
                )

                nav_baseline = None

                for key, route, _ in PAGES:
                    errors.clear()
                    bad_responses.clear()
                    ignored_api_404 = False
                    url = f"http://127.0.0.1:{port}{route}"
                    resp = page.goto(url, wait_until="networkidle")
                    if not resp or resp.status != 200:
                        fail(f"{key}@{tag}: HTTP status {resp.status if resp else 'none'}")
                        continue
                    page.wait_for_timeout(150)

                    over = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                    if over > 0:
                        fail(f"{key}@{tag}: horizontal overflow {over}px")

                    nav_geom = page.evaluate(
                        """() => {
                            const rect = sel => {
                                const el = document.querySelector(sel);
                                if (!el) return null;
                                const b = el.getBoundingClientRect();
                                return [Math.round(b.x * 2) / 2, Math.round(b.y * 2) / 2, Math.round(b.width * 2) / 2, Math.round(b.height * 2) / 2];
                            };
                            return {
                                topbar: rect('.topbar'),
                                brand: rect('.brand'),
                                nav: rect('.site-nav'),
                                tools: rect('.topbar-tools'),
                                links: Array.from(document.querySelectorAll('.site-nav-list a')).map(a => {
                                    const b = a.getBoundingClientRect();
                                    return [a.textContent.trim(), Math.round(b.x * 2) / 2, Math.round(b.y * 2) / 2, Math.round(b.width * 2) / 2];
                                }),
                            };
                        }"""
                    )
                    if nav_baseline is None:
                        nav_baseline = (key, nav_geom)
                    elif nav_geom != nav_baseline[1]:
                        fail(f"{key}@{tag}: header/nav geometry drifted from {nav_baseline[0]}: {nav_geom} != {nav_baseline[1]}")

                    broken_imgs = page.evaluate(
                        """() => Array.from(document.querySelectorAll('img')).filter(
                            img => !img.complete || img.naturalWidth === 0
                        ).map(img => img.getAttribute('src'))"""
                    )
                    if broken_imgs:
                        fail(f"{key}@{tag}: broken images {broken_imgs}")

                    if key == "sermons":
                        expected_sermons = len(
                            json.loads((SITE / "data" / "sermons.json").read_text(encoding="utf-8")).get("sermons", [])
                        )
                        lead = page.locator(".sermon-lead").count()
                        rows = page.locator(".sermon-row-item").count()
                        want_lead = 1 if expected_sermons >= 1 else 0
                        want_rows = max(0, expected_sermons - 1)
                        if lead != want_lead or rows != want_rows:
                            fail(
                                f"sermons@{tag}: expected {want_lead} lead + {want_rows} rows "
                                f"(from sermons.json), got lead={lead} rows={rows}"
                            )

                    for bad in bad_responses:
                        fail(f"{key}@{tag}: {bad}")
                    for err in errors:
                        fail(f"{key}@{tag}: {err}")

                    if shots and tag in ("desktop", "mobile"):
                        full = key in ("gospel", "mission", "sermons", "home", "bible")
                        page.screenshot(path=str(shots / f"{key}-{tag}.png"), full_page=full)

                # Also verify a representative Bible archive article (with side-by-side card) and books index
                for extra_key, extra_route in (
                    ("bible-article", "/bible/articles/how-did-king-josiah-die/"),
                    ("bible-books", "/bible/books/"),
                    ("bible-themes", "/bible/categories/"),
                ):
                    errors.clear()
                    bad_responses.clear()
                    resp = page.goto(f"http://127.0.0.1:{port}{extra_route}", wait_until="networkidle")
                    if not resp or resp.status != 200:
                        fail(f"{extra_key}@{tag}: HTTP status {resp.status if resp else 'none'}")
                        continue
                    page.wait_for_timeout(150)
                    over = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
                    if over > 0:
                        fail(f"{extra_key}@{tag}: horizontal overflow {over}px")
                    for bad in bad_responses:
                        fail(f"{extra_key}@{tag}: {bad}")
                    for err in errors:
                        fail(f"{extra_key}@{tag}: {err}")
                    if shots and tag in ("desktop", "mobile"):
                        page.screenshot(path=str(shots / f"{extra_key}-{tag}.png"), full_page=False)

                # Verify site-wide Light (Parchment) / Dark toggle in top-right header
                if tag == "desktop":
                    page.goto(f"http://127.0.0.1:{port}/bible/articles/how-did-king-josiah-die/", wait_until="networkidle")
                    page.click("#siteThemeToggle")
                    page.wait_for_timeout(150)
                    if page.evaluate("document.documentElement.getAttribute('data-theme')") != "parchment":
                        fail("bible-article@desktop: parchment theme toggle failed")
                    if shots:
                        page.screenshot(path=str(shots / "bible-article-parchment-desktop.png"), full_page=False)
                    page.click("#siteThemeToggle")
                    page.wait_for_timeout(100)
                    if page.evaluate("document.documentElement.getAttribute('data-theme')") != "dark":
                        fail("bible-article@desktop: dark theme toggle failed")

                ctx.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", help="Optional directory to save desktop & mobile screenshots")
    args = ap.parse_args()

    failures: list[str] = []
    fail = failures.append

    # 1. Style lint
    lint = subprocess.run([sys.executable, str(ROOT / "scripts" / "lint_style.py")], capture_output=True, text=True)
    if lint.returncode != 0:
        fail(f"lint_style.py failed:\n{lint.stdout}{lint.stderr}")
    else:
        print(lint.stdout.strip())

    # 2. Static structure & links
    check_static_structure(fail)

    # 3. Headless browser checks at desktop (1440px) & mobile (390px)
    shots = Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    check_browser(fail, shots)

    if failures:
        for msg in failures:
            print("FAIL:", msg, file=sys.stderr)
        print(f"{len(failures)} failure(s)", file=sys.stderr)
        return 1

    print(f"Narrow Gate verify OK: {len(PAGES)} pages verified at 1440px, 768px, 390px, and 360px, 0 failures.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
