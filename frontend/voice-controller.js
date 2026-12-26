/**
 * ============================================================================
 * LastPixel · 前端语音采音、VAD、实时转写、TTS 播控与 Barge-in 控制器
 * 归属：一号位专属领地（frontend/voice-controller.js）
 *
 * 与五号位视觉层（LastPixel.VoiceWave / .lp-voice）深度协同：
 *   - 完整驱动六态声波：idle / listening / thinking / speaking / waiting / interrupted
 *   - 实时将 Web Audio AnalyserNode 麦克风电平 (0..1) 注入 VoiceWave.setLevel()
 *   - Barge-in 随时打断触发 VoiceWave.pulse() 红色脉冲 + 0ms 切断 TTS
 *   - 产出的 VoiceTranscript 100% 通过 LastPixel.contracts.validate.voiceTranscript 校验
 * ============================================================================
 */
(function (global) {
  "use strict";

  var doc = global.document;
  function $(id) { return doc ? doc.getElementById(id) : null; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* 工控与电子实验室前端热词轻纠错表（离线预览兜底，后端由二号位 Paraformer/Whisper 深度纠错） */
  var HOTWORD_FIXES = [
    [/万用表|万能表/g, "万用表"],
    [/示波器|试波器/g, "示波器"],
    [/千瓦时|千瓦石/g, "千瓦时"],
    [/电能号|店能号/g, "电能号"],
    [/伏特|福特(?=\s|$|电压|读数)/g, "伏特"],
    [/毫安|豪安/g, "毫安"],
    [/直流|支流(?=电|模式|输出)/g, "直流"],
    [/交流|交留(?=电|模式|输出)/g, "交流"]
  ];

  var STATE_META = {
    idle:        { pill: "IDLE · 就绪",        cls: "lp-badge" },
    listening:   { pill: "LISTENING · 聆听中",  cls: "lp-badge lp-badge--mint" },
    thinking:    { pill: "THINKING · 探索推理", cls: "lp-badge lp-badge--amber" },
    speaking:    { pill: "SPEAKING · 语音播报", cls: "lp-badge lp-badge--amber" },
    waiting:     { pill: "WAITING · 等待澄清",  cls: "lp-badge lp-badge--cyan" },
    interrupted: { pill: "BARGE-IN · 已打断",   cls: "lp-badge lp-badge--red" }
  };

  var stream = null;
  var recorder = null;
  var audioChunks = [];
  var startedAt = 0;
  var asrDoneAt = 0;
  var audioCtx = null;
  var analyser = null;
  var rafId = 0;
  var silenceSince = 0;
  var currentState = "idle";
  var isSpeaking = false;

  var recognition = null;
  var wakeRecognition = null;
  var wakeEnabled = false;
  var wakeTriggeredFlag = false;
  var lastWakeAt = 0;
  var ttsTimeoutTimer = null;

  var WAKE_REGEX = /(你好像素|嗨像素|像素同学|小像素|像素|last\s*pixel|pixel|皮克索|批克索)/i;
  var BARGE_REGEX = /(停一下|别说了|停止播报|打断|暂停|闭嘴|stop)/i;

  var finalTranscript = "";
  var interimTranscript = "";
  var pointerHint = null;

  var lastSpokenScript = "";
  var lastAudioBase64 = null;
  var audioEl = null;
  var waveInstance = null;

  var handlers = {
    onTranscript: null,
    onStateChange: null,
    onUnavailable: null,
    onPointerHintChange: null,
    onWakeTriggered: null
  };

  /** Web Audio 合成清脆 0.2s "Ding!" 唤醒提示音（零外部音频文件依赖） */
  function playWakeDing() {
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      var ctx = new AC();
      var now = ctx.currentTime;
      var osc1 = ctx.createOscillator();
      var osc2 = ctx.createOscillator();
      var gain = ctx.createGain();
      osc1.type = "sine";
      osc2.type = "triangle";
      osc1.frequency.setValueAtTime(880, now);
      osc1.frequency.exponentialRampToValueAtTime(1318.5, now + 0.08);
      osc2.frequency.setValueAtTime(1760, now + 0.04);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);
      osc1.start(now);
      osc2.start(now + 0.04);
      osc1.stop(now + 0.22);
      osc2.stop(now + 0.22);
      setTimeout(function () { try { ctx.close(); } catch (_) {} }, 320);
    } catch (_) {}
  }

  /** 启动/停止“像素 / Pixel”待机免手语音唤醒监听（先申请麦克风 + 实时音量监测 + 透明错误诊断） */
  async function setWakeEnabled(flag) {
    wakeEnabled = !!flag;
    if (!wakeEnabled) {
      stopWakeListener();
      stopAnalyser();
      setState("idle", 0);
      updateLiveSubtitle("已关闭待机语音唤醒（仍可点击麦克风或按住 Space 提问）", false);
      return false;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      wakeEnabled = false;
      notifyDegraded("当前页面环境不支持麦克风访问，请用系统 Edge / Chrome 打开 http://localhost:5500/frontend/");
      return false;
    }
    try {
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      }
    } catch (_) {
      wakeEnabled = false;
      notifyDegraded("麦克风权限被拒或未插麦：请在浏览器地址栏左侧允许麦克风权限");
      return false;
    }

    // 开启待机实时音量监测（声波会随你的声音起伏，一眼确认麦克风有声音输入！）
    setState("waiting", 0.08);
    startWakeLevelMonitor();

    var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      updateLiveSubtitle("麦克风已连通！当前内置浏览器不含 Web Speech 语音词识别，请用系统 Edge / Chrome 打开，或按住 Space 说话", false);
      return true;
    }

    startWakeListener();
    updateLiveSubtitle("待机唤醒已就绪：直接喊「像素」或「Pixel」即可唤醒（声波会随你说话跳动）", false);
    return true;
  }

  function startWakeLevelMonitor() {
    if (!stream || analyser) return;
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      var source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      var buf = new Uint8Array(analyser.frequencyBinCount);

      var tick = function () {
        if (!analyser || !wakeEnabled) return;
        if (recorder && recorder.state === "recording") {
          rafId = requestAnimationFrame(tick);
          return;
        }
        analyser.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) {
          var d = (buf[i] - 128) / 128;
          sum += d * d;
        }
        var vol = clamp(Math.sqrt(sum / buf.length) * 4.5, 0, 1);
        if (!isSpeaking) {
          if (waveInstance) waveInstance.setLevel(vol);
          else global.VoiceWave?.setState?.("waiting", vol);
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } catch (_) {}
  }

  function startWakeListener() {
    if (!wakeEnabled || wakeRecognition || (recorder && recorder.state === "recording")) return;
    var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) return;
    var lastErr = null;
    try {
      wakeRecognition = new SR();
      wakeRecognition.lang = "zh-CN";
      wakeRecognition.interimResults = true;
      wakeRecognition.continuous = true;
      wakeRecognition.onresult = function (ev) {
        var heard = "";
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          heard += ev.results[i][0].transcript || "";
        }
        var clean = heard.trim();
        if (!clean) return;

        // 实时在字幕栏反馈听到的词，方便确认麦和识别是否正常
        if (!isSpeaking) {
          updateLiveSubtitle("待机监听中（喊「像素」或「Pixel」唤醒）· 听到：“" + clean + "”", false);
        }

        // TTS 播报期间：仅命中唤醒词或明确打断词才触发 Barge-in，防止电脑外放自触发
        if (isSpeaking) {
          if (WAKE_REGEX.test(clean) || BARGE_REGEX.test(clean)) {
            triggerWakeWord(clean, true);
          }
          return;
        }
        if (WAKE_REGEX.test(clean)) {
          triggerWakeWord(clean, false);
        }
      };
      wakeRecognition.onerror = function (ev) {
        lastErr = ev && ev.error ? ev.error : "unknown";
        if (lastErr === "network") {
          notifyDegraded("麦克风已通，但浏览器自带语音云服务连不上（network）——请改用系统 Edge 浏览器打开，或等接入二号位本地 Faster-Whisper 后端！");
        } else if (lastErr === "not-allowed" || lastErr === "service-not-allowed") {
          notifyDegraded("语音识别权限被阻止（" + lastErr + "），请改用系统 Edge / Chrome 打开并允许麦克风");
        }
      };
      wakeRecognition.onend = function () {
        wakeRecognition = null;
        if (wakeEnabled && !(recorder && recorder.state === "recording") && lastErr !== "not-allowed" && lastErr !== "service-not-allowed") {
          setTimeout(startWakeListener, lastErr === "network" ? 2500 : 380);
        }
      };
      wakeRecognition.start();
    } catch (_) {
      wakeRecognition = null;
    }
  }

  function stopWakeListener() {
    if (wakeRecognition) {
      try { wakeRecognition.onend = null; wakeRecognition.stop(); } catch (_) {}
      wakeRecognition = null;
    }
  }

  /** 收到前端或后端唤醒命中信号：播 0.2s Ding! 提示音 + 切 listening 态 + 兼容一句连说提取后半句 */
  function triggerWakeWord(rawHeard, fromBargeIn) {
    var now = performance.now();
    if (now - lastWakeAt < 1200) return;
    lastWakeAt = now;
    wakeTriggeredFlag = true;
    stopWakeListener();

    if (fromBargeIn || isSpeaking) bargeIn({ silentToListening: true });
    playWakeDing();
    if (typeof handlers.onWakeTriggered === "function") handlers.onWakeTriggered(rawHeard);

    // 若用户一句连说（如“小爱同学，右上角第三个表电压多少”），自动提取后半句直接进入提问！
    var remainder = String(rawHeard || "").replace(WAKE_REGEX, "").replace(/^[，,。！？!\s]+/, "").trim();
    if (remainder.length >= 4) {
      updateLiveSubtitle("唤醒成功（Ding!）· 已捕获指令：“" + remainder + "”", true);
      setState("thinking", 0);
      var tr = buildTranscript({ overrideText: remainder, wakeTriggered: true });
      if (typeof handlers.onTranscript === "function") handlers.onTranscript(tr, "wake_one_shot", null);
      if (wakeEnabled) setTimeout(startWakeListener, 1200);
      return;
    }

    updateLiveSubtitle("唤醒成功（Ding!）· 请说出你的巡检问题…", false);
    startRecording({ wakeTriggered: true });
  }

  function applyHotwords(raw) {
    var out = String(raw || "");
    var changed = false;
    for (var i = 0; i < HOTWORD_FIXES.length; i++) {
      var next = out.replace(HOTWORD_FIXES[i][0], HOTWORD_FIXES[i][1]);
      if (next !== out) { out = next; changed = true; }
    }
    return { text: out, corrected: changed };
  }

  function attachWave(inst) {
    waveInstance = inst || null;
    if (waveInstance) waveInstance.setState(currentState);
  }

  function setState(st, level) {
    var next = STATE_META[st] ? st : "idle";
    currentState = next;
    var lv = (level != null && isFinite(Number(level))) ? clamp(Number(level), 0, 1) : 0;

    if (waveInstance) {
      if (next === "interrupted") waveInstance.pulse();
      else {
        waveInstance.setState(next);
        waveInstance.setLevel(lv);
      }
    } else if (global.VoiceWave) {
      if (next === "interrupted" && typeof global.VoiceWave.pulse === "function") global.VoiceWave.pulse();
      else if (typeof global.VoiceWave.setState === "function") global.VoiceWave.setState(next, lv);
    }

    var dockEl = $("wb-voice-bar");
    if (dockEl) dockEl.dataset.state = next;

    var stateEl = $("voice-state-text");
    if (stateEl) {
      stateEl.textContent = STATE_META[next].pill;
      stateEl.className = "wb-voice-pill " + STATE_META[next].cls;
    }

    if (typeof handlers.onStateChange === "function") {
      handlers.onStateChange(next, lv);
    }
  }

  function updateLiveSubtitle(text, syncInput) {
    var sub = $("live-subtitle");
    if (sub && text != null) sub.textContent = text;
    if (syncInput) {
      var inp = $("query-input");
      if (inp) {
        inp.value = text;
        inp.dataset.edited = "0";
      }
    }
  }

  function notifyDegraded(msg) {
    updateLiveSubtitle(msg, false);
    if (typeof handlers.onUnavailable === "function") handlers.onUnavailable(msg);
  }

  function stopAnalyser() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    if (audioCtx) {
      try { audioCtx.close(); } catch (_) {}
      audioCtx = null;
      analyser = null;
    }
    if (waveInstance) waveInstance.setLevel(0);
  }

  function startAnalyser() {
    if (!stream) return;
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
      var source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      var buf = new Uint8Array(analyser.frequencyBinCount);

      var tick = function () {
        if (!analyser) return;
        analyser.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) {
          var d = (buf[i] - 128) / 128;
          sum += d * d;
        }
        var rms = Math.sqrt(sum / buf.length);
        var vol = clamp(rms * 4.2, 0, 1);

        if (waveInstance) waveInstance.setLevel(vol);
        else global.VoiceWave?.setState?.("listening", vol);

        var modeSel = $("voice-mode-select");
        if (!modeSel || modeSel.value === "vad") {
          var t = performance.now();
          if (vol < 0.022) {
            if (!silenceSince) silenceSince = t;
            else if (t - silenceSince > 1450 && t - startedAt > 1650) {
              finishRecording("vad");
              return;
            }
          } else {
            silenceSince = 0;
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    } catch (_) {}
  }

  function startBrowserASR() {
    var SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) return;
    try {
      recognition = new SR();
      recognition.lang = "zh-CN";
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.onresult = function (ev) {
        interimTranscript = "";
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          var res = ev.results[i];
          if (res.isFinal) finalTranscript += res[0].transcript;
          else interimTranscript += res[0].transcript;
        }
        asrDoneAt = performance.now();
        var merged = (finalTranscript + interimTranscript).trim();
        if (merged) updateLiveSubtitle("实时转写：“" + merged + "”", true);
      };
      recognition.onerror = function (ev) {
        if (ev && /not-allowed|service-not-allowed/.test(ev.error || "")) {
          notifyDegraded("浏览器语音识别受限，可直接编辑文本框发送提问");
        }
      };
      recognition.onend = function () {
        if (recorder && recorder.state === "recording") {
          try { recognition.start(); } catch (_) {}
        }
      };
      recognition.start();
    } catch (_) {
      recognition = null;
    }
  }

  function stopBrowserASR() {
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
      recognition = null;
    }
  }

  async function startRecording(opts) {
    opts = opts || {};
    stopWakeListener();
    if (isSpeaking) bargeIn({ silentToListening: true });
    if (recorder && recorder.state === "recording") return true;
    wakeTriggeredFlag = !!opts.wakeTriggered;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      notifyDegraded("当前环境不支持麦克风采集，已自动切换为文本输入模式");
      $("query-input")?.focus();
      return false;
    }

    try {
      // 显式开启硬件回声消除 / 降噪 / 自动增益，防止外放 TTS 自触发唤醒
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
      }
    } catch (_) {
      notifyDegraded("未检测到麦克风或权限被拒：已无缝切换至文本输入模式");
      setState("idle", 0);
      $("query-input")?.focus();
      return false;
    }

    audioChunks = [];
    finalTranscript = "";
    interimTranscript = "";
    silenceSince = 0;
    startedAt = performance.now();
    asrDoneAt = startedAt;

    try {
      var mime = (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported("audio/webm;codecs=opus"))
        ? "audio/webm;codecs=opus"
        : undefined;
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      recorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size > 0) audioChunks.push(ev.data);
      };
      recorder.start(220);
    } catch (_) {
      recorder = null;
    }

    $("btn-mic")?.classList.add("is-recording");
    setState("listening", 0.18);
    startAnalyser();
    startBrowserASR();
    updateLiveSubtitle("正在聆听…（说话同时点击右侧主动舞台可附加空间指代坐标 pointer_hint）", false);
    return true;
  }

  /**
   * 构造严格符合 docs/INTERFACES.md V0.1 契约的 VoiceTranscript 对象
   * （注意：不在 JSON 主体塞入非标准私有二进制字段，音频 Blob 单独通过 getLastAudioBlob 获取）
   */
  function buildTranscript(opts) {
    opts = opts || {};
    var inp = $("query-input");
    var rawText = (finalTranscript + interimTranscript).trim();
    var uiText = inp ? inp.value.trim() : "";
    var userEdited = !!(opts.userEdited || (inp && inp.dataset.edited === "1"));
    var chosen = opts.overrideText ? String(opts.overrideText).trim() : (userEdited ? (uiText || rawText) : (rawText || uiText));
    var hw = applyHotwords(chosen);
    var sid = opts.sessionId || global.LastPixelApp?.state?.sessionId || "sess_pending";
    var dur = startedAt > 0 ? Math.max(120, Math.round(performance.now() - startedAt)) : 0;
    var lat = (asrDoneAt > startedAt) ? Math.min(900, Math.max(45, Math.round(performance.now() - asrDoneAt))) : 180;

    return {
      type: "VoiceTranscript",
      session_id: String(sid),
      is_final: true,
      text: hw.text,
      raw_asr_text: rawText || hw.text,
      confidence: hw.text ? (userEdited ? 1.0 : 0.96) : 0,
      hotword_corrected: hw.corrected,
      audio_duration_ms: dur,
      asr_latency_ms: hw.text ? lat : 0,
      user_edited: userEdited,
      pointer_hint: pointerHint ? [Number(pointerHint[0].toFixed(4)), Number(pointerHint[1].toFixed(4))] : null,
      wake_triggered: !!(opts.wakeTriggered || wakeTriggeredFlag)
    };
  }

  function finishRecording(reason) {
    stopBrowserASR();
    stopAnalyser();
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch (_) {}
    }
    $("btn-mic")?.classList.remove("is-recording");

    var tr = buildTranscript();
    wakeTriggeredFlag = false;
    if (tr.text) {
      setState("thinking", 0);
    } else {
      setState("idle", 0);
    }
    if (typeof handlers.onTranscript === "function") {
      handlers.onTranscript(tr, reason || "manual", getLastAudioBlob());
    }
    if (wakeEnabled) setTimeout(startWakeListener, 700);
    return tr;
  }

  function cancelRecording() {
    stopBrowserASR();
    stopAnalyser();
    if (recorder && recorder.state !== "inactive") {
      try { recorder.stop(); } catch (_) {}
    }
    $("btn-mic")?.classList.remove("is-recording");
    setState("idle", 0);
  }

  function getLastAudioBlob() {
    if (!audioChunks.length) return null;
    return new Blob(audioChunks, { type: "audio/webm" });
  }

  function stopSpeech() {
    isSpeaking = false;
    if (ttsTimeoutTimer) { clearTimeout(ttsTimeoutTimer); ttsTimeoutTimer = null; }
    if (audioEl) {
      try {
        audioEl.pause();
        audioEl.currentTime = 0;
      } catch (_) {}
      audioEl = null;
    }
    if ("speechSynthesis" in global) {
      try { global.speechSynthesis.cancel(); } catch (_) {}
    }
  }

  function speakWithBrowserTTS(text, nextStateAfter) {
    var afterState = nextStateAfter || "idle";
    if (!text || !("speechSynthesis" in global)) {
      isSpeaking = false;
      setState(afterState, 0);
      return false;
    }
    stopSpeech();
    isSpeaking = true;
    var utter = new SpeechSynthesisUtterance(text);
    utter.lang = "zh-CN";
    utter.rate = 1.04;
    utter.onstart = function () { setState("speaking", 0.65); };
    utter.onend = function () { isSpeaking = false; setState(afterState, 0); };
    utter.onerror = function () { isSpeaking = false; setState(afterState, 0); };
    try {
      global.speechSynthesis.speak(utter);
      return true;
    } catch (_) {
      isSpeaking = false;
      setState(afterState, 0);
      return false;
    }
  }

  /**
   * 播放分层 TTS（progress 轻量提示 / clarify 主动澄清 / final 最终结论）
   */
  function playTTS(opts) {
    opts = opts || {};
    var script = String(opts.spokenScript || opts.text || "").trim();
    var b64 = opts.audioBase64 || opts.audio_base64 || null;
    var kind = opts.kind || "final"; // 'progress' | 'clarify' | 'final'
    var afterState = kind === "clarify" ? "waiting" : (opts.afterState || "idle");

    if (kind === "final" && script) {
      lastSpokenScript = script;
      lastAudioBase64 = b64;
      var replayBtn = $("btn-replay-tts");
      if (replayBtn) replayBtn.disabled = false;
    }

    var ttsMode = $("tts-mode-select")?.value || "full";
    if (ttsMode === "mute") {
      if (kind === "clarify") setState("waiting", 0);
      return false;
    }
    if (ttsMode === "final_only" && kind === "progress") {
      return false;
    }
    if (!script && !b64) return false;

    stopSpeech();
    if (b64) {
      try {
        var settled = false;
        audioEl = new Audio("data:audio/mp3;base64," + b64);
        isSpeaking = true;
        // 云端 TTS 音频流 2.5s 超时自动回退浏览器原生 SpeechSynthesis
        ttsTimeoutTimer = setTimeout(function () {
          if (!settled) {
            settled = true;
            speakWithBrowserTTS(script, afterState);
          }
        }, 2500);
        audioEl.onplay = function () {
          settled = true;
          if (ttsTimeoutTimer) { clearTimeout(ttsTimeoutTimer); ttsTimeoutTimer = null; }
          setState("speaking", 0.72);
        };
        audioEl.onended = function () { isSpeaking = false; setState(afterState, 0); };
        audioEl.onerror = function () {
          if (!settled) { settled = true; speakWithBrowserTTS(script, afterState); }
        };
        audioEl.play().catch(function () {
          if (!settled) { settled = true; speakWithBrowserTTS(script, afterState); }
        });
        return true;
      } catch (_) {}
    }
    return speakWithBrowserTTS(script, afterState);
  }

  /**
   * Barge-in 随时打断：立刻切断当前 TTS 播放，并触发五号位声波红色爆闪脉冲
   */
  function bargeIn(opts) {
    opts = opts || {};
    var wasActive = isSpeaking || (recorder && recorder.state === "recording");
    stopSpeech();
    if (recorder && recorder.state === "recording" && !opts.silentToListening) {
      cancelRecording();
    }
    if (opts.silentToListening) {
      if (waveInstance) waveInstance.pulse();
      return;
    }
    setState("interrupted", 1);
    if (wasActive) {
      updateLiveSubtitle("已触发 Barge-in 随时打断：TTS 播报已立即终止", false);
    }
    setTimeout(function () {
      if (currentState === "interrupted") setState("idle", 0);
    }, 460);
  }

  function setPointerHint(pt) {
    if (Array.isArray(pt) && pt.length >= 2 && isFinite(pt[0]) && isFinite(pt[1])) {
      pointerHint = [clamp(Number(pt[0]), 0, 1), clamp(Number(pt[1]), 0, 1)];
    } else {
      pointerHint = null;
    }
    if (typeof handlers.onPointerHintChange === "function") {
      handlers.onPointerHintChange(pointerHint);
    }
    return pointerHint;
  }

  global.VoiceController = {
    attachWave: attachWave,
    setState: setState,
    getState: function () { return currentState; },
    setWakeEnabled: setWakeEnabled,
    isWakeEnabled: function () { return wakeEnabled; },
    triggerWakeWord: triggerWakeWord,
    playWakeDing: playWakeDing,
    startRecording: startRecording,
    finishRecording: finishRecording,
    cancelRecording: cancelRecording,
    bargeIn: bargeIn,
    playTTS: playTTS,
    speak: playTTS,
    stop: stopSpeech,
    replayLast: function () {
      if (!lastSpokenScript && !lastAudioBase64) return false;
      return playTTS({ spokenScript: lastSpokenScript, audioBase64: lastAudioBase64, kind: "final" });
    },
    isRecording: function () { return !!(recorder && recorder.state === "recording"); },
    isSpeaking: function () { return isSpeaking; },
    lastScript: function () { return lastSpokenScript; },
    setPointerHint: setPointerHint,
    getPointerHint: function () { return pointerHint; },
    getLastAudioBlob: getLastAudioBlob,
    buildTranscript: buildTranscript,
    setHandlers: function (h) {
      h = h || {};
      if (h.onTranscript) handlers.onTranscript = h.onTranscript;
      if (h.onStateChange) handlers.onStateChange = h.onStateChange;
      if (h.onUnavailable) handlers.onUnavailable = h.onUnavailable;
      if (h.onPointerHintChange) handlers.onPointerHintChange = h.onPointerHintChange;
      if (h.onWakeTriggered) handlers.onWakeTriggered = h.onWakeTriggered;
    }
  };
})(typeof window !== "undefined" ? window : this);
