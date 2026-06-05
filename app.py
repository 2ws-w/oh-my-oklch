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
import webview

from bridge import Bridge


def main():
    # Ensure the project root is importable
    base = os.path.dirname(os.path.abspath(__file__))
    if base not in sys.path:
        sys.path.insert(0, base)

    bridge = Bridge()

    html_path = os.path.join(base, "web", "index.html")

    window = webview.create_window(
        title="oh-my-oklch",
        url=html_path,
        width=360,
        height=660,
        min_size=(320, 520),
        frameless=True,
        on_top=True,
        easy_drag=False,
        background_color="#f5f5f7",
        js_api=bridge,
    )

    bridge.set_window(window)

    webview.start(debug=False)


if __name__ == "__main__":
    main()
