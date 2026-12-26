/**
 * ============================================================================
 * LastPixel · 单局探索轨迹与多轮语音协同回放归档卡
 * 归属：一号位专属领地（frontend/replay-card.js）
 *
 * 视觉规范：100% 遵循五号位 Signal Lab 设计系统（.lp-panel / .lp-badge / .lp-btn）
 * ============================================================================
 */
(function (global) {
  "use strict";

  var doc = global.document;
  function $(id) { return doc ? doc.getElementById(id) : null; }
  function fmt(n) { return Number(Math.round(n || 0)).toLocaleString("en-US"); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var MODE_BADGE = {
    autonomous: { label: "Autonomous · AI自主", cls: "lp-badge--amber" },
    copilot:    { label: "Copilot · 人机协同",  cls: "lp-badge--violet" },
    manual:     { label: "Manual · 人类手动",   cls: "lp-badge--cyan" }
  };

  function calcSavedPct(budget, used) {
    return budget > 0 ? Math.max(0, Math.round((1 - used / budget) * 100)) : 0;
  }

  function normalize(raw) {
    raw = raw || {};
    var si = raw.session_init || raw.sessionInit || {};
    var fr = raw.final_reveal || raw.finalReveal || {};
    var sm = fr.summary_metrics || {};
    var budget = Number(raw.budget_bytes || si.budget_bytes || 10240);
    var used = Number(
      raw.actual_bytes != null ? raw.actual_bytes
        : (sm.total_used_bytes != null ? sm.total_used_bytes : (raw.used_bytes || 0))
    );
    var steps = Array.isArray(raw.steps) ? raw.steps : (raw.trace || []);
    var mode = String(raw.control_mode || si.control_mode || "autonomous").toLowerCase();

    return {
      replay_id: raw.replay_id || si.session_id || ("replay_" + Date.now()),
      timestamp: raw.timestamp || new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      title: raw.title || raw.question_text || "LastPixel 巡检归档记录",
      scene_type: raw.scene_type || si.scene_type || "electronics_lab",
      image_src: raw.image_src || null,
      control_mode: mode,
      budget_bytes: budget,
      actual_bytes: used,
      saved_pct: calcSavedPct(budget, used),
      question_text: raw.question_text || "",
      answer_text: fr.answer_text || raw.answer_text || "",
      abstained: !!(fr.abstained || fr.status === "abstained"),
      confidence: fr.confidence != null ? Number(fr.confidence) : null,
      steps: steps,
      dialogue: Array.isArray(raw.dialogue) ? raw.dialogue : [],
      session_init: si,
      final_reveal: fr,
      _raw: raw
    };
  }

  function renderReplayCard(containerEl, replayItem, opts) {
    if (!containerEl || !replayItem) return null;
    opts = opts || {};
    var item = replayItem._normalized ? replayItem : normalize(replayItem);
    item._normalized = true;

    // 防止同 ID 重复插入
    var existing = containerEl.querySelector('[data-replay-id="' + CSS.escape(item.replay_id) + '"]');
    if (existing) existing.remove();

    var mBadge = MODE_BADGE[item.control_mode] || MODE_BADGE.autonomous;
    var statusBadge = item.abstained
      ? '<span class="lp-badge lp-badge--red">诚实拒答</span>'
      : '<span class="lp-badge lp-badge--mint">' + (item.confidence != null ? ("置信度 " + item.confidence.toFixed(2)) : "已核验") + '</span>';

    var stepsHtml = item.steps.length
      ? item.steps.map(function (s, idx) {
          var req = s.request || s;
          var pkt = s.packet || s;
          var b = pkt.bbox_norm || req.bbox_norm || [0, 0, 1, 1];
          var cropBytes = (pkt.crop && pkt.crop.encoded_bytes != null)
            ? (pkt.crop.encoded_bytes + (pkt.crop.meta_bytes || 0))
            : (pkt.encoded_bytes || req.max_bytes || 0);
          var tag = pkt.cache_hit
            ? '<span class="lp-badge lp-badge--mint">缓存复用 0 B</span>'
            : '<span class="lp-mono lp-amber">' + fmt(cropBytes) + ' B</span>';
          var reason = esc(req.reason || s.label || ("ROI #" + (idx + 1)));
          return '<li class="wb-rc-step">' +
            '<span class="lp-mono lp-dim">R' + (pkt.round_index || req.round_index || (idx + 1)) + '</span>' +
            '<span class="wb-rc-reason">' + reason + '</span>' +
            '<code class="lp-mono">[' + b.map(function (v) { return Number(v).toFixed(2); }).join(",") + ']</code>' +
            tag +
          '</li>';
        }).join("")
      : '<li class="wb-rc-step lp-dim">（预置归档模板 · 点击「在主舞台逐步重放」体验动态锐化）</li>';

    var dlgHtml = item.dialogue.length
      ? '<div class="wb-rc-dlg">' + item.dialogue.slice(-4).map(function (d) {
          var roleMap = { user: "工程师", assistant: "LastPixel", clarification: "主动澄清" };
          var cls = d.role === "clarification" ? "lp-violet" : (d.role === "assistant" ? "lp-mint" : "lp-amber");
          return '<div class="wb-rc-dlg-row"><b class="' + cls + '">' + esc(roleMap[d.role] || d.role) + '：</b><span>' + esc(d.text) + '</span></div>';
        }).join("") + '</div>'
      : "";

    var card = doc.createElement("article");
    card.className = "lp-panel wb-replay-card";
    card.dataset.replayId = item.replay_id;

    card.innerHTML =
      '<div class="lp-panel__head">' +
        '<div class="lp-panel__title">' + esc(item.title) + '</div>' +
        '<div class="lp-row lp-row--wrap">' +
          '<span class="lp-badge ' + mBadge.cls + '">' + mBadge.label + '</span>' +
          statusBadge +
        '</div>' +
      '</div>' +
      '<div class="lp-panel__body lp-stack lp-stack--sm">' +
        '<div class="wb-rc-metrics lp-mono">' +
          '<span>场景 <b>' + esc(item.scene_type) + '</b></span>' +
          '<span>消耗 <b class="lp-amber">' + fmt(item.actual_bytes) + ' B</b> / ' + fmt(item.budget_bytes) + ' B</span>' +
          '<span>预算余量 <b class="lp-mint">' + item.saved_pct + '%</b></span>' +
          '<span>轮次 <b>' + item.steps.length + '</b></span>' +
        '</div>' +
        (item.question_text ? '<div class="wb-rc-qa"><span class="lp-dim">语音提问：</span>“' + esc(item.question_text) + '”</div>' : '') +
        (item.answer_text ? '<div class="wb-rc-qa"><span class="lp-dim">播报结论：</span><b>' + esc(item.answer_text) + '</b></div>' : '') +
        '<ul class="wb-rc-timeline">' + stepsHtml + '</ul>' +
        dlgHtml +
        '<div class="lp-row lp-row--between lp-row--wrap" style="margin-top:6px">' +
          '<span class="lp-mono lp-dim" style="font-size:11px">ID: ' + esc(item.replay_id) + ' · ' + esc(item.timestamp) + '</span>' +
          '<div class="lp-row">' +
            '<button type="button" class="lp-btn lp-btn--primary lp-btn--sm" data-act="replay">▶ 在主舞台逐步重放</button>' +
            '<button type="button" class="lp-btn lp-btn--sm" data-act="export">导出 JSON</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    card.querySelector('[data-act="replay"]')?.addEventListener("click", function () {
      if (typeof opts.onReplay === "function") opts.onReplay(item);
      else if (global.LastPixelApp && typeof global.LastPixelApp.replayArchivedSession === "function") {
        global.LastPixelApp.replayArchivedSession(item);
      } else {
        replay(item, opts);
      }
    });

    card.querySelector('[data-act="export"]')?.addEventListener("click", function () {
      exportJSON(item);
    });

    containerEl.insertBefore(card, containerEl.firstChild);
    var emptyEl = $("explorer-empty");
    if (emptyEl) emptyEl.hidden = true;
    var countBadge = $("archive-count-badge");
    if (countBadge) countBadge.textContent = containerEl.children.length + " 局归档";
    return card;
  }

  function exportJSON(item) {
    var payload = {
      schema_version: "V0.1",
      exported_at: new Date().toISOString(),
      replay_id: item.replay_id,
      title: item.title,
      scene_type: item.scene_type,
      control_mode: item.control_mode,
      budget_bytes: item.budget_bytes,
      actual_bytes: item.actual_bytes,
      question_text: item.question_text,
      session_init: item.session_init,
      steps: item.steps,
      dialogue: item.dialogue,
      final_reveal: item.final_reveal
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var a = doc.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = (item.replay_id || "lastpixel_replay") + ".json";
    doc.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 600);
  }

  async function replay(item, opts) {
    opts = opts || {};
    if (global.LastPixelApp && typeof global.LastPixelApp.replayArchivedSession === "function") {
      return global.LastPixelApp.replayArchivedSession(item);
    }
    var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    for (var i = 0; i < item.steps.length; i++) {
      var s = item.steps[i];
      var pkt = s.packet || s;
      await (global.PixelCanvas?.applyRegionPacket?.(pkt) || Promise.resolve());
      var shortTts = (s.request && s.request.progress_tts_short) || s.progress_tts_short;
      if (shortTts) global.VoiceController?.playTTS?.({ spokenScript: shortTts, kind: "progress" });
      await wait(opts.stepMs || 700);
    }
    var script = item.final_reveal?.speech_output?.spoken_script;
    if (script) {
      global.VoiceController?.playTTS?.({
        spokenScript: script,
        audioBase64: item.final_reveal?.speech_output?.audio_base64 || null,
        kind: "final"
      });
    }
  }

  global.ReplayCard = {
    renderReplayCard: renderReplayCard,
    render: renderReplayCard,
    replay: replay,
    exportJSON: exportJSON,
    normalize: normalize
  };
})(typeof window !== "undefined" ? window : this);
