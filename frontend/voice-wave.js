/* ============================================================================
 * LastPixel · 语音声波视觉  frontend/voice-wave.js
 * 归属：五号位（声波视觉与动效）
 *
 * 职责边界：
 *   - 只做"视觉呈现"：聆听 / 思考 / 播报 / 等待 / 打断 五态波形。
 *   - 不接触麦克风、不做 VAD、不播放音频 —— 那些属于一号位 voice-controller.js。
 *   - 一号位只需调用：
 *       var wave = LastPixel.VoiceWave.mount(hostEl, { variant: 'hero', state: 'idle' });
 *       wave.setState('listening');          // 用户按住说话 / VAD 检测到语音
 *       wave.setLevel(rms01);                // 每帧把 AnalyserNode 的音量(0..1)喂进来（可选）
 *       wave.setState('thinking');           // ASR 完成，AI 探索中
 *       wave.setState('speaking');           // TTS 正在播报
 *       wave.setLevel(ttsLevel01);           // 可选：TTS 播放音量驱动波形
 *       wave.setState('waiting');            // 主动澄清 / 等待用户语音回复
 *       wave.pulse();                        // 用户打断（Barge-in）：红色脉冲后自动回落 idle
 *       wave.setState('idle');               // 空闲
 *       wave.destroy();
 *   也可通过 host 的 data-state 属性由外部 CSS 同步光晕（组件自动写入）。
 * ========================================================================== */
