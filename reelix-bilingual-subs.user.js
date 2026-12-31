// ==UserScript==
// @name         Reelix 中英双语字幕（自动下载 + 时间轴对齐）
// @name:en      Reelix Bilingual Subtitles (auto download + timeline sync)
// @namespace    https://github.com/cheer4u/reelix-bilingual-subs
// @version      1.0.0
// @description  在 reelix.ac 观看影片/剧集时，自动下载匹配的中文字幕，与播放器原生英文字幕对齐时间轴后导入 vidcore 播放器，并同时显示中英双语字幕。
// @description:en  Auto-download matching Chinese subtitles on reelix.ac, align their timeline to the player's native English subtitles (fixes offset and frame-rate drift), import them into the vidcore player, and show Chinese + English subtitles together.
// @author       cheer4u
// @license      MIT
// @homepageURL  https://github.com/cheer4u/reelix-bilingual-subs
// @supportURL   https://github.com/cheer4u/reelix-bilingual-subs/issues
// @match        https://reelix.ac/*
// @match        https://www.reelix.ac/*
// @match        https://vidcore.to/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      query.wikidata.org
// @connect      v3.sg.media-imdb.com
// @connect      opensubtitles-v3.strem.io
// @connect      subs5.strem.io
// @connect      strem.io
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  // =====================================================================
  //  Core: pure helpers (parsing / alignment / SRT output).
  //  Kept free of DOM & GM_* so it can be unit-tested in Node.
  // =====================================================================
  var Core = (function () {
    var CHANNEL = 'reelix-bilingual-subs-v1';
    var CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    var CJK_G = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
    // Traditional-only characters (used to tell simplified / traditional apart)
    var TRAD_SET = new Set('這個們說對時來國學會為麼樣還進與現實體點兒機開關間題應該讓給書車東門見問長風飛馬魚鳥龍話語誰嗎沒動過從無愛聽寫讀買賣錢頭臉覺總終將單雙邊變認識論證習戰區據處備複製雜誌願聲勢藝樂隊軍農產業員師專餘歡慶賀歲豐滿漢詞彙譯釋義討論壇圖書館電視劇場戲團結組織執後裏發鬥鬧飯餓騎驚驗驟麗黃齊齒龜於'.split(''));

    // ---------- time & subtitle parsing ----------
    function parseTime(str) {
      str = String(str).trim().replace(',', '.');
      var m = str.match(/(?:(\d+):)?(\d+):(\d+)(?:\.(\d{1,3}))?/);
      if (!m) return NaN;
      var frac = m[4] ? parseInt(m[4].padEnd(3, '0'), 10) / 1000 : 0;
      return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + frac;
    }

    function parseSubtitle(text) {
      if (!text) return [];
      text = String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      var lines = text.split('\n');
      var cues = [];
      var TIME_RE = /^\s*((?:\d{1,3}:)?\d{1,2}:\d{1,2}[,.]\d{1,3})\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{1,2}[,.]\d{1,3})/;
      var cur = null;
      function push() {
        if (!cur) return;
        var s = parseTime(cur.a), e = parseTime(cur.b);
        var txt = cur.lines.join('\n').trim();
        if (isFinite(s) && isFinite(e) && e > s && txt) cues.push({ s: s, e: e, text: txt });
        cur = null;
      }
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        var m = line.match(TIME_RE);
        if (m) { push(); cur = { a: m[1], b: m[2], lines: [] }; continue; }
        if (!cur) continue;
        if (!line.trim()) { push(); continue; }
        if (/^\d+$/.test(line.trim())) {
          var j = i + 1; while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && TIME_RE.test(lines[j])) { push(); continue; }
        }
        var t = line;
        t = t.replace(/\{\\[^}]*\}/g, '');        // ASS override tags such as {\an8}
        t = t.replace(/<[^>]*>/g, '');            // HTML / WebVTT tags
        t = t.replace(/\\[Nn]/g, '\n');           // ASS hard line breaks
        t = t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        t = t.split('\n').map(function (x) { return x.trim(); }).filter(Boolean).join('\n');
        if (t) cur.lines.push(t);
      }
      push();
      cues.sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      return cues;
    }

    function formatSrtTime(sec) {
      var ms = Math.max(0, Math.round(sec * 1000));
      var h = Math.floor(ms / 3600000); ms -= h * 3600000;
      var m = Math.floor(ms / 60000); ms -= m * 60000;
      var s = Math.floor(ms / 1000); ms -= s * 1000;
      function p(n, w) { return String(n).padStart(w, '0'); }
      return p(h, 2) + ':' + p(m, 2) + ':' + p(s, 2) + ',' + p(ms, 3);
    }

    function buildSrt(cues) {
      var out = [], idx = 1;
      for (var i = 0; i < cues.length; i++) {
        var c = cues[i];
        var sm = Math.round(c.s * 1000), em = Math.round(c.e * 1000);
        if (!(em > sm)) continue;
        if (em <= 0) continue;
        if (sm < 0) sm = 0;
        var txt = String(c.text || '').trim();
        if (!txt) continue;
        out.push(idx++ + '\n' + formatSrtTime(sm / 1000) + ' --> ' + formatSrtTime(em / 1000) + '\n' + txt + '\n');
      }
      return out.join('\n');
    }

    function decodeBytes(buf) {
      var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf || new ArrayBuffer(0));
      if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) {
        return { text: new TextDecoder('utf-8').decode(u8.subarray(3)), encoding: 'utf-8' };
      }
      if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) {
        return { text: new TextDecoder('utf-16le').decode(u8.subarray(2)), encoding: 'utf-16le' };
      }
      if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) {
        return { text: new TextDecoder('utf-16be').decode(u8.subarray(2)), encoding: 'utf-16be' };
      }
      try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(u8), encoding: 'utf-8' }; } catch (e) {}
      try { return { text: new TextDecoder('gb18030', { fatal: true }).decode(u8), encoding: 'gb18030' }; } catch (e) {}
      try { return { text: new TextDecoder('big5', { fatal: true }).decode(u8), encoding: 'big5' }; } catch (e) {}
      return { text: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8?' };
    }

    function utf8Length(str) {
      try { return new TextEncoder().encode(str).length; } catch (e) { return unescape(encodeURIComponent(str)).length; }
    }

    function hashString(str) {
      var h = 0x811c9dc5;
      for (var i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return ('00000000' + h.toString(16)).slice(-8);
    }

    // ---------- subtitle analysis & candidate ranking ----------
    function analyzeCues(cues, fileName) {
      var cjkCues = 0, cjkChars = 0, tradChars = 0, mixedCues = 0, totalCues = cues.length;
      for (var i = 0; i < cues.length; i++) {
        var t = cues[i].text || '';
        var cjk = t.match(CJK_G);
        if (!cjk || !cjk.length) continue;
        cjkCues++;
        cjkChars += cjk.length;
        for (var k = 0; k < cjk.length; k++) if (TRAD_SET.has(cjk[k])) tradChars++;
        var lines = t.split('\n');
        var latinWords = (t.match(/[A-Za-z]{2,}(?:['’][A-Za-z]+)?/g) || []).length;
        var pureLatinLine = lines.some(function (l) { return !CJK_RE.test(l) && /[A-Za-z]{3,}\s+[A-Za-z]{2,}/.test(l); });
        if (pureLatinLine || latinWords >= 3) mixedCues++;
      }
      var tradRatio = cjkChars ? tradChars / cjkChars : 0;
      var mixedRatio = cjkCues ? mixedCues / cjkCues : 0;
      var nameHintBilingual = /chs[&.+]eng|eng[&.+]chs|bilingual|中英|双语/i.test(fileName || '');
      var script = tradRatio > 0.06 ? 'traditional' : 'simplified';
      var bilingual = nameHintBilingual || mixedRatio > 0.5;
      var bonus = bilingual ? -0.15 : (script === 'traditional' ? 0 : 0.06);
      return {
        totalCues: totalCues, cjkCues: cjkCues, cjkChars: cjkChars,
        cjkRatio: totalCues ? cjkCues / totalCues : 0,
        tradRatio: tradRatio, mixedRatio: mixedRatio,
        script: script, bilingual: bilingual, bonus: bonus,
      };
    }

    function rankChinese(subs) {
      var groups = { zho: 0, zhs: 0, zh: 0, zht: 1, zhc: 2, zhe: 3 };
      var arr = [];
      (subs || []).forEach(function (s, idx) {
        if (!s || !s.url) return;
        var lang = String(s.lang || '').toLowerCase();
        if (!/^zh/.test(lang)) return;
        arr.push({ s: s, idx: idx, g: Object.prototype.hasOwnProperty.call(groups, lang) ? groups[lang] : 4 });
      });
      function hint(s) {
        var n = String(s.subtitleFileName || '') + ' ' + String(s.releaseGroup || '');
        var h = 0;
        if (/chs[&.+]eng|eng[&.+]chs|bilingual|中英|双语/i.test(n)) h += 10;
        if (/(^|[^a-z])(cht|zh[-_]?tw|tc|big5|traditional)([^a-z]|$)/i.test(n)) h += 2;
        return h;
      }
      arr.sort(function (a, b) { return (a.g - b.g) || (hint(a.s) - hint(b.s)) || (a.idx - b.idx); });
      return arr.map(function (x) { return x.s; });
    }

    function rankScore(ali, info) {
      var s = 0;
      if (ali && ali.ok) s = 0.65 * ali.score.hit + 0.35 * ali.score.iou;
      return s + (info ? info.bonus : 0);
    }

    // ---------- alignment ----------
    function clamp(x, lo, hi) { return x < lo ? lo : x > hi ? hi : x; }

    function overlapTwo(zc, ec, d) {
      var i = 0, j = 0, ov = 0, n = zc.length, m = ec.length;
      while (i < n && j < m) {
        var zs = zc[i].s + d, ze = zc[i].e + d;
        var es = ec[j].s, ee = ec[j].e;
        var s = zs > es ? zs : es, e = ze < ee ? ze : ee;
        if (e > s) ov += e - s;
        if (ze < ee) i++; else j++;
      }
      return ov;
    }

    function median(arr) {
      if (!arr.length) return 0;
      var a = arr.slice().sort(function (x, y) { return x - y; });
      var n = a.length;
      return n % 2 ? a[n >> 1] : (a[n / 2 - 1] + a[n / 2]) / 2;
    }

    function scoreTransform(refCues, zhCues, alpha, beta) {
      var tr = [], durZ = 0, durE = 0, i, j;
      for (i = 0; i < zhCues.length; i++) {
        var c = zhCues[i];
        var s = alpha * c.s + beta, e = alpha * c.e + beta;
        if (e <= 0) continue;
        var ss = Math.max(0, s);
        tr.push({ s: ss, e: e, text: c.text });
        durZ += e - ss;
      }
      tr.sort(function (a, b) { return a.s - b.s; });
      for (i = 0; i < refCues.length; i++) durE += refCues[i].e - refCues[i].s;
      var ov = 0; i = 0; j = 0;
      while (i < tr.length && j < refCues.length) {
        var s2 = Math.max(tr[i].s, refCues[j].s), e2 = Math.min(tr[i].e, refCues[j].e);
        if (e2 > s2) ov += e2 - s2;
        if (tr[i].e < refCues[j].e) i++; else j++;
      }
      var starts = refCues.map(function (c) { return c.s; });
      var hit = 0;
      for (i = 0; i < tr.length; i++) {
        var mid = (tr[i].s + tr[i].e) / 2;
        var lo = 0, hi = starts.length - 1, idx = -1;
        while (lo <= hi) { var k = (lo + hi) >> 1; if (starts[k] <= mid) { idx = k; lo = k + 1; } else hi = k - 1; }
        if (idx >= 0) {
          for (var q = idx; q >= 0 && refCues[q].e >= mid - 0.8; q--) {
            if (refCues[q].e >= mid) { hit++; break; }
          }
        }
      }
      return {
        hit: tr.length ? hit / tr.length : 0,
        recall: durZ ? ov / durZ : 0,
        precision: durE ? ov / durE : 0,
        iou: (durZ + durE - ov) ? ov / (durZ + durE - ov) : 0,
        overlap: ov, n: tr.length,
      };
    }

    /**
     * Align Chinese cues (zhCues) to the reference cue timeline (refCues).
     * Model: videoTime = alpha * zhTime + beta   (alpha ~ 1, handles frame-rate drift; beta handles constant shift)
     * Returns { ok, alpha, beta, quality, score, chunks, inliers }.
     */
    function alignSubtitles(refCues, zhCues, opts) {
      opts = opts || {};
      var log = opts.log || function () {};
      if (!refCues || !zhCues || refCues.length < 3 || zhCues.length < 3) return { ok: false, reason: 'insufficient cues' };
      var chunkLen = opts.chunkLen || 300;
      var maxOffset = opts.maxOffset || 480;
      var zStart = zhCues[0].s, zEnd = zhCues[zhCues.length - 1].e;
      var chunks = [], tc, ci;
      for (tc = zStart; tc < zEnd; tc += chunkLen) {
        var zc = [], dur = 0, mid = tc + chunkLen / 2;
        for (ci = 0; ci < zhCues.length; ci++) {
          var c = zhCues[ci], cm = (c.s + c.e) / 2;
          if (cm >= tc && cm < tc + chunkLen) { zc.push(c); dur += c.e - c.s; }
        }
        if (zc.length < 5 || dur <= 0) continue;
        var ec = [];
        for (ci = 0; ci < refCues.length; ci++) {
          var r = refCues[ci];
          if (r.e > tc - maxOffset - 90 && r.s < tc + chunkLen + maxOffset + 90) ec.push(r);
        }
        if (!ec.length) continue;
        var bd = 0, bo = -1, d;
        for (d = -maxOffset; d <= maxOffset; d += 0.2) {
          var ov = overlapTwo(zc, ec, d);
          if (ov > bo) { bo = ov; bd = d; }
        }
        if (bo / dur < 0.3) continue;
        var fd = bd, fo = bo;
        for (d = bd - 0.3; d <= bd + 0.3; d += 0.02) {
          var ov2 = overlapTwo(zc, ec, d);
          if (ov2 > fo) { fo = ov2; fd = d; }
        }
        chunks.push({ t: mid, zc: zc, ec: ec, d: fd, q: fo / dur, dur: dur });
      }
      var valid = chunks.filter(function (c) { return c.q >= 0.45; });
      if (valid.length < 2) valid = chunks.filter(function (c) { return c.q >= 0.30; });
      if (!valid.length) return { ok: false, reason: 'no reliable chunk matches' };
      log('chunks', chunks.length, 'valid', valid.length);

      var zc0 = median(zhCues.map(function (c) { return (c.s + c.e) / 2; }));
      var alpha, cMid;
      function fit(pts) {
        var slopes = [];
        for (var i = 0; i < pts.length; i++) for (var j = i + 1; j < pts.length; j++) {
          var dz = pts[j].t - pts[i].t;
          if (Math.abs(dz) >= Math.min(600, (zEnd - zStart) * 0.3)) slopes.push((pts[j].d - pts[i].d) / dz);
        }
        var a = 1;
        if (slopes.length) a = clamp(1 + median(slopes), 0.88, 1.14);
        var cc = zc0 + median(pts.map(function (p) { return p.d - (a - 1) * (p.t - zc0); }));
        return { a: a, cc: cc };
      }
      var f0 = fit(valid);
      alpha = f0.a; cMid = f0.cc;
      var inliers = valid, pass, k;
      for (pass = 0; pass < 4; pass++) {
        var next = [];
        for (var chi = 0; chi < chunks.length; chi++) {
          var ch = chunks[chi];
          var dPred = alpha * (ch.t - zc0) + cMid - ch.t;
          var bd2 = dPred, bo2 = -1;
          for (var dd = dPred - 6; dd <= dPred + 6; dd += 0.02) {
            var o2 = overlapTwo(ch.zc, ch.ec, dd);
            if (o2 > bo2) { bo2 = o2; bd2 = dd; }
          }
          var q2 = bo2 / ch.dur;
          var resid = (ch.t + bd2) - (alpha * (ch.t - zc0) + cMid);
          if (q2 >= 0.45 && Math.abs(resid) <= 1.5) next.push({ t: ch.t, d: bd2, q: q2, resid: resid });
        }
        if (next.length >= 2) {
          var f = fit(next);
          alpha = f.a; cMid = f.cc; inliers = next;
        } else if (next.length === 1 && inliers.length <= 1) {
          alpha = 1; cMid = next[0].t + next[0].d; inliers = next;
        } else break;
      }

      // local polish on global overlap duration (alpha and midpoint time are nearly orthogonal)
      function fullOverlap(a, cc) {
        var beta = cc - a * zc0;
        var tr = [];
        for (var i = 0; i < zhCues.length; i++) {
          var cu = zhCues[i];
          var s = a * cu.s + beta, e = a * cu.e + beta;
          if (e > 0) tr.push({ s: Math.max(0, s), e: e });
        }
        tr.sort(function (x, y) { return x.s - y.s; });
        var i2 = 0, j2 = 0, ov = 0;
        while (i2 < tr.length && j2 < refCues.length) {
          var s3 = Math.max(tr[i2].s, refCues[j2].s), e3 = Math.min(tr[i2].e, refCues[j2].e);
          if (e3 > s3) ov += e3 - s3;
          if (tr[i2].e < refCues[j2].e) i2++; else j2++;
        }
        return ov;
      }
      var bestO = fullOverlap(alpha, cMid);
      for (var round = 0; round < 3; round++) {
        var stepA = 0.00004 / (round + 1), stepC = 0.04 / (round + 1);
        for (k = -60; k <= 60; k++) {
          var na = clamp(alpha + k * stepA, 0.88, 1.14);
          var oa = fullOverlap(na, cMid);
          if (oa > bestO + 1e-9) { bestO = oa; alpha = na; }
        }
        for (k = -60; k <= 60; k++) {
          var nc = cMid + k * stepC;
          var oc = fullOverlap(alpha, nc);
          if (oc > bestO + 1e-9) { bestO = oc; cMid = nc; }
        }
      }
      var betaF = cMid - alpha * zc0;
      var sc = scoreTransform(refCues, zhCues, alpha, betaF);
      return {
        ok: true, alpha: alpha, beta: betaF, zc0: zc0, c: cMid,
        chunks: chunks.length, inliers: inliers.length, score: sc,
        quality: 0.65 * sc.hit + 0.35 * sc.iou,
      };
    }

    function transformCues(cues, alpha, beta, opts) {
      opts = opts || {};
      var out = [], seen = new Set();
      for (var i = 0; i < cues.length; i++) {
        var c = cues[i];
        var s = alpha * c.s + beta, e = alpha * c.e + beta;
        if (e <= 0.02) continue;
        if (s < 0) s = 0;
        if (e - s < 0.05) continue;
        var text = String(c.text || '');
        if (opts.stripNonCjk) {
          var kept = text.split('\n').filter(function (l) { return CJK_RE.test(l); });
          if (!kept.length) continue;
          text = kept.join('\n');
        }
        text = text.trim();
        if (!text) continue;
        var key = s.toFixed(3) + '|' + e.toFixed(3) + '|' + text;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ s: s, e: e, text: text });
      }
      out.sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      return out;
    }

    return {
      CHANNEL: CHANNEL,
      parseTime: parseTime,
      parseSubtitle: parseSubtitle,
      formatSrtTime: formatSrtTime,
      buildSrt: buildSrt,
      decodeBytes: decodeBytes,
      utf8Length: utf8Length,
      hashString: hashString,
      analyzeCues: analyzeCues,
      rankChinese: rankChinese,
      rankScore: rankScore,
      alignSubtitles: alignSubtitles,
      transformCues: transformCues,
      scoreTransform: scoreTransform,
    };
  })();

  // Node.js unit-test hook: `require('./reelix-bilingual-subs.user.js')` returns Core.
  if (typeof window === 'undefined' && typeof module !== 'undefined' && module.exports) { module.exports = Core; return; }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  // =====================================================================
  //  Runtime
  // =====================================================================
  var CH = Core.CHANNEL;
  var HOST = location.hostname || '';
  var IS_REELIX = /(^|\.)reelix\.ac$/i.test(HOST);
  var IS_VIDCORE = /(^|\.)vidcore\.to$/i.test(HOST);
  var uw = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function hostOf(u) { try { return new URL(u).hostname; } catch (e) { return '?'; } }

  // ---------------------------------------------------------------------
  //  reelix.ac (top page): hand the current title/episode metadata to the vidcore iframe
  // ---------------------------------------------------------------------
  function initReelixTop() {
    function readMeta() {
      var el = document.querySelector('[data-watch-page], .reel-player-page');
      if (!el) return null;
      var type = String(el.dataset.type || '').toLowerCase();
      var id = String(el.dataset.id || '');
      if (!type || !id) return null;
      return {
        type: type,
        tmdbId: id,
        title: el.dataset.title || '',
        year: el.dataset.year || '',
        season: el.dataset.season || '',
        episode: el.dataset.episode || '',
        episodeTitle: el.dataset.episodeTitle || '',
        slug: el.dataset.slug || '',
      };
    }
    function iframeOrigin(iframe) {
      try {
        var o = new URL(iframe.src || '', location.href).origin;
        if (/^https:\/\/([a-z0-9-]+\.)?vidcore\.to$/i.test(o)) return o;
      } catch (e) {}
      return 'https://vidcore.to';
    }
    function sendMeta() {
      var iframe = document.querySelector('#reel-player');
      var meta = readMeta();
      if (!iframe || !iframe.contentWindow || !meta) return;
      try {
        iframe.contentWindow.postMessage({ channel: CH, kind: 'meta', meta: meta }, iframeOrigin(iframe));
      } catch (e) {}
    }
    function onMsg(e) {
      if (!/^https:\/\/([a-z0-9-]+\.)?vidcore\.to$/i.test(String((e && e.origin) || ''))) return;
      var d = e.data;
      if (!d || d.channel !== CH || d.kind !== 'need-meta') return;
      sendMeta();
    }
    try { uw.addEventListener('message', onMsg); } catch (e) { window.addEventListener('message', onMsg); }
    function start() {
      var iframe = document.querySelector('#reel-player');
      if (iframe) iframe.addEventListener('load', function () { sendMeta(); setTimeout(sendMeta, 250); setTimeout(sendMeta, 1000); });
      sendMeta();
      var lastHref = location.href;
      setInterval(function () {
        if (location.href !== lastHref) { lastHref = location.href; setTimeout(sendMeta, 150); setTimeout(sendMeta, 800); }
        sendMeta();
      }, 1000);
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true }); else start();
  }

  // ---------------------------------------------------------------------
  //  vidcore.to (player iframe): download, align, import, enable dual subtitles
  // ---------------------------------------------------------------------
  function initVidcore() {
    var perf = (uw && uw.performance) || performance;
    var state = {
      meta: null,
      parsed: null,
      running: false,
      activeKey: null,
      lastDoneKey: null,
      runToken: 0,
      force: false,
      auto: true,
      panel: null,
      panelState: null,
      panelHidden: false,
      hideTimer: null,
      action: null,
      subUrls: [],       // native .vtt URLs seen on the wire
      masterUrls: [],    // master.m3u8 URLs seen on the wire
      seenUrls: new Set(),
    };
    try { state.auto = GM_getValue('rsubs:auto', true) !== false; } catch (e) {}

    // ---- network sniffing (to discover the player's own subtitle track URL) ----
    function noteUrl(u) {
      if (!u) return;
      var abs;
      try { abs = new URL(String(u), location.href).href; } catch (e) { return; }
      if (!/\/subs\/[^/?#]+\.vtt([?#]|$)/i.test(abs) && !/master\.m3u8([?#]|$)/i.test(abs)) return;
      if (state.seenUrls.has(abs)) return;
      state.seenUrls.add(abs);
      if (/\/subs\//i.test(abs)) state.subUrls.push(abs); else state.masterUrls.push(abs);
    }
    function hookNetwork() {
      try {
        var origFetch = uw.fetch;
        if (typeof origFetch === 'function') {
          uw.fetch = function (input, init) {
            try { noteUrl(typeof input === 'string' ? input : (input && input.url) || String(input)); } catch (e) {}
            return origFetch.apply(this, arguments);
          };
        }
      } catch (e) {}
      try {
        var X = uw.XMLHttpRequest;
        if (X && X.prototype && X.prototype.open) {
          var origOpen = X.prototype.open;
          X.prototype.open = function (method, url) {
            try { noteUrl(String(url)); } catch (e) {}
            return origOpen.apply(this, arguments);
          };
        }
      } catch (e) {}
    }
    function clearSharedUrls() {
      state.subUrls = []; state.masterUrls = []; state.seenUrls = new Set();
    }
    function findSubtitleUrls() {
      var out = [], seen = new Set();
      function add(u) {
        if (!u || seen.has(u)) return;
        seen.add(u);
        out.push(u);
      }
      var i;
      for (i = state.subUrls.length - 1; i >= 0; i--) add(state.subUrls[i]); // newest first
      try {
        var ents = perf.getEntriesByType('resource');
        for (i = ents.length - 1; i >= 0; i--) {
          var n = ents[i].name || '';
          if (/\/subs\/[^/?#]+\.vtt([?#]|$)/i.test(n)) add(n);
        }
      } catch (e) {}
      // derive subs/eng.vtt from a known master.m3u8 when the player has not fetched subtitles (yet)
      if (!out.length) {
        var masters = state.masterUrls.slice().reverse();
        try {
          var es = perf.getEntriesByType('resource');
          for (i = es.length - 1; i >= 0; i--) if (/master\.m3u8/i.test(es[i].name || '')) masters.push(es[i].name);
        } catch (e) {}
        for (i = 0; i < masters.length; i++) {
          try { add(new URL('subs/eng.vtt', masters[i].replace(/[^/]*([?#].*)?$/, '')).href); } catch (e) {}
        }
      }
      // prefer English tracks
      out.sort(function (a, b) {
        var ae = /\/subs\/eng[^/]*\.vtt/i.test(a) ? 0 : 1, be = /\/subs\/eng[^/]*\.vtt/i.test(b) ? 0 : 1;
        return ae - be;
      });
      return out;
    }

    // ---- GM_xmlhttpRequest helpers ----
    function gmFetch(url, opts) {
      opts = opts || {};
      var headers = opts.headers || {};
      var timeout = opts.timeout || 20000;
      var retries = opts.retries == null ? 1 : opts.retries;
      var binary = opts.binary !== false;
      var attempt = 0;
      return new Promise(function (resolve, reject) {
        function run() {
          attempt++;
          var finished = false;
          try {
            GM_xmlhttpRequest({
              method: 'GET', url: url, headers: headers, timeout: timeout,
              responseType: binary ? 'arraybuffer' : 'text',
              onload: function (res) {
                if (finished) return;
                if (res.status >= 200 && res.status < 300) { finished = true; resolve(res); return; }
                finished = true;
                var err = new Error('HTTP ' + res.status + ' @ ' + hostOf(url));
                if ((res.status >= 500 || res.status === 429) && attempt <= retries) setTimeout(run, 450 * attempt);
                else reject(err);
              },
              onerror: function () {
                if (finished) return; finished = true;
                if (attempt <= retries) setTimeout(run, 450 * attempt);
                else reject(new Error('网络错误 @ ' + hostOf(url)));
              },
              ontimeout: function () {
                if (finished) return; finished = true;
                if (attempt <= retries) setTimeout(run, 450 * attempt);
                else reject(new Error('请求超时 @ ' + hostOf(url)));
              },
              onabort: function () {
                if (finished) return; finished = true;
                reject(new Error('请求被取消 @ ' + hostOf(url)));
              },
            });
          } catch (e) {
            if (!finished) { finished = true; reject(e); }
          }
        }
        run();
      });
    }
    function resToText(res) {
      if (!res) return '';
      if (typeof res.responseText === 'string' && res.responseText.length) return res.responseText;
      var r = res.response;
      if (typeof r === 'string') return r;
      if (r instanceof ArrayBuffer) return new TextDecoder('utf-8').decode(new Uint8Array(r));
      if (r && r.buffer instanceof ArrayBuffer) return new TextDecoder('utf-8').decode(new Uint8Array(r.buffer, r.byteOffset, r.byteLength));
      return '';
    }
    function resToArrayBuffer(res) {
      var r = res && res.response;
      if (r instanceof ArrayBuffer) return r;
      if (r && r.buffer instanceof ArrayBuffer) return r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength);
      if (res && typeof res.responseText === 'string') return new TextEncoder().encode(res.responseText).buffer;
      return new ArrayBuffer(0);
    }
    // Page-origin fetch: sends the real Referer (https://vidcore.to/...) that the CDN requires for subtitle files.
    async function fetchTextFromPage(url, timeoutMs) {
      try {
        var ctl = new AbortController();
        var timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, timeoutMs || 12000);
        var pf = (uw && typeof uw.fetch === 'function') ? uw.fetch.bind(uw) : fetch;
        var r = await pf(url, { signal: ctl.signal, credentials: 'omit' });
        clearTimeout(timer);
        if (!r || !r.ok) return null;
        return await r.text();
      } catch (e) { return null; }
    }
    async function fetchJsonFromPage(url, timeoutMs) {
      try {
        var ctl = new AbortController();
        var timer = setTimeout(function () { try { ctl.abort(); } catch (e) {} }, timeoutMs || 9000);
        var pf = (uw && typeof uw.fetch === 'function') ? uw.fetch.bind(uw) : fetch;
        var r = await pf(url, { signal: ctl.signal, credentials: 'omit', headers: { Accept: 'application/sparql-results+json, application/json' } });
        clearTimeout(timer);
        if (!r || !r.ok) return null;
        return await r.json();
      } catch (e) { return null; }
    }

    // ---- metadata / identity ----
    function parseLocation() {
      var p = location.pathname || '';
      var m = p.match(/^\/movie\/(\d+)/i);
      if (m) return { type: 'movie', id: m[1], season: '', episode: '', key: 'movie:' + m[1] };
      m = p.match(/^\/tv\/(\d+)\/(\d+)\/(\d+)/i);
      if (m) return { type: 'tv', id: m[1], season: m[2], episode: m[3], key: 'tv:' + m[1] + ':' + m[2] + ':' + m[3] };
      return null;
    }
    function normalizeMeta(m) {
      if (!m) return null;
      var type = String(m.type || '').toLowerCase();
      var id = String(m.tmdbId || m.id || '');
      if (!type || !id) return null;
      return {
        type: type, tmdbId: id, title: String(m.title || ''), year: String(m.year || ''),
        season: String(m.season || ''), episode: String(m.episode || ''), episodeTitle: String(m.episodeTitle || ''),
      };
    }
    function metaMatches(loc) {
      return !!(state.meta && loc && state.meta.type === loc.type && state.meta.tmdbId === loc.id);
    }
    function requestMeta() {
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ channel: CH, kind: 'need-meta', key: state.parsed && state.parsed.key }, '*');
        }
      } catch (e) {}
    }
    function onPageMessage(e) {
      var d = e && e.data;
      if (!d || d.channel !== CH) return;
      var origin = String((e && e.origin) || '');
      if (!/^https:\/\/([a-z0-9-]+\.)?reelix\.ac$/i.test(origin)) return;
      if (d.kind !== 'meta' || !d.meta) return;
      var m = normalizeMeta(d.meta);
      if (!m) return;
      var prev = state.meta;
      var changed = !prev || prev.title !== m.title || prev.year !== m.year || prev.type !== m.type || prev.tmdbId !== m.tmdbId || prev.season !== m.season || prev.episode !== m.episode;
      state.meta = m;
      if (state.parsed && state.auto && changed && !state.running && state.lastDoneKey !== state.parsed.key) startJob(false);
    }

    // ---- panel UI ----
    var PANEL_CSS = [
      '#reelix-subs-panel{position:fixed;top:12px;left:12px;z-index:2147483646;max-width:min(420px,calc(100% - 24px));box-sizing:border-box;padding:10px 12px;border-radius:10px;background:rgba(17,20,24,.92);color:#f4f6f8;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35);border:1px solid rgba(255,255,255,.12);transition:opacity .4s ease;text-align:left;direction:ltr}',
      '#reelix-subs-panel .rs-head{display:flex;align-items:flex-start;gap:8px}',
      '#reelix-subs-panel .rs-icon{flex:0 0 auto;width:16px;height:16px;line-height:16px;text-align:center;font-weight:700;margin-top:1px}',
      '#reelix-subs-panel[data-kind="busy"] .rs-icon{color:#7cc4ff;animation:rs-spin 1.1s linear infinite}',
      '#reelix-subs-panel[data-kind="ok"] .rs-icon{color:#63d68b}',
      '#reelix-subs-panel[data-kind="warn"] .rs-icon{color:#f5c451}',
      '#reelix-subs-panel[data-kind="error"] .rs-icon{color:#ff7b72}',
      '#reelix-subs-panel .rs-text{flex:1 1 auto;font-weight:600;word-break:break-word}',
      '#reelix-subs-panel .rs-close{flex:0 0 auto;background:none;border:0;color:#aab3bd;font-size:16px;line-height:16px;cursor:pointer;padding:0 2px;margin:0}',
      '#reelix-subs-panel .rs-close:hover{color:#fff}',
      '#reelix-subs-panel .rs-detail{margin-top:4px;color:#b9c2cc;font-size:12px;word-break:break-word}',
      '#reelix-subs-panel .rs-foot{margin-top:8px}',
      '#reelix-subs-panel .rs-btn{background:#2b6cb0;color:#fff;border:0;border-radius:6px;padding:4px 12px;font-size:12px;cursor:pointer}',
      '#reelix-subs-panel .rs-btn:hover{background:#3182ce}',
      '@keyframes rs-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
    ].join('\n');

    function ensurePanel() {
      if (state.panel && document.body && document.body.contains(state.panel)) return state.panel;
      if (!document.body) return null;
      var style = document.getElementById('reelix-subs-panel-style');
      if (!style) {
        style = document.createElement('style');
        style.id = 'reelix-subs-panel-style';
        style.textContent = PANEL_CSS;
        (document.head || document.documentElement).appendChild(style);
      }
      var el = document.createElement('div');
      el.id = 'reelix-subs-panel';
      el.setAttribute('role', 'status');
      el.innerHTML = '<div class="rs-head"><span class="rs-icon"></span><span class="rs-text"></span><button type="button" class="rs-close" title="隐藏" aria-label="隐藏提示">×</button></div><div class="rs-detail"></div><div class="rs-foot"><button type="button" class="rs-btn rs-action" hidden></button></div>';
      document.body.appendChild(el);
      state.panel = el;
      el.querySelector('.rs-close').addEventListener('click', function () {
        state.panelHidden = true;
        el.style.display = 'none';
      });
      el.querySelector('.rs-action').addEventListener('click', function () {
        if (typeof state.action === 'function') { var f = state.action; state.action = null; f(); }
      });
      return el;
    }
    var ICONS = { busy: '⟳', ok: '✓', warn: '!', error: '✕' };

    function renderPanel() {
      var s = state.panelState;
      if (!s) return;
      var el = ensurePanel();
      if (!el) return;
      if (state.panelHidden) return;
      if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
      el.style.display = 'block';
      el.style.opacity = '1';
      el.dataset.kind = s.kind;
      el.querySelector('.rs-icon').textContent = ICONS[s.kind] || '';
      el.querySelector('.rs-text').textContent = s.text || '';
      var det = el.querySelector('.rs-detail');
      det.textContent = s.detail || '';
      det.style.display = s.detail ? 'block' : 'none';
      var btn = el.querySelector('.rs-action');
      if (s.action) { btn.hidden = false; btn.textContent = s.action.label; state.action = s.action.onClick; }
      else { btn.hidden = true; state.action = null; }
      if (s.kind === 'ok' || s.kind === 'warn') {
        state.hideTimer = setTimeout(function () {
          if (state.panel) {
            state.panel.style.opacity = '0';
            setTimeout(function () {
              if (state.panel && state.panel.style.opacity === '0') state.panel.style.display = 'none';
            }, 450);
          }
        }, s.kind === 'ok' ? 8000 : 12000);
      }
    }
    function setPanel(kind, text, detail, action) {
      state.panelState = { kind: kind, text: text, detail: detail || '', action: action || null };
      if (!document.body) {
        if (!state._bodyWait) {
          state._bodyWait = true;
          var go = function () { state._bodyWait = false; renderPanel(); };
          if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true }); else setTimeout(go, 60);
        }
        return;
      }
      renderPanel();
    }
    function hidePanelNow() {
      if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
      if (state.panel) { state.panel.style.display = 'none'; state.panel.style.opacity = '0'; }
    }
    async function waitForBody(ms) {
      var t0 = Date.now();
      while (!document.body && Date.now() - t0 < ms) await sleep(80);
      return !!document.body;
    }
    function fmtOff(x) { return (x < 0 ? '-' : '+') + Math.abs(x).toFixed(1) + 's'; }

    // ---- IMDb resolution (TMDB id -> IMDb id) ----
    function loadImdbMap() {
      var map = null;
      try { map = GM_getValue('rsubs:imdbMap', null); } catch (e) {}
      return (map && typeof map === 'object') ? map : {};
    }
    function saveImdbMap(map) {
      try {
        var keys = Object.keys(map);
        if (keys.length > 400) {
          keys.sort(function (a, b) { return (map[a].t || 0) - (map[b].t || 0); });
          for (var i = 0; i < keys.length - 300; i++) delete map[keys[i]];
        }
        GM_setValue('rsubs:imdbMap', map);
      } catch (e) {}
    }
    async function wikidataImdb(loc) {
      var prop = loc.type === 'movie' ? 'P4947' : 'P4983';
      var q = 'SELECT ?imdb WHERE { ?item wdt:' + prop + ' "' + loc.id + '". ?item wdt:P345 ?imdb. }';
      var url = 'https://query.wikidata.org/sparql?query=' + encodeURIComponent(q) + '&format=json';
      var data = null;
      try {
        var res = await gmFetch(url, {
          binary: false, timeout: 9000, retries: 0,
          headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'ReelixBilingualSubs/1.0 (Tampermonkey userscript)' },
        });
        data = JSON.parse(resToText(res));
      } catch (e) {
        // Wikidata allows CORS (*), so a page-origin fetch also works when GM_xmlhttpRequest is blocked
        data = await fetchJsonFromPage(url, 9000);
      }
      var b = (data && data.results && data.results.bindings) || [];
      for (var i = 0; i < b.length; i++) {
        var v = b[i] && b[i].imdb && b[i].imdb.value;
        if (/^tt\d{5,}$/.test(v || '')) return v;
      }
      return null;
    }
    function normTitle(s) {
      return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    }
    async function imdbSuggest(title, year, type) {
      var clean = String(title || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) return null;
      var queries = [clean];
      if (year) queries.push(clean + ' ' + year);
      var nt = normTitle(title);
      var wantSeries = type === 'tv';
      for (var qi = 0; qi < queries.length; qi++) {
        var url = 'https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(queries[qi]) + '.json';
        var data;
        try {
          var res = await gmFetch(url, { binary: false, timeout: 9000, retries: 0, headers: { Accept: 'application/json' } });
          data = JSON.parse(resToText(res));
        } catch (e) { continue; }
        var list = ((data && data.d) || []).filter(function (x) { return x && /^tt\d+$/.test(x.id || ''); });
        var best = null, bestScore = -1;
        for (var i = 0; i < list.length; i++) {
          var x = list[i];
          var nl = normTitle(x.l || '');
          if (!nl) continue;
          var titleScore = 0;
          if (nl === nt) titleScore = 100;
          else if (nl.indexOf(nt) >= 0 || nt.indexOf(nl) >= 0) titleScore = 40;
          else continue;
          var q = String(x.qid || x.q || '').toLowerCase();
          var isSeries = /tvseries|tvminiseries|tvspecial/.test(q) || /tv series|tv mini/.test(q);
          var isMovie = /movie|short/.test(q) || /movie|short/.test(String(x.q || '').toLowerCase());
          if (wantSeries ? !isSeries : !isMovie) { if (!(nl === nt && !q)) continue; }
          var score = titleScore + ((wantSeries ? isSeries : isMovie) ? 50 : 0);
          if (x.y && year) {
            var dy = Math.abs(+x.y - +year);
            score += dy === 0 ? 40 : dy <= 1 ? 25 : dy <= 2 ? 10 : -dy * 3;
          }
          if (score > bestScore) { bestScore = score; best = x; }
        }
        if (best && bestScore >= 100) return best.id;
      }
      return null;
    }
    async function resolveImdb(loc, meta) {
      var cacheKey = loc.type + ':' + loc.id;
      var map = loadImdbMap();
      var hit = map[cacheKey];
      if (hit && hit.imdb && /^tt\d+$/.test(hit.imdb) && Date.now() - (hit.t || 0) < 30 * 864e5) return hit.imdb;
      var imdb = null;
      try { imdb = await wikidataImdb(loc); } catch (e) {}
      if (!imdb && meta && meta.title) {
        try { imdb = await imdbSuggest(meta.title, meta.year, loc.type); } catch (e) {}
      }
      if (imdb) {
        map[cacheKey] = { imdb: imdb, t: Date.now() };
        saveImdbMap(map);
      }
      return imdb;
    }

    // ---- subtitle sources ----
    async function fetchSubtitleList(imdb, loc) {
      var id = loc.type === 'movie' ? imdb : (imdb + ':' + loc.season + ':' + loc.episode);
      var kind = loc.type === 'movie' ? 'movie' : 'series';
      var url = 'https://opensubtitles-v3.strem.io/subtitles/' + kind + '/' + id + '.json';
      var res = await gmFetch(url, { binary: false, timeout: 15000, retries: 1, headers: { Accept: 'application/json' } });
      var data;
      try { data = JSON.parse(resToText(res)); } catch (e) { throw new Error('字幕接口返回了无法解析的数据'); }
      return (data && Array.isArray(data.subtitles)) ? data.subtitles : [];
    }

    async function fetchNativeEnglish(token) {
      var deadline = Date.now() + 12000;
      var urls = [];
      while (Date.now() < deadline) {
        if (token !== state.runToken) return null;
        urls = findSubtitleUrls();
        if (urls.length) break;
        await sleep(400);
      }
      if (!urls.length) return null;
      for (var i = 0; i < urls.length && i < 4; i++) {
        if (token !== state.runToken) return null;
        // 1) page-origin fetch carries the Referer the CDN wants (vidcore.to) and CORS is open (*)
        var text = await fetchTextFromPage(urls[i], 12000);
        if (text) {
          var cues = Core.parseSubtitle(text);
          if (cues.length >= 3) return { cues: cues, url: urls[i], origin: 'native' };
        }
        if (token !== state.runToken) return null;
        // 2) fallback: GM_xmlhttpRequest with an explicit Referer header
        try {
          var res = await gmFetch(urls[i], { headers: { Referer: 'https://vidcore.to/', Accept: '*/*' }, timeout: 12000, retries: 1 });
          var cues2 = Core.parseSubtitle(resToText(res));
          if (cues2.length >= 3) return { cues: cues2, url: urls[i], origin: 'native' };
        } catch (e) {}
      }
      return null;
    }

    function nameTokens(s) {
      return new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (t) { return t.length >= 3; }));
    }
    async function fetchOsEnglishReference(subs, topZh, token) {
      var eng = (subs || []).filter(function (s) { return s && s.url && /^en/i.test(String(s.lang || '')); });
      if (!eng.length) return null;
      var zt = nameTokens((topZh && topZh.subtitleFileName) || '');
      function score(s) {
        var n = nameTokens((s.subtitleFileName || '') + ' ' + (s.movieReleaseName || '') + ' ' + (s.releaseGroup || ''));
        var c = 0;
        zt.forEach(function (t) { if (n.has(t)) c++; });
        return c;
      }
      eng.sort(function (a, b) { return score(b) - score(a); });
      for (var i = 0; i < eng.length && i < 2; i++) {
        if (token !== state.runToken) return null;
        try {
          var res = await gmFetch(eng[i].url, { timeout: 20000, retries: 1 });
          var dec = Core.decodeBytes(resToArrayBuffer(res));
          var cues = Core.parseSubtitle(dec.text);
          if (cues.length >= 3) return { cues: cues, url: eng[i].url, origin: 'os' };
        } catch (e) {}
      }
      return null;
    }

    // ---- player UI automation ----
    function getMenu() { return document.querySelector('section[data-vc-menu]'); }
    function menuLabel() { var m = getMenu(); return m ? (m.getAttribute('aria-label') || '') : ''; }
    async function waitFor(fn, timeout, step) {
      var t0 = Date.now();
      timeout = timeout || 5000; step = step || 120;
      while (Date.now() - t0 < timeout) {
        var v;
        try { v = fn(); } catch (e) { v = null; }
        if (v) return v;
        await sleep(step);
      }
      return null;
    }
    function ccButton() {
      return document.querySelector('.vc-player button[aria-label="Subtitles"]') || document.querySelector('button[aria-label="Subtitles"]');
    }
    function pressEscape(el) {
      try {
        var target = (document.activeElement && el.contains(document.activeElement)) ? document.activeElement : el;
        var ev = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true });
        try { Object.defineProperty(ev, 'keyCode', { get: function () { return 27; } }); Object.defineProperty(ev, 'which', { get: function () { return 27; } }); } catch (e) {}
        target.dispatchEvent(ev);
      } catch (e) {}
    }
    async function closeMenuSoft() {
      for (var i = 0; i < 3; i++) {
        var m = getMenu();
        if (!m) return;
        var scrim = document.querySelector('.vc-scrim');
        if (scrim) { try { scrim.click(); } catch (e) {} }
        await sleep(200);
      }
    }
    async function goMenuRoot() {
      for (var i = 0; i < 10; i++) {
        var m = getMenu();
        if (!m) {
          var btn = ccButton();
          if (!btn) { await sleep(250); continue; }
          try { btn.click(); } catch (e) {}
          await waitFor(function () { return getMenu(); }, 2000);
          continue;
        }
        var label = m.getAttribute('aria-label') || '';
        if (label === 'Subtitles') return m;
        var back = m.querySelector('button.ui-back, button[aria-label="Back"]');
        if (back) { try { back.click(); } catch (e) {} await sleep(250); continue; }
        pressEscape(m);
        await sleep(300);
        if (getMenu() && menuLabel() !== label) continue;
        if (getMenu()) { await closeMenuSoft(); }
      }
      return getMenu();
    }
    function findImportRow(root, fileName) {
      if (!root) return null;
      var rows = root.querySelectorAll('.ui-import-row');
      for (var i = 0; i < rows.length; i++) {
        var b = rows[i].querySelector('button.ui-language');
        if (!b) continue;
        var title = b.getAttribute('title') || '';
        var txt = (b.textContent || '').trim();
        if (title === fileName || txt === fileName || txt.indexOf(fileName) >= 0) return { row: rows[i], btn: b };
      }
      return null;
    }
    function findSecondaryEnglish(root) {
      if (!root) return null;
      var btns = root.querySelectorAll('button[aria-label*="in use as secondary"]');
      for (var i = 0; i < btns.length; i++) {
        if (/english/i.test(btns[i].getAttribute('aria-label') || '')) return btns[i];
      }
      return null;
    }
    async function ensureImportedPrimary(fileName) {
      for (var attempt = 0; attempt < 3; attempt++) {
        await goMenuRoot();
        var m = getMenu();
        if (!m) { await sleep(300); continue; }
        var found = findImportRow(m, fileName);
        if (!found) { await sleep(350); continue; }
        if (found.btn.getAttribute('aria-pressed') !== 'true') {
          try { found.btn.click(); } catch (e) {}
          await waitFor(function () { return !getMenu(); }, 1500);
          await sleep(250);
          await goMenuRoot();
          m = getMenu();
          found = findImportRow(m, fileName);
        }
        if (found && found.btn.getAttribute('aria-pressed') === 'true') return true;
        await sleep(300);
      }
      return false;
    }
    async function ensureEnglishSecondary() {
      await goMenuRoot();
      var m = getMenu();
      if (!m) return false;
      if (findSecondaryEnglish(m)) return true;
      var cust = m.querySelector('button[aria-label="Customize"], button[data-open="Customize subtitles"]');
      if (!cust) return false;
      try { cust.click(); } catch (e) {}
      if (!(await waitFor(function () { return menuLabel() === 'Customize subtitles'; }, 2500))) return false;
      m = getMenu();
      if (!m) return false;
      var secBtn = m.querySelector('button[aria-label="Secondary language"]');
      if (!secBtn) return false;
      var cur = ((secBtn.querySelector('bdi') || {}).textContent || '').trim();
      if (/^english\b/i.test(cur)) { await goMenuRoot(); return true; }
      try { secBtn.click(); } catch (e) {}
      if (!(await waitFor(function () { return menuLabel() === 'Secondary language'; }, 2500))) return false;
      m = getMenu();
      if (!m) return false;
      var en = m.querySelector('button[aria-label="English"]');
      if (!en) {
        var list = m.querySelectorAll('.ui-tracks button.ui-language');
        for (var i = 0; i < list.length; i++) {
          var t = (list[i].getAttribute('title') || list[i].textContent || '').trim();
          if (/^english\b/i.test(t)) { en = list[i]; break; }
        }
      }
      if (!en) { await goMenuRoot(); return false; }
      if (en.getAttribute('aria-pressed') === 'true') { await goMenuRoot(); return true; }
      try { en.click(); } catch (e) {}
      await waitFor(function () { return !getMenu(); }, 2500);
      await sleep(250);
      await goMenuRoot();
      var ok = !!findSecondaryEnglish(getMenu());
      return ok;
    }

    async function applyToPlayer(fileName, srt, opts) {
      opts = opts || {};
      var token = opts.token;
      var api = { already: false, uploaded: false, english: false };
      var ready = await waitFor(ccButton, 15000, 200);
      if (!ready) throw new Error('播放器界面尚未就绪，请稍后重试');
      if (token !== state.runToken) return api;
      var root = await goMenuRoot();
      if (!root) throw new Error('无法打开播放器的字幕菜单');

      var already = false;
      if (!opts.force) {
        var existing = findImportRow(root, fileName);
        if (existing && existing.btn.getAttribute('aria-pressed') === 'true') already = true;
      }
      if (already) {
        api.already = true;
      } else {
        var up = root.querySelector('button[data-open="Upload subtitles"], button[aria-label="Upload subtitles"]');
        if (!up) throw new Error('播放器没有提供上传字幕的入口');
        try { up.click(); } catch (e) {}
        var input = await waitFor(function () {
          var mm = getMenu();
          if (!mm || mm.getAttribute('aria-label') !== 'Upload subtitles') return null;
          return mm.querySelector('input[type=file][aria-label="Subtitle file"]');
        }, 3000);
        if (!input) throw new Error('未找到字幕上传控件');
        // make sure the upload target is the Primary slot
        var mm0 = getMenu();
        var grp = mm0 && mm0.querySelector('[role="group"][aria-label="Upload to"]');
        if (grp) {
          var pbtns = grp.querySelectorAll('button');
          for (var i = 0; i < pbtns.length; i++) {
            if (/^primary$/i.test((pbtns[i].textContent || '').trim())) {
              if (pbtns[i].getAttribute('aria-pressed') !== 'true') { try { pbtns[i].click(); } catch (e) {} await sleep(280); }
              break;
            }
          }
        }
        var mm1 = getMenu();
        var inp = mm1 && mm1.querySelector('input[type=file][aria-label="Subtitle file"]');
        if (!inp) throw new Error('字幕上传控件已消失');
        var dt = new DataTransfer();
        dt.items.add(new File([srt], fileName, { type: 'application/x-subrip' }));
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        var t0 = Date.now(), closed = false, errText = '';
        while (Date.now() - t0 < 30000) {
          await sleep(200);
          var mm2 = getMenu();
          if (!mm2) { closed = true; break; }
          var al = mm2.querySelector('[role="alert"]');
          if (al && (al.textContent || '').trim()) { errText = al.textContent.trim(); break; }
        }
        if (errText) throw new Error('播放器拒绝了这个字幕文件：' + errText);
        if (!closed) throw new Error('导入字幕超时，请点击重试');
        api.uploaded = true;
        var okPrimary = await ensureImportedPrimary(fileName);
        if (!okPrimary) throw new Error('字幕上传后没有在播放器中生效');
      }
      if (token !== state.runToken) return api;
      api.english = await ensureEnglishSecondary();
      await closeMenuSoft();
      return api;
    }

    // ---- main job ----
    async function runJob(loc) {
      var token = ++state.runToken;
      state.running = true;
      state.activeKey = loc.key;
      state.lastDoneKey = null;
      var force = !!state.force;
      state.force = false;
      try {
        await waitForBody(6000);
        if (token !== state.runToken) return;
        setPanel('busy', '正在获取影片信息…', '');
        if (!metaMatches(loc)) {
          for (var wi = 0; wi < 5 && token === state.runToken && !metaMatches(loc); wi++) {
            requestMeta();
            await sleep(320);
          }
        }
        if (token !== state.runToken) return;
        var meta = metaMatches(loc) ? state.meta : null;

        var imdb = await resolveImdb(loc, meta);
        if (token !== state.runToken) return;
        if (!imdb) throw new Error('无法识别这部影片的 IMDb 编号，暂时无法匹配字幕');

        setPanel('busy', '正在搜索中文字幕…', 'IMDb ' + imdb);
        var subs = await fetchSubtitleList(imdb, loc);
        if (token !== state.runToken) return;
        var zhList = Core.rankChinese(subs);
        if (!zhList.length) throw new Error('字幕库里暂时没有这部影片的中文字幕');

        // start looking for the player's native reference subtitles while candidates download
        var refPromise = (async function () {
          var r = null;
          try { r = await fetchNativeEnglish(token); } catch (e) {}
          if (!r) { try { r = await fetchOsEnglishReference(subs, zhList[0], token); } catch (e) {} }
          return r;
        })();

        var maxCand = Math.min(zhList.length, 8);
        var ref = null, refResolved = false;
        var bestAligned = null, bestFallback = null, evaluated = 0;
        for (var i = 0; i < maxCand; i++) {
          if (token !== state.runToken) return;
          var cand = zhList[i];
          setPanel('busy', '正在下载并分析中文字幕（' + (i + 1) + '/' + maxCand + '）…', cand.subtitleFileName || '');
          var cues;
          try {
            var res = await gmFetch(cand.url, { timeout: 20000, retries: 1 });
            var dec = Core.decodeBytes(resToArrayBuffer(res));
            cues = Core.parseSubtitle(dec.text);
          } catch (e) { continue; }
          if (token !== state.runToken) return;
          if (cues.length < 3) continue;
          var info = Core.analyzeCues(cues, cand.subtitleFileName || '');
          if (info.cjkCues < 3 || info.cjkRatio < 0.3) continue;   // not Chinese, or broken encoding
          evaluated++;
          var fb = { cand: cand, cues: cues, info: info, ali: null, score: Core.rankScore(null, info) };
          if (!bestFallback || fb.score > bestFallback.score) bestFallback = fb;

          if (!refResolved) {
            setPanel('busy', '正在获取英文字幕时间轴…', '');
            ref = await refPromise;
            refResolved = true;
            if (token !== state.runToken) return;
          }
          if (ref && ref.cues && ref.cues.length >= 3) {
            setPanel('busy', '正在对齐时间轴…', cand.subtitleFileName || '');
            var ali = null;
            try { ali = Core.alignSubtitles(ref.cues, cues, {}); } catch (e) { ali = null; }
            if (ali && ali.ok && ali.score.hit >= 0.45 && ali.score.iou >= 0.2) {
              var entry = { cand: cand, cues: cues, info: info, ali: ali, score: Core.rankScore(ali, info) };
              if (!bestAligned || entry.score > bestAligned.score) bestAligned = entry;
              if (!entry.info.bilingual && entry.info.script !== 'traditional' && entry.score >= 0.93) break;
            }
          } else if (evaluated >= 3) {
            if (bestFallback && !bestFallback.info.bilingual && bestFallback.info.script !== 'traditional') break;
          }
        }
        if (token !== state.runToken) return;
        if (!bestAligned && !bestFallback) throw new Error('下载到的中文字幕都无法解析为有效字幕');

        var chosen, alpha = 1, beta = 0, aligned = false, note = '';
        if (bestAligned) {
          chosen = bestAligned;
          alpha = bestAligned.ali.alpha;
          beta = bestAligned.ali.beta;
          aligned = true;
        } else {
          chosen = bestFallback;
          note = (ref && ref.cues && ref.cues.length >= 3) ? '未能可靠对齐时间轴，已按原始时间轴导入' : '未取得英文参考字幕，已按原始时间轴导入';
        }

        var finalCues = Core.transformCues(chosen.cues, alpha, beta, { stripNonCjk: !!chosen.info.bilingual });
        if (!finalCues.length) throw new Error('对齐后的字幕内容为空');
        if (finalCues.length > 20000) throw new Error('生成的字幕条数超过播放器上限（20000 条）');
        var srt = Core.buildSrt(finalCues);
        if (!srt) throw new Error('生成的字幕内容为空');
        if (Core.utf8Length(srt) > 2 * 1024 * 1024) throw new Error('生成的字幕超过播放器 2 MiB 上限');
        var fileName = 'reelix-zh-' + Core.hashString(srt) + '.srt';

        setPanel('busy', '正在导入播放器…', '');
        var result = await applyToPlayer(fileName, srt, { force: force, token: token });
        if (token !== state.runToken) return;

        var summary = '';
        if (aligned) {
          var lastEnd = chosen.cues[chosen.cues.length - 1].e;
          var offA = alpha * 300 + beta - 300;
          var offB = alpha * lastEnd + beta - lastEnd;
          summary = '时间轴校正：片头 ' + fmtOff(offA) + ' → 片尾 ' + fmtOff(offB);
          if (Math.abs(alpha - 1) > 0.0002) summary += '（帧率比例 ' + alpha.toFixed(5) + '）';
        }
        if (note) summary += (summary ? '；' : '') + note;
        if (!result.english) summary += (summary ? '；' : '') + '播放器里没有找到英文轨，仅显示中文';
        var langLabel = chosen.info.script === 'traditional' ? '繁体' : '简体';
        var title = '双语字幕已就绪（' + langLabel + '中文' + (result.already ? '，沿用已导入文件' : '') + '）';
        setPanel('ok', title, summary);
        state.lastDoneKey = loc.key;
      } catch (err) {
        if (token !== state.runToken) return;
        var msg = (err && err.message) ? err.message : String(err);
        setPanel('error', '双语字幕加载失败：' + msg, '可点击重试，或检查网络后刷新页面', {
          label: '重试',
          onClick: function () { state.panelHidden = false; startJob(false); },
        });
        state.lastDoneKey = loc.key;
      } finally {
        if (token === state.runToken) { state.running = false; state.activeKey = null; }
      }
    }

    function startJob(force) {
      var loc = state.parsed;
      if (!loc) return;
      state.force = !!force;
      state.panelHidden = false;
      runJob(loc);
    }
    function enableAuto() {
      state.auto = true;
      try { GM_setValue('rsubs:auto', true); } catch (e) {}
      state.panelHidden = false;
      if (state.parsed) startJob(false);
    }
    function toggleAuto() {
      state.auto = !state.auto;
      try { GM_setValue('rsubs:auto', state.auto); } catch (e) {}
      state.panelHidden = false;
      if (!state.auto) {
        state.runToken++;
        state.running = false;
        state.activeKey = null;
        setPanel('warn', '自动双语字幕已关闭', '可在油猴菜单里重新开启', { label: '启用', onClick: enableAuto });
      } else if (state.parsed) {
        startJob(false);
      }
    }
    function onLocationMaybeChanged() {
      var loc = parseLocation();
      var prevKey = state.parsed && state.parsed.key;
      var newKey = loc && loc.key;
      if (newKey === prevKey) return;
      state.runToken++;
      state.parsed = loc;
      state.running = false;
      state.activeKey = null;
      state.lastDoneKey = null;
      state.force = false;
      clearSharedUrls();
      if (state.meta && loc && !(state.meta.type === loc.type && state.meta.tmdbId === loc.id)) state.meta = null;
      if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
      if (!loc) { hidePanelNow(); return; }
      requestMeta();
      if (state.auto) startJob(false);
      else setPanel('warn', '自动双语字幕已关闭', '可在油猴菜单里重新开启', { label: '启用', onClick: enableAuto });
    }

    // ---- boot ----
    hookNetwork();
    requestMeta(); // will be repeated once parsed below
    try { uw.addEventListener('message', onPageMessage); } catch (e) { window.addEventListener('message', onPageMessage); }
    state.parsed = parseLocation();
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('立即重新同步双语字幕', function () { state.panelHidden = false; if (state.parsed) startJob(true); });
        GM_registerMenuCommand('关闭/开启自动双语字幕', function () { toggleAuto(); });
        GM_registerMenuCommand('清除 IMDb 映射缓存', function () {
          try { GM_deleteValue('rsubs:imdbMap'); } catch (e) {}
          setPanel('ok', '已清除 IMDb 映射缓存', '下次加载会重新查询影片编号');
        });
      }
    } catch (e) {}
    if (state.parsed) { requestMeta(); onLocationMaybeChanged(); }
    setInterval(onLocationMaybeChanged, 500);
  }

  // =====================================================================
  //  Entry
  // =====================================================================
  if (IS_REELIX) initReelixTop();
  else if (IS_VIDCORE) initVidcore();
})();
