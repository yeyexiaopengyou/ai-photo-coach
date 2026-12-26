/* ============================================================================
 * LastPixel · 渐进拼图画布与终局组件  frontend/pixel-canvas.js
 * 归属：五号位（全站视觉 / Canvas 舞台 / 终局三图揭晓）
 *
 * 暴露到 window.LastPixel：
 *   - contracts            五大契约的宽容适配层 + 逐字段校验（对齐 docs/INTERFACES.md V0.1）
 *                            sessionInit / voiceTranscript / regionRequest / regionPacket / finalReveal
 *                            validate.* / check(type, raw, ctx) / audit(...) / reports
 *   - PixelCanvas          单侧舞台：缩略图底图 → RegionPacket 雷达扫描原地锐化 → 证据高亮 / 终局揭晓
 *   - BudgetBar            预算水条（10KB = 10,240 B 账本可视化，可独立挂载到任意容器）
 *   - RevealTriptych       终局三图揭晓（Ground Truth / Acquired View / Visual Evidence）
 *   - fmtBytes / fmtKb     字节格式化工具
 *
 * 设计红线：
 *   1. 本组件只消费三号位网关下发的 SessionInit / RegionPacket / FinalReveal，
 *      绝不自行读取 sender/ 原图；原图仅在 FinalReveal 阶段通过 revealGroundTruth 展示。
 *   2. 不依赖任何第三方库，可离线运行（file:// 亦可）。
 * ========================================================================== */
