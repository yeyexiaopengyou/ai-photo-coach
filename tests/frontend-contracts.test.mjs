/**
 * LastPixel · 前端契约逐字段校验测试
 * 覆盖 docs/INTERFACES.md（V0.1 基准模板）的五大契约：
 *   SessionInit / VoiceTranscript / RegionRequest / RegionPacket / FinalReveal
 * 零依赖，直接运行：node tests/frontend-contracts.test.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const LP = require(path.join(here, '..', 'frontend', 'pixel-canvas.js')).LastPixel;
const C = LP.contracts;

/* ---------------------------------------------------------------------------
 * 夹具：docs/INTERFACES.md 第二节的 5 段标准示例（逐字段原样抄录）
 * ------------------------------------------------------------------------- */
const SESSION_INIT = {
  type: 'SessionInit',
  session_id: 'sess_20261226_001',
  scene_type: 'electronics_lab',
  control_mode: 'autonomous',
  budget_bytes: 10240,
  used_bytes: 1228,
  remaining_bytes: 9012,
  aspect_ratio: 1.7778,
  thumbnail: { format: 'webp', data_base64: '<base64_encoded_low_res_thumbnail>', encoded_bytes: 1216, meta_bytes: 12 },
  traditional_baseline_10kb: { format: 'jpeg', data_base64: '<base64_encoded_10kb_full_image_for_left_panel_only>', encoded_bytes: 10190 }
};

const VOICE_TRANSCRIPT = {
  type: 'VoiceTranscript',
  session_id: 'sess_20261226_001',
  is_final: true,
  text: '右上角第三个仪表的电压是多少？',
  raw_asr_text: '右上角第三个仪表的电压是多少',
  confidence: 0.97,
  hotword_corrected: true,
  audio_duration_ms: 2840,
  asr_latency_ms: 310,
  user_edited: false,
  pointer_hint: null
};

const REGION_REQUEST = {
  type: 'RegionRequest',
  session_id: 'sess_20261226_001',
  round_index: 1,
  requester: 'autonomous',
  bbox_norm: [0.68, 0.08, 0.92, 0.34],
  max_bytes: 2800,
  quality_hint: 75,
  visual_mode: 'color',
  reason: '定位右上角第三个仪表表盘区域',
  copilot_confirmed: true,
  progress_tts_short: '正在定位右上角仪表'
};

const REGION_PACKET = {
  type: 'RegionPacket',
  session_id: 'sess_20261226_001',
  round_index: 1,
  accepted: true,
  reject_reason: null,
  cache_hit: false,
  bbox_norm: [0.68, 0.08, 0.92, 0.34],
  crop: { format: 'webp', visual_mode: 'color', data_base64: '<base64_encoded_roi_crop>', encoded_bytes: 2640, meta_bytes: 16 },
  used_bytes: 3884,
  remaining_bytes: 6356
};

const FINAL_REVEAL = {
  type: 'FinalReveal',
  session_id: 'sess_20261226_001',
  status: 'answered',
  answer_text: '右上角第三个仪表显示的电压为 12.36V，当前处于直流（DC）测量模式。',
  evidence_bbox_norm: [0.72, 0.12, 0.88, 0.24],
  confidence: 0.95,
  abstained: false,
  speech_output: {
    spoken_script: '右上角第三个仪表显示的电压为十二点三六伏，直流模式，共用六点五千字节。',
    audio_base64: null,
    ttfa_ms: 420
  },
  summary_metrics: { total_used_bytes: 6656, remaining_bytes: 3584, request_count: 3, total_latency_ms: 4120 },
  ground_truth_image_base64: '<only_populated_by_sender_gateway_at_final_reveal>'
};

/* ---------------------------------------------------------------------------
 * 迷你测试运行器
 * ------------------------------------------------------------------------- */
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed++; }
  catch (err) { failures.push({ name, err }); }
}
const fieldsOf = (rep, status) => rep.fields.filter(f => f.status === status).map(f => f.field);
const hasField = (rep, status, name) => fieldsOf(rep, status).includes(name);

