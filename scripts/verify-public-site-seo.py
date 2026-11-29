"""Exercise the real static guide pages without external calls or user data."""

import argparse
import functools
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PAGES = ("", "zenme-suan-fen.html", "gu-fen-zhun-ma.html", "shua-ti-ji-fen.html")


def verify(output):
    output.mkdir(parents=True, exist_ok=True)
    handler = functools.partial(SimpleHTTPRequestHandler, directory=ROOT / "site")
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        base = f"http://127.0.0.1:{server.server_port}"
        threading.Thread(target=server.serve_forever, daemon=True).start()
        results = []
        try:
            with sync_playwright() as driver:
                executable = os.environ.get("ROLLIERANK_SEO_CHROMIUM")
                browser = driver.chromium.launch(**({"executable_path": executable} if executable else {}))
                for width in (320, 390, 430, 1280):
                    page = browser.new_page(viewport={"width": width, "height": 800}, reduced_motion="reduce")
                    page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
                    for path in PAGES:
                        response = page.goto(f"{base}/{path}")
                        assert response and response.ok, path
                        guide = page.locator(".seo-content")
                        if not path:
                            assert page.get_by_text("卷卷小榜是微信行测估分小程序", exact=False).first.is_visible()
                            for target in PAGES[1:]:
                                assert guide.locator(f'.seo-guide-links a[href="/{target}"]').is_visible()
                        summary = guide.locator("summary")
                        panel = guide.locator(".seo-reading__body")
                        assert summary.is_visible() and not panel.is_visible(), path
                        summary.focus()
                        page.keyboard.press("Enter")
                        assert panel.is_visible(), f"{path}: keyboard did not reveal the guide"
                        rect = panel.bounding_box()
                        assert rect and 0 <= rect["x"] and rect["x"] + rect["width"] <= width, (path, width, rect)
                        assert panel.evaluate("(el) => el.scrollWidth <= el.clientWidth + 1"), (path, width)
                        if path in ("", "zenme-suan-fen.html"):
                            summary.scroll_into_view_if_needed()
                            page.screenshot(path=output / f"{width}-{path or 'home'}.png")
                        page.keyboard.press("Enter")
                        assert not panel.is_visible()
                        results.append({"path": "/" + path, "width": width, "keyboard": "pass"})
                    page.close()
                browser.close()
        finally:
            server.shutdown()
    print(json.dumps({"verified": results}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "test-results/verification/site-seo")
    verify(parser.parse_args().output)
