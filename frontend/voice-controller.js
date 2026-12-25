/**
 * 【一号位专属领地：frontend/voice-controller.js】
 * 职责：麦克风权限申请、MediaRecorder 采音、VAD 静音自动结束、
 *       ASR 实时字幕预览、TTS 播报与 Barge-in 随时打断 / 浏览器 SpeechSynthesis 离线兜底。
 */

(function () {
  let currentAudio = null;
  let lastSpokenScript = "";

  function stopCurrentPlayback() {
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.currentTime = 0;
      currentAudio = null;
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    window.VoiceWave?.setState?.("idle", 0);
  }

  function speakFallback(text) {
    if (!("speechSynthesis" in window) || !text) return;
    stopCurrentPlayback();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "zh-CN";
    utter.onstart = () => window.VoiceWave?.setState?.("speaking", 0.6);
    utter.onend = () => window.VoiceWave?.setState?.("idle", 0);
    window.speechSynthesis.speak(utter);
  }

  function playTTS({ spokenScript, audioBase64 }) {
    lastSpokenScript = spokenScript || "";
    const mode = document.getElementById("tts-mode-select")?.value || "full";
    if (mode === "mute") return;

    stopCurrentPlayback();
    if (audioBase64) {
      currentAudio = new Audio(`data:audio/mp3;base64,${audioBase64}`);
      currentAudio.onplay = () => window.VoiceWave?.setState?.("speaking", 0.7);
      currentAudio.onended = () => window.VoiceWave?.setState?.("idle", 0);
      currentAudio.onerror = () => speakFallback(lastSpokenScript);
      currentAudio.play().catch(() => speakFallback(lastSpokenScript));
    } else if (lastSpokenScript) {
      speakFallback(lastSpokenScript);
    }
  }

  window.VoiceController = {
    bargeIn: stopCurrentPlayback,
    playTTS,
    replayLast: () => playTTS({ spokenScript: lastSpokenScript, audioBase64: null }),
  };
})();