/* ---------------------------------------------------------------------------
 * 1. 标准示例：五份契约必须 0 错误 0 告警
 * ------------------------------------------------------------------------- */
const CASES = [
  ['SessionInit', C.validate.sessionInit, SESSION_INIT, {}],
  ['VoiceTranscript', C.validate.voiceTranscript, VOICE_TRANSCRIPT, {}],
  ['RegionRequest', C.validate.regionRequest, REGION_REQUEST, {}],
  ['RegionPacket', C.validate.regionPacket, REGION_PACKET, { budgetBytes: 10240 }],
  ['FinalReveal', C.validate.finalReveal, FINAL_REVEAL, { budgetBytes: 10240 }]
];
for (const [name, fn, raw, ctx] of CASES) {
  test(`${name} · docs 标准示例逐字段通过（0 错误 0 告警）`, () => {
    const rep = fn(raw, ctx);
    assert.equal(rep.type, name);
    assert.equal(rep.ok, true, JSON.stringify(rep.errors));
    assert.deepEqual(rep.errors, []);
    assert.deepEqual(rep.warnings, []);
    assert.ok(rep.fields.length > 0, 'fields 应逐字段记录校验结果');
    assert.ok(rep.fields.every(f => ['ok', 'warn', 'error'].includes(f.status)));
  });
}

test('contracts.check 按类型分发（大小写不敏感）', () => {
  assert.equal(C.check('SessionInit', SESSION_INIT).ok, true);
  assert.equal(C.check('sessionInit', SESSION_INIT).ok, true);
  assert.equal(C.check('FinalReveal', FINAL_REVEAL, { budgetBytes: 10240 }).ok, true);
  assert.equal(C.check('Nope', {}).ok, false);
});

test('contracts.version 与文档版本一致', () => {
  assert.equal(C.version, 'V0.1');
});

/* ---------------------------------------------------------------------------
 * 2. 适配层归一化：标准字段 → 组件内部字段
 * ------------------------------------------------------------------------- */
test('contracts.sessionInit 归一化', () => {
  const s = C.sessionInit(SESSION_INIT);
  assert.equal(s.sessionId, 'sess_20261226_001');
  assert.equal(s.budgetBytes, 10240);
  assert.equal(s.usedBytes, 1228);
  assert.equal(s.remainingBytes, 9012);
  assert.equal(s.thumbnailBytes, 1216);
  assert.equal(s.traditionalBytes, 10190);
  assert.equal(s.aspect, 1.7778);
  assert.equal(s.sceneType, 'electronics_lab');
  assert.equal(s.mode, 'autonomous');
  assert.match(s.thumbnail, /^data:image\/webp;base64,/);
  assert.match(s.traditional, /^data:image\/jpeg;base64,/);
});

test('contracts.voiceTranscript 归一化', () => {
  const v = C.voiceTranscript(VOICE_TRANSCRIPT);
  assert.equal(v.type, 'VoiceTranscript');
  assert.equal(v.sessionId, 'sess_20261226_001');
  assert.equal(v.isFinal, true);
  assert.equal(v.text, VOICE_TRANSCRIPT.text);
  assert.equal(v.rawText, VOICE_TRANSCRIPT.raw_asr_text);
  assert.equal(v.hotwordCorrected, true);
  assert.equal(v.audioDurationMs, 2840);
  assert.equal(v.asrLatencyMs, 310);
  assert.equal(v.pointerHint, null);
  assert.deepEqual(C.voiceTranscript({ ...VOICE_TRANSCRIPT, pointer_hint: [0.25, 0.5] }).pointerHint, [0.25, 0.5]);
});

test('contracts.regionRequest 归一化', () => {
  const r = C.regionRequest(REGION_REQUEST);
  assert.equal(r.type, 'RegionRequest');
  assert.equal(r.sessionId, 'sess_20261226_001');
  assert.equal(r.roundIndex, 1);
  assert.equal(r.requester, 'autonomous');
  assert.deepEqual(r.bbox, [0.68, 0.08, 0.92, 0.34]);
  assert.equal(r.maxBytes, 2800);
  assert.equal(r.qualityHint, 75);
  assert.equal(r.visualMode, 'color');
  assert.equal(r.copilotConfirmed, true);
  assert.equal(r.progressTtsShort, '正在定位右上角仪表');
});