(function (global) {
  'use strict';

  var LP = (global.LastPixel = global.LastPixel || {});
  var doc = global.document;

  /* --------------------------------------------------------------------------
   * 0. 工具函数
   * ------------------------------------------------------------------------ */
  var DEFAULTS = {
    role: 'active',            // 'active' 主动视觉 | 'traditional' 传统整图压缩
    aspect: 16 / 9,            // 初始宽高比，SessionInit 到达后以会话为准
    scanDuration: 900,         // 雷达扫描动效时长（ms）
    fadeDuration: 420,         // 切片落位渐显时长（ms）
    revealDuration: 700,       // 终局揭晓原图渐显时长（ms）
    autoBudget: true,          // RegionPacket 未带累计字段时，按 encodedBytes + metaBytes 自动累加
    minSelectSize: 0.02,       // 手动框选最小边长（归一化）
    showSliceLabels: true,     // 已回传切片是否显示 "#01 · +2.8 KB" 小标签
    selectable: false,         // 是否允许手动框选
    targetBytes: null          // 手动选区的目标字节上限（透传给 RegionRequest）
  };

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }
  function now() { return global.performance && global.performance.now ? global.performance.now() : Date.now(); }
  function raf(cb) {
    if (global.requestAnimationFrame) return global.requestAnimationFrame(cb);
    return setTimeout(function () { cb(now()); }, 16);
  }
  function caf(id) {
    if (global.cancelAnimationFrame) global.cancelAnimationFrame(id);
    else clearTimeout(id);
  }
  function isReducedMotion() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** 字节格式化：>=1024 显示 KB（1 位小数），否则 B */
  function fmtBytes(bytes) {
    var n = Number(bytes);
    if (!isFinite(n) || n < 0) n = 0;
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return Math.round(n) + ' B';
  }
  function fmtKb(bytes) { return (Number(bytes || 0) / 1024).toFixed(1) + ' KB'; }
  function fmtMB(bytes) {
    var n = Number(bytes || 0);
    if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
    return Math.round(n) + ' B';
  }

  function pick(obj, keys, dflt) {
    if (!obj) return dflt;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (obj[k] !== undefined && obj[k] !== null) return obj[k];
    }
    return dflt;
  }
  function asNumber(v, dflt) {
    var n = Number(v);
    return isFinite(n) ? n : dflt;
  }

  /** 归一化 bbox：支持 [x1,y1,x2,y2] / {x1,y1,x2,y2} / 百分比 / 像素（需带宽高） */
  function normalizeBBox(raw, dims) {
    var arr = raw;
    if (raw && !Array.isArray(raw)) {
      if (raw.bbox) return normalizeBBox(raw.bbox, dims);
      arr = [raw.x1, raw.y1, raw.x2, raw.y2];
    }
    if (!Array.isArray(arr) || arr.length < 4) return null;
    var x1 = Number(arr[0]), y1 = Number(arr[1]), x2 = Number(arr[2]), y2 = Number(arr[3]);
    if (![x1, y1, x2, y2].every(isFinite)) return null;
    if (Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) > 1.5) {
      if (dims && dims.width && dims.height) {
        x1 /= dims.width; y1 /= dims.height; x2 /= dims.width; y2 /= dims.height;
      } else if (Math.max(Math.abs(x1), Math.abs(y1), Math.abs(x2), Math.abs(y2)) <= 100) {
        x1 /= 100; y1 /= 100; x2 /= 100; y2 /= 100;
      } else {
        return null; // 像素坐标但缺宽高，拒绝猜测
      }
    }
    var bx1 = clamp(Math.min(x1, x2), 0, 1);
    var by1 = clamp(Math.min(y1, y2), 0, 1);
    var bx2 = clamp(Math.max(x1, x2), 0, 1);
    var by2 = clamp(Math.max(y1, y2), 0, 1);
    if (bx2 - bx1 <= 0.002 || by2 - by1 <= 0.002) return null;
    return [bx1, by1, bx2, by2];
  }

  /** 图片加载：支持 HTMLImageElement / dataURL / blobURL / 相对路径 */
  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      if (!src) { reject(new Error('empty image src')); return; }
      if (typeof src !== 'string') {
        if (src instanceof global.HTMLImageElement || (src && src.naturalWidth !== undefined && src.tagName === 'IMG')) {
          if (src.complete && src.naturalWidth) { resolve(src); return; }
          src.addEventListener('load', function () { resolve(src); }, { once: true });
          src.addEventListener('error', function () { reject(new Error('image load failed')); }, { once: true });
          return;
        }
        reject(new Error('unsupported image source'));
        return;
      }
      var img = new global.Image();
      img.decoding = 'async';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('image load failed: ' + src.slice(0, 48))); };
      img.src = src;
    });
  }

  /* --------------------------------------------------------------------------
   * 1. 契约适配层（接口位）
   *    docs/INTERFACES.md 由三号位维护；若字段命名有调整，只改这一段即可。
   *    每个方法都做了宽容取字段（camelCase / snake_case / 常见别名）。
   * ------------------------------------------------------------------------ */
  /** 媒体字段归一：docs/INTERFACES.md 里的 { format, data_base64 } 与裸字符串都能用 */
  function mediaSrc(m) {
    if (!m) return null;
    if (typeof m === 'string') return m;
    if (typeof m !== 'object') return null;
    var b64 = pick(m, ['data_base64', 'dataBase64', 'base64', 'data', 'data_url', 'dataUrl', 'url', 'src'], null);
    if (!b64 || typeof b64 !== 'string') return null;
    // 已是可用地址（data: / blob: / http(s)）或带图片扩展名的相对路径 → 原样返回；
    // 其余一律当作裸 base64（注意：base64 可能以 "/" 开头，不能单凭首字符判断路径）
    if (/^(data:|blob:|https?:\/\/)/i.test(b64)) return b64;
    if (/^(?:\.{0,2}\/)?[\w\-./]+\.(?:jpe?g|png|webp|gif|svg|avif)(?:\?|#|$)/i.test(b64)) return b64;
    var fmt = String(pick(m, ['format', 'mime', 'mime_type', 'ext'], 'jpeg')).toLowerCase().replace('jpg', 'jpeg');
    var mime = fmt.indexOf('/') > -1 ? fmt : 'image/' + fmt;
    return 'data:' + mime + ';base64,' + b64;
  }
  function mediaBytes(m) {
    if (!m || typeof m !== 'object') return null;
    var v = pick(m, ['encoded_bytes', 'encodedBytes', 'bytes', 'size'], null);
    return v == null ? null : asNumber(v, null);
  }
  function firstNum(list) {
    for (var i = 0; i < list.length; i++) if (list[i] != null && isFinite(Number(list[i]))) return Number(list[i]);
    return null;
  }

  var contracts = {
    /** 契约版本（对应 docs/INTERFACES.md 的 "V0.1 基准模板"） */
    version: 'V0.1',

    /**
     * SessionInit：三号位 → 一/四/五号位
     * 标准结构（docs/INTERFACES.md）：
     *   { type, session_id, scene_type, control_mode, budget_bytes, used_bytes, remaining_bytes, aspect_ratio,
     *     thumbnail: { format, data_base64, encoded_bytes, meta_bytes },
     *     traditional_baseline_10kb: { format, data_base64, encoded_bytes } }
     * 同时兼容扁平的 camelCase 写法（{ sessionId, budgetBytes, thumbnail, thumbnailBytes, aspectRatio }）。
     */
    sessionInit: function (raw) {
      raw = raw || {};
      var ar = pick(raw, ['aspectRatio', 'aspect_ratio', 'aspect'], 1);
      var aspect = 1;
      if (Array.isArray(ar)) aspect = asNumber(ar[0], 1) / (asNumber(ar[1], 1) || 1) || 1;
      else if (typeof ar === 'string' && ar.indexOf('/') > -1) {
        var parts = ar.split('/').map(Number);
        aspect = (parts[0] / (parts[1] || 1)) || 1;
      } else aspect = asNumber(ar, 1) || 1;
      var w = asNumber(pick(raw, ['imageWidth', 'image_width', 'width'], 0), 0);
      var h = asNumber(pick(raw, ['imageHeight', 'image_height', 'height'], 0), 0);
      if (w && h) aspect = w / h;

      var thumb = pick(raw, ['thumbnail', 'thumbnailSrc', 'thumbnail_src', 'thumbnailDataUrl', 'thumbnail_base64', 'thumb'], null);
      var thumbBytes = firstNum([
        pick(raw, ['thumbnailBytes', 'thumbnail_bytes', 'thumbBytes', 'thumb_bytes'], null),
        mediaBytes(thumb)
      ]);
      var trad = pick(raw, ['traditional_baseline_10kb', 'traditionalBaseline10kb', 'traditional_baseline', 'traditionalBaseline', 'traditional'], null);
      var budget = asNumber(pick(raw, ['budgetBytes', 'budget_bytes', 'budget'], 10240), 10240);
      var used = firstNum([pick(raw, ['usedBytes', 'used_bytes'], null), thumbBytes]);
      return {
        type: 'SessionInit',
        sessionId: pick(raw, ['sessionId', 'session_id', 'id'], ''),
        budgetBytes: budget,
        usedBytes: used,
        remainingBytes: firstNum([pick(raw, ['remainingBytes', 'remaining_bytes'], null), used != null ? budget - used : null]),
        thumbnail: mediaSrc(thumb),
        thumbnailBytes: thumbBytes == null ? 0 : thumbBytes,
        traditional: mediaSrc(trad),
        traditionalBytes: firstNum([mediaBytes(trad), pick(raw, ['traditionalBytes', 'traditional_bytes'], null)]) || 0,
        aspect: aspect,
        sceneType: pick(raw, ['sceneType', 'scene_type', 'scene'], 'unknown'),
        mode: pick(raw, ['mode', 'controlMode', 'control_mode'], 'autonomous'),
        imageWidth: w || 0,
        imageHeight: h || 0,
        _explicitAspect: !!(raw.aspectRatio || raw.aspect_ratio || raw.aspect || (w && h))
      };
    },

    /**
     * RegionPacket：三号位 → 一/四/五号位
     * 标准结构：{ type, session_id, round_index, accepted, reject_reason, cache_hit, bbox_norm,
     *             crop: { format, visual_mode, data_base64, encoded_bytes, meta_bytes }, used_bytes, remaining_bytes }
     */
    regionPacket: function (raw) {
      raw = raw || {};
      var crop = pick(raw, ['crop', 'slice_image', 'region_image'], null);
      var imgSrc = mediaSrc(pick(raw, ['image', 'imageBase64', 'image_base64', 'imageData', 'image_data', 'dataUrl', 'data_url', 'slice', 'sliceBase64', 'slice_base64', 'payload'], null));
      if (!imgSrc) imgSrc = mediaSrc(crop);
      var enc = firstNum([
        pick(raw, ['encodedBytes', 'encoded_bytes', 'payloadBytes', 'payload_bytes', 'imageBytes', 'image_bytes', 'bytes'], null),
        mediaBytes(crop)
      ]);
      var meta = firstNum([
        pick(raw, ['metaBytes', 'meta_bytes', 'metadataBytes', 'metadata_bytes', 'overheadBytes'], null),
        crop && typeof crop === 'object' ? pick(crop, ['meta_bytes', 'metaBytes'], null) : null
      ]);
      var accepted = pick(raw, ['accepted', 'ok', 'success'], null);
      return {
        type: 'RegionPacket',
        sessionId: pick(raw, ['session_id', 'sessionId', 'sid'], ''),
        bbox: normalizeBBox(pick(raw, ['bbox_norm', 'bboxNorm', 'bbox', 'roi', 'region', 'coords', 'box'], null), raw),
        image: imgSrc,
        visualMode: pick(raw, ['visual_mode', 'visualMode'], (crop && typeof crop === 'object' ? pick(crop, ['visual_mode', 'visualMode'], null) : null) || 'color'),
        encodedBytes: enc == null ? 0 : enc,
        metaBytes: meta == null ? 0 : meta,
        usedBytes: firstNum([pick(raw, ['usedBytes', 'used_bytes', 'totalUsedBytes', 'total_used_bytes'], null)]),
        remainingBytes: firstNum([pick(raw, ['remainingBytes', 'remaining_bytes', 'budgetRemaining', 'budget_remaining'], null)]),
        cacheHit: !!pick(raw, ['cacheHit', 'cache_hit', 'cached'], false),
        accepted: accepted == null ? true : !!accepted,
        rejectReason: pick(raw, ['reject_reason', 'rejectReason', 'reject'], null),
        round: asNumber(pick(raw, ['round_index', 'roundIndex', 'round', 'step', 'turn', 'index'], 0), 0),
        reason: pick(raw, ['reason', 'rationale', 'why', 'desc'], ''),
        label: pick(raw, ['label', 'name', 'title'], '')
      };
    },

    /**
     * RegionRequest：四号位 / 一号位 → 三号位（五号位负责手动框选与 Copilot 推荐两种产出）
     * 标准结构：{ type, session_id, round_index, requester, bbox_norm, max_bytes, quality_hint,
     *             visual_mode, reason, copilot_confirmed, progress_tts_short }
     */
    regionRequest: function (raw) {
      raw = raw || {};
      var round = asNumber(pick(raw, ['round_index', 'roundIndex', 'round'], 1), 1);
      return {
        type: 'RegionRequest',
        sessionId: pick(raw, ['session_id', 'sessionId', 'sid'], ''),
        roundIndex: round,
        requester: pick(raw, ['requester', 'source'], 'autonomous'),
        bbox: normalizeBBox(pick(raw, ['bbox_norm', 'bboxNorm', 'bbox', 'roi', 'region', 'coords', 'box'], null), raw),
        maxBytes: firstNum([pick(raw, ['max_bytes', 'maxBytes', 'targetBytes', 'target_bytes'], null)]),
        qualityHint: firstNum([pick(raw, ['quality_hint', 'qualityHint', 'quality'], null)]),
        visualMode: pick(raw, ['visual_mode', 'visualMode'], 'color'),
        reason: pick(raw, ['reason', 'rationale', 'why'], ''),
        copilotConfirmed: !!pick(raw, ['copilot_confirmed', 'copilotConfirmed'], false),
        progressTtsShort: pick(raw, ['progress_tts_short', 'progressTtsShort'], '')
      };
    },

    /** AI 推荐框（Copilot 推荐确认，可来自 RegionRequest(copilot_confirmed=false) 或独立推荐事件） */
    recommendation: function (raw) {
      raw = raw || {};
      return {
        bbox: normalizeBBox(pick(raw, ['bbox_norm', 'bboxNorm', 'bbox', 'roi', 'region', 'coords', 'box'], null), raw),
        estBytes: asNumber(pick(raw, ['estBytes', 'estimatedBytes', 'est_bytes', 'max_bytes', 'maxBytes', 'expectedBytes', 'expected_bytes', 'bytes'], 0), 0),
        label: pick(raw, ['label', 'name', 'title', 'reason'], '推荐区域'),
        confidence: pick(raw, ['confidence', 'score'], null)
      };
    },

    /**
     * FinalReveal：四号位 + 三号位 → 一/五号位（原图仅此阶段下发）
     * 标准结构：{ type, session_id, status, answer_text, evidence_bbox_norm, confidence, abstained,
     *             speech_output: { spoken_script, audio_base64, ttfa_ms },
     *             summary_metrics: { total_used_bytes, remaining_bytes, request_count, total_latency_ms },
     *             ground_truth_image_base64 }
     */
    finalReveal: function (raw) {
      raw = raw || {};
      var speech = pick(raw, ['speech_output', 'speechOutput', 'speech'], null);
      if (!speech || typeof speech !== 'object') speech = {};
      var metrics = pick(raw, ['summary_metrics', 'summaryMetrics', 'metrics'], null);
      if (!metrics || typeof metrics !== 'object') metrics = {};
      return {
        type: 'FinalReveal',
        sessionId: pick(raw, ['session_id', 'sessionId', 'sid'], ''),
        status: pick(raw, ['status'], null),
        conclusion: pick(raw, ['conclusion', 'answer', 'finalAnswer', 'final_answer', 'answer_text', 'answerText'], ''),
        evidenceBbox: normalizeBBox(pick(raw, ['evidence_bbox_norm', 'evidenceBboxNorm', 'evidenceBbox', 'evidence_bbox', 'evidence', 'bbox'], null), raw),
        evidenceLabel: pick(raw, ['evidenceLabel', 'evidence_label', 'label'], ''),
        evidenceSrc: mediaSrc(pick(raw, ['evidenceSrc', 'evidence_src', 'evidenceImage', 'evidence_image', 'evidenceCrop', 'evidence_crop'], null)),
        confidence: pick(raw, ['confidence', 'score'], null),
        abstained: !!pick(raw, ['abstained', 'refused', 'abstain', 'isAbstained'], false) || pick(raw, ['status'], '') === 'abstained',
        narration: pick(raw, ['narration', 'ttsText', 'tts_text'], null)
          || pick(speech, ['spoken_script', 'spokenScript', 'script', 'text'], null)
          || pick(raw, ['answerText', 'answer_text'], ''),
        groundTruth: mediaSrc(pick(raw, ['groundTruth', 'ground_truth', 'groundTruthImage', 'ground_truth_image', 'ground_truth_image_base64', 'originalImage', 'original_image', 'truth'], null)),
        ttsAudio: pick(raw, ['ttsAudio', 'tts_audio', 'audio', 'audioUrl', 'audio_url'], null)
          || pick(speech, ['audio_base64', 'audioBase64', 'audio_url', 'audioUrl'], null),
        ttsaMs: firstNum([pick(speech, ['ttfa_ms', 'ttfaMs'], null), pick(raw, ['ttfa_ms', 'ttfaMs'], null)]),
        usedBytes: firstNum([
          pick(raw, ['usedBytes', 'used_bytes', 'totalBytes', 'total_bytes'], null),
          pick(metrics, ['total_used_bytes', 'totalUsedBytes', 'used_bytes', 'usedBytes'], null)
        ]),
        remainingBytes: firstNum([
          pick(raw, ['remainingBytes', 'remaining_bytes'], null),
          pick(metrics, ['remaining_bytes', 'remainingBytes'], null)
        ]),
        budgetBytes: firstNum([pick(raw, ['budgetBytes', 'budget_bytes', 'budget'], null)]),
        requestCount: firstNum([pick(metrics, ['request_count', 'requestCount'], null), pick(raw, ['requestCount', 'request_count'], null)]),
        acquiredView: pick(raw, ['acquiredView', 'acquired_view', 'acquiredImage', 'acquired_image'], null),
        originalBytes: asNumber(pick(raw, ['originalBytes', 'original_bytes', 'sourceBytes', 'source_bytes'], 0), 0)
      };
    },

    /**
     * VoiceTranscript：二号位 → 一/三/四号位（声波字幕条使用；本组件只做只读展示，不发声）
     * 标准结构：{ type, session_id, is_final, text, raw_asr_text, confidence, hotword_corrected,
     *             audio_duration_ms, asr_latency_ms, user_edited, pointer_hint }
     */
    voiceTranscript: function (raw) {
      raw = raw || {};
      var hint = pick(raw, ['pointer_hint', 'pointerHint'], null);
      if (hint != null && !Array.isArray(hint) && typeof hint === 'object') hint = [hint.x, hint.y];
      return {
        type: 'VoiceTranscript',
        sessionId: pick(raw, ['session_id', 'sessionId'], ''),
        isFinal: !!pick(raw, ['is_final', 'isFinal'], false),
        text: pick(raw, ['text', 'transcript', 'asr_text', 'asrText'], ''),
        rawText: pick(raw, ['raw_asr_text', 'rawAsrText', 'raw_text'], ''),
        confidence: pick(raw, ['confidence', 'score'], null),
        hotwordCorrected: !!pick(raw, ['hotword_corrected', 'hotwordCorrected', 'termCorrected'], false),
        audioDurationMs: asNumber(pick(raw, ['audio_duration_ms', 'audioDurationMs'], 0), 0),
        asrLatencyMs: asNumber(pick(raw, ['asr_latency_ms', 'asrLatencyMs'], 0), 0),
        userEdited: !!pick(raw, ['user_edited', 'userEdited'], false),
        pointerHint: hint
      };
    }
  };

  /* --------------------------------------------------------------------------
   * 1.1 契约逐字段校验（对齐 docs/INTERFACES.md V0.1）
   *   每个 validate.<contract>(raw, ctx) 返回 { type, ok, errors, warnings, fields }
   *   fields 逐字段记录 ok / warn / error，便于联调时定位是三号位下发还是消费侧的问题。
   *   校验只报告、不抛错：视觉组件始终宽容渲染，问题以 console + lp:contract 事件暴露。
   * ------------------------------------------------------------------------ */
  var MEDIA_FORMATS = ['jpeg', 'jpg', 'png', 'webp', 'gif'];
  var CONTROL_MODES = ['autonomous', 'copilot', 'manual'];
  var FINAL_STATUS = ['answered', 'abstained'];
  // 红线「原图零泄漏」：SessionInit 绝不允许携带原图 / 原图路径字段
  var ORIGINAL_LEAK_KEYS = [
    'ground_truth_image_base64', 'groundTruthImage', 'groundTruth', 'original_image', 'originalImage',
    'original_image_base64', 'original_path', 'originalPath', 'source_path', 'sourcePath',
    'full_image_base64', 'raw_image_base64', 'image_path', 'imagePath'
  ];
  // 红线「语音流量独立记账」：VoiceTranscript 不应携带视觉预算字段
  var BUDGET_KEYS = ['budget_bytes', 'used_bytes', 'remaining_bytes', 'encoded_bytes', 'budgetBytes', 'usedBytes', 'remainingBytes', 'encodedBytes'];

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isInt(v) { return isNum(v) && Math.floor(v) === v; }
  function isStr(v) { return typeof v === 'string' && v.length > 0; }
  function isBool(v) { return typeof v === 'boolean'; }
  function has(raw, k) { return !!raw && raw[k] !== undefined && raw[k] !== null; }

  function makeReport(type) {
    return { type: type, ok: true, errors: [], warnings: [], fields: [] };
  }
  /** 记录单个字段的校验结果：ok | warn | error */
  function field(rep, name, status, message) {
    rep.fields.push({ field: name, status: status, message: message || '' });
    if (status === 'error') { rep.ok = false; rep.errors.push({ field: name, message: message || '' }); }
    else if (status === 'warn') { rep.warnings.push({ field: name, message: message || '' }); }
    return status;
  }
  /** 读标准字段；标准名缺失但别名命中 → 记一条「非标准字段名」告警（null 是合法取值，算「已给出」） */
  function readField(rep, raw, canonical, aliases, dflt) {
    if (raw && raw[canonical] !== undefined) return { present: true, value: raw[canonical], canonical: true };
    for (var i = 0; i < (aliases || []).length; i++) {
      if (raw && raw[aliases[i]] !== undefined) {
        field(rep, canonical, 'warn', '非标准字段名 "' + aliases[i] + '"，docs/INTERFACES.md 标准名为 "' + canonical + '"');
        return { present: true, value: raw[aliases[i]], canonical: false };
      }
    }
    return { present: false, value: dflt, canonical: false };
  }
  function checkTypeField(rep, raw, expected) {
    if (raw.type === expected) field(rep, 'type', 'ok', expected);
    else if (raw.type == null) field(rep, 'type', 'warn', '缺少 type 字段，应为 "' + expected + '"');
    else field(rep, 'type', 'error', 'type 应为 "' + expected + '"，实际为 "' + raw.type + '"');
  }
  /** 媒体对象 { format, data_base64, encoded_bytes[, meta_bytes] } 逐字段校验 */
  function checkMedia(rep, name, m, opts) {
    opts = opts || {};
    if (m == null) { field(rep, name, 'error', opts.missingMsg || '缺少 ' + name); return; }
    if (typeof m === 'string') {
      field(rep, name, 'warn', '应传对象 { format, data_base64, encoded_bytes' + (opts.meta ? ', meta_bytes' : '') + ' }，实际是裸字符串（旧占位写法）');
      return;
    }
    if (!isObj(m)) { field(rep, name, 'error', '应为对象 { format, data_base64, encoded_bytes }'); return; }

    var fmt = String(pick(m, ['format', 'mime', 'mime_type'], '')).toLowerCase().replace('jpg', 'jpeg');
    if (!fmt) field(rep, name + '.format', 'warn', '缺少 format');
    else if (MEDIA_FORMATS.indexOf(fmt) < 0) field(rep, name + '.format', 'warn', '非常见图片格式 "' + fmt + '"');
    else field(rep, name + '.format', 'ok', fmt);

    if (!isStr(pick(m, ['data_base64', 'dataBase64', 'base64', 'data'], ''))) field(rep, name + '.data_base64', 'error', 'data_base64 应为非空字符串');
    else field(rep, name + '.data_base64', 'ok', '已提供');

    var enc = pick(m, ['encoded_bytes', 'encodedBytes'], null);
    if (!isInt(enc) || enc <= 0) field(rep, name + '.encoded_bytes', 'error', 'encoded_bytes 应为正整数');
    else if (opts.maxBytes != null && enc > opts.maxBytes) field(rep, name + '.encoded_bytes', 'error', 'encoded_bytes=' + enc + ' 超过上限 ' + opts.maxBytes + ' B（' + (opts.maxMsg || '') + '）');
    else field(rep, name + '.encoded_bytes', 'ok', enc + ' B');

    if (opts.meta) {
      var meta = pick(m, ['meta_bytes', 'metaBytes'], null);
      if (!isInt(meta) || meta < 0) field(rep, name + '.meta_bytes', 'error', 'meta_bytes 应为非负整数');
      else field(rep, name + '.meta_bytes', 'ok', meta + ' B');
    }
  }
  /** bbox_norm 逐字段校验：4 个 0~1 数字，x1<x2、y1<y2 */
  function checkBBox(rep, name, rawVal, opts) {
    opts = opts || {};
    if (rawVal == null) {
      field(rep, name, opts.optional ? 'ok' : 'error', opts.optional ? 'null（拒答态可不给证据框）' : '缺少 ' + name);
      return null;
    }
    var arr = Array.isArray(rawVal) ? rawVal : (isObj(rawVal) ? [rawVal.x1, rawVal.y1, rawVal.x2, rawVal.y2] : null);
    if (!arr || arr.length !== 4) { field(rep, name, 'error', name + ' 应为 [x1, y1, x2, y2] 四元数组'); return null; }
    var outOfRange = false, badType = false;
    for (var i = 0; i < 4; i++) {
      var v = arr[i];
      if (!isNum(v)) badType = true;
      else if (v < 0 || v > 1) outOfRange = true;
    }
    if (badType) { field(rep, name, 'error', name + ' 的四个坐标都应为 0~1 的数字'); return null; }
    var reversed = arr[0] > arr[2] || arr[1] > arr[3];
    var b = normalizeBBox(arr);
    if (!b) { field(rep, name, 'error', name + ' 需满足 x1<x2、y1<y2 且边长 > 0.002'); return null; }
    var txt = '[' + b.map(function (x) { return Math.round(x * 10000) / 10000; }).join(', ') + ']';
    if (reversed) field(rep, name, 'warn', '应满足 x1<x2、y1<y2，已按 min/max 规整为 ' + txt);
    else if (outOfRange) field(rep, name, 'warn', '坐标超出 0~1 范围，已按归一化裁切为 ' + txt);
    else field(rep, name, 'ok', txt);
    return b;
  }

  var validate = {
    /** SessionInit 逐字段校验（ctx 未使用，保留统一签名） */
    sessionInit: function (raw) {
      var rep = makeReport('SessionInit');
      if (!isObj(raw)) { field(rep, '(root)', 'error', 'SessionInit 应为 JSON 对象'); return rep; }
      checkTypeField(rep, raw, 'SessionInit');

      // —— 红线：原图零泄漏 ——
      var leaked = ORIGINAL_LEAK_KEYS.filter(function (k) { return raw[k] !== undefined && raw[k] !== null && raw[k] !== ''; });
      if (leaked.length) field(rep, '(红线) 原图零泄漏', 'error', 'SessionInit 不得携带原图字段：' + leaked.join(', '));
      else field(rep, '(红线) 原图零泄漏', 'ok', '未携带原图 / 原图路径字段');

      var f = readField(rep, raw, 'session_id', ['sessionId', 'id'], '');
      if (!f.present) field(rep, 'session_id', 'error', '缺少 session_id');
      else if (f.canonical) field(rep, 'session_id', isStr(f.value) ? 'ok' : 'error', isStr(f.value) ? f.value : 'session_id 应为非空字符串');

      f = readField(rep, raw, 'budget_bytes', ['budgetBytes', 'budget'], null);
      var budget = f.value;
      if (!f.present) field(rep, 'budget_bytes', 'error', '缺少 budget_bytes（默认 10240 = 10KB）');
      else if (f.canonical) {
        if (!isInt(budget) || budget <= 0) field(rep, 'budget_bytes', 'error', 'budget_bytes 应为正整数（标准 10240 = 10KB）');
        else if (budget === 10240) field(rep, 'budget_bytes', 'ok', '10,240 B（10KB 红线）');
        else field(rep, 'budget_bytes', 'warn', budget + ' B（非 10KB 标准档位，仅用于预算灵敏度实验）');
      }

      f = readField(rep, raw, 'used_bytes', ['usedBytes'], null);
      var used = f.value;
      if (!f.present) field(rep, 'used_bytes', 'error', '缺少 used_bytes');
      else if (f.canonical) field(rep, 'used_bytes', isNum(used) && used >= 0 ? 'ok' : 'error', isNum(used) && used >= 0 ? used + ' B' : 'used_bytes 应为非负数字');

      f = readField(rep, raw, 'remaining_bytes', ['remainingBytes'], null);
      var remain = f.value;
      if (!f.present) field(rep, 'remaining_bytes', 'error', '缺少 remaining_bytes');
      else if (f.canonical) field(rep, 'remaining_bytes', isNum(remain) && remain >= 0 ? 'ok' : 'error', isNum(remain) && remain >= 0 ? remain + ' B' : 'remaining_bytes 应为非负数字');

      if (isNum(used) && isNum(remain) && isInt(budget)) {
        if (used + remain !== budget) field(rep, '账本恒等式', 'error', 'used_bytes + remaining_bytes = ' + (used + remain) + ' ≠ budget_bytes = ' + budget);
        else field(rep, '账本恒等式', 'ok', used + ' + ' + remain + ' = ' + budget);
      }

      f = readField(rep, raw, 'aspect_ratio', ['aspectRatio', 'aspect'], null);
      if (!f.present) field(rep, 'aspect_ratio', 'error', '缺少 aspect_ratio');
      else if (f.canonical) {
        if (!isNum(f.value) || f.value <= 0) field(rep, 'aspect_ratio', 'error', 'aspect_ratio 应为正数');
        else if (f.value < 0.2 || f.value > 5) field(rep, 'aspect_ratio', 'warn', f.value + '（超出常见范围 0.2~5）');
        else field(rep, 'aspect_ratio', 'ok', String(f.value));
      }

      var thumb = pick(raw, ['thumbnail', 'thumbnailSrc', 'thumbnail_src', 'thumbnail_base64', 'thumb'], null);
      checkMedia(rep, 'thumbnail', thumb, { meta: true, missingMsg: '缺少 thumbnail（缩略图，字节必须立即计入 10KB 账本）' });
      if (isObj(thumb) && isNum(used)) {
        var tb = pick(thumb, ['encoded_bytes', 'encodedBytes'], null), tm = pick(thumb, ['meta_bytes', 'metaBytes'], null);
        if (isInt(tb) && isInt(tm)) {
          if (used < tb + tm) field(rep, 'used_bytes ≥ thumbnail', 'error', 'used_bytes=' + used + ' 小于缩略图 encoded_bytes+meta_bytes=' + (tb + tm) + '（缩略图必须立即入账）');
          else field(rep, 'used_bytes ≥ thumbnail', 'ok', '缩略图 ' + (tb + tm) + ' B 已计入账本');
        }
      }

      var trad = pick(raw, ['traditional_baseline_10kb', 'traditionalBaseline10kb', 'traditional_baseline', 'traditionalBaseline', 'traditional'], null);
      if (trad == null) field(rep, 'traditional_baseline_10kb', 'warn', '未提供传统 10KB 整图基线（左侧对照画布将为空）');
      else checkMedia(rep, 'traditional_baseline_10kb', trad, { maxBytes: 10240, maxMsg: 'Group A 整图压缩上限 10KB = 10,240 B' });

      f = readField(rep, raw, 'scene_type', ['sceneType', 'scene'], null);
      if (!f.present) field(rep, 'scene_type', 'warn', '缺少 scene_type');
      else if (f.canonical) field(rep, 'scene_type', isStr(f.value) ? 'ok' : 'warn', isStr(f.value) ? f.value : 'scene_type 应为非空字符串');

      f = readField(rep, raw, 'control_mode', ['controlMode', 'mode'], null);
      if (!f.present) field(rep, 'control_mode', 'warn', '缺少 control_mode');
      else if (f.canonical) field(rep, 'control_mode', CONTROL_MODES.indexOf(f.value) > -1 ? 'ok' : 'warn', CONTROL_MODES.indexOf(f.value) > -1 ? f.value : 'control_mode 应为 ' + CONTROL_MODES.join(' / '));
      return rep;
    },

    /** VoiceTranscript 逐字段校验 */
    voiceTranscript: function (raw) {
      var rep = makeReport('VoiceTranscript');
      if (!isObj(raw)) { field(rep, '(root)', 'error', 'VoiceTranscript 应为 JSON 对象'); return rep; }
      checkTypeField(rep, raw, 'VoiceTranscript');

      // —— 红线：本地语音流量独立记账，不占 10KB 图像预算 ——
      var carried = BUDGET_KEYS.filter(function (k) { return raw[k] !== undefined && raw[k] !== null; });
      if (carried.length) field(rep, '(红线) 语音流量独立记账', 'warn', 'VoiceTranscript 不应携带视觉预算字段：' + carried.join(', '));
      else field(rep, '(红线) 语音流量独立记账', 'ok', '未携带视觉预算字段');

      var f = readField(rep, raw, 'session_id', ['sessionId', 'sid'], '');
      if (!f.present) field(rep, 'session_id', 'error', '缺少 session_id');
      else if (f.canonical) field(rep, 'session_id', isStr(f.value) ? 'ok' : 'error', isStr(f.value) ? f.value : 'session_id 应为非空字符串');

      f = readField(rep, raw, 'is_final', ['isFinal'], null);
      var isFinal = f.present ? !!f.value : false;
      if (!f.present) field(rep, 'is_final', 'error', '缺少 is_final');
      else if (f.canonical) field(rep, 'is_final', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'is_final 应为布尔值');

      f = readField(rep, raw, 'text', ['transcript'], null);
      if (!f.present) { if (isFinal) field(rep, 'text', 'error', 'is_final=true 时 text 不能为空'); else field(rep, 'text', 'warn', '缺少 text（实时转写预览）'); }
      else if (f.canonical) field(rep, 'text', isStr(f.value) ? 'ok' : (isFinal ? 'error' : 'warn'), isStr(f.value) ? f.value : 'text 应为非空字符串');

      f = readField(rep, raw, 'raw_asr_text', ['rawAsrText', 'raw_text'], null);
      if (!f.present) field(rep, 'raw_asr_text', 'warn', '缺少 raw_asr_text（ASR 原始文本）');
      else if (f.canonical) field(rep, 'raw_asr_text', typeof f.value === 'string' ? 'ok' : 'warn', typeof f.value === 'string' ? f.value : 'raw_asr_text 应为字符串');

      f = readField(rep, raw, 'confidence', ['score'], null);
      if (!f.present) field(rep, 'confidence', 'warn', '缺少 confidence');
      else if (f.canonical) field(rep, 'confidence', isNum(f.value) && f.value >= 0 && f.value <= 1 ? 'ok' : 'error', isNum(f.value) && f.value >= 0 && f.value <= 1 ? String(f.value) : 'confidence 应在 0~1 之间');

      f = readField(rep, raw, 'hotword_corrected', ['hotwordCorrected', 'termCorrected'], null);
      if (!f.present) field(rep, 'hotword_corrected', 'warn', '缺少 hotword_corrected');
      else if (f.canonical) field(rep, 'hotword_corrected', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'hotword_corrected 应为布尔值');

      f = readField(rep, raw, 'audio_duration_ms', ['audioDurationMs'], null);
      if (!f.present) field(rep, 'audio_duration_ms', 'warn', '缺少 audio_duration_ms');
      else if (f.canonical) field(rep, 'audio_duration_ms', isNum(f.value) && f.value >= 0 ? 'ok' : 'error', isNum(f.value) && f.value >= 0 ? f.value + ' ms' : 'audio_duration_ms 应为非负数字');

      f = readField(rep, raw, 'asr_latency_ms', ['asrLatencyMs'], null);
      if (!f.present) field(rep, 'asr_latency_ms', 'warn', '缺少 asr_latency_ms');
      else if (f.canonical) field(rep, 'asr_latency_ms', isNum(f.value) && f.value >= 0 ? 'ok' : 'error', isNum(f.value) && f.value >= 0 ? f.value + ' ms' : 'asr_latency_ms 应为非负数字');

      f = readField(rep, raw, 'user_edited', ['userEdited'], null);
      if (!f.present) field(rep, 'user_edited', 'warn', '缺少 user_edited');
      else if (f.canonical) field(rep, 'user_edited', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'user_edited 应为布尔值');

      f = readField(rep, raw, 'pointer_hint', ['pointerHint'], null);
      if (!f.present) field(rep, 'pointer_hint', 'warn', '缺少 pointer_hint（无点击提示时显式给 null）');
      else if (f.canonical) {
        var hint = f.value;
        if (hint === null) field(rep, 'pointer_hint', 'ok', 'null');
        else if (Array.isArray(hint) && hint.length === 2 && isNum(hint[0]) && isNum(hint[1]) && hint[0] >= 0 && hint[0] <= 1 && hint[1] >= 0 && hint[1] <= 1) field(rep, 'pointer_hint', 'ok', '[' + hint[0] + ', ' + hint[1] + ']');
        else field(rep, 'pointer_hint', 'error', 'pointer_hint 应为 null 或归一化坐标 [x, y]（0.0~1.0）');
      }
      return rep;
    },

    /** RegionRequest 逐字段校验 */
    regionRequest: function (raw) {
      var rep = makeReport('RegionRequest');
      if (!isObj(raw)) { field(rep, '(root)', 'error', 'RegionRequest 应为 JSON 对象'); return rep; }
      checkTypeField(rep, raw, 'RegionRequest');

      var f = readField(rep, raw, 'session_id', ['sessionId', 'sid'], '');
      if (!f.present) field(rep, 'session_id', 'error', '缺少 session_id');
      else if (f.canonical) field(rep, 'session_id', isStr(f.value) ? 'ok' : 'error', isStr(f.value) ? f.value : 'session_id 应为非空字符串');

      f = readField(rep, raw, 'round_index', ['roundIndex', 'round'], null);
      if (!f.present) field(rep, 'round_index', 'error', '缺少 round_index');
      else if (f.canonical) field(rep, 'round_index', isInt(f.value) && f.value >= 1 ? 'ok' : 'error', isInt(f.value) && f.value >= 1 ? String(f.value) : 'round_index 应为 ≥ 1 的整数');

      f = readField(rep, raw, 'requester', ['source'], null);
      if (!f.present) field(rep, 'requester', 'warn', '缺少 requester（autonomous / copilot / manual）');
      else if (f.canonical) field(rep, 'requester', CONTROL_MODES.indexOf(f.value) > -1 ? 'ok' : 'warn', CONTROL_MODES.indexOf(f.value) > -1 ? f.value : 'requester 应为 ' + CONTROL_MODES.join(' / '));

      var bboxRaw = pick(raw, ['bbox_norm', 'bboxNorm', 'bbox', 'roi', 'region', 'coords', 'box'], null);
      if (!has(raw, 'bbox_norm') && bboxRaw != null) field(rep, 'bbox_norm', 'warn', '非标准字段名（bbox），docs/INTERFACES.md 标准名为 "bbox_norm"');
      checkBBox(rep, 'bbox_norm', bboxRaw, {});

      f = readField(rep, raw, 'max_bytes', ['maxBytes', 'targetBytes', 'target_bytes'], null);
      if (!f.present) field(rep, 'max_bytes', 'warn', '缺少 max_bytes（目标字节上限，建议显式给出）');
      else if (f.canonical) {
        if (f.value === null) field(rep, 'max_bytes', 'warn', 'max_bytes 为 null（由网关按剩余预算决定）');
        else if (!isInt(f.value) || f.value <= 0) field(rep, 'max_bytes', 'error', 'max_bytes 应为正整数');
        else if (f.value > 10240) field(rep, 'max_bytes', 'warn', f.value + ' B 超过单次 10KB 预算');
        else field(rep, 'max_bytes', 'ok', f.value + ' B');
      }

      f = readField(rep, raw, 'quality_hint', ['qualityHint', 'quality'], null);
      if (!f.present) field(rep, 'quality_hint', 'warn', '缺少 quality_hint（0~100，可为 null）');
      else if (f.canonical) {
        if (f.value === null) field(rep, 'quality_hint', 'ok', 'null');
        else if (!isInt(f.value) || f.value < 0 || f.value > 100) field(rep, 'quality_hint', 'warn', 'quality_hint 应为 0~100 的整数');
        else field(rep, 'quality_hint', 'ok', String(f.value));
      }

      f = readField(rep, raw, 'visual_mode', ['visualMode'], null);
      if (!f.present) field(rep, 'visual_mode', 'warn', '缺少 visual_mode（如 color / gray）');
      else if (f.canonical) field(rep, 'visual_mode', isStr(f.value) ? 'ok' : 'warn', isStr(f.value) ? f.value : 'visual_mode 应为非空字符串');

      f = readField(rep, raw, 'reason', ['rationale', 'why'], null);
      if (!f.present) field(rep, 'reason', 'warn', '缺少 reason（请求理由）');
      else if (f.canonical) field(rep, 'reason', isStr(f.value) ? 'ok' : 'warn', isStr(f.value) ? f.value : 'reason 应为字符串');

      f = readField(rep, raw, 'copilot_confirmed', ['copilotConfirmed'], null);
      if (!f.present) field(rep, 'copilot_confirmed', 'warn', '缺少 copilot_confirmed');
      else if (f.canonical) field(rep, 'copilot_confirmed', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'copilot_confirmed 应为布尔值');

      f = readField(rep, raw, 'progress_tts_short', ['progressTtsShort'], null);
      if (!f.present) field(rep, 'progress_tts_short', 'warn', '缺少 progress_tts_short（过程播报短句）');
      else if (f.canonical) field(rep, 'progress_tts_short', isStr(f.value) ? 'ok' : 'warn', isStr(f.value) ? f.value : 'progress_tts_short 应为字符串');
      return rep;
    },

    /** RegionPacket 逐字段校验；ctx.budgetBytes 给出时校验账本恒等式 */
    regionPacket: function (raw, ctx) {
      var rep = makeReport('RegionPacket');
      ctx = ctx || {};
      if (!isObj(raw)) { field(rep, '(root)', 'error', 'RegionPacket 应为 JSON 对象'); return rep; }
      checkTypeField(rep, raw, 'RegionPacket');

      var f = readField(rep, raw, 'session_id', ['sessionId', 'sid'], '');
      if (!f.present) field(rep, 'session_id', 'error', '缺少 session_id');
      else if (f.canonical) field(rep, 'session_id', isStr(f.value) ? 'ok' : 'error', isStr(f.value) ? f.value : 'session_id 应为非空字符串');

      f = readField(rep, raw, 'round_index', ['roundIndex', 'round', 'step'], null);
      if (!f.present) field(rep, 'round_index', 'error', '缺少 round_index');
      else if (f.canonical) field(rep, 'round_index', isInt(f.value) && f.value >= 1 ? 'ok' : 'error', isInt(f.value) && f.value >= 1 ? String(f.value) : 'round_index 应为 ≥ 1 的整数');

      f = readField(rep, raw, 'accepted', ['ok', 'success'], null);
      var accepted = f.present ? !!f.value : true;
      if (!f.present) field(rep, 'accepted', 'error', '缺少 accepted（网关是否接受本次请求）');
      else if (f.canonical) field(rep, 'accepted', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'accepted 应为布尔值');

      f = readField(rep, raw, 'reject_reason', ['rejectReason', 'reject'], null);
      if (!accepted) {
        if (!f.present || !isStr(f.value)) field(rep, 'reject_reason', 'error', 'accepted=false 时必须给出 reject_reason（如 budget_exceeded）');
        else if (f.canonical) field(rep, 'reject_reason', 'ok', f.value);
      } else if (f.present && f.value != null) {
        field(rep, 'reject_reason', 'warn', 'accepted=true 时 reject_reason 应为 null');
      } else if (f.canonical) {
        field(rep, 'reject_reason', 'ok', 'null');
      }

      f = readField(rep, raw, 'cache_hit', ['cacheHit', 'cached'], null);
      var cacheHit = f.present ? !!f.value : false;
      if (!f.present) field(rep, 'cache_hit', 'warn', '缺少 cache_hit（默认按 false）');
      else if (f.canonical) field(rep, 'cache_hit', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'cache_hit 应为布尔值');

      var bboxRaw = pick(raw, ['bbox_norm', 'bboxNorm', 'bbox', 'roi', 'region', 'coords', 'box'], null);
      if (!has(raw, 'bbox_norm') && bboxRaw != null) field(rep, 'bbox_norm', 'warn', '非标准字段名（bbox），docs/INTERFACES.md 标准名为 "bbox_norm"');
      checkBBox(rep, 'bbox_norm', bboxRaw, { optional: !accepted });

      // crop：accepted=true 时必需；accepted=false 时不应携带图像
      var crop = pick(raw, ['crop', 'slice_image', 'region_image'], null);
      if (accepted) {
        if (crop == null) {
          var flat = pick(raw, ['image', 'imageBase64', 'image_base64', 'slice', 'sliceBase64', 'payload'], null);
          if (flat != null) field(rep, 'crop', 'warn', '使用了扁平图像字段（image / encodedBytes），标准结构为 crop.{format, visual_mode, data_base64, encoded_bytes, meta_bytes}');
          else field(rep, 'crop', 'error', 'accepted=true 时必须携带 crop');
        } else if (!isObj(crop)) {
          field(rep, 'crop', 'error', 'crop 应为对象 { format, visual_mode, data_base64, encoded_bytes, meta_bytes }');
        } else {
          checkMedia(rep, 'crop', crop, { meta: true, missingMsg: '缺少 crop' });
          var vm = pick(crop, ['visual_mode', 'visualMode'], null);
          if (!isStr(vm)) field(rep, 'crop.visual_mode', 'warn', '缺少 crop.visual_mode');
          else field(rep, 'crop.visual_mode', 'ok', vm);
          var ce = pick(crop, ['encoded_bytes', 'encodedBytes'], null);
          if (cacheHit && isInt(ce) && ce > 0) field(rep, '缓存复用 0 字节', 'error', 'cache_hit=true 时 encoded_bytes 应为 0（重复命中缓存按 0 字节复用），实际 ' + ce + ' B');
          else if (cacheHit && isInt(ce)) field(rep, '缓存复用 0 字节', 'ok', '命中缓存，图像 0 字节复用');
        }
      } else if (crop != null) {
        field(rep, 'crop', 'warn', 'accepted=false 时不应携带 crop 图像');
      }

      f = readField(rep, raw, 'used_bytes', ['usedBytes', 'total_used_bytes', 'totalUsedBytes'], null);
      var used = f.value;
      if (!f.present) field(rep, 'used_bytes', 'error', '缺少 used_bytes');
      else if (f.canonical) field(rep, 'used_bytes', isNum(used) && used >= 0 ? 'ok' : 'error', isNum(used) && used >= 0 ? used + ' B' : 'used_bytes 应为非负数字');

      f = readField(rep, raw, 'remaining_bytes', ['remainingBytes'], null);
      var remain = f.value;
      if (!f.present) field(rep, 'remaining_bytes', 'error', '缺少 remaining_bytes');
      else if (f.canonical) field(rep, 'remaining_bytes', isNum(remain) && remain >= 0 ? 'ok' : 'error', isNum(remain) && remain >= 0 ? remain + ' B' : 'remaining_bytes 应为非负数字');

      var budget = ctx.budgetBytes != null ? ctx.budgetBytes : pick(raw, ['budget_bytes', 'budgetBytes'], null);
      if (isNum(used) && isNum(remain) && isNum(budget)) {
        if (used + remain !== budget) field(rep, '账本恒等式', 'error', 'used_bytes + remaining_bytes = ' + (used + remain) + ' ≠ budget_bytes = ' + budget);
        else field(rep, '账本恒等式', 'ok', used + ' + ' + remain + ' = ' + budget);
      }
      return rep;
    },

    /** FinalReveal 逐字段校验；ctx.budgetBytes 给出时校验账本恒等式 */
    finalReveal: function (raw, ctx) {
      var rep = makeReport('FinalReveal');
      ctx = ctx || {};
      if (!isObj(raw)) { field(rep, '(root)', 'error', 'FinalReveal 应为 JSON 对象'); return rep; }
      checkTypeField(rep, raw, 'FinalReveal');

      var f = readField(rep, raw, 'session_id', ['sessionId', 'sid'], '');
      if (!f.present) field(rep, 'session_id', 'error', '缺少 session_id');
      else if (f.canonical) field(rep, 'session_id', isStr(f.value) ? 'ok' : 'error', isStr(f.value) ? f.value : 'session_id 应为非空字符串');

      f = readField(rep, raw, 'status', [], null);
      var status = f.present ? f.value : null;
      if (!f.present) field(rep, 'status', 'error', '缺少 status（answered / abstained）');
      else if (FINAL_STATUS.indexOf(status) < 0) field(rep, 'status', 'warn', 'status 应为 answered / abstained，实际为 ' + JSON.stringify(status));
      else field(rep, 'status', 'ok', status);

      f = readField(rep, raw, 'abstained', ['refused', 'isAbstained'], null);
      var abstained = f.present ? !!f.value : (status === 'abstained');
      if (!f.present) field(rep, 'abstained', 'warn', '缺少 abstained（默认按 status 推断）');
      else if (f.canonical) field(rep, 'abstained', isBool(f.value) ? 'ok' : 'error', isBool(f.value) ? String(f.value) : 'abstained 应为布尔值');
      if (f.present && status && (!!f.value) !== (status === 'abstained')) field(rep, 'abstained ↔ status', 'warn', 'abstained=' + !!f.value + ' 与 status="' + status + '" 不一致');

      f = readField(rep, raw, 'answer_text', ['answerText', 'conclusion', 'finalAnswer'], null);
      if (!f.present || !isStr(f.value)) {
        if (abstained) field(rep, 'answer_text', 'ok', '拒答态可不给结论，但应给出拒答说明');
        else field(rep, 'answer_text', 'error', '未拒答时必须给出非空 answer_text');
      } else if (f.canonical) field(rep, 'answer_text', 'ok', f.value);

      var bboxRaw = pick(raw, ['evidence_bbox_norm', 'evidenceBboxNorm', 'evidenceBbox', 'evidence_bbox'], null);
      if (!has(raw, 'evidence_bbox_norm') && bboxRaw != null) field(rep, 'evidence_bbox_norm', 'warn', '非标准字段名（evidenceBbox），docs/INTERFACES.md 标准名为 "evidence_bbox_norm"');
      checkBBox(rep, 'evidence_bbox_norm', bboxRaw, { optional: abstained });

      f = readField(rep, raw, 'confidence', ['score'], null);
      if (!f.present) {
        if (abstained) field(rep, 'confidence', 'ok', 'null（拒答态）');
        else field(rep, 'confidence', 'warn', '缺少 confidence');
      } else if (f.canonical) {
        if (f.value === null) field(rep, 'confidence', abstained ? 'ok' : 'warn', 'null');
        else if (!isNum(f.value) || f.value < 0 || f.value > 1) field(rep, 'confidence', 'error', 'confidence 应在 0~1 之间');
        else field(rep, 'confidence', 'ok', String(f.value));
      }

      var speech = pick(raw, ['speech_output', 'speechOutput', 'speech'], null);
      if (!isObj(speech)) {
        field(rep, 'speech_output', 'error', '缺少 speech_output { spoken_script, audio_base64, ttfa_ms }');
      } else {
        var ss = pick(speech, ['spoken_script', 'spokenScript', 'script', 'text'], null);
        if (!isStr(ss)) field(rep, 'speech_output.spoken_script', 'error', 'spoken_script 应为非空字符串（口语化播报文案）');
        else field(rep, 'speech_output.spoken_script', 'ok', ss.length + ' 字');
        if (speech.audio_base64 === undefined) field(rep, 'speech_output.audio_base64', 'warn', '缺少 audio_base64（无 TTS 时显式给 null）');
        else if (speech.audio_base64 !== null && !isStr(speech.audio_base64)) field(rep, 'speech_output.audio_base64', 'error', 'audio_base64 应为 base64 字符串或 null');
        else field(rep, 'speech_output.audio_base64', 'ok', speech.audio_base64 === null ? 'null' : '有 TTS 音频');
        var ttfa = pick(speech, ['ttfa_ms', 'ttfaMs'], null);
        if (ttfa == null) field(rep, 'speech_output.ttfa_ms', 'warn', '缺少 ttfa_ms（首字音频延迟）');
        else if (!isNum(ttfa) || ttfa < 0) field(rep, 'speech_output.ttfa_ms', 'error', 'ttfa_ms 应为非负数字');
        else field(rep, 'speech_output.ttfa_ms', 'ok', ttfa + ' ms');
      }

      var metrics = pick(raw, ['summary_metrics', 'summaryMetrics', 'metrics'], null);
      if (!isObj(metrics)) {
        field(rep, 'summary_metrics', 'error', '缺少 summary_metrics { total_used_bytes, remaining_bytes, request_count, total_latency_ms }');
      } else {
        var mu = pick(metrics, ['total_used_bytes', 'totalUsedBytes', 'used_bytes', 'usedBytes'], null);
        var mr = pick(metrics, ['remaining_bytes', 'remainingBytes'], null);
        if (!isInt(mu) || mu < 0) field(rep, 'summary_metrics.total_used_bytes', 'error', 'total_used_bytes 应为非负整数');
        else field(rep, 'summary_metrics.total_used_bytes', 'ok', mu + ' B');
        if (!isInt(mr) || mr < 0) field(rep, 'summary_metrics.remaining_bytes', 'error', 'remaining_bytes 应为非负整数');
        else field(rep, 'summary_metrics.remaining_bytes', 'ok', mr + ' B');
        var budget = ctx.budgetBytes != null ? ctx.budgetBytes : pick(raw, ['budget_bytes', 'budgetBytes'], null);
        if (isInt(mu) && isInt(mr) && isNum(budget)) {
          if (mu + mr !== budget) field(rep, '账本恒等式', 'error', 'total_used_bytes + remaining_bytes = ' + (mu + mr) + ' ≠ budget_bytes = ' + budget);
          else field(rep, '账本恒等式', 'ok', mu + ' + ' + mr + ' = ' + budget);
        }
        var rc = pick(metrics, ['request_count', 'requestCount'], null);
        if (!isInt(rc) || rc < 0) field(rep, 'summary_metrics.request_count', 'error', 'request_count 应为非负整数');
        else field(rep, 'summary_metrics.request_count', 'ok', String(rc));
        var lat = pick(metrics, ['total_latency_ms', 'totalLatencyMs'], null);
        if (!isNum(lat) || lat < 0) field(rep, 'summary_metrics.total_latency_ms', 'error', 'total_latency_ms 应为非负数字');
        else field(rep, 'summary_metrics.total_latency_ms', 'ok', lat + ' ms');
      }

      f = readField(rep, raw, 'ground_truth_image_base64', ['groundTruth', 'groundTruthImage', 'ground_truth', 'originalImage'], null);
      if (!f.present || !isStr(f.value)) {
        if (abstained) field(rep, 'ground_truth_image_base64', 'ok', 'null（拒答态）');
        else field(rep, 'ground_truth_image_base64', 'error', 'answered 时必须由三号位在终局下发 ground_truth_image_base64');
      } else if (f.canonical) {
        field(rep, 'ground_truth_image_base64', 'ok', '已下发（仅终局可见）');
      }
      return rep;
    }
  };

  var VALIDATORS = {
    SessionInit: validate.sessionInit, sessionInit: validate.sessionInit,
    VoiceTranscript: validate.voiceTranscript, voiceTranscript: validate.voiceTranscript,
    RegionRequest: validate.regionRequest, regionRequest: validate.regionRequest,
    RegionPacket: validate.regionPacket, regionPacket: validate.regionPacket,
    FinalReveal: validate.finalReveal, finalReveal: validate.finalReveal
  };

  contracts.validate = validate;
  /** 按契约类型分发校验：contracts.check('SessionInit', raw, { budgetBytes }) */
  contracts.check = function (type, raw, ctx) {
    var fn = VALIDATORS[type] || VALIDATORS[String(type || '').toLowerCase()];
    if (!fn) return { type: type, ok: false, errors: [{ field: 'type', message: '未知契约类型：' + type }], warnings: [], fields: [] };
    return fn(raw, ctx || {});
  };
  /** 最近一次校验报告，按契约类型索引：contracts.reports.SessionInit */
  contracts.reports = {};
  /**
   * 运行校验 + 把问题打到控制台 + 在 target 上派发 lp:contract 事件（detail 为校验报告）。
   * 视觉组件入口统一调用它：只报告、不抛错、不阻塞渲染。
   * opts: { budgetBytes, target, quiet, label }
   */
  contracts.audit = function (type, raw, opts) {
    opts = opts || {};
    var rep = contracts.check(type, raw, opts);
    rep.at = opts.label || '';
    rep.time = Date.now();
    contracts.reports[rep.type || type] = rep;
    var tag = '[LastPixel][契约] ' + (rep.type || type);
    if (!rep.ok) {
      console.error(tag + ' 校验未通过：' + rep.errors.length + ' 项错误 / ' + rep.warnings.length + ' 项告警', rep.errors.concat(rep.warnings));
    } else if (rep.warnings.length && !opts.quiet) {
      console.warn(tag + ' 有 ' + rep.warnings.length + ' 项告警', rep.warnings);
    }
    if (opts.target && opts.target.dispatchEvent) {
      var CE = global.CustomEvent || (typeof CustomEvent === 'function' ? CustomEvent : null);
      if (CE) {
        try {
          opts.target.dispatchEvent(new CE('lp:contract', { detail: rep, bubbles: true }));
        } catch (err) { /* noop */ }
      }
    }
    return rep;
  };

  /* --------------------------------------------------------------------------
   * 2. BudgetBar —— 预算水条
   * ------------------------------------------------------------------------ */
  function BudgetBar(host, opts) {
    this.host = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!this.host) throw new Error('[LastPixel] BudgetBar: host not found');
    this.opts = Object.assign({
      totalBytes: 10240,
      usedBytes: 0,
      segments: [],
      warnAt: 0.8,
      dangerAt: 0.9,
      title: '视觉通信预算'
    }, opts || {});
    this.total = this.opts.totalBytes;
    this.used = this.opts.usedBytes;
    this.segments = this.opts.segments || [];
    this._build();
    this.update({ totalBytes: this.total, usedBytes: this.used, segments: this.segments });
  }

  BudgetBar.prototype._build = function () {
    var el = doc.createElement('div');
    el.className = 'lp-budget';
    el.dataset.state = 'ok';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', '视觉通信预算使用情况');
    el.innerHTML =
      '<div class="lp-budget__head">' +
        '<div class="lp-budget__title"><i class="lp-budget__pulse"></i><span data-ref="title"></span>' +
          '<span class="lp-budget__rule" data-ref="rule">10KB = 10,240 B</span></div>' +
        '<div class="lp-budget__nums">' +
          '<span class="lp-budget__used" data-ref="used">0 B</span>' +
          '<span class="lp-budget__sep">/</span>' +
          '<span class="lp-budget__total" data-ref="total">10.0 KB</span>' +
          '<span class="lp-budget__remain" data-ref="remain">剩余 10.0 KB</span>' +
        '</div>' +
      '</div>' +
      '<div class="lp-budget__track">' +
        '<div class="lp-budget__fill" data-ref="fill" style="width:0%">' +
          '<svg class="lp-budget__wave" viewBox="0 0 16 40" preserveAspectRatio="none" aria-hidden="true">' +
            '<path d="M8 0 C14 5 2 9 8 14 C14 19 2 23 8 28 C14 33 2 37 8 40" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>' +
          '</svg>' +
        '</div>' +
        '<div class="lp-budget__segs" data-ref="segs"></div>' +
        '<div class="lp-budget__warn" data-ref="warn" style="left:80%"></div>' +
      '</div>' +
      '<div class="lp-budget__foot">' +
        '<span>0 B</span>' +
        '<span class="lp-budget__warnlabel" data-ref="warnLabel">80% 预警线</span>' +
        '<span data-ref="totalB">10,240 B</span>' +
      '</div>';
    this.host.appendChild(el);
    this.el = el;
    var q = function (ref) { return el.querySelector('[data-ref="' + ref + '"]'); };
    this.refs = {
      title: q('title'), rule: q('rule'), used: q('used'), total: q('total'), remain: q('remain'),
      fill: q('fill'), segs: q('segs'), warn: q('warn'), warnLabel: q('warnLabel'), totalB: q('totalB')
    };
    this.refs.title.textContent = this.opts.title;
  };

  /** update({ totalBytes, usedBytes, segments }) —— segments: [{bytes, at, label}] */
  BudgetBar.prototype.update = function (data) {
    data = data || {};
    if (data.totalBytes != null) this.total = Math.max(1, asNumber(data.totalBytes, this.total));
    if (data.usedBytes != null) this.used = clamp(asNumber(data.usedBytes, this.used), 0, this.total);
    if (data.segments != null) this.segments = data.segments;
    var ratio = this.used / this.total;
    var pct = clamp(ratio * 100, 0, 100);
    var r = this.refs;
    r.fill.style.width = pct.toFixed(2) + '%';
    r.used.textContent = fmtBytes(this.used);
    r.total.textContent = fmtBytes(this.total);
    r.remain.textContent = '剩余 ' + fmtBytes(Math.max(0, this.total - this.used));
    r.totalB.textContent = this.total.toLocaleString('en-US') + ' B';
    r.rule.textContent = this.total === 10240 ? '10KB = 10,240 B' : '预算 ' + this.total.toLocaleString('en-US') + ' B';
    var warnPct = Math.round(this.opts.warnAt * 100);
    r.warn.style.left = warnPct + '%';
    r.warnLabel.textContent = warnPct + '% 预警线';
    this.el.dataset.state = ratio >= this.opts.dangerAt ? 'danger' : (ratio >= this.opts.warnAt ? 'warn' : 'ok');

    r.segs.innerHTML = '';
    (this.segments || []).forEach(function (seg) {
      if (!seg) return;
      var at = seg.at != null ? asNumber(seg.at, 0) : asNumber(seg.bytes, 0);
      var tick = doc.createElement('i');
      tick.className = 'lp-budget__seg';
      tick.style.left = clamp((at / this.total) * 100, 0, 100).toFixed(2) + '%';
      tick.title = (seg.label ? seg.label + ' · ' : '') + fmtBytes(seg.bytes || 0);
      r.segs.appendChild(tick);
    }, this);
    return this;
  };

  BudgetBar.prototype.destroy = function () {
    if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
  };

  /* --------------------------------------------------------------------------
   * 3. PixelCanvas —— 渐进拼图画布
   * ------------------------------------------------------------------------ */
  function PixelCanvas(host, opts) {
    this.host = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!this.host) throw new Error('[LastPixel] PixelCanvas: host not found');
    this.opts = Object.assign({}, DEFAULTS, opts || {});
    this.role = this.opts.role;

    this.state = {
      session: null,
      aspect: this.opts.aspect || 16 / 9,
      imageWidth: 0,
      imageHeight: 0,
      thumbnail: null,
      thumbBytes: 0,
      traditional: null,
      traditionalBytes: asNumber(this.opts.traditionalBytes, 10240),
      slices: [],            // [{bbox, img, bytes, encodedBytes, metaBytes, round, label, reason, cacheHit, fade, fadeStart}]
      scanning: null,        // {bbox, img, bytes, ..., start, duration, progress}
      recommendation: null,
      pending: null,         // 手动选区 bbox
      evidence: null,        // {bbox, label}
      groundTruth: null,
      revealed: false,
      reveal: null,          // {start, duration, progress}
      selectable: !!this.opts.selectable,
      budget: { total: 10240, used: 0 }
    };

    this._rafId = 0;
    this._chain = Promise.resolve();
    this._scanResolve = null;
    this._drag = null;
    this._recEl = null;
    this._evEl = null;
    this._pendEl = null;
    this._scanEl = null;
    this._sliceEls = [];

    this._tick = this._tick.bind(this);
    this._buildDom();
    this._bind();
    this._invalidate();
  }

  PixelCanvas.prototype._buildDom = function () {
    var role = this.role;
    var root = doc.createElement('div');
    root.className = 'lp-stage lp-stage--' + role + ' lp-stage--empty';
    root.dataset.role = role;
    root.style.aspectRatio = String(this.state.aspect);
    root.setAttribute('role', 'img');
    root.setAttribute('aria-label', role === 'traditional' ? '传统整图压缩对照画面' : 'LastPixel 主动视觉渐进画布');
    root.innerHTML =
      '<canvas class="lp-stage__canvas"></canvas>' +
      '<div class="lp-stage__overlay">' +
        '<div class="lp-stage__hud lp-stage__hud--tl">' +
          '<span class="lp-stage__role"><i class="lp-dot"></i>' +
            (role === 'traditional' ? 'TRADITIONAL · 10KB 整图压缩' : 'LASTPIXEL · 主动视觉') +
          '</span>' +
        '</div>' +
        '<div class="lp-stage__hud lp-stage__hud--tr">' +
          '<span class="lp-stage__stat" data-ref="stat">' +
            (role === 'traditional' ? 'GROUP A · BASELINE' : '等待 SessionInit') +
          '</span>' +
        '</div>' +
        '<div class="lp-stage__boxes" data-ref="boxes"></div>' +
        '<i class="lp-corner lp-corner--tl"></i><i class="lp-corner lp-corner--tr"></i>' +
        '<i class="lp-corner lp-corner--bl"></i><i class="lp-corner lp-corner--br"></i>' +
        '<div class="lp-stage__veil">' +
          '<div class="lp-stage__veil-mark"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' +
          '<div class="lp-stage__veil-title">' +
            (role === 'traditional' ? 'TRADITIONAL COMPRESSION' : 'AWAITING SESSIONINIT') +
          '</div>' +
          '<div class="lp-stage__veil-sub" data-ref="veilSub">' +
            (role === 'traditional'
              ? '等待 Group A 传统整图压缩基线（整图一次性压至 ≤ 10,240 B）'
              : '等待三号位下发会话：全局缩略图 · 预算 10,240 B · 宽高比') +
          '</div>' +
        '</div>' +
      '</div>';
    this.host.appendChild(root);

    this.root = root;
    this.refs = {
      canvas: root.querySelector('.lp-stage__canvas'),
      overlay: root.querySelector('.lp-stage__overlay'),
      boxes: root.querySelector('[data-ref="boxes"]'),
      stat: root.querySelector('[data-ref="stat"]'),
      veilSub: root.querySelector('[data-ref="veilSub"]')
    };

    if (global.ResizeObserver) {
      var self = this;
      this._ro = new global.ResizeObserver(function () { self._invalidate(); });
      this._ro.observe(root);
    }
  };

  PixelCanvas.prototype._bind = function () {
    var self = this;
    this._onDown = function (e) { self._onPointerDown(e); };
    this._onMove = function (e) { self._onPointerMove(e); };
    this._onUp = function (e) { self._onPointerUp(e); };
    this._onCancel = function () { self._cancelDrag(); };
    this._onKey = function (e) {
      if (e.key === 'Escape') {
        if (self._drag) self._cancelDrag();
        else if (self.state.pending) self.clearPending();
      }
    };
    var ov = this.refs.overlay;
    ov.addEventListener('pointerdown', this._onDown);
    ov.addEventListener('pointermove', this._onMove);
    ov.addEventListener('pointerup', this._onUp);
    ov.addEventListener('pointercancel', this._onCancel);
    global.addEventListener('keydown', this._onKey);
  };

  /* ---------------- 渲染循环 ---------------- */
  PixelCanvas.prototype._invalidate = function () {
    if (this._rafId) return;
    var self = this;
    this._rafId = raf(function () { self._rafId = 0; self._tick(); });
  };

  PixelCanvas.prototype._tick = function () {
    var t = now();
    var active = false;
    var s = this.state;

    if (s.scanning) {
      var sc = s.scanning;
      var p = clamp((t - sc.start) / sc.duration, 0, 1);
      sc.progress = easeInOutQuad(p);
      active = true;
      if (p >= 1) this._finishScan();
    }

    for (var i = 0; i < s.slices.length; i++) {
      var sl = s.slices[i];
      if (sl.fadeStart == null) continue;
      var fp = clamp((t - sl.fadeStart) / this.opts.fadeDuration, 0, 1);
      sl.fade = easeOutCubic(fp);
      if (fp < 1) active = true;
      else sl.fadeStart = null;
    }

    if (s.reveal && s.reveal.start != null) {
      var rv = s.reveal;
      var rp = clamp((t - rv.start) / rv.duration, 0, 1);
      rv.progress = easeInOutQuad(rp);
      if (rp < 1) active = true;
      else rv.start = null;
    }

    this._draw();
    if (active) this._invalidate();
  };

  PixelCanvas.prototype._surface = function () {
    var cvs = this.refs.canvas;
    var rect = cvs.getBoundingClientRect();
    var cssW = Math.max(1, Math.round(rect.width));
    var cssH = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var W = Math.round(cssW * dpr), H = Math.round(cssH * dpr);
    if (cvs.width !== W || cvs.height !== H) { cvs.width = W; cvs.height = H; }
    var ctx = cvs.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: cssW, h: cssH };
  };

  PixelCanvas.prototype._draw = function () {
    var surf = this._surface();
    var ctx = surf.ctx, w = surf.w, h = surf.h;
    var s = this.state;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0a0f14';
    ctx.fillRect(0, 0, w, h);

    if (this.role === 'traditional') {
      if (s.traditional) {
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.traditional, 0, 0, w, h);
        ctx.restore();
      } else {
        this._drawPlaceholder(ctx, w, h);
      }
      return;
    }

    // ---- 主动视觉侧 ----
    if (s.thumbnail) {
      // 1) 极低清缩略图平滑放大 = 起点"极模糊"
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(s.thumbnail, 0, 0, w, h);
      ctx.restore();
      // 压暗 + 细网格，明确"低清底图"的语义
      ctx.fillStyle = 'rgba(6, 9, 13, 0.2)';
      ctx.fillRect(0, 0, w, h);
    } else {
      this._drawPlaceholder(ctx, w, h);
    }

    // 2) 已落位的高清切片
    for (var i = 0; i < s.slices.length; i++) {
      var sl = s.slices[i];
      if (sl.fade <= 0.001) continue;
      this._drawSlice(ctx, sl.img, sl.bbox, w, h, {
        alpha: sl.fade,
        scale: 1 + 0.028 * (1 - sl.fade)
      });
    }

    // 3) 扫描中的切片 + 雷达扫描线
    if (s.scanning) {
      var sc = s.scanning;
      this._drawSlice(ctx, sc.img, sc.bbox, w, h, { clipBottom: sc.progress });
      this._drawScan(ctx, sc, w, h);
    }

    // 4) 终局揭晓：原图仅在 FinalReveal 阶段淡入
    var revealP = s.revealed ? (s.reveal ? s.reveal.progress : 1) : 0;
    if (revealP > 0.001 && s.groundTruth) {
      ctx.save();
      ctx.globalAlpha = revealP;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(s.groundTruth, 0, 0, w, h);
      ctx.restore();
    }
  };

  PixelCanvas.prototype._drawPlaceholder = function (ctx, w, h) {
    ctx.fillStyle = '#0b1117';
    ctx.fillRect(0, 0, w, h);
    var cell = Math.max(10, Math.round(w / 26));
    var seed = 7;
    var rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (var y = 0; y < h; y += cell) {
      for (var x = 0; x < w; x += cell) {
        var v = rnd();
        ctx.fillStyle = 'rgba(' + ((26 + v * 40) | 0) + ',' + ((40 + v * 52) | 0) + ',' + ((54 + v * 64) | 0) + ',' + (0.22 + v * 0.3).toFixed(2) + ')';
        ctx.fillRect(x, y, cell - 1, cell - 1);
      }
    }
  };

  /**
   * 绘制一片局部高清图
   * opt.clipBottom: 0..1 仅绘制顶部比例（扫描揭示）
   * opt.alpha / opt.scale: 落位渐显 + 轻微缩放缓入
   */
  PixelCanvas.prototype._drawSlice = function (ctx, img, bbox, w, h, opt) {
    opt = opt || {};
    var x = bbox[0] * w, y = bbox[1] * h;
    var rw = (bbox[2] - bbox[0]) * w, rh = (bbox[3] - bbox[1]) * h;
    if (rw < 0.5 || rh < 0.5) return;
    var alpha = opt.alpha == null ? 1 : opt.alpha;
    if (alpha <= 0.001) return;

    ctx.save();
    ctx.beginPath();
    if (opt.clipBottom != null) ctx.rect(x, y, rw, rh * clamp(opt.clipBottom, 0, 1));
    else ctx.rect(x, y, rw, rh);
    ctx.clip();
    ctx.globalAlpha = alpha;
    if (opt.scale && opt.scale !== 1) {
      var cx = x + rw / 2, cy = y + rh / 2;
      ctx.translate(cx, cy);
      ctx.scale(opt.scale, opt.scale);
      ctx.translate(-cx, -cy);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, rw, rh);
    ctx.restore();
  };

  PixelCanvas.prototype._drawScan = function (ctx, sc, w, h) {
    var b = sc.bbox;
    var x = b[0] * w, y = b[1] * h;
    var rw = (b[2] - b[0]) * w, rh = (b[3] - b[1]) * h;
    var sy = y + rh * sc.progress;
    var glowH = Math.min(rh * 0.5, 48);

    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, rw, rh);
    ctx.clip();

    // 已扫描条带的琥珀余辉（自上而下衰减）
    var g = ctx.createLinearGradient(0, Math.max(y, sy - glowH), 0, sy);
    g.addColorStop(0, 'rgba(255,176,32,0)');
    g.addColorStop(1, 'rgba(255,176,32,0.3)');
    ctx.fillStyle = g;
    ctx.fillRect(x, Math.max(y, sy - glowH), rw, Math.min(glowH, sy - y));

    // 主扫描线（带辉光）
    ctx.shadowColor = 'rgba(255,176,32,0.95)';
    ctx.shadowBlur = 14;
    ctx.fillStyle = 'rgba(255,222,160,0.96)';
    ctx.fillRect(x, sy - 1, rw, 2);
    ctx.restore();

    // 扫描线横向溢出光晕
    ctx.save();
    var lg = ctx.createLinearGradient(x - 12, 0, x + rw + 12, 0);
    lg.addColorStop(0, 'rgba(255,176,32,0)');
    lg.addColorStop(0.5, 'rgba(255,205,110,0.9)');
    lg.addColorStop(1, 'rgba(255,176,32,0)');
    ctx.fillStyle = lg;
    ctx.shadowColor = 'rgba(255,176,32,0.9)';
    ctx.shadowBlur = 18;
    ctx.fillRect(x - 12, sy - 1, rw + 24, 2);
    ctx.restore();
  };

  /* ---------------- 覆盖框 DOM ---------------- */
  PixelCanvas.prototype._placeBox = function (el, bbox) {
    el.style.left = (bbox[0] * 100).toFixed(3) + '%';
    el.style.top = (bbox[1] * 100).toFixed(3) + '%';
    el.style.width = ((bbox[2] - bbox[0]) * 100).toFixed(3) + '%';
    el.style.height = ((bbox[3] - bbox[1]) * 100).toFixed(3) + '%';
  };

  PixelCanvas.prototype._clearBoxes = function () {
    this.refs.boxes.innerHTML = '';
    this._recEl = null;
    this._evEl = null;
    this._pendEl = null;
    this._scanEl = null;
    this._sliceEls = [];
  };

  PixelCanvas.prototype._setStat = function (html) {
    if (this.refs.stat) this.refs.stat.innerHTML = html;
  };

  /** 覆盖框标签定位：贴近顶部则放入框内；贴近右侧则改为右对齐回折，避免溢出舞台 */
  PixelCanvas.prototype._tuneLabel = function (labelEl, bbox) {
    if (!labelEl) return;
    labelEl.classList.remove('lp-ov__label--inside', 'lp-ov__label--right');
    if (bbox[1] < 0.1) labelEl.classList.add('lp-ov__label--inside');
    else if (bbox[2] > 0.6) labelEl.classList.add('lp-ov__label--right');
  };

  PixelCanvas.prototype._syncStat = function () {
    var s = this.state;
    if (this.role === 'traditional') {
      this._setStat(s.traditional
        ? 'GROUP A · <b>' + fmtBytes(s.traditionalBytes) + '</b>'
        : 'GROUP A · BASELINE');
      return;
    }
    if (!s.thumbnail) { this._setStat('等待 SessionInit'); return; }
    // 保持短文本，避免小尺寸舞台左右两枚 HUD 胶囊重叠
    this._setStat(s.slices.length + ' 片 · <b>' + fmtBytes(s.budget.used) + '</b> / ' + fmtBytes(s.budget.total));
  };

  PixelCanvas.prototype._syncEmpty = function () {
    var empty = this.role === 'traditional' ? !this.state.traditional : !this.state.thumbnail;
    this.root.classList.toggle('lp-stage--empty', empty);
  };

  PixelCanvas.prototype._emitBudget = function () {
    var payload = {
      totalBytes: this.state.budget.total,
      usedBytes: this.state.budget.used,
      remainingBytes: Math.max(0, this.state.budget.total - this.state.budget.used)
    };
    if (typeof this.opts.onBudget === 'function') {
      try { this.opts.onBudget(payload, this); } catch (e) { console.error(e); }
    }
    this.root.dispatchEvent(new CustomEvent('lp:budget', { detail: payload, bubbles: true }));
  };

  /* ---------------- 公开 API：会话 / 传统基线 ---------------- */

  /**
   * 应用 SessionInit（三号位 → 五号位）
   * 契约字段：sessionId, budgetBytes, thumbnail, thumbnailBytes, aspectRatio, sceneType, mode
   */
  PixelCanvas.prototype.setSessionInit = function (raw) {
    var self = this;
    contracts.audit('SessionInit', raw, { target: this.root, label: 'setSessionInit' });
    var s = contracts.sessionInit(raw);
    var st = this.state;
    st.session = s;
    st.thumbnail = null;
    st.thumbBytes = s.thumbnailBytes || 0;
    st.imageWidth = s.imageWidth || 0;
    st.imageHeight = s.imageHeight || 0;
    st.slices = [];
    st.scanning = null;
    st.recommendation = null;
    st.pending = null;
    st.evidence = null;
    st.groundTruth = null;
    st.revealed = false;
    st.reveal = null;
    this._scanResolve = null;
    this._drag = null;
    this._clearBoxes();
    this.root.classList.remove('lp-stage--revealed');
    st.budget = { total: s.budgetBytes || 10240, used: s.usedBytes != null ? s.usedBytes : (s.thumbnailBytes || 0) };
    if (s._explicitAspect) st.aspect = s.aspect;
    this.root.style.aspectRatio = String(st.aspect);

    var p = Promise.resolve();
    if (s.thumbnail) {
      p = loadImage(s.thumbnail).then(function (img) {
        st.thumbnail = img;
        if (!s._explicitAspect && img.naturalWidth) {
          st.aspect = img.naturalWidth / img.naturalHeight;
          self.root.style.aspectRatio = String(st.aspect);
        }
      }).catch(function (err) {
        console.warn('[LastPixel] SessionInit 缩略图加载失败：', err && err.message);
        st.thumbnail = null;
      });
    }
    return p.then(function () {
      self._syncEmpty();
      self._syncStat();
      self._emitBudget();
      self._invalidate();
      return s;
    });
  };

  /** 传统压缩侧：设置 Group A 基线图（整图一次性压至 ≤ 10,240 B 的糊图） */
  PixelCanvas.prototype.setTraditionalImage = function (src, opts) {
    var self = this;
    opts = opts || {};
    return loadImage(src).then(function (img) {
      self.state.traditional = img;
      if (opts.bytes != null) self.state.traditionalBytes = asNumber(opts.bytes, self.state.traditionalBytes);
      if (opts.aspect) {
        self.state.aspect = asNumber(opts.aspect, self.state.aspect);
        self.root.style.aspectRatio = String(self.state.aspect);
      } else if (img.naturalWidth) {
        self.state.aspect = img.naturalWidth / img.naturalHeight;
        self.root.style.aspectRatio = String(self.state.aspect);
      }
      self._syncEmpty();
      self._syncStat();
      self._invalidate();
      return img;
    });
  };

  /* ---------------- 公开 API：RegionPacket ---------------- */

  /**
   * 应用 RegionPacket（三号位 → 五号位），带雷达扫描 + 原地锐化动效
   * 返回 Promise，在动效落位后 resolve(slice)
   * opts: { animate: boolean, duration: ms }
   */
  PixelCanvas.prototype.applyRegionPacket = function (raw, opts) {
    var self = this;
    var run = function () { return self._applyRegionPacket(raw, opts || {}); };
    this._chain = this._chain.then(run, run);
    return this._chain;
  };

  PixelCanvas.prototype._applyRegionPacket = function (raw, opts) {
    var self = this;
    var st = this.state;
    return new Promise(function (resolve) {
      contracts.audit('RegionPacket', raw, { target: self.root, budgetBytes: st.budget.total, label: 'applyRegionPacket' });
      var p = contracts.regionPacket(raw);
      if (!p.bbox) {
        console.warn('[LastPixel] RegionPacket 缺少合法 bbox，已忽略：', raw);
        resolve(null);
        return;
      }
      // 网关硬拒绝（accepted=false）：不扣费、不落位，交给一号位走追问 / 诚实拒答
      if (p.accepted === false) {
        console.warn('[LastPixel] RegionPacket 被网关拒绝：', p.rejectReason || p.reason || 'budget_exceeded');
        self.root.dispatchEvent(new CustomEvent('lp:reject', { detail: p, bubbles: true }));
        resolve(null);
        return;
      }
      var delta = p.encodedBytes + p.metaBytes;

      // 预算账本：优先信任网关下发的累计/剩余字段，否则本地累加
      var total = st.budget.total;
      var used = null;
      if (p.usedBytes != null) used = asNumber(p.usedBytes, null);
      else if (p.remainingBytes != null) used = total - asNumber(p.remainingBytes, total);
      else if (self.opts.autoBudget) used = st.budget.used + delta;
      if (used != null) st.budget.used = clamp(used, 0, total);
      self._emitBudget();
      self._syncStat();

      if (!p.image) {
        // 仅元数据 / 缓存命中且无图：若已有同 bbox 切片则直接复用
        var hit = st.slices.filter(function (sl) {
          return Math.abs(sl.bbox[0] - p.bbox[0]) < 0.004 && Math.abs(sl.bbox[1] - p.bbox[1]) < 0.004 &&
            Math.abs(sl.bbox[2] - p.bbox[2]) < 0.004 && Math.abs(sl.bbox[3] - p.bbox[3]) < 0.004;
        })[0];
        if (hit) { self._flashExisting(hit); resolve(hit); return; }
        console.warn('[LastPixel] RegionPacket 缺少图像数据，已忽略：', raw);
        resolve(null);
        return;
      }

      loadImage(p.image).then(function (img) {
        var animate = opts.animate !== false && !isReducedMotion();
        if (!animate) {
          var slice = self._commitSlice({
            bbox: p.bbox, img: img, bytes: delta, encodedBytes: p.encodedBytes, metaBytes: p.metaBytes,
            round: p.round, label: p.label, reason: p.reason, cacheHit: p.cacheHit, fade: 1, fadeStart: null
          });
          resolve(slice);
          return;
        }
        st.scanning = {
          bbox: p.bbox, img: img, bytes: delta, encodedBytes: p.encodedBytes, metaBytes: p.metaBytes,
          round: p.round, label: p.label, reason: p.reason, cacheHit: p.cacheHit,
          start: now(), duration: Math.max(120, asNumber(opts.duration, self.opts.scanDuration)), progress: 0
        };
        self._scanResolve = resolve;
        self._addScanBox(st.scanning);
        self._invalidate();
      }).catch(function (err) {
        console.warn('[LastPixel] RegionPacket 图像加载失败：', err && err.message);
        resolve(null);
      });
    });
  };

  PixelCanvas.prototype._addScanBox = function (sc) {
    if (this._scanEl && this._scanEl.parentNode) this._scanEl.parentNode.removeChild(this._scanEl);
    var el = doc.createElement('div');
    el.className = 'lp-ov lp-ov--scan';
    this._placeBox(el, sc.bbox);
    var kb = sc.bytes > 0 ? ' +' + fmtBytes(sc.bytes) : '';
    var inner = '<i class="lp-ov__corner lp-ov__corner--tl"></i><i class="lp-ov__corner lp-ov__corner--tr"></i>' +
      '<i class="lp-ov__corner lp-ov__corner--bl"></i><i class="lp-ov__corner lp-ov__corner--br"></i>' +
      '<span class="lp-ov__label lp-ov__label--amber"><b>' + (sc.cacheHit ? '缓存复用' : '回传中') + '</b>' + kb + '</span>';
    el.innerHTML = inner;
    this._tuneLabel(el.querySelector('.lp-ov__label'), sc.bbox);
    this.refs.boxes.appendChild(el);
    this._scanEl = el;
  };

  PixelCanvas.prototype._finishScan = function () {
    var sc = this.state.scanning;
    if (!sc) return;
    this.state.scanning = null;
    if (this._scanEl && this._scanEl.parentNode) this._scanEl.parentNode.removeChild(this._scanEl);
    this._scanEl = null;

    var slice = this._commitSlice({
      bbox: sc.bbox, img: sc.img, bytes: sc.bytes, encodedBytes: sc.encodedBytes, metaBytes: sc.metaBytes,
      round: sc.round, label: sc.label, reason: sc.reason, cacheHit: sc.cacheHit,
      fade: 0, fadeStart: now()
    });
    var resolve = this._scanResolve;
    this._scanResolve = null;
    if (resolve) resolve(slice);
    this._invalidate();
  };

  PixelCanvas.prototype._commitSlice = function (slice) {
    this.state.slices.push(slice);
    var idx = this.state.slices.length - 1;
    if (this.opts.showSliceLabels) this._addSliceBox(slice, idx);
    this._syncStat();
    this._emitBudget();
    this.root.dispatchEvent(new CustomEvent('lp:region', { detail: slice, bubbles: true }));
    if (typeof this.opts.onRegionApplied === 'function') {
      try { this.opts.onRegionApplied(slice, this.getState()); } catch (e) { console.error(e); }
    }
    this._invalidate();
    return slice;
  };

  PixelCanvas.prototype._addSliceBox = function (slice, idx) {
    var el = doc.createElement('div');
    el.className = 'lp-ov lp-ov--slice';
    this._placeBox(el, slice.bbox);
    var kb = slice.bytes > 0 ? ' +' + fmtBytes(slice.bytes) : '';
    var cache = slice.cacheHit ? ' · 缓存' : '';
    el.innerHTML = '<span class="lp-ov__tag">#' + String(idx + 1).padStart(2, '0') + ' · ' + fmtBytes(slice.bytes) + cache + '</span>';
    el.setAttribute('aria-hidden', 'true');
    this.refs.boxes.appendChild(el);
    this._sliceEls.push(el);
    return el;
  };

  PixelCanvas.prototype._flashExisting = function (slice) {
    // 缓存命中且无图：短暂高亮既有切片边框
    var el = this._sliceEls[this.state.slices.indexOf(slice)];
    if (!el) return;
    el.style.transition = 'box-shadow 160ms ease, border-color 160ms ease';
    el.style.borderColor = 'rgba(61,220,151,0.95)';
    el.style.boxShadow = '0 0 0 1px rgba(61,220,151,0.5), 0 0 22px rgba(61,220,151,0.45)';
    setTimeout(function () {
      el.style.borderColor = '';
      el.style.boxShadow = '';
    }, 720);
  };

  /* ---------------- 公开 API：Copilot 推荐框 / 手动框选 / 证据 ---------------- */

  /** Copilot 推荐虚线框：{bbox, estBytes, label}（也可直接传 RegionRequest） */
  PixelCanvas.prototype.showRecommendation = function (raw) {
    if (raw && raw.type === 'RegionRequest') contracts.audit('RegionRequest', raw, { target: this.root, label: 'showRecommendation' });
    var rec = contracts.recommendation(raw);
    if (!rec.bbox) return null;
    this.state.recommendation = rec;
    if (this._recEl && this._recEl.parentNode) this._recEl.parentNode.removeChild(this._recEl);
    var el = doc.createElement('div');
    el.className = 'lp-ov lp-ov--recommend';
    this._placeBox(el, rec.bbox);
    var bytesTxt = rec.estBytes > 0 ? ' · 预计 ' + fmtBytes(rec.estBytes) : '';
    el.innerHTML = '<span class="lp-ov__label lp-ov__label--violet"><b>AI 推荐</b>' +
      escapeHtml(rec.label || '') + bytesTxt + '</span>';
    this._tuneLabel(el.querySelector('.lp-ov__label'), rec.bbox);
    this.refs.boxes.appendChild(el);
    this._recEl = el;
    return rec;
  };

  PixelCanvas.prototype.clearRecommendation = function () {
    this.state.recommendation = null;
    if (this._recEl && this._recEl.parentNode) this._recEl.parentNode.removeChild(this._recEl);
    this._recEl = null;
  };

  /** 开启/关闭手动框选（Manual 模式 / Copilot 人类接管） */
  PixelCanvas.prototype.setSelectable = function (flag) {
    this.state.selectable = !!flag;
    this.root.classList.toggle('lp-stage--selectable', this.state.selectable);
    if (!this.state.selectable && this._drag) this._cancelDrag();
  };

  PixelCanvas.prototype._evtPoint = function (e) {
    var r = this.root.getBoundingClientRect();
    return [
      clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1),
      clamp((e.clientY - r.top) / Math.max(1, r.height), 0, 1)
    ];
  };

  PixelCanvas.prototype._onPointerDown = function (e) {
    if (!this.state.selectable) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (this.state.scanning) return;
    e.preventDefault();
    var pt = this._evtPoint(e);
    this._drag = { start: pt, cur: pt.slice(), pointerId: e.pointerId };
    try { this.refs.overlay.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    this.state.pending = null;
    this._renderPending(true);
  };

  PixelCanvas.prototype._onPointerMove = function (e) {
    if (!this._drag) return;
    e.preventDefault();
    this._drag.cur = this._evtPoint(e);
    this._renderPending(true);
  };

  PixelCanvas.prototype._onPointerUp = function (e) {
    if (!this._drag) return;
    var d = this._drag;
    this._drag = null;
    try { this.refs.overlay.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    var bbox = normalizeBBox([
      Math.min(d.start[0], d.cur[0]), Math.min(d.start[1], d.cur[1]),
      Math.max(d.start[0], d.cur[0]), Math.max(d.start[1], d.cur[1])
    ]);
    if (!bbox || (bbox[2] - bbox[0]) < this.opts.minSelectSize || (bbox[3] - bbox[1]) < this.opts.minSelectSize) {
      this._clearPendingEl();
      this.state.pending = null;
      return;
    }
    this.state.pending = bbox;
    this._renderPending(false);

    var st = this.state;
    var round = st.slices.length + 1;
    var bbox4 = bbox.map(function (v) { return Math.round(v * 10000) / 10000; });
    // 严格按 docs/INTERFACES.md 的标准字段产出 RegionRequest（snake_case，无驼峰别名）
    var req = {
      type: 'RegionRequest',
      session_id: st.session ? st.session.sessionId : '',
      round_index: round,
      requester: 'manual',
      bbox_norm: bbox4,
      max_bytes: this.opts.targetBytes != null ? this.opts.targetBytes : null,
      quality_hint: null,
      visual_mode: 'color',
      reason: 'manual',
      copilot_confirmed: true,
      progress_tts_short: '正在放大手动选区'
    };
    contracts.audit('RegionRequest', req, { target: this.root, label: 'manual-select' });
    this.root.dispatchEvent(new CustomEvent('lp:select', { detail: req, bubbles: true }));
    if (typeof this.opts.onSelect === 'function') {
      try { this.opts.onSelect(req, bbox, this); } catch (err) { console.error(err); }
    }
  };

  PixelCanvas.prototype._renderPending = function (dragging) {
    var b = null;
    if (this._drag) {
      b = [
        Math.min(this._drag.start[0], this._drag.cur[0]), Math.min(this._drag.start[1], this._drag.cur[1]),
        Math.max(this._drag.start[0], this._drag.cur[0]), Math.max(this._drag.start[1], this._drag.cur[1])
      ];
    } else {
      b = this.state.pending;
    }
    if (!b) { this._clearPendingEl(); return; }

    if (!this._pendEl || !this._pendEl.parentNode) {
      var el = doc.createElement('div');
      el.className = 'lp-ov lp-ov--pending';
      el.innerHTML =
        '<span class="lp-ov__label lp-ov__label--amber"><b data-ref="pendTitle">手动选区</b><span data-ref="pendSize"></span></span>' +
        '<i class="lp-ov__corner lp-ov__corner--tl"></i><i class="lp-ov__corner lp-ov__corner--tr"></i>' +
        '<i class="lp-ov__corner lp-ov__corner--bl"></i><i class="lp-ov__corner lp-ov__corner--br"></i>';
      this.refs.boxes.appendChild(el);
      this._pendEl = el;
    }
    var w = b[2] - b[0], h = b[3] - b[1];
    var sizeTxt;
    if (this.state.imageWidth && this.state.imageHeight) {
      sizeTxt = Math.round(w * this.state.imageWidth) + '×' + Math.round(h * this.state.imageHeight) + ' px';
    } else {
      sizeTxt = Math.round(w * 100) + '% × ' + Math.round(h * 100) + '%';
    }
    this._pendEl.style.transition = dragging ? 'none' : '';
    this._pendEl.classList.toggle('is-dragging', !!dragging);
    this._placeBox(this._pendEl, b);
    var label = this._pendEl.querySelector('.lp-ov__label');
    label.querySelector('[data-ref="pendTitle"]').textContent = dragging ? '松开确认选区' : '手动选区 · 等待网关';
    label.querySelector('[data-ref="pendSize"]').textContent = sizeTxt;
    this._tuneLabel(label, b);
  };

  PixelCanvas.prototype._clearPendingEl = function () {
    if (this._pendEl && this._pendEl.parentNode) this._pendEl.parentNode.removeChild(this._pendEl);
    this._pendEl = null;
  };

  PixelCanvas.prototype._cancelDrag = function () {
    if (!this._drag) return;
    this._drag = null;
    if (this.state.pending) this._renderPending(false);
    else this._clearPendingEl();
  };

  /** 清除手动选区（网关已回包或用户取消后由一号位调用） */
  PixelCanvas.prototype.clearPending = function () {
    this.state.pending = null;
    this._drag = null;
    this._clearPendingEl();
  };

  /** 高亮证据 bbox（FinalReveal.evidenceBbox） */
  PixelCanvas.prototype.showEvidence = function (bbox, label, opts) {
    var b = normalizeBBox(bbox, this.state);
    if (!b) return null;
    opts = opts || {};
    this.state.evidence = { bbox: b, label: label || '关键证据' };
    if (this._evEl && this._evEl.parentNode) this._evEl.parentNode.removeChild(this._evEl);
    var el = doc.createElement('div');
    el.className = 'lp-ov lp-ov--evidence';
    this._placeBox(el, b);
    var conf = opts.confidence != null && isFinite(Number(opts.confidence))
      ? ' · 置信度 ' + Number(opts.confidence).toFixed(2) : '';
    el.innerHTML = '<span class="lp-ov__label lp-ov__label--amber"><b>' + escapeHtml(label || '关键证据') + '</b>' + conf + '</span>';
    this._tuneLabel(el.querySelector('.lp-ov__label'), b);
    this.refs.boxes.appendChild(el);
    this._evEl = el;
    return b;
  };

  PixelCanvas.prototype.clearEvidence = function () {
    this.state.evidence = null;
    if (this._evEl && this._evEl.parentNode) this._evEl.parentNode.removeChild(this._evEl);
    this._evEl = null;
  };

  /* ---------------- 公开 API：终局揭晓 ---------------- */

  /** 终局揭晓：仅此时允许展示发送端原图（FinalReveal.groundTruth） */
  PixelCanvas.prototype.revealGroundTruth = function (src) {
    var self = this;
    return loadImage(src).then(function (img) {
      self.state.groundTruth = img;
      self.state.revealed = true;
      self.state.reveal = { start: now(), duration: self.opts.revealDuration, progress: 0 };
      self.root.classList.add('lp-stage--revealed');
      self._invalidate();
      return img;
    });
  };

  /** 一步消费 FinalReveal：揭晓原图 + 高亮证据框 */
  PixelCanvas.prototype.applyFinalReveal = function (raw) {
    var self = this;
    contracts.audit('FinalReveal', raw, { target: this.root, budgetBytes: this.state.budget.total, label: 'applyFinalReveal' });
    var fr = contracts.finalReveal(raw);
    var p = Promise.resolve();
    if (fr.groundTruth) {
      p = this.revealGroundTruth(fr.groundTruth).catch(function (err) {
        console.warn('[LastPixel] FinalReveal 原图加载失败：', err && err.message);
      });
    }
    return p.then(function () {
      if (fr.evidenceBbox) self.showEvidence(fr.evidenceBbox, fr.evidenceLabel || '关键证据', { confidence: fr.confidence });
      return fr;
    });
  };

  /* ---------------- 公开 API：导出图（三图揭晓素材） ---------------- */

  /** 生成"AI 实际看到的世界"（缩略图底 + 已回传切片拼合）dataURL */
  PixelCanvas.prototype.renderAcquired = function (opts) {
    opts = opts || {};
    if (!this.state.thumbnail) return null;
    var aspect = this.state.aspect || 1;
    var width = opts.width || 1280;
    var height = Math.round(width / aspect);
    var c = doc.createElement('canvas');
    c.width = width; c.height = height;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#05080b';
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.state.thumbnail, 0, 0, width, height);
    ctx.restore();
    for (var i = 0; i < this.state.slices.length; i++) {
      var sl = this.state.slices[i];
      var x = sl.bbox[0] * width, y = sl.bbox[1] * height;
      var w = (sl.bbox[2] - sl.bbox[0]) * width, h = (sl.bbox[3] - sl.bbox[1]) * height;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sl.img, x, y, w, h);
      ctx.restore();
    }
    return c.toDataURL('image/jpeg', 0.9);
  };

  /** 生成"支撑答案的关键视觉证据"裁剪图 dataURL（终局揭晓后才可基于原图裁剪） */
  PixelCanvas.prototype.renderEvidence = function (opts) {
    opts = opts || {};
    var b = opts.bbox || (this.state.evidence && this.state.evidence.bbox);
    if (!b) return null;
    var aspect = this.state.aspect || 1;
    var cropAspect = ((b[2] - b[0]) / (b[3] - b[1])) * aspect;
    var width = opts.width || 960;
    var height = Math.max(1, Math.round(width / cropAspect));
    var c = doc.createElement('canvas');
    c.width = width; c.height = height;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#05080b';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (this.state.groundTruth) {
      var gt = this.state.groundTruth;
      var iw = gt.naturalWidth, ih = gt.naturalHeight;
      ctx.drawImage(gt, b[0] * iw, b[1] * ih, (b[2] - b[0]) * iw, (b[3] - b[1]) * ih, 0, 0, width, height);
    } else {
      // 尚无原图时：使用与证据框重叠最大的已回传切片（它本身即该区域裁剪）
      var best = null, bestArea = 0;
      for (var i = 0; i < this.state.slices.length; i++) {
        var sl = this.state.slices[i];
        var ix = Math.max(0, Math.min(b[2], sl.bbox[2]) - Math.max(b[0], sl.bbox[0]));
        var iy = Math.max(0, Math.min(b[3], sl.bbox[3]) - Math.max(b[1], sl.bbox[1]));
        var area = ix * iy;
        if (area > bestArea) { bestArea = area; best = sl; }
      }
      if (best) ctx.drawImage(best.img, 0, 0, width, height);
      else if (this.state.thumbnail) {
        var t = this.state.thumbnail;
        ctx.drawImage(t, b[0] * t.naturalWidth, b[1] * t.naturalHeight,
          (b[2] - b[0]) * t.naturalWidth, (b[3] - b[1]) * t.naturalHeight, 0, 0, width, height);
      }
    }
    return c.toDataURL('image/jpeg', 0.92);
  };

  /* ---------------- 公开 API：状态 / 重置 / 销毁 ---------------- */

  PixelCanvas.prototype.getState = function () {
    var s = this.state;
    return {
      role: this.role,
      aspect: s.aspect,
      hasThumbnail: !!s.thumbnail,
      thumbBytes: s.thumbBytes,
      slices: s.slices.map(function (sl) {
        return { bbox: sl.bbox.slice(), bytes: sl.bytes, round: sl.round, cacheHit: sl.cacheHit, label: sl.label };
      }),
      scanning: !!s.scanning,
      revealed: s.revealed,
      budget: { total: s.budget.total, used: s.budget.used, remaining: Math.max(0, s.budget.total - s.budget.used) },
      session: s.session
    };
  };

  /** 重置探索状态（保留会话缩略图与预算档位） */
  PixelCanvas.prototype.reset = function () {
    var st = this.state;
    st.slices = [];
    st.scanning = null;
    st.recommendation = null;
    st.pending = null;
    st.evidence = null;
    st.groundTruth = null;
    st.revealed = false;
    st.reveal = null;
    this._scanResolve = null;
    this._drag = null;
    this._clearBoxes();
    this.root.classList.remove('lp-stage--revealed');
    st.budget.used = st.thumbBytes || 0;
    this._syncEmpty();
    this._syncStat();
    this._emitBudget();
    this._invalidate();
  };

  PixelCanvas.prototype.destroy = function () {
    if (this._rafId) { caf(this._rafId); this._rafId = 0; }
    if (this._ro) this._ro.disconnect();
    var ov = this.refs.overlay;
    ov.removeEventListener('pointerdown', this._onDown);
    ov.removeEventListener('pointermove', this._onMove);
    ov.removeEventListener('pointerup', this._onUp);
    ov.removeEventListener('pointercancel', this._onCancel);
    global.removeEventListener('keydown', this._onKey);
    if (this.root && this.root.parentNode) this.root.parentNode.removeChild(this.root);
  };

  /* --------------------------------------------------------------------------
   * 4. RevealTriptych —— 终局三图揭晓
   * ------------------------------------------------------------------------ */
  function RevealTriptych(host, opts) {
    this.host = typeof host === 'string' ? doc.querySelector(host) : host;
    if (!this.host) throw new Error('[LastPixel] RevealTriptych: host not found');
    this.opts = Object.assign({ totalBytes: 10240, title: '如果整个世界只能传输 <em>10KB</em>，什么才值得被看见？' }, opts || {});
  }

  /**
   * 渲染三图：data 兼容 FinalReveal 契约 + 扩展字段
   * {
   *   conclusion, confidence, abstained, narration,
   *   groundTruth, acquiredView, evidenceSrc, evidenceBbox, evidenceLabel,
   *   usedBytes, budgetBytes, originalBytes
   * }
   * 若未提供 evidenceSrc，但有 groundTruth + evidenceBbox，会自动裁剪生成。
   */
  RevealTriptych.prototype.render = function (raw) {
    var self = this;
    // 传标准 FinalReveal（可带 acquiredView / evidenceSrc 等扩展字段）时顺带做逐字段校验
    if (raw && (raw.type === 'FinalReveal' || raw.answer_text != null || raw.summary_metrics != null)) {
      contracts.audit('FinalReveal', raw, { target: self.host, label: 'RevealTriptych.render' });
    }
    var d = contracts.finalReveal(raw || {});
    var used = d.usedBytes != null ? asNumber(d.usedBytes, 0) : asNumber(raw && raw.usedBytes, 0);
    var total = d.budgetBytes != null ? asNumber(d.budgetBytes, self.opts.totalBytes) : (self.opts.totalBytes || 10240);
    var pct = clamp((used / Math.max(1, total)) * 100, 0, 100);

    var evidenceSrc = d.evidenceSrc;
    var prep = Promise.resolve(evidenceSrc);
    if (!evidenceSrc && d.groundTruth && d.evidenceBbox) {
      prep = cropEvidence(d.groundTruth, d.evidenceBbox, (d.aspect || 1)).catch(function () { return ''; });
    }

    return prep.then(function (evSrc) {
      var confidenceTxt = d.confidence != null && isFinite(Number(d.confidence))
        ? '置信度 ' + Number(d.confidence).toFixed(2) : '';
      var statusBadge = d.abstained
        ? '<span class="lp-badge lp-badge--red">证据不足 · 诚实拒答</span>'
        : '<span class="lp-badge lp-badge--mint"><i class="lp-dot"></i>证据充分 · 可核验</span>';
      var conclusionHtml = d.conclusion
        ? '<span>结论</span><b>' + escapeHtml(d.conclusion) + '</b>' +
          (confidenceTxt ? '<span class="lp-badge lp-badge--amber">' + confidenceTxt + '</span>' : '') + statusBadge
        : '<span>等待 FinalReveal 结论字段</span>' + statusBadge;

      var truthMetric = d.originalBytes ? '原图 ' + fmtMB(d.originalBytes) : 'GROUND TRUTH';
      var acquiredMetric = fmtBytes(used) + ' / ' + fmtBytes(total);
      var evidenceMetric = d.abstained ? '拒绝猜测' : (confidenceTxt || 'VISUAL EVIDENCE');

      var quote = d.narration
        ? '“' + escapeHtml(d.narration) + '”<small>— 结构化语音播报文案 · 由四号位生成、二号位 TTS 朗读（本组件不发声）</small>'
        : '“如果整个世界只能传输 10KB，AI 最终选择让我们看见了什么，又告诉了我们什么？”<small>— 项目核心命题</small>';

      var html =
        '<section class="lp-reveal" role="region" aria-label="终局三图揭晓">' +
          '<header class="lp-reveal__head">' +
            '<div class="lp-reveal__kicker">FINAL REVEAL · 终局三图揭晓</div>' +
            '<h3 class="lp-reveal__title">' + self.opts.title + '</h3>' +
            '<p class="lp-reveal__conclusion">' + conclusionHtml + '</p>' +
          '</header>' +
          '<div class="lp-reveal__grid">' +
            panel('truth', 0, 'TRUTH', d.groundTruth, '完整真实世界', 'Ground Truth · 原图仅终局下发，全程不对推理可见', truthMetric) +
            panel('acquired', 1, 'ACQUIRED', d.acquiredView, 'AI 实际看到的世界', 'Acquired View · 极低清缩略图 + 回传切片拼合', acquiredMetric) +
            panel('evidence', 2, 'EVIDENCE', evSrc, '支撑答案的关键视觉证据', 'Visual Evidence · 播报结论与真实回传像素一一对应', evidenceMetric) +
          '</div>' +
          '<footer class="lp-reveal__foot">' +
            '<div class="lp-reveal__quote">' + quote + '</div>' +
            '<div class="lp-reveal__bar">' +
              '<div class="lp-row lp-row--between"><span>本次探索消耗</span><b class="lp-mono">' + fmtBytes(used) + ' / ' + fmtBytes(total) + '</b></div>' +
              '<div class="lp-reveal__barbox"><div class="lp-reveal__barfill" data-ref="bar" style="width:0%"></div></div>' +
              '<div class="lp-row lp-row--between"><span>剩余 ' + fmtBytes(Math.max(0, total - used)) + '</span><span>10KB = 10,240 B</span></div>' +
            '</div>' +
          '</footer>' +
        '</section>';

      self.host.innerHTML = html;
      var bar = self.host.querySelector('[data-ref="bar"]');
      raf(function () {
        raf(function () { if (bar) bar.style.width = pct.toFixed(2) + '%'; });
      });
      return d;
    });

    function panel(kind, i, tag, src, title, sub, metric) {
      var img = src
        ? '<img src="' + escapeHtml(src) + '" alt="' + escapeHtml(title) + '">'
        : '<div class="lp-stage__veil" style="opacity:1;visibility:visible;position:absolute"><div class="lp-stage__veil-title">NO IMAGE</div><div class="lp-stage__veil-sub">等待 FinalReveal 下发</div></div>';
      return '<figure class="lp-reveal__panel" data-kind="' + kind + '" style="--i:' + i + '">' +
        '<div class="lp-reveal__frame"><span class="lp-reveal__frame-tag">' + tag + '</span>' + img + '</div>' +
        '<figcaption class="lp-reveal__cap">' +
          '<span class="lp-reveal__no">0' + (i + 1) + '</span>' +
          '<div class="lp-reveal__cap-main"><b>' + title + '</b><small>' + sub + '</small></div>' +
          '<em class="lp-reveal__metric">' + escapeHtml(metric) + '</em>' +
        '</figcaption>' +
      '</figure>';
    }
  };

  function cropEvidence(src, bbox, aspect) {
    return loadImage(src).then(function (img) {
      var cropAspect = ((bbox[2] - bbox[0]) / (bbox[3] - bbox[1])) * (aspect || (img.naturalWidth / img.naturalHeight) || 1);
      var width = 960;
      var height = Math.max(1, Math.round(width / cropAspect));
      var c = doc.createElement('canvas');
      c.width = width; c.height = height;
      var ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      var iw = img.naturalWidth, ih = img.naturalHeight;
      ctx.drawImage(img, bbox[0] * iw, bbox[1] * ih, (bbox[2] - bbox[0]) * iw, (bbox[3] - bbox[1]) * ih, 0, 0, width, height);
      return c.toDataURL('image/jpeg', 0.92);
    });
  }

  /* --------------------------------------------------------------------------
   * 5. 导出
   * ------------------------------------------------------------------------ */
  LP.contracts = contracts;
  LP.PixelCanvas = PixelCanvas;
  LP.BudgetBar = BudgetBar;
  LP.RevealTriptych = RevealTriptych;
  LP.fmtBytes = fmtBytes;
  LP.fmtKb = fmtKb;
  LP.fmtMB = fmtMB;
  LP.normalizeBBox = normalizeBBox;
  LP.loadImage = loadImage;
  LP._internals = { clamp: clamp, lerp: lerp, escapeHtml: escapeHtml, isReducedMotion: isReducedMotion, raf: raf, now: now };

  /* --------------------------------------------------------------------------
   * 6. 兼容层：一号位 index.html / app.js 里的占位接口 window.PixelCanvas
   *    index.html 里写死了 <canvas id="canvas-lastpixel"> 与 <canvas id="canvas-traditional">，
   *    首次调用任一方法时把这两个 canvas 原位换成舞台容器（原 canvas 隐藏保留），
   *    旧签名 initSession / applyRegionPacket / showCopilotProposal / onBoxSelect 全部可用。
   * ------------------------------------------------------------------------ */
  var legacy = { active: null, traditional: null, selectCb: null, lastInit: null, mounted: false };

  function wrapLegacyCanvas(canvas, role) {
    if (!canvas || !canvas.parentNode) return null;
    var wrap = doc.createElement('div');
    wrap.className = 'lp-legacy-mount lp-legacy-mount--' + role;
    canvas.parentNode.insertBefore(wrap, canvas);
    canvas.style.display = 'none';
    canvas.setAttribute('data-lp-legacy', '1');
    return wrap;
  }

  function legacyOnBudget(b) {
    if (!b) return;
    var usedEl = doc.getElementById('used-bytes');
    var remEl = doc.getElementById('remaining-bytes');
    var barEl = doc.getElementById('budget-progress-bar');
    if (usedEl) usedEl.textContent = Math.round(b.usedBytes || 0).toLocaleString('en-US');
    if (remEl) remEl.textContent = Math.max(0, Math.round(b.remainingBytes != null ? b.remainingBytes : (b.totalBytes - b.usedBytes))).toLocaleString('en-US');
    if (barEl && b.totalBytes > 0) barEl.style.width = Math.max(0, Math.min(100, (b.remainingBytes / b.totalBytes) * 100)).toFixed(1) + '%';
  }

  function ensureLegacyMount() {
    if (legacy.mounted || !doc) return legacy;
    legacy.mounted = true;
    var actWrap = wrapLegacyCanvas(doc.getElementById('canvas-lastpixel'), 'active');
    if (actWrap) {
      legacy.active = new PixelCanvas(actWrap, {
        role: 'active',
        aspect: 16 / 9,
        selectable: false,
        onSelect: function (req, bbox) { if (typeof legacy.selectCb === 'function') legacy.selectCb(bbox, req); },
        onBudget: legacyOnBudget
      });
    }
    var traWrap = wrapLegacyCanvas(doc.getElementById('canvas-traditional'), 'traditional');
    if (traWrap) {
      legacy.traditional = new PixelCanvas(traWrap, { role: 'traditional', aspect: 16 / 9 });
    }
    return legacy;
  }

  var legacyApi = {
    /** 兼容旧占位签名：initSession(sessionInitPacket)，标准 snake_case 与 camelCase 均可 */
    initSession: function (pkt) {
      ensureLegacyMount();
      legacy.lastInit = pkt;
      if (!legacy.active) return Promise.resolve(null);
      var s = contracts.sessionInit(pkt);
      var p = legacy.active.setSessionInit(pkt);
      if (legacy.traditional && s.traditional) {
        legacy.traditional.setTraditionalImage(s.traditional, { bytes: s.traditionalBytes || undefined, aspect: s.aspect });
      }
      return p;
    },
    applyRegionPacket: function (pkt) {
      ensureLegacyMount();
      return legacy.active ? legacy.active.applyRegionPacket(pkt) : Promise.resolve(null);
    },
    showCopilotProposal: function (bboxNorm, estimatedBytes, label) {
      ensureLegacyMount();
      return legacy.active ? legacy.active.showRecommendation({ bbox: bboxNorm, estBytes: estimatedBytes, label: label || 'Copilot 推荐区域' }) : null;
    },
    clearCopilotProposal: function () { if (legacy.active) legacy.active.clearRecommendation(); },
    onBoxSelect: function (cb) {
      ensureLegacyMount();
      legacy.selectCb = cb;
      if (legacy.active) legacy.active.setSelectable(typeof cb === 'function');
    },
    _emitSelect: function (bboxNorm) { if (typeof legacy.selectCb === 'function') legacy.selectCb(bboxNorm); },
    setSelectable: function (flag) { ensureLegacyMount(); if (legacy.active) legacy.active.setSelectable(!!flag); },
    showEvidence: function (bbox, label, opts) { ensureLegacyMount(); return legacy.active ? legacy.active.showEvidence(bbox, label, opts) : null; },
    revealGroundTruth: function (src) { ensureLegacyMount(); if (legacy.active) legacy.active.revealGroundTruth(src); },
    applyFinalReveal: function (pkt) { ensureLegacyMount(); return legacy.active ? legacy.active.applyFinalReveal(pkt) : Promise.resolve(null); },
    reset: function () { ensureLegacyMount(); if (legacy.active) legacy.active.reset(); },
    /** 取到内部挂载的两个 PixelCanvas 实例（legacy.active / legacy.traditional） */
    stages: function () { ensureLegacyMount(); return legacy; }
  };

  LP.legacy = legacy;
  global.PixelCanvas = global.PixelCanvas || legacyApi;

  if (doc) {
    var bootLegacy = function () { if (doc.getElementById('canvas-lastpixel')) ensureLegacyMount(); };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bootLegacy);
    else bootLegacy();
  }
})(typeof window !== 'undefined' ? window : this);
