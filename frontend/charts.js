/**
 * 【五号位专属领地：frontend/charts.js】
 * 职责：底部录音/思考/播报三态声波纹动效 + Benchmark 页面 5 张核心实验评测曲线图渲染。
 */

(function () {
  window.VoiceWave = {
    setState(mode, volumeLevel = 0) {
      const pill = document.getElementById("voice-state-text");
      if (pill) pill.textContent = mode;
      void volumeLevel;
    },
  };

  window.BenchmarkCharts = {
    renderAll(rootEl, benchmarkJson) {
      console.log("[LastPixel Pos5] Render benchmark charts", rootEl, benchmarkJson);
    },
  };
})();