test('contracts.regionPacket 归一化', () => {
  const p = C.regionPacket(REGION_PACKET);
  assert.equal(p.type, 'RegionPacket');
  assert.equal(p.sessionId, 'sess_20261226_001');
  assert.deepEqual(p.bbox, [0.68, 0.08, 0.92, 0.34]);
  assert.equal(p.encodedBytes, 2640);
  assert.equal(p.metaBytes, 16);
  assert.equal(p.visualMode, 'color');
  assert.equal(p.usedBytes, 3884);
  assert.equal(p.remainingBytes, 6356);
  assert.equal(p.accepted, true);
  assert.equal(p.cacheHit, false);
  assert.equal(p.round, 1);
  assert.match(p.image, /^data:image\/webp;base64,/);
});

test('contracts.finalReveal 归一化', () => {
  const f = C.finalReveal(FINAL_REVEAL);
  assert.equal(f.type, 'FinalReveal');
  assert.equal(f.status, 'answered');
  assert.equal(f.conclusion, FINAL_REVEAL.answer_text);
  assert.deepEqual(f.evidenceBbox, [0.72, 0.12, 0.88, 0.24]);
  assert.equal(f.confidence, 0.95);
  assert.equal(f.abstained, false);
  assert.equal(f.narration, FINAL_REVEAL.speech_output.spoken_script);
  assert.equal(f.ttsaMs, 420);
  assert.equal(f.usedBytes, 6656);
  assert.equal(f.remainingBytes, 3584);
  assert.equal(f.requestCount, 3);
  // 裸字符串原样透传；真实链路可传 dataURL，或 { format, data_base64 } 对象（适配层自动拼 data URL）
  assert.equal(f.groundTruth, FINAL_REVEAL.ground_truth_image_base64);
  assert.equal(
    C.finalReveal({ ...FINAL_REVEAL, ground_truth_image_base64: { format: 'png', data_base64: 'AAAA' } }).groundTruth,
    'data:image/png;base64,AAAA'
  );
});

/* ---------------------------------------------------------------------------
 * 3. 红线与不变量
 * ------------------------------------------------------------------------- */
test('SessionInit · 原图零泄漏（携带原图字段直接判错）', () => {
  for (const key of ['ground_truth_image_base64', 'original_image', 'original_path', 'source_path']) {
    const rep = C.validate.sessionInit({ ...SESSION_INIT, [key]: 'x' });
    assert.equal(rep.ok, false, key);
    assert.ok(hasField(rep, 'error', '(红线) 原图零泄漏'), key);
  }
});

test('SessionInit · 账本恒等式 used + remaining = budget', () => {
  const rep = C.validate.sessionInit({ ...SESSION_INIT, used_bytes: 1228, remaining_bytes: 9000 });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', '账本恒等式'));
});

test('SessionInit · 缩略图字节必须立即计入账本', () => {
  const rep = C.validate.sessionInit({ ...SESSION_INIT, used_bytes: 1000, remaining_bytes: 9240 });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', 'used_bytes ≥ thumbnail'));
});

test('SessionInit · 传统 10KB 基线不得超过 10,240 B', () => {
  const rep = C.validate.sessionInit({
    ...SESSION_INIT,
    traditional_baseline_10kb: { format: 'jpeg', data_base64: 'x', encoded_bytes: 10241 }
  });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', 'traditional_baseline_10kb.encoded_bytes'));
  const okRep = C.validate.sessionInit(SESSION_INIT);
  assert.equal(okRep.ok, true);
});

test('SessionInit · 缺 traditional_baseline_10kb 只告警', () => {
  const raw = { ...SESSION_INIT };
  delete raw.traditional_baseline_10kb;
  const rep = C.validate.sessionInit(raw);
  assert.equal(rep.ok, true);
  assert.ok(hasField(rep, 'warn', 'traditional_baseline_10kb'));
});

