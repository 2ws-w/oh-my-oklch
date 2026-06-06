"""oh-my-oklch — OKLCH color picker for digital painting."""

import os
import sys
from pathlib import Path


def _get_picker_result_file() -> str:
    if len(sys.argv) >= 3 and sys.argv[1] == "--picker-subprocess":
        return sys.argv[2]
    return os.environ.get("OH_MY_OKLCH_RESULT_FILE", "")


def _is_picker_helper_mode() -> bool:
    return len(sys.argv) >= 2 and sys.argv[1] == "--picker-helper"


def main():
    if _is_picker_helper_mode():
        from screengrab import _PICKER_SCRIPT

        namespace: dict[str, object] = {}
        exec(_PICKER_SCRIPT, namespace)
        return

    # ── Frozen picker subprocess entry ──
    result_file = _get_picker_result_file()
    if result_file:
        try:
            from screengrab import _PICKER_SCRIPT, PICK_CANCELLED
            script = _PICKER_SCRIPT.rstrip()
            if script.endswith("main()"):
                script = script[:-6]
            ns = {}
            exec(script, ns)
            run_fn = ns.get("run")
            if run_fn:
                try:
                    result = run_fn()
                except Exception:
                    result = PICK_CANCELLED
                with open(result_file, "w") as f:
                    f.write(result if result else PICK_CANCELLED)
        except Exception:
            try:
                with open(result_file, "w") as f:
                    f.write(PICK_CANCELLED)
            except Exception:
                pass
        return

    # ── Normal app startup ──
    import webview

    from bridge import Bridge

    base = os.path.dirname(os.path.abspath(__file__))
    if base not in sys.path:
        sys.path.insert(0, base)

    bridge = Bridge()
    initial_size = bridge.get_initial_window_size()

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
