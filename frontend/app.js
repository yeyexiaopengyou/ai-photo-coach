/**
 * 【一号位专属领地：frontend/app.js】
 * 职责：Web 主工作台页面路由、三模式状态机（Autonomous / Copilot / Manual）、
 *       与三号位 communication/ WebSocket 网关对接（及离线 sample-replays.json 兜底）。
 */

(function () {
  const state = {
    sessionId: null,
    controlMode: "autonomous",
    budgetBytes: 10240,
    usedBytes: 0,
    remainingBytes: 10240,
    lastPointerHint: null,
    ws: null,
  };

  function initTabs() {
    const tabs = document.querySelectorAll(".tab-btn");
    const pages = document.querySelectorAll(".page-view");
    tabs.forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetId = btn.getAttribute("data-target");
        tabs.forEach((t) => t.classList.toggle("active", t === btn));
        pages.forEach((p) => {
          const active = p.id === targetId;
          p.classList.toggle("active", active);
          p.hidden = !active;
        });
      });
    });
  }

  function initBudgetSlider() {
    const slider = document.getElementById("budget-slider");
    const label = document.getElementById("budget-label");
    if (!slider || !label) return;
    slider.addEventListener("input", () => {
      const kb = Number(slider.value);
      state.budgetBytes = kb * 1024;
      state.remainingBytes = state.budgetBytes - state.usedBytes;
      label.textContent = `${kb} KB (${state.budgetBytes.toLocaleString()} B)`;
      updateBudgetUI();
    });
  }

  function updateBudgetUI() {
    const usedEl = document.getElementById("used-bytes");
    const remEl = document.getElementById("remaining-bytes");
    const barEl = document.getElementById("budget-progress-bar");
    if (usedEl) usedEl.textContent = state.usedBytes.toLocaleString();
    if (remEl) remEl.textContent = Math.max(0, state.remainingBytes).toLocaleString();
    if (barEl && state.budgetBytes > 0) {
      const pct = Math.max(0, Math.min(100, (state.remainingBytes / state.budgetBytes) * 100));
      barEl.style.width = `${pct}%`;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    initTabs();
    initBudgetSlider();
    updateBudgetUI();
    // 挂载五号位画布框选回调（契约钩子）
    if (window.PixelCanvas && typeof window.PixelCanvas.onBoxSelect === "function") {
      window.PixelCanvas.onBoxSelect((bboxNorm) => {
        console.log("[LastPixel Pos1] Manual/Copilot ROI selected:", bboxNorm);
      });
    }
  });

  window.LastPixelApp = { state, updateBudgetUI };
})();