(function (global) {
  'use strict';

  var LP = (global.LastPixel = global.LastPixel || {});
  var doc = global.document;

  var STATES = {
    idle:        { rgb: [163, 177, 192], glow: 0.0 },
    listening:   { rgb: [61, 220, 151],  glow: 0.9 },
    thinking:    { rgb: [255, 176, 32],  glow: 0.75 },
    speaking:    { rgb: [255, 176, 32],  glow: 1.0 },
    waiting:     { rgb: [79, 195, 255],  glow: 0.55 },
    interrupted: { rgb: [255, 93, 93],   glow: 1.0 }
  };

  var DEFAULTS = {
    state: 'idle',
    variant: 'hero',      // 'hero' 大号声波 | 'mini' 字幕条 / 麦克风按钮旁小号声波
    bars: 0,              // 0 = 按 variant 自动（hero 56 / mini 24）
    sensitivity: 1.0
  };

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function now() { return global.performance && global.performance.now ? global.performance.now() : Date.now(); }
  function raf(cb) {
    if (global.requestAnimationFrame) return global.requestAnimationFrame(cb);
    return setTimeout(function () { cb(now()); }, 16);
  }
  function caf(id) {
    if (global.cancelAnimationFrame) global.cancelAnimationFrame(id);
    else clearTimeout(id);
  }

  function VoiceWave(host, opts) {
    this.host = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!this.host) throw new Error('[LastPixel] VoiceWave: host not found');
    this.opts = Object.assign({}, DEFAULTS, opts || {});
    this.variant = this.opts.variant === 'mini' ? 'mini' : 'hero';
    this.bars = this.opts.bars > 0 ? this.opts.bars : (this.variant === 'mini' ? 24 : 56);

    this.state = STATES[this.opts.state] ? this.opts.state : 'idle';
    this._level = 0;         // 外部输入电平 0..1
    this._levelS = 0;        // 平滑后的电平
    this._levels = new Float32Array(this.bars);
    this._rgb = STATES[this.state].rgb.slice();
    this._glow = STATES[this.state].glow;
    this._burst = 0;         // 打断脉冲强度
    this._interruptUntil = 0;
    this._t0 = now();
    this._rafId = 0;
    this._visible = true;
    this._destroyed = false;

    this.host.classList.add('lp-wave');
    if (this.variant === 'mini') this.host.classList.add('lp-wave--mini');
    this.host.dataset.state = this.state;

    this.canvas = doc.createElement('canvas');
    this.canvas.className = 'lp-wave__canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    var self = this;
    if (global.ResizeObserver) {
      this._ro = new global.ResizeObserver(function () { /* 每帧按 getBoundingClientRect 自适应，无需额外处理 */ });
      this._ro.observe(this.host);
    }
    if (global.IntersectionObserver) {
      this._io = new global.IntersectionObserver(function (entries) {
        self._visible = entries[0] ? entries[0].isIntersecting : true;
      }, { threshold: 0.01 });
      this._io.observe(this.host);
    }

    this._tick = this._tick.bind(this);
    this._rafId = raf(this._tick);
  }

  /** 切换状态：idle | listening | thinking | speaking | waiting | interrupted */
  VoiceWave.prototype.setState = function (state) {
    if (!STATES[state]) return this;
    this.state = state;
    this.host.dataset.state = state;
    if (state === 'interrupted') {
      this._interruptUntil = now() + 420;
    }
    return this;
  };

  /** 外部音量 0..1（AnalyserNode RMS / TTS 播放电平），不调用则使用内置模拟包络 */
  VoiceWave.prototype.setLevel = function (v) {
    var n = Number(v);
    if (isFinite(n)) this._level = clamp(n, 0, 1);
    return this;
  };

  /** 打断（Barge-in）视觉脉冲：红色爆闪 420ms 后自动回落 idle */
  VoiceWave.prototype.pulse = function () {
    this._burst = 1;
    this._interruptUntil = now() + 420;
    this.state = 'interrupted';
    this.host.dataset.state = 'interrupted';
    return this;
  };

  VoiceWave.prototype._targetAmplitude = function (i, n, t, env) {
    var st = this.state;
    var lv = this._levelS;
    switch (st) {
      case 'listening': {
        // 中心高、两端低的包络；外部电平越大整体越饱满；叠加逐条随机抖动模拟人声
        var flutter = 0.5 + 0.5 * Math.sin(t * 3.3 + i * 1.71 + Math.sin(t * 1.4 + i * 0.37) * 1.3);
        var base = Math.max(lv, 0.1);
        return env * (0.12 + 0.88 * base) * (0.32 + 0.68 * flutter);
      }
      case 'thinking': {
        // 行进脉冲：像在"扫描 / 推理"
        var w1 = 0.5 + 0.5 * Math.sin(t * 4.2 - i * 0.52);
        var w2 = 0.5 + 0.5 * Math.sin(t * 2.1 - i * 0.26 + 1.7);
        var pulse = Math.pow(w1, 2.2) * 0.75 + Math.pow(w2, 3) * 0.25;
        return env * (0.1 + 0.72 * pulse) + 0.04;
      }
      case 'speaking': {
        // 语音包络：音节式起伏 + 外部 TTS 电平驱动
        var syll = 0.55 + 0.45 * Math.sin(t * 7.4) * Math.sin(t * 2.3 + 0.6);
        var grain = 0.5 + 0.5 * Math.sin(t * 12.5 + i * 2.27 + Math.sin(t * 3.1 + i) * 0.9);
        var drive = Math.max(lv, 0.42);
        return env * clamp(0.18 + 0.82 * drive * syll, 0, 1) * (0.4 + 0.6 * grain);
      }
      case 'waiting': {
        // 缓慢呼吸 + 双波
        var br = 0.5 + 0.5 * Math.sin(t * 2.0 - i * 0.22);
        return env * (0.12 + 0.26 * Math.pow(br, 2));
      }
      case 'interrupted': {
        var decay = clamp((this._interruptUntil - now()) / 420, 0, 1);
        var shake = 0.55 + 0.45 * Math.sin(t * 34 + i * 2.9);
        return env * (0.15 + 0.85 * this._burst * decay) * shake;
      }
      case 'idle':
      default: {
        return env * (0.05 + 0.03 * Math.sin(t * 1.1 + i * 0.34));
      }
    }
  };

  VoiceWave.prototype._tick = function () {
    if (this._destroyed) return;
    this._rafId = raf(this._tick);
    if (!this._visible || doc.hidden) return;

    var t = (now() - this._t0) / 1000;

    // 打断状态自动回落
    if (this.state === 'interrupted') {
      this._burst = Math.max(0, this._burst - 0.028);
      if (now() >= this._interruptUntil) {
        this.state = 'idle';
        this.host.dataset.state = 'idle';
        this._burst = 0;
      }
    }

    // 颜色 / 光晕平滑过渡
    var target = STATES[this.state];
    for (var c = 0; c < 3; c++) this._rgb[c] = lerp(this._rgb[c], target.rgb[c], 0.16);
    this._glow = lerp(this._glow, target.glow, 0.12);
    this._levelS = lerp(this._levelS, this._level, 0.24);

    this._render(t);
  };

  VoiceWave.prototype._render = function (t) {
    var cvs = this.canvas;
    var rect = this.host.getBoundingClientRect();
    var w = Math.round(rect.width), h = Math.round(rect.height);
    if (w < 2 || h < 2) return;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (cvs.width !== W || cvs.height !== H) { cvs.width = W; cvs.height = H; }
    var ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var n = this.bars;
    var mini = this.variant === 'mini';
    var r = Math.round(this._rgb[0]), g = Math.round(this._rgb[1]), b = Math.round(this._rgb[2]);
    var color = r + ',' + g + ',' + b;

    var padX = mini ? 4 : 10;
    var usable = w - padX * 2;
    var step = usable / n;
    var barW = Math.max(1.5, Math.min(mini ? 2.4 : 3.6, step * 0.46));
    var maxH = (h / 2) * (mini ? 0.86 : 0.8);
    var cy = h / 2;

    // 中心基线
    ctx.save();
    ctx.strokeStyle = 'rgba(' + color + ',0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, cy + 0.5);
    ctx.lineTo(w - padX, cy + 0.5);
    ctx.stroke();
    ctx.restore();

    // 逐条平滑 + 绘制
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgb(' + color + ')';
    ctx.shadowColor = 'rgba(' + color + ',' + (0.25 + 0.55 * this._glow).toFixed(2) + ')';
    ctx.shadowBlur = mini ? 4 : 10;
    for (var i = 0; i < n; i++) {
      var x01 = n === 1 ? 0.5 : i / (n - 1);
      // 中心高两端低的包络（mini 更平缓，保证小尺寸也饱满）
      var env = mini
        ? 0.55 + 0.45 * Math.sin(Math.PI * x01)
        : 0.28 + 0.72 * Math.pow(Math.sin(Math.PI * x01), 0.8);
      var targetAmp = clamp(this._targetAmplitude(i, n, t, env) * this.opts.sensitivity, 0, 1.15);
      var cur = this._levels[i];
      var k = targetAmp > cur ? 0.5 : 0.16;   // 起音快、释音慢，更像真实声波
      cur = lerp(cur, targetAmp, k);
      this._levels[i] = cur;

      var half = Math.max(1.1, cur * maxH);
      var x = padX + step * (i + 0.5);
      ctx.globalAlpha = clamp(0.5 + 0.5 * cur, 0.35, 1);
      ctx.beginPath();
      ctx.moveTo(x, cy - half);
      ctx.lineTo(x, cy + half);
      ctx.lineWidth = barW;
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  };

  VoiceWave.prototype.destroy = function () {
    this._destroyed = true;
    if (this._rafId) { caf(this._rafId); this._rafId = 0; }
    if (this._ro) this._ro.disconnect();
    if (this._io) this._io.disconnect();
    if (this.canvas && this.canvas.parentNode) this.canvas.parentNode.removeChild(this.canvas);
    this.host.classList.remove('lp-wave', 'lp-wave--mini');
    delete this.host.dataset.state;
  };

  /** 静态工厂：LastPixel.VoiceWave.mount(host, opts) */
  VoiceWave.mount = function (host, opts) { return new VoiceWave(host, opts); };

  /* --------------------------------------------------------------------------
   * 兼容层：一号位 voice-controller.js 调的是旧占位接口 window.VoiceWave.setState(mode, level)
   *   （mode: idle | listening | thinking | speaking | waiting | interrupted）
   *   首次调用时把页面里的 <canvas id="voice-wave-canvas"> 换成 mini 声波容器，
   *   并同步 #voice-state-text 胶囊文案；不传 level 时沿用上一次电平。
   * ------------------------------------------------------------------------ */
  var LEGACY_LABEL = { idle: '就绪', listening: '聆听中', thinking: '思考中', speaking: '播报中', waiting: '等待回复', interrupted: '已打断' };
  var legacyWave = null;
  var legacyState = 'idle';
  var legacyLevel = 0;

  function ensureLegacyWave() {
    if (legacyWave) return legacyWave;
    var host = doc && doc.getElementById('voice-wave-canvas');
    if (!host || !host.parentNode) return null;
    var wrap = doc.createElement('span');
    wrap.className = 'lp-wave-slot';
    host.parentNode.insertBefore(wrap, host);
    host.style.display = 'none';
    legacyWave = new VoiceWave(wrap, { variant: 'mini', state: legacyState, bars: 16 });
    legacyWave.setLevel(legacyLevel);
    return legacyWave;
  }

  function legacySetState(mode, level) {
    var m = String(mode || 'idle').toLowerCase();
    if (!STATES[m]) m = 'idle';
    legacyState = m;
    if (level != null && isFinite(Number(level))) legacyLevel = clamp(Number(level), 0, 1);
    var pill = doc && doc.getElementById('voice-state-text');
    if (pill) pill.textContent = LEGACY_LABEL[m] || m;
    var w = ensureLegacyWave();
    if (w) {
      if (m === 'interrupted') w.pulse();
      else w.setState(m);
      w.setLevel(legacyLevel);
    }
  }

  /** 静态门面：LastPixel.VoiceWave.setState('speaking', 0.6) 直接驱动页脚小号声波 */
  VoiceWave.setState = legacySetState;
  VoiceWave.pulse = function () { legacySetState('interrupted', 1); };
  if (!global.VoiceWave) {
    global.VoiceWave = {
      setState: legacySetState,
      pulse: VoiceWave.pulse,
      mount: VoiceWave.mount,
      /** 供外部读取当前状态 */
      get state() { return legacyState; }
    };
  }

  LP.VoiceWave = VoiceWave;
})(typeof window !== 'undefined' ? window : this);
