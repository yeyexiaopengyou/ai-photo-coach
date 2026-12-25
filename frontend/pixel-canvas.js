/**
 * 【五号位专属领地：frontend/pixel-canvas.js】
 * 职责：左侧传统 10KB 糊图 vs 右侧渐进局部锐化拼图画布（雷达扫描框动效、Copilot 推荐虚线框、鼠标手动框选回调）。
 */

(function () {
  let selectCallback = null;

  window.PixelCanvas = {
    initSession(sessionInitPacket) {
      console.log("[LastPixel Pos5] PixelCanvas.initSession", sessionInitPacket?.session_id);
    },
    applyRegionPacket(regionPacket) {
      console.log("[LastPixel Pos5] PixelCanvas.applyRegionPacket", regionPacket?.bbox_norm);
    },
    showCopilotProposal(bboxNorm, estimatedBytes) {
      console.log("[LastPixel Pos5] Copilot proposal", bboxNorm, estimatedBytes);
    },
    onBoxSelect(cb) {
      selectCallback = cb;
    },
    _emitSelect(bboxNorm) {
      if (typeof selectCallback === "function") selectCallback(bboxNorm);
    },
  };
})();
