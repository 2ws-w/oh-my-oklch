/* oh-my-oklch — main application logic

   Color math is pure JS (OKLCH.*).  The Python bridge is only
   used for system-level operations: clipboard, screen pick,
   palette I/O, and window control.
*/

(function () {
  "use strict";

  // ====================================================================
  //  State
  // ====================================================================

  var RANGES = { L: [0, 1], C: [0, 0.47], H: [0, 360] };
  var STEPS = { L: 0.01, C: 0.01, H: 1 };
  var C_SRGB = 0.37;
  var PICK_STATUS = {
    CANCELLED: "__CANCELLED__",
    ERROR: "__ERROR__",
  };

  var state = {
    L: 0.63,
    C: 0.17,
    H: 280,
    hex: "#B08AFF",
    gamut: "srgb",
    lockL: false,
    lockC: false,
    lockH: false,
  };

  // ====================================================================
  //  Bridge helper (only for system calls)
  // ====================================================================

  function api(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (window.pywebview && window.pywebview.api) {
      return window.pywebview.api[method].apply(null, args);
    }
    return Promise.resolve(null);
  }

  // ====================================================================
  //  DOM helpers
  // ====================================================================

  var $ = function (sel) { return document.querySelector(sel); };
  var swatchEl = $(".swatch-preview");
  var swatchHex = $(".swatch-hex");
  var gamutWarn = $(".gamut-warning");
  var topmostButton = document.getElementById("btn-toggle-topmost");

  // ====================================================================
  //  UI updates (all pure JS, no bridge)
  // ====================================================================

  function updateSwatch() {
    state.hex = OKLCH.oklchToHex(state.L, state.C, state.H);
    state.gamut = OKLCH.gamutCheck(state.L, state.C, state.H);
    swatchEl.style.backgroundColor = state.hex;
    swatchHex.textContent = state.hex;
    gamutWarn.classList.toggle("show", state.gamut !== "srgb");
    gamutWarn.textContent =
      state.gamut === "p3" ? "超出 sRGB (P3)" :
      state.gamut === "out" ? "超出 P3" : "";
  }

  function updateSliderUI(axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var thumb = row.querySelector(".slider-thumb");
    var input = row.querySelector(".slider-input");
    var range = RANGES[axis];
    thumb.style.left = ((state[axis] - range[0]) / (range[1] - range[0])) * 100 + "%";
    input.value = state[axis];
  }

  function updateLockButtons() {
    ["L", "C", "H"].forEach(function (k) {
      var btn = document.getElementById("btn-lock-" + k.toLowerCase());
      if (btn) {
        btn.textContent = (state["lock" + k] ? "🔒 " : "🔓 ") + k;
        btn.classList.toggle("active", state["lock" + k]);
      }
    });
  }

  function updateTopmostButton(isOnTop) {
    if (!topmostButton) return;
    topmostButton.classList.toggle("active", !!isOnTop);
    topmostButton.textContent = isOnTop ? "📌" : "📍";
    topmostButton.title = isOnTop ? "当前已置顶，点击取消置顶" : "当前未置顶，点击开启置顶";
  }

  function syncTopmostState() {
    api("get_on_top").then(function (isOnTop) {
      updateTopmostButton(Boolean(isOnTop));
    });
  }

  function refreshUI() {
    updateSwatch();
    updateSliderUI("L");
    updateSliderUI("C");
    updateSliderUI("H");
    updateLockButtons();
    renderSliderGradients();
    updateFormatDisplay();
  }

  // ====================================================================
  //  Core: set OKLCH (pure JS)
  // ====================================================================

  function setOKLCH(L, C, H) {
    if (!state.lockL) state.L = L;
    if (!state.lockC) state.C = C;
    if (!state.lockH) state.H = H;
    refreshUI();
    if (typeof window.onColorChanged === "function") {
      window.onColorChanged(state.L, state.C, state.H);
    }
  }

  window.setOKLCH = setOKLCH;

  // ====================================================================
  //  Screen pick callback (called from Python)
  // ====================================================================

  window.onScreenPick = function (hex) {
    if (!hex) return;
    var c = OKLCH.hexToOklch(hex);
    setOKLCH(c.L, c.C, c.H);
    addToHistory(hex);
  };

  // ====================================================================
  //  Slider gradient strips (pure JS)
  // ====================================================================

  function renderSliderGradients() {
    ["L", "C", "H"].forEach(function (axis) { renderSliderGradient(axis); });
  }

  function renderSliderGradient(axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var canvas = row.querySelector(".slider-track canvas");
    var track = row.querySelector(".slider-track");
    if (!canvas || !track) return;

    var W = track.clientWidth, H = track.clientHeight;
    if (W === 0 || H === 0) return;
    canvas.width = W;
    canvas.height = H;

    var range = RANGES[axis];
    var samples = 100;
    var triples = [];
    for (var i = 0; i <= samples; i++) {
      var val = range[0] + (i / samples) * (range[1] - range[0]);
      triples.push([
        axis === "L" ? val : state.L,
        axis === "C" ? val : state.C,
        axis === "H" ? val : state.H,
      ]);
    }

    var rgbs = OKLCH.batchOklchToRgb(triples);
    var ctx = canvas.getContext("2d");
    var imageData = ctx.createImageData(W, H);
    var data = imageData.data;

    for (var x = 0; x < W; x++) {
      var idx = Math.min(Math.round((x / W) * samples), rgbs.length - 1);
      var rgb = rgbs[idx];
      for (var y = 0; y < H; y++) {
        var off = (y * W + x) * 4;
        data[off] = Math.round(rgb[0] * 255);
        data[off + 1] = Math.round(rgb[1] * 255);
        data[off + 2] = Math.round(rgb[2] * 255);
        data[off + 3] = 255;
      }
    }
    ctx.putImageData(imageData, 0, 0);

    // sRGB boundary on C slider
    if (axis === "C") {
      var lineX = Math.round((C_SRGB / range[1]) * W);
      ctx.beginPath(); ctx.moveTo(lineX, 0); ctx.lineTo(lineX, H);
      ctx.strokeStyle = "rgba(255,100,100,0.5)";
      ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  // ====================================================================
  //  Slider interactions (stopPropagation blocks window drag)
  // ====================================================================

  Object.keys(RANGES).forEach(function (axis) {
    var row = $(".slider-" + axis.toLowerCase());
    if (!row) return;
    var track = row.querySelector(".slider-track");
    var input = row.querySelector(".slider-input");
    var range = RANGES[axis];

    track.addEventListener("mousedown", function (e) {
      e.stopPropagation(); // block window drag
      e.preventDefault();
      var rect = track.getBoundingClientRect();
      function onMove(ev) {
        var pct = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
        var val = range[0] + pct * (range[1] - range[0]);
        val = Math.round(val / STEPS[axis]) * STEPS[axis];
        setOKLCH(
          axis === "L" ? val : state.L,
          axis === "C" ? val : state.C,
          axis === "H" ? val : state.H
        );
      }
      onMove(e);
      function onUp() {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      }
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    input.addEventListener("change", function () {
      try {
        var val = evaluateExpr(input.value);
        var clamped = Math.max(range[0], Math.min(range[1], val));
        setOKLCH(
          axis === "L" ? clamped : state.L,
          axis === "C" ? clamped : state.C,
          axis === "H" ? clamped : state.H
        );
      } catch (_) { input.value = state[axis]; }
    });

    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        var step = e.shiftKey ? STEPS[axis] * 0.1 : STEPS[axis];
        var delta = e.key === "ArrowUp" ? step : -step;
        var val = Math.max(range[0], Math.min(range[1], state[axis] + delta));
        setOKLCH(
          axis === "L" ? val : state.L,
          axis === "C" ? val : state.C,
          axis === "H" ? val : state.H
        );
      }
    });
  });

  function evaluateExpr(expr) {
    var safe = expr.replace(/[^0-9+\-*/.() ]/g, "");
    var result = Function('"use strict"; return (' + safe + ")")();
    if (typeof result !== "number" || isNaN(result)) throw new Error("invalid");
    return result;
  }

  // ====================================================================
  //  Format switching
  // ====================================================================

  var currentFormat = "hex";
  document.querySelectorAll(".fmt-btn").forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      document.querySelectorAll(".fmt-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      currentFormat = btn.dataset.fmt;
      updateFormatDisplay();
    });
  });

  function updateFormatDisplay() {
    switch (currentFormat) {
      case "rgb":
        var srgb = OKLCH.oklchToSrgb(state.L, state.C, state.H);
        swatchHex.textContent = "rgb(" +
          Math.round(Math.max(0, Math.min(1, srgb[0])) * 255) + ", " +
          Math.round(Math.max(0, Math.min(1, srgb[1])) * 255) + ", " +
          Math.round(Math.max(0, Math.min(1, srgb[2])) * 255) + ")";
        break;
      case "oklch":
        swatchHex.textContent = "oklch(" + state.L.toFixed(2) + " " +
          state.C.toFixed(2) + " " + Math.round(state.H) + ")";
        break;
      default:
        swatchHex.textContent = state.hex;
    }
  }

  // ====================================================================
  //  Toolbar buttons
  // ====================================================================

  document.getElementById("btn-copy").addEventListener("click", function (e) {
    e.stopPropagation();
    var text = swatchHex.textContent;
    api("copy_to_clipboard", text);
    var btn = this;
    btn.textContent = "✅ 已复制";
    setTimeout(function () { btn.textContent = "📋 复制"; }, 1500);
  });

  var pickPollTimer = null;
  var pickPollTimeout = null;

  function stopPickPolling() {
    if (pickPollTimer) {
      clearInterval(pickPollTimer);
      pickPollTimer = null;
    }
    if (pickPollTimeout) {
      clearTimeout(pickPollTimeout);
      pickPollTimeout = null;
    }
  }

  function startPick() {
    stopPickPolling();
    api("start_screen_pick").then(function () {
      // Poll for result every 200ms
      pickPollTimer = setInterval(function () {
        api("get_pending_pick").then(function (result) {
          if (!result) return;

          stopPickPolling();

          if (result === PICK_STATUS.CANCELLED) {
            return;
          }

          if (result === PICK_STATUS.ERROR) {
            alert("屏幕取色启动失败。建议先检查 Pillow、tkinter 与多显示器取色环境。");
            return;
          }

          window.onScreenPick(result);
        });
      }, 200);

      // Timeout after 30s
      pickPollTimeout = setTimeout(function () {
        stopPickPolling();
        alert("屏幕取色超时，已自动结束。");
      }, 30000);
    });
  }

  document.getElementById("btn-pick").addEventListener("click", function (e) {
    e.stopPropagation();
    startPick();
  });

  ["L", "C", "H"].forEach(function (k) {
    var btn = document.getElementById("btn-lock-" + k.toLowerCase());
    if (!btn) return;
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      state["lock" + k] = !state["lock" + k];
      updateLockButtons();
    });
  });

  // ====================================================================
  //  Color history
  // ====================================================================

  var MAX_HISTORY = 24;
  var history = [];

  function loadHistory() {
    try { history = JSON.parse(localStorage.getItem("ohmyoklch_history")) || []; }
    catch (_) { history = []; }
  }
  function saveHistory() {
    try { localStorage.setItem("ohmyoklch_history", JSON.stringify(history)); }
    catch (_) {}
  }
  function addToHistory(hex) {
    history = history.filter(function (h) { return h !== hex; });
    history.unshift(hex);
    if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
    saveHistory();
    renderHistoryDots();
  }
  function renderHistoryDots() {
    var c = document.getElementById("history-dots");
    if (!c) return;
    c.innerHTML = "";
    history.forEach(function (hex) {
      var dot = document.createElement("span");
      dot.className = "hist-dot";
      dot.style.backgroundColor = hex;
      dot.title = hex;
      dot.addEventListener("click", function (e) {
        e.stopPropagation();
        var o = OKLCH.hexToOklch(hex);
        setOKLCH(o.L, o.C, o.H);
      });
      c.appendChild(dot);
    });
  }

  // ====================================================================
  //  Palette management (bridge for I/O)
  // ====================================================================

  var paletteSelect = document.getElementById("palette-select");
  function refreshPaletteList() {
    api("list_palettes").then(function (json) {
      var names = JSON.parse(json) || [];
      paletteSelect.innerHTML = '<option value="">— 色板 —</option>';
      names.forEach(function (n) {
        var o = document.createElement("option");
        o.value = n; o.textContent = n;
        paletteSelect.appendChild(o);
      });
    });
  }

  document.getElementById("btn-save-palette").addEventListener("click", function (e) {
    e.stopPropagation();
    var name = prompt("色板名称：", "palette-" + new Date().toISOString().slice(0, 10));
    if (!name) return;
    var colors = history.map(function (h) { return [h, ""]; });
    api("save_palette", name, JSON.stringify(colors)).then(function () {
      refreshPaletteList(); paletteSelect.value = name;
    });
  });

  document.getElementById("btn-load-palette").addEventListener("click", function (e) {
    e.stopPropagation();
    var name = paletteSelect.value;
    if (!name) return;
    api("load_palette", name).then(function (json) {
      var colors = JSON.parse(json) || [];
      if (colors.length > 0) {
        var o = OKLCH.hexToOklch(colors[0][0]);
        setOKLCH(o.L, o.C, o.H);
        colors.forEach(function (p) { addToHistory(p[0]); });
      }
    });
  });

  document.getElementById("btn-delete-palette").addEventListener("click", function (e) {
    e.stopPropagation();
    var name = paletteSelect.value;
    if (!name || !confirm("删除 \"" + name + "\"？")) return;
    api("delete_palette", name).then(refreshPaletteList);
  });

  document.getElementById("btn-export-ase").addEventListener("click", function (e) {
    e.stopPropagation();
    var name = paletteSelect.value;
    if (!name) return;
    api("export_ase", name).then(function (path) {
      if (path) alert("已导出：\n" + path + "\n\nCSP：色板面板 → 导入色板");
    });
  });

  // ====================================================================
  //  Window controls (bridge)
  // ====================================================================

  document.getElementById("btn-close").addEventListener("click", function (e) {
    e.stopPropagation();
    api("close_window");
  });

  document.getElementById("btn-min").addEventListener("click", function (e) {
    e.stopPropagation();
    api("minimize_window");
  });

  if (topmostButton) {
    topmostButton.addEventListener("click", function (e) {
      e.stopPropagation();
      api("toggle_on_top").then(function (isOnTop) {
        updateTopmostButton(Boolean(isOnTop));
      });
    });
  }

  document.getElementById("btn-pick-top").addEventListener("click", function (e) {
    e.stopPropagation();
    startPick();
  });

  // ====================================================================
  //  Init
  // ====================================================================

  loadHistory();
  renderHistoryDots();
  refreshPaletteList();
  syncTopmostState();
  setOKLCH(state.L, state.C, state.H);

  console.log("[oh-my-oklch] ready (pure JS color math)");
})();
