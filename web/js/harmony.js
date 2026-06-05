/* oh-my-oklch — color harmony generator (pure JS)

   Generates complementary, triadic, and analogous color schemes
   by rotating the hue in OKLCH space (keeping L and C fixed).
*/

(function () {
  "use strict";

  var schemes = {
    complementary: { label: "互补色",  hues: [0, 180] },
    triadic:       { label: "三角色",  hues: [0, 120, 240] },
    analogous:     { label: "邻近色",  hues: [0, -30, 30] },
    tetradic:      { label: "四角色",  hues: [0, 90, 180, 270] },
  };

  var harmonyPanel = null;
  var isOpen = false;

  function createPanel() {
    if (harmonyPanel) return harmonyPanel;
    var panel = document.createElement("div");
    panel.id = "harmony-panel";
    panel.className = "harmony-panel";
    panel.style.display = "none";

    var header = document.createElement("div");
    header.className = "harmony-header";
    header.innerHTML = '<span>🎨 配色方案</span><button class="harmony-close">✕</button>';
    panel.appendChild(header);
    header.querySelector(".harmony-close").addEventListener("click", function (e) {
      e.stopPropagation();
      togglePanel();
    });

    var grid = document.createElement("div");
    grid.className = "harmony-grid";
    panel.appendChild(grid);
    document.getElementById("app").appendChild(panel);
    harmonyPanel = panel;
    return panel;
  }

  function togglePanel() {
    var panel = createPanel();
    isOpen = !isOpen;
    panel.style.display = isOpen ? "flex" : "none";
    if (isOpen) generateAll();
  }

  function getCurrentState() {
    var L = parseFloat(document.querySelector(".slider-l .slider-input").value) || 0.63;
    var C = parseFloat(document.querySelector(".slider-c .slider-input").value) || 0.17;
    var H = parseFloat(document.querySelector(".slider-h .slider-input").value) || 280;
    return { L: L, C: C, H: H };
  }

  function generateAll() {
    var panel = createPanel();
    var grid = panel.querySelector(".harmony-grid");
    grid.innerHTML = "";

    var st = getCurrentState();

    Object.keys(schemes).forEach(function (key) {
      var scheme = schemes[key];
      var row = document.createElement("div");
      row.className = "harmony-row";

      var label = document.createElement("span");
      label.className = "harmony-label";
      label.textContent = scheme.label;
      row.appendChild(label);

      var swatches = document.createElement("div");
      swatches.className = "harmony-swatches";

      scheme.hues.forEach(function (offset) {
        var h = (st.H + offset + 360) % 360;
        var hex = OKLCH.oklchToHex(st.L, st.C, h);

        var dot = document.createElement("div");
        dot.className = "harmony-dot";
        dot.style.backgroundColor = hex;
        dot.title = hex;
        dot.addEventListener("click", function (e) {
          e.stopPropagation();
          if (typeof window.setOKLCH === "function") {
            window.setOKLCH(st.L, st.C, h);
          }
          togglePanel();
        });
        swatches.appendChild(dot);
      });

      row.appendChild(swatches);
      grid.appendChild(row);
    });
  }

  var harmonyBtn = document.getElementById("btn-harmony");
  if (harmonyBtn) {
    harmonyBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      togglePanel();
    });
  }

  console.log("[oh-my-oklch] harmony loaded (pure JS)");
})();
