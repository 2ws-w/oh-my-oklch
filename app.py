"""oh-my-oklch — OKLCH color picker for digital painting.

A floating, always-on-top window that sits above your painting app (CSP,
Photoshop, SAI) and lets you pick colors in the perceptually-uniform
OKLCH color space.

Usage:
    python app.py
    pyinstaller oh-my-oklch.spec   (to build standalone .exe)
"""

import os
import sys
from pathlib import Path
import webview

from bridge import Bridge


def main():
    # Ensure the project root is importable
    base = os.path.dirname(os.path.abspath(__file__))
    if base not in sys.path:
        sys.path.insert(0, base)

    bridge = Bridge()
    initial_size = bridge.get_initial_window_size()

    # Use file:// URI to handle special chars in path (e.g. #)
    html_path = Path(base) / "web" / "index.html"
    html_url = html_path.as_uri()

    window = webview.create_window(
        title="oh-my-oklch",
        url=html_url,
        width=initial_size["width"],
        height=initial_size["height"],
        min_size=(initial_size["min_width"], initial_size["min_height"]),
        frameless=True,
        on_top=True,
        easy_drag=False,
        background_color="#ece9ef",
        js_api=bridge,
    )

    bridge.set_window(window)

    webview.start(debug=False)


if __name__ == "__main__":
    main()