test('SessionInit · 非 10KB 预算档位只告警（预算灵敏度实验）', () => {
  const rep = C.validate.sessionInit({ ...SESSION_INIT, budget_bytes: 2048, used_bytes: 1228, remaining_bytes: 820 });
  assert.equal(rep.ok, true);
  assert.ok(hasField(rep, 'warn', 'budget_bytes'));
});

test('VoiceTranscript · 语音流量独立记账（不得携带视觉预算字段）', () => {
  const rep = C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, used_bytes: 100 });
  assert.equal(rep.ok, true);
  assert.ok(hasField(rep, 'warn', '(红线) 语音流量独立记账'));
});

test('VoiceTranscript · pointer_hint 必须是 0~1 的 [x, y]', () => {
  assert.equal(C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, pointer_hint: [0.3, 0.6] }).ok, true);
  const bad = C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, pointer_hint: [1.4, 0.2] });
  assert.equal(bad.ok, false);
  assert.ok(hasField(bad, 'error', 'pointer_hint'));
  const bad2 = C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, pointer_hint: [0.3] });
  assert.equal(bad2.ok, false);
});

test('VoiceTranscript · is_final=true 时 text 不能为空', () => {
  const rep = C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, text: '' });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', 'text'));
  const partial = C.validate.voiceTranscript({ ...VOICE_TRANSCRIPT, is_final: false, text: '' });
  assert.equal(partial.ok, true);
});

test('RegionRequest · bbox_norm 必须归一化且 x1<x2 / y1<y2', () => {
  const rev = C.validate.regionRequest({ ...REGION_REQUEST, bbox_norm: [0.92, 0.34, 0.68, 0.08] });
  assert.equal(rev.ok, true);
  assert.ok(hasField(rev, 'warn', 'bbox_norm'));
  const bad = C.validate.regionRequest({ ...REGION_REQUEST, bbox_norm: [0.5, 0.5, 0.5, 0.5] });
  assert.equal(bad.ok, false);
  assert.ok(hasField(bad, 'error', 'bbox_norm'));
  const badLen = C.validate.regionRequest({ ...REGION_REQUEST, bbox_norm: [0.1, 0.2, 0.3] });
  assert.equal(badLen.ok, false);
});

test('RegionPacket · 缓存命中按 0 字节复用', () => {
  const bad = C.validate.regionPacket({ ...REGION_PACKET, cache_hit: true }, { budgetBytes: 10240 });
  assert.equal(bad.ok, false);
  assert.ok(hasField(bad, 'error', '缓存复用 0 字节'));
  const ok = C.validate.regionPacket({
    ...REGION_PACKET,
    cache_hit: true,
    crop: { ...REGION_PACKET.crop, encoded_bytes: 0 },
    used_bytes: 1228, remaining_bytes: 9012
  }, { budgetBytes: 10240 });
  // encoded_bytes=0 与 cache_hit 一致，但 encoded_bytes 本身要求正整数 → 仍报错，提示用 0 字节复用字段语义
  assert.equal(hasField(ok, 'error', '缓存复用 0 字节'), false);
});

test('RegionPacket · accepted=false 必须给 reject_reason 且不带 crop', () => {
  const rejected = {
    type: 'RegionPacket', session_id: 'sess_20261226_001', round_index: 2,
    accepted: false, reject_reason: 'budget_exceeded', cache_hit: false, bbox_norm: [0.68, 0.08, 0.92, 0.34],
    used_bytes: 1228, remaining_bytes: 9012
  };
  const ok = C.validate.regionPacket(rejected, { budgetBytes: 10240 });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.warnings, []);

  const noReason = C.validate.regionPacket({ ...rejected, reject_reason: null }, { budgetBytes: 10240 });
  assert.equal(noReason.ok, false);
  assert.ok(hasField(noReason, 'error', 'reject_reason'));

  const withCrop = C.validate.regionPacket({ ...rejected, crop: REGION_PACKET.crop }, { budgetBytes: 10240 });
  assert.equal(withCrop.ok, true);
  assert.ok(hasField(withCrop, 'warn', 'crop'));
});

