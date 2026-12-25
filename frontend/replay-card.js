/**
 * 【一号位专属领地：frontend/replay-card.js】
 * 职责：单局探索轨迹与语音对话回放归档卡渲染与重放控制。
 */

(function () {
  function renderReplayCard(containerEl, replayItem) {
    if (!containerEl || !replayItem) return;
    const card = document.createElement("article");
    card.className = "replay-card";
    card.innerHTML = `
      <h4>${replayItem.title || "未命名巡检记录"}</h4>
      <p class="replay-question">提问：${replayItem.question_text || ""}</p>
      <p class="replay-answer">结论：${replayItem.final_reveal?.answer_text || ""}</p>
    `;
    containerEl.appendChild(card);
  }

  window.ReplayCard = { renderReplayCard };
})();