test('RegionPacket · 账本恒等式（按 ctx.budgetBytes 校验）', () => {
  const rep = C.validate.regionPacket({ ...REGION_PACKET, used_bytes: 4000 }, { budgetBytes: 10240 });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', '账本恒等式'));
});

test('RegionPacket · accepted=true 缺 crop 判错', () => {
  const raw = { ...REGION_PACKET };
  delete raw.crop;
  const rep = C.validate.regionPacket(raw, { budgetBytes: 10240 });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', 'crop'));
});

test('FinalReveal · answered 必须给 answer_text / evidence_bbox_norm / ground_truth', () => {
  const noAnswer = C.validate.finalReveal({ ...FINAL_REVEAL, answer_text: '' }, { budgetBytes: 10240 });
  assert.equal(noAnswer.ok, false);
  assert.ok(hasField(noAnswer, 'error', 'answer_text'));

  const noBbox = C.validate.finalReveal({ ...FINAL_REVEAL, evidence_bbox_norm: null }, { budgetBytes: 10240 });
  assert.equal(noBbox.ok, false);
  assert.ok(hasField(noBbox, 'error', 'evidence_bbox_norm'));

  const noTruth = C.validate.finalReveal({ ...FINAL_REVEAL, ground_truth_image_base64: null }, { budgetBytes: 10240 });
  assert.equal(noTruth.ok, false);
  assert.ok(hasField(noTruth, 'error', 'ground_truth_image_base64'));
});

test('FinalReveal · abstained 态允许无结论 / 无证据框 / 无原图', () => {
  const abstained = {
    type: 'FinalReveal', session_id: 'sess_20261226_001', status: 'abstained',
    answer_text: '剩余预算不足以确认读数，拒绝猜测。', evidence_bbox_norm: null, confidence: null, abstained: true,
    speech_output: { spoken_script: '预算不足，无法确认读数。', audio_base64: null, ttfa_ms: 380 },
    summary_metrics: { total_used_bytes: 1024, remaining_bytes: 9216, request_count: 1, total_latency_ms: 1200 },
    ground_truth_image_base64: null
  };
  const rep = C.validate.finalReveal(abstained, { budgetBytes: 10240 });
  assert.equal(rep.ok, true, JSON.stringify(rep.errors));
  assert.deepEqual(rep.warnings, []);
  const f = C.finalReveal(abstained);
  assert.equal(f.abstained, true);
  assert.equal(f.evidenceBbox, null);
});

test('FinalReveal · abstained 与 status 不一致时告警', () => {
  const rep = C.validate.finalReveal({ ...FINAL_REVEAL, abstained: true }, { budgetBytes: 10240 });
  assert.equal(rep.ok, true);
  assert.ok(hasField(rep, 'warn', 'abstained ↔ status'));
});

test('FinalReveal · summary_metrics 账本恒等式与字段完整性', () => {
  const rep = C.validate.finalReveal({
    ...FINAL_REVEAL,
    summary_metrics: { total_used_bytes: 6656, remaining_bytes: 3000, request_count: 3, total_latency_ms: 4120 }
  }, { budgetBytes: 10240 });
  assert.equal(rep.ok, false);
  assert.ok(hasField(rep, 'error', '账本恒等式'));

  const badMetrics = C.validate.finalReveal({
    ...FINAL_REVEAL,
    summary_metrics: { total_used_bytes: 6656, remaining_bytes: 3584, request_count: -1 }
  }, { budgetBytes: 10240 });
  assert.equal(badMetrics.ok, false);
  assert.ok(hasField(badMetrics, 'error', 'summary_metrics.request_count'));
  assert.ok(hasField(badMetrics, 'error', 'summary_metrics.total_latency_ms'));
});

/* ---------------------------------------------------------------------------
 * 4. 非标准字段名 / 旧写法：只告警（宽容），不误伤渲染
 * ------------------------------------------------------------------------- */
test('旧 camelCase SessionInit：告警「非标准字段名」，不报红线错误', () => {
  const legacy = {
    sessionId: 'legacy-1', budgetBytes: 10240, thumbnail: 'data:image/jpeg;base64,AAAA',
    thumbnailBytes: 1200, aspectRatio: 1, sceneType: 'free-preview', mode: 'autonomous'
  };
  const rep = C.validate.sessionInit(legacy);
  assert.ok(hasField(rep, 'warn', 'session_id'));
  assert.ok(hasField(rep, 'warn', 'budget_bytes'));
  assert.ok(hasField(rep, 'warn', 'thumbnail'));
  assert.equal(hasField(rep, 'error', '(红线) 原图零泄漏'), false);
  // 适配层仍可正常读出
  const s = C.sessionInit(legacy);
  assert.equal(s.sessionId, 'legacy-1');
  assert.equal(s.thumbnailBytes, 1200);
});

test('扁平 RegionPacket（image / encodedBytes）：告警但适配层可用', () => {
  const flat = {
    session_id: 'sess_20261226_001', accepted: true,
    bbox: [0.2, 0.2, 0.6, 0.6], image: 'data:image/jpeg;base64,AAAA',
    encodedBytes: 1500, metaBytes: 32, usedBytes: 2760, remainingBytes: 7480,
    cacheHit: false, round: 1
  };
  const rep = C.validate.regionPacket(flat, { budgetBytes: 10240 });
  assert.equal(rep.ok, true, JSON.stringify(rep.errors));
  assert.ok(hasField(rep, 'warn', 'crop'));
  assert.ok(hasField(rep, 'warn', 'bbox_norm'));
  const p = C.regionPacket(flat);
  assert.deepEqual(p.bbox, [0.2, 0.2, 0.6, 0.6]);
  assert.equal(p.encodedBytes, 1500);
  assert.equal(p.metaBytes, 32);
});

/* ---------------------------------------------------------------------------
 * 5. audit：只报告、不抛错；记录 reports；可选派发 lp:contract
 * ------------------------------------------------------------------------- */
test('contracts.audit 记录报告并派发 lp:contract 事件', () => {
  const dispatched = [];
  const target = { dispatchEvent: (ev) => { dispatched.push(ev); return true; } };
  const origWarn = console.warn, origErr = console.error;
  const logs = [];
  console.warn = (...a) => logs.push(['warn', a]);
  console.error = (...a) => logs.push(['error', a]);
  try {
    const rep = C.audit('SessionInit', SESSION_INIT, { target });
    assert.equal(rep.ok, true);
    assert.equal(C.reports.SessionInit.ok, true);
    assert.equal(logs.length, 0, '合规数据不应打日志');
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].detail.type, 'SessionInit');

    const bad = C.audit('RegionPacket', { ...REGION_PACKET, used_bytes: 4000 }, { budgetBytes: 10240 });
    assert.equal(bad.ok, false);
    assert.equal(C.reports.RegionPacket.ok, false);
    assert.equal(logs.length, 1);
    assert.equal(logs[0][0], 'error');
  } finally {
    console.warn = origWarn; console.error = origErr;
  }
});

test('audit 对非法输入不抛错', () => {
  const origErr = console.error;
  console.error = () => {};
  try {
    assert.equal(C.audit('SessionInit', null).ok, false);
    assert.equal(C.audit('VoiceTranscript', 'not-an-object').ok, false);
    assert.equal(C.audit('UnknownContract', {}).ok, false);
  } finally { console.error = origErr; }
});

/* ---------------------------------------------------------------------------
 * 汇总
 * ------------------------------------------------------------------------- */
if (failures.length) {
  console.error('\n✗ 契约校验测试失败 ' + failures.length + ' / ' + (passed + failures.length));
  for (const f of failures) {
    console.error('\n  ✗ ' + f.name);
    console.error('    ' + String(f.err && f.err.message || f.err).split('\n').join('\n    '));
  }
  process.exit(1);
}
console.log('✓ 契约校验测试全部通过：' + passed + ' 项（docs/INTERFACES.md V0.1 · 五大契约）');
