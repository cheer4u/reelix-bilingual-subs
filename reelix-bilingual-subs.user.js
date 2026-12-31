// ==UserScript==
// @name         Reelix 中英双语字幕（自动下载 + 时间轴对齐）
// @name:en      Reelix Bilingual Subtitles (auto download + timeline sync)
// @namespace    https://github.com/cheer4u/reelix-bilingual-subs
// @version      1.2.0
// @description  在 reelix.ac 观看影片/剧集时，自动下载匹配的中文字幕并与英文时间轴对齐后导入播放器（直连或 Embed），同时显示中英双语字幕；播放器没有英文轨时会自动下载英文字幕、校准时间轴并一并导入；Embed 模式下按实测网速自动选择合适分辨率。
// @description:en  Auto-download matching Chinese subtitles on reelix.ac (Direct and Embed players), align them to English subtitles (fixes offset and frame-rate drift), and show Chinese + English subtitles together. Downloads English subtitles when the player has none, and picks an appropriate resolution from measured network speed in Embed mode.
// @author       cheer4u
// @license      MIT
// @homepageURL  https://github.com/cheer4u/reelix-bilingual-subs
// @supportURL   https://github.com/cheer4u/reelix-bilingual-subs/issues
// @match        https://reelix.ac/*
// @match        https://www.reelix.ac/*
// @match        https://vidcore.to/*
// @match        https://vidbolt.xyz/*
// @match        https://*.vidbolt.xyz/*
// @match        https://*.vidy.st/*
// @match        https://vidrock.net/*
// @match        https://*.vidrock.net/*
// @match        https://vidlink.pro/*
// @match        https://vsembed.su/*
// @match        https://*.vsembed.su/*
// @match        https://multiembed.mov/*
// @match        https://streamingnow.mov/*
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
    // The same characters mapped to simplified forms, so text statistics work on both scripts.
    var TRAD2SIMP = (function () {
      var t = '這個們說對時來國學會為麼樣還進與現實體點兒機開關間題應該讓給書車東門見問長風飛馬魚鳥龍話語誰嗎沒動過從無愛聽寫讀買賣錢頭臉覺總終將單雙邊變認識論證習戰區據處備複製雜誌願聲勢藝樂隊軍農產業員師專餘歡慶賀歲豐滿漢詞彙譯釋義討論壇圖書館電視劇場戲團結組織執後裏發鬥鬧飯餓騎驚驗驟麗黃齊齒龜於';
      var s = '这个们说对时来国学会为么样还进与现实体点儿机开关间题应该让给书车东门见问长风飞马鱼鸟龙话语谁吗没动过从无爱听写读买卖钱头脸觉总终将单双边变认识论证习战区据处备复制杂志愿声势艺乐队军农产业员师专余欢庆贺岁丰满汉词汇译释义讨论坛图书馆电视剧场戏团结组织执后里发斗闹饭饿骑惊验骤丽黄齐齿龟于';
      var o = {};
      for (var i = 0; i < t.length && i < s.length; i++) o[t[i]] = s[i];
      return o;
    })();
    function toSimp(str) {
      return String(str || '').replace(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, function (ch) { return TRAD2SIMP[ch] || ch; });
    }
    // File names / release groups that explicitly say the subtitle is machine translated.
    var MT_NAME_RE = /机翻|机器翻译|机译|机器译|ai翻译|ai译|gpt|chatgpt|deepl|machine[-_. ]?translat|auto[-_. ]?translat|mtrans/i;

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

    function formatVttTime(sec) {
      var ms = Math.max(0, Math.round(sec * 1000));
      var h = Math.floor(ms / 3600000); ms -= h * 3600000;
      var m = Math.floor(ms / 60000); ms -= m * 60000;
      var s = Math.floor(ms / 1000); ms -= s * 1000;
      function p(n, w) { return String(n).padStart(w, '0'); }
      return p(h, 2) + ':' + p(m, 2) + ':' + p(s, 2) + '.' + p(ms, 3);
    }

    function buildVtt(cues) {
      var out = ['WEBVTT', ''];
      for (var i = 0; i < cues.length; i++) {
        var c = cues[i];
        var sm = Math.round(c.s * 1000), em = Math.round(c.e * 1000);
        if (!(em > sm) || em <= 0) continue;
        if (sm < 0) sm = 0;
        var txt = String(c.text || '').replace(/\r\n?/g, '\n').trim();
        if (!txt) continue;
        txt = txt.replace(/-->/g, '→');
        out.push(formatVttTime(sm / 1000) + ' --> ' + formatVttTime(em / 1000));
        out.push(txt);
        out.push('');
      }
      return out.join('\n');
    }

    // Combine aligned Chinese cues and English reference cues into one cue list:
    // each Chinese cue gets the best-overlapping English line appended below it; English cues
    // without a Chinese counterpart are kept on their own.
    function combineBilingual(zhCues, enCues) {
      var zh = (zhCues || []).slice().sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      var en = (enCues || []).slice().sort(function (a, b) { return a.s - b.s || a.e - b.e; });
      var used = new Array(en.length);
      var out = [];
      for (var i = 0; i < zh.length; i++) {
        var z = zh[i];
        var lo = 0, hi = en.length - 1, start = -1;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (en[mid].e <= z.s + 0.05) lo = mid + 1; else { start = mid; hi = mid - 1; }
        }
        var best = -1, bestOv = 0;
        for (var j = start; j >= 0 && j < en.length; j++) {
          var e = en[j];
          if (e.s >= z.e) break;
          var ov = Math.min(z.e, e.e) - Math.max(z.s, e.s);
          if (ov > bestOv) { bestOv = ov; best = j; }
        }
        var minOv = Math.min(0.3, 0.2 * Math.min(z.e - z.s, best >= 0 ? en[best].e - en[best].s : 0));
        if (best >= 0 && bestOv >= minOv && bestOv > 0.05) {
          used[best] = true;
          out.push({ s: z.s, e: z.e, text: z.text + '\n' + en[best].text, _zh: true, _i: i });
        } else {
          out.push({ s: z.s, e: z.e, text: z.text, _zh: true, _i: i });
        }
      }
      for (var k = 0; k < en.length; k++) {
        if (!used[k]) out.push({ s: en[k].s, e: en[k].e, text: en[k].text, _zh: false, _i: k });
      }
      out.sort(function (a, b) { return (a.s - b.s) || (a.e - b.e) || ((a._zh === b._zh) ? (a._i - b._i) : (a._zh ? -1 : 1)); });
      return out.map(function (c) { return { s: c.s, e: c.e, text: c.text }; });
    }

    // Rank TheSubtitleDB English files roughly the way the VidBolt player does: prefer
    // complete SRT files, avoid AI-transcribed / SDH tracks, and prefer a duration fitting the video.
    function rankTsdbEnglish(items, duration) {
      var arr = [];
      (items || []).forEach(function (s, idx) {
        if (!s || !s.download_url) return;
        var lang = String(s.language || '').toLowerCase();
        if (lang !== 'en' && lang !== 'eng') return;
        var fmt = String(s.format || '').toLowerCase();
        if (fmt && fmt !== 'srt' && fmt !== 'vtt') return;
        var name = String(s.release_name || '');
        if (/forced/i.test(name)) return;
        if (s.cues && s.cues < 100) return;
        var score = Math.log10((+s.cues || 50) + 1) * 0.5;
        score += 0.5;
        if (s.ai_transcribed) score -= 3;
        if (s.ai) score -= 2;
        if (s.hearing_impaired) score -= 1.5;
        if (duration > 0 && s.duration_s > 0) {
          var r = s.duration_s - duration;
          if (r > 30) score -= r / 60 * 3;
          else if (r < -600) score -= (-r - 600) / 60 * 0.5;
        }
        arr.push({ item: s, idx: idx, score: score });
      });
      arr.sort(function (a, b) { return (b.score - a.score) || (a.idx - b.idx); });
      return arr.map(function (x) { return x.item; });
    }

    function tsdbFileUrl(item) {
      try {
        var u = new URL(item.download_url);
        u.searchParams.set('format', 'vtt');
        u.searchParams.set('remove_watermark', 'true');
        return u.href;
      } catch (e) { return item.download_url || ''; }
    }

    // Choose an explicit resolution from measured bandwidth (Mbps) and the labels a player offers.
    // Returns one of the labels, 'Auto' when available, or null when nothing should be changed.
    function chooseQuality(speedMbps, labels) {
      var TIERS = [[2160, 22], [1440, 12], [1080, 6.5], [720, 3], [480, 1.3], [360, 0.75]];
      function resOf(label) {
        var m = String(label || '').trim().match(/^(\d{3,4})p$/i);
        if (m) return +m[1];
        if (/^(4k|2160p|uhd)$/i.test(String(label || '').trim())) return 2160;
        return 0;
      }
      var avail = [];
      (labels || []).forEach(function (l) {
        var r = resOf(l);
        if (r) avail.push({ label: String(l).trim(), res: r });
      });
      var hasAuto = (labels || []).some(function (l) { return /^auto$/i.test(String(l).trim()); });
      if (!(speedMbps > 0)) return hasAuto ? 'Auto' : null;
      var eff = speedMbps * 0.7;
      var ideal = 0;
      for (var i = 0; i < TIERS.length; i++) if (eff >= TIERS[i][1]) { ideal = TIERS[i][0]; break; }
      if (ideal >= 360) {
        var best = null;
        for (var j = 0; j < avail.length; j++) if (avail[j].res <= ideal && (!best || avail[j].res > best.res)) best = avail[j];
        if (best) return best.label;
      }
      if (hasAuto) return 'Auto';
      var lowest = null;
      for (var k = 0; k < avail.length; k++) if (!lowest || avail[k].res < lowest.res) lowest = avail[k];
      return lowest ? lowest.label : null;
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
    // Estimate how likely a Chinese subtitle is machine-translated.
    // Signals: trailing sentence punctuation (。，) which human subtitle translators drop, literal
    // translations of "Okay/Yes/a/an/will" (好的 / 是的 / 一个 / 将), missing ellipsis/particles,
    // half-width punctuation next to Chinese, and explicit "机翻/AI translated" labels in the name.
    function analyzeCues(cues, fileName, duration) {
      var cjkCues = 0, cjkChars = 0, tradChars = 0, mixedCues = 0, totalCues = cues.length;
      var mtEndP = 0, mtEndC = 0, mtHaode = 0, mtShide = 0, mtYige = 0, mtJiang = 0, mtPart = 0, mtEll = 0, halfPunct = 0;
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

        var nt = toSimp(t).trim();
        if (/[。．]\s*$/.test(nt)) mtEndP++;
        if (/[，,]\s*$/.test(nt)) mtEndC++;
        mtHaode += (nt.match(/好的/g) || []).length;
        mtShide += (nt.match(/是的/g) || []).length;
        mtYige += (nt.match(/一个/g) || []).length;
        mtJiang += (nt.match(/将/g) || []).length;
        mtPart += (nt.match(/[啊吧呢嘛哦啦呀诶喂哼嗯唉咯喽哇喔噢]/g) || []).length;
        mtEll += (nt.match(/…|\.\.\./g) || []).length;
        if (/[\u4e00-\u9fff][,;:!?]/.test(nt)) halfPunct++;
      }
      var tradRatio = cjkChars ? tradChars / cjkChars : 0;
      var mixedRatio = cjkCues ? mixedCues / cjkCues : 0;
      var nameHintBilingual = /chs[&.+]eng|eng[&.+]chs|bilingual|中英|双语/i.test(fileName || '');
      var script = tradRatio > 0.06 ? 'traditional' : 'simplified';
      var bilingual = nameHintBilingual || mixedRatio > 0.5;
      var bonus = bilingual ? -0.15 : (script === 'traditional' ? 0 : 0.06);

      var rate = function (n) { return cjkChars ? n / cjkChars * 1000 : 0; };
      var endPRatio = cjkCues ? mtEndP / cjkCues : 0;
      var endCRatio = cjkCues ? mtEndC / cjkCues : 0;
      var halfRatio = cjkCues ? halfPunct / cjkCues : 0;
      var rHaode = rate(mtHaode), rShide = rate(mtShide), rYige = rate(mtYige), rJiang = rate(mtJiang);
      var rPart = rate(mtPart), rEll = rate(mtEll);
      var mtScore = 0, mtReasons = [];
      if (endPRatio > 0.06) { mtScore += (endPRatio - 0.03) * 14; mtReasons.push('endPeriod'); }
      if (endCRatio > 0.08) { mtScore += (endCRatio - 0.05) * 6; mtReasons.push('endComma'); }
      if (rHaode > 1.6) { mtScore += (rHaode - 1.4) * 0.8; mtReasons.push('haode'); }
      if (rShide > 1.2) { mtScore += (rShide - 1.0) * 0.6; mtReasons.push('shide'); }
      if (rYige > 3.0) { mtScore += (rYige - 2.8) * 1.0; mtReasons.push('yige'); }
      if (rJiang > 1.0) { mtScore += (rJiang - 0.8) * 0.5; mtReasons.push('jiang'); }
      if (cjkChars > 400 && rEll < 3.5) { mtScore += (3.5 - rEll) * 0.25; mtReasons.push('noEllipsis'); }
      if (cjkChars > 400 && rPart < 8) { mtScore += (8 - rPart) * 0.25; mtReasons.push('fewParticles'); }
      if (cjkChars > 400 && halfRatio > 0.08) { mtScore += (halfRatio - 0.05) * 8; mtReasons.push('halfPunct'); }
      var nameMt = MT_NAME_RE.test(toSimp(fileName || ''));
      if (nameMt) mtReasons.push('name');
      // Style alone is inconclusive; require enough dialogue and several signals.
      var mtFlag = nameMt || (cjkCues >= 100 && cjkChars >= 1000 && mtReasons.length >= 2 && mtScore >= 3.5);

      // Incomplete subtitle: far too few cues for the runtime of the video.
      var sparse = false;
      if (duration && duration > 900 && cjkCues / (duration / 60) < 2.2) sparse = true;

      return {
        totalCues: totalCues, cjkCues: cjkCues, cjkChars: cjkChars,
        cjkRatio: totalCues ? cjkCues / totalCues : 0,
        tradRatio: tradRatio, mixedRatio: mixedRatio,
        script: script, bilingual: bilingual, bonus: bonus,
        mtScore: mtScore, mtFlag: mtFlag, mtReasons: mtReasons, sparse: sparse,
        mtStats: { endP: endPRatio, endC: endCRatio, haode: rHaode, shide: rShide, yige: rYige, jiang: rJiang, part: rPart, ell: rEll, half: halfRatio },
      };
    }

    function rankChinese(subs) {
      var groups = { zho: 0, zhs: 0, zh: 0, zht: 1, zhc: 2, zhe: 3 };
      var arr = [];
      (subs || []).forEach(function (s, idx) {
        if (!s || !s.url) return;
        var lang = String(s.lang || '').toLowerCase();
        if (!/^zh/.test(lang)) return;
        var metadata = [s.subtitleFileName, s.releaseGroup, s.movieReleaseName, s.releaseOther].filter(Boolean).join(' ');
        arr.push({ s: s, idx: idx, mt: MT_NAME_RE.test(toSimp(metadata)) ? 1 : 0, g: Object.prototype.hasOwnProperty.call(groups, lang) ? groups[lang] : 4 });
      });
      function hint(s) {
        var n = String(s.subtitleFileName || '') + ' ' + String(s.releaseGroup || '') + ' ' + String(s.movieReleaseName || '');
        var h = 0;
        if (MT_NAME_RE.test(toSimp(n))) h += 30;
        if (/telesync|hdts|camrip|hdcam|hd-cam/i.test(n)) h += 6;
        if (/chs[&.+]eng|eng[&.+]chs|bilingual|中英|双语/i.test(n)) h += 10;
        if (/(^|[^a-z])(cht|zh[-_]?tw|tc|big5|traditional)([^a-z]|$)/i.test(n)) h += 2;
        return h;
      }
      arr.sort(function (a, b) { return (a.mt - b.mt) || (a.g - b.g) || (hint(a.s) - hint(b.s)) || (a.idx - b.idx); });
      return arr.map(function (x) { return x.s; });
    }

    // Rank English candidates: prefer releases whose name/group tokens match the top Chinese candidates,
    // skip forced-only tracks, and slightly prefer non-SDH subtitles for on-screen display.
    function rankEnglish(subs, zhList) {
      var STOP = { srt: 1, vtt: 1, sub: 1, subs: 1, subrip: 1, eng: 1, chs: 1, cht: 1, chi: 1, zho: 1, www: 1, com: 1, net: 1, org: 1, mkv: 1, mp4: 1 };
      function tokens(s) {
        return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(function (t) { return t.length >= 3 && !STOP[t]; });
      }
      var weights = {};
      function addTokens(s, w) {
        tokens(s).forEach(function (t) { if (!(weights[t] >= w)) weights[t] = w; });
      }
      var zhW = [1.0, 0.85, 0.7, 0.6, 0.5];
      (zhList || []).slice(0, zhW.length).forEach(function (z, zi) {
        if (!z) return;
        var w = zhW[zi];
        addTokens(z.subtitleFileName || '', w);
        addTokens(z.movieReleaseName || '', w * 0.6);
        addTokens(z.releaseGroup || '', w);
      });
      var arr = [];
      (subs || []).forEach(function (s, idx) {
        if (!s || !s.url) return;
        var lang = String(s.lang || '').toLowerCase();
        if (!/^en/.test(lang)) return;
        var name = String(s.subtitleFileName || '') + ' ' + String(s.movieReleaseName || '') + ' ' + String(s.releaseGroup || '') + ' ' + String(s.releaseOther || '');
        if (/forced/i.test(name)) return;
        if (/telesync|hdts|camrip|hdcam|hd-cam/i.test(name)) return;
        var set = {};
        tokens(name).forEach(function (t) { set[t] = 1; });
        var score = 0;
        for (var t in weights) if (Object.prototype.hasOwnProperty.call(weights, t) && set[t]) score += weights[t];
        if (/web[-. ]?dl|amzn|blu[-. ]?ray|remux|bdrip/i.test(name)) score += 0.35;
        else if (/webrip/i.test(name)) score += 0.15;
        else if (/dvdrip|hdrip/i.test(name)) score -= 0.2;
        if (/(^|[^a-z])sdh([^a-z]|$)/i.test(name)) score -= 0.35;
        if (/(^|[^a-z])hi([^a-z]|$)/i.test(name)) score -= 0.1;
        arr.push({ s: s, idx: idx, score: score });
      });
      arr.sort(function (a, b) { return (b.score - a.score) || (a.idx - b.idx); });
      return arr.map(function (x) { return x.s; });
    }

    function rankScore(ali, info) {
      var s = 0;
      if (ali && ali.ok) s = 0.65 * ali.score.hit + 0.35 * ali.score.iou;
      return s + (info ? info.bonus - (info.mtFlag ? 2 : 0) - (info.sparse ? 0.2 : 0) : 0);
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
      buildVtt: buildVtt,
      combineBilingual: combineBilingual,
      rankTsdbEnglish: rankTsdbEnglish,
      tsdbFileUrl: tsdbFileUrl,
      chooseQuality: chooseQuality,
      decodeBytes: decodeBytes,
      utf8Length: utf8Length,
      hashString: hashString,
      analyzeCues: analyzeCues,
      rankChinese: rankChinese,
      rankEnglish: rankEnglish,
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
  var IS_EMBED = /(^|\.)(vidbolt\.(xyz|pro|st)|vidy\.st|vidrock\.net|vidlink\.pro|vsembed\.su|multiembed\.mov|streamingnow\.mov|stellarconductornexus\.com)$/i.test(HOST);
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
        var u = new URL(iframe.src || '', location.href);
        if (u.protocol === 'https:') return u.origin;
      } catch (e) {}
      return 'https://vidcore.to';
    }
    function playerIframe() {
      return document.querySelector('#reel-player') || document.querySelector('iframe[title^="Player for"]');
    }
    function sendMeta() {
      var iframe = playerIframe();
      var meta = readMeta();
      if (!iframe || !iframe.contentWindow || !meta) return;
      try {
        iframe.contentWindow.postMessage({ channel: CH, kind: 'meta', meta: meta }, iframeOrigin(iframe));
      } catch (e) {}
    }
    function onMsg(e) {
      var d = e.data;
      if (!d || d.channel !== CH || d.kind !== 'need-meta') return;
      var iframe = playerIframe();
      if (iframe && e.source && iframe.contentWindow && e.source !== iframe.contentWindow) return;
      sendMeta();
    }
    try { uw.addEventListener('message', onMsg); } catch (e) { window.addEventListener('message', onMsg); }
    function start() {
      var iframe = playerIframe();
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

    // Download up to maxN English reference candidates (in parallel). The subtitles are used both as the
    // alignment reference for Chinese and — when the player has no native English track — as the
    // secondary subtitle imported into the player.
    async function fetchOsEnglishRefs(engList, token, maxN) {
      var picked = (engList || []).slice(0, maxN || 3);
      if (!picked.length) return [];
      var jobs = picked.map(async function (sub) {
        try {
          var res = await gmFetch(sub.url, { timeout: 20000, retries: 1 });
          var dec = Core.decodeBytes(resToArrayBuffer(res));
          var cues = Core.parseSubtitle(dec.text);
          if (cues.length >= 3) return { cues: cues, sub: sub, url: sub.url, origin: 'os' };
        } catch (e) {}
        return null;
      });
      var settled = await Promise.all(jobs);
      if (token !== state.runToken) return [];
      return settled.filter(Boolean);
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
    function isEnglishish(s) { return /^english\b/i.test(String(s || '').trim()); }
    // Find a native English track listed in the player's CC menu (imported rows are excluded).
    function pickNativeEnglish(root) {
      if (!root) return null;
      var btns = root.querySelectorAll('button.ui-language');
      var fallback = null;
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        try { if (b.closest && b.closest('.ui-import-row')) continue; } catch (e) {}
        var title = (b.getAttribute('title') || '').trim();
        var aria = (b.getAttribute('aria-label') || '').trim();
        if (!isEnglishish(title) && !isEnglishish(aria)) continue;
        if (/forced/i.test(title + ' ' + aria)) { if (!fallback) fallback = b; continue; }
        return b;
      }
      return fallback;
    }
    // Open the CC root menu and wait until the player's own track list has settled.
    async function waitForRootWithTracks() {
      var m = await goMenuRoot();
      var t0 = Date.now();
      while (Date.now() - t0 < 5000) {
        m = getMenu();
        if (!m) m = await goMenuRoot();
        if (!m) return null;
        if (pickNativeEnglish(m)) return m;
        if (!/Checking for more subtitles/i.test(m.textContent || '')) return m;
        await sleep(200);
      }
      return await goMenuRoot();
    }
    // CC root -> Customize subtitles -> Secondary language (requires a Primary track to be active).
    async function openSecondaryMenu() {
      await goMenuRoot();
      var m = getMenu();
      if (!m) return null;
      var cust = m.querySelector('button[aria-label="Customize"], button[data-open="Customize subtitles"]');
      if (!cust) return null;
      try { cust.click(); } catch (e) {}
      if (!(await waitFor(function () { return menuLabel() === 'Customize subtitles'; }, 2500))) return null;
      m = getMenu();
      if (!m) return null;
      var secBtn = m.querySelector('button[aria-label="Secondary language"]');
      if (!secBtn || secBtn.disabled) return null;
      try { secBtn.click(); } catch (e) {}
      if (!(await waitFor(function () { return menuLabel() === 'Secondary language'; }, 2500))) return null;
      return getMenu();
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
    // Select the player's own English track as the Secondary language.
    async function ensureEnglishSecondary() {
      var m = await openSecondaryMenu();
      if (!m) return false;
      if (findSecondaryEnglish(m)) { await goMenuRoot(); return true; }
      var en = m.querySelector('button[aria-label="English"]');
      if (!en) {
        var list = m.querySelectorAll('button.ui-language');
        var alt = null;
        for (var i = 0; i < list.length; i++) {
          var b = list[i];
          try { if (b.closest && b.closest('.ui-import-row')) continue; } catch (e) {}
          var t = (b.getAttribute('title') || b.getAttribute('aria-label') || '').trim();
          if (!isEnglishish(t)) continue;
          if (/forced/i.test(t)) { if (!alt) alt = b; continue; }
          en = b; break;
        }
        if (!en) en = alt;
      }
      if (!en || en.disabled) { await goMenuRoot(); return false; }
      if (en.getAttribute('aria-pressed') === 'true') { await goMenuRoot(); return true; }
      try { en.click(); } catch (e) {}
      await waitFor(function () { return !getMenu(); }, 2500);
      await sleep(250);
      await goMenuRoot();
      // verify: the root menu lists native tracks with ", in use as secondary" in aria-label
      return !!findSecondaryEnglish(getMenu());
    }

    // Inspect (and optionally activate) an imported subtitle in the Secondary slot.
    // Returns 'active' | 'inactive' | 'missing' | 'menu'.
    async function checkSecondaryImport(fileName, doSelect) {
      for (var attempt = 0; attempt < 3; attempt++) {
        var m = await openSecondaryMenu();
        if (!m) { await sleep(220); continue; }
        var found = findImportRow(m, fileName);
        if (!found) { await goMenuRoot(); return 'missing'; }
        if (found.btn.getAttribute('aria-pressed') === 'true') { await goMenuRoot(); return 'active'; }
        if (!doSelect) { await goMenuRoot(); return 'inactive'; }
        try { found.btn.click(); } catch (e) {}
        await waitFor(function () { return !getMenu(); }, 1500);
        await sleep(260);
      }
      await goMenuRoot();
      return 'menu';
    }

    // Upload an SRT file through CC root -> Upload subtitles -> Upload to [Primary|Secondary].
    async function uploadSubtitleViaMenu(fileName, srt, slot) {
      var want = slot === 'Secondary' ? 'Secondary' : 'Primary';
      await goMenuRoot();
      var root = getMenu();
      var up = root && root.querySelector('button[data-open="Upload subtitles"], button[aria-label="Upload subtitles"]');
      if (!up) throw new Error('播放器没有提供上传字幕的入口');
      try { up.click(); } catch (e) {}
      if (!(await waitFor(function () { var mm = getMenu(); return mm && mm.getAttribute('aria-label') === 'Upload subtitles'; }, 3000))) {
        throw new Error('未找到字幕上传控件');
      }
      var m = getMenu();
      var grp = m && m.querySelector('[role="group"][aria-label="Upload to"]');
      if (grp) {
        var btns = grp.querySelectorAll('button');
        for (var i = 0; i < btns.length; i++) {
          if ((btns[i].textContent || '').trim().toLowerCase() === want.toLowerCase()) {
            if (btns[i].getAttribute('aria-pressed') !== 'true') { try { btns[i].click(); } catch (e) {} await sleep(300); }
            break;
          }
        }
      }
      if (want === 'Secondary') {
        await waitFor(function () {
          var mm = getMenu();
          return !mm || mm.querySelector('input[type=file][aria-label="Subtitle file"]') || /Choose primary subtitles first/i.test(mm.textContent || '');
        }, 1500);
        var mChk = getMenu();
        if (mChk && /Choose primary subtitles first/i.test(mChk.textContent || '')) {
          throw new Error('需要先导入中文字幕才能上传英文字幕');
        }
      }
      var mm1 = getMenu();
      var inp = mm1 && mm1.querySelector('input[type=file][aria-label="Subtitle file"]');
      if (!inp) throw new Error('未找到字幕上传控件');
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
    }

    async function applyToPlayer(fileName, srt, opts) {
      opts = opts || {};
      var token = opts.token;
      var api = { already: false, uploaded: false, english: 'none', enReused: false, enUploaded: false, enError: '' };
      var ready = await waitFor(ccButton, 15000, 200);
      if (!ready) throw new Error('播放器界面尚未就绪，请稍后重试');
      if (token !== state.runToken) return api;
      var root = await waitForRootWithTracks();
      if (!root) throw new Error('无法打开播放器的字幕菜单');
      if (token !== state.runToken) return api;

      var hasNativeEn = !!pickNativeEnglish(root);
      var already = false;
      if (!opts.force) {
        var existing = findImportRow(root, fileName);
        if (existing && existing.btn.getAttribute('aria-pressed') === 'true') already = true;
      }
      if (already) {
        api.already = true;
      } else {
        await uploadSubtitleViaMenu(fileName, srt, 'Primary');
        api.uploaded = true;
        var okPrimary = await ensureImportedPrimary(fileName);
        if (!okPrimary) throw new Error('字幕上传后没有在播放器中生效');
      }
      if (token !== state.runToken) return api;

      // English subtitles: use the player's native English track when there is one;
      // otherwise import the downloaded (aligned) English SRT into the Secondary slot.
      var nativeOk = false;
      if (hasNativeEn) {
        try { nativeOk = await ensureEnglishSecondary(); } catch (e) { nativeOk = false; }
      }
      if (nativeOk) {
        api.english = 'native';
      } else if (opts.en && opts.en.srt) {
        try {
          var enName = opts.en.fileName;
          var st = 'missing';
          if (!opts.force) {
            st = await checkSecondaryImport(enName, false);
            if (st === 'inactive') st = await checkSecondaryImport(enName, true);
          }
          if (st === 'active') {
            api.enReused = true;
          } else {
            await uploadSubtitleViaMenu(enName, opts.en.srt, 'Secondary');
            api.enUploaded = true;
            var st2 = await checkSecondaryImport(enName, true);
            if (st2 !== 'active') throw new Error('英文字幕上传后没有在播放器中生效');
          }
          api.english = 'imported';
        } catch (e) {
          api.english = 'none';
          api.enError = (e && e.message) ? e.message : String(e);
        }
      }
      if (token !== state.runToken) return api;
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

        // Look for the player's native English subtitles and, in parallel, download OpenSubtitles
        // English candidates (reference for alignment, and the Secondary track when the player has no English track).
        var nativeRefPromise = (async function () {
          try { return await fetchNativeEnglish(token); } catch (e) { return null; }
        })();
        var osRefsPromise = (async function () {
          try {
            var enList = Core.rankEnglish(subs, zhList);
            return await fetchOsEnglishRefs(enList, token, 3);
          } catch (e) { return []; }
        })();

        var maxCand = Math.min(zhList.length, 8);
        var refs = [], refResolved = false;
        var bestAligned = null, bestFallback = null, evaluated = 0;
        var suspectCount = 0;
        var video = document.querySelector('video');
        var videoDuration = video && isFinite(video.duration) ? video.duration : 0;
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
          var candidateName = [cand.subtitleFileName, cand.releaseGroup, cand.movieReleaseName, cand.releaseOther].filter(Boolean).join(' ');
          var info = Core.analyzeCues(cues, candidateName, videoDuration);
          if (info.cjkCues < 3 || info.cjkRatio < 0.3) continue;   // not Chinese, or broken encoding
          if (info.mtFlag) suspectCount++;
          evaluated++;
          var fb = { cand: cand, cues: cues, info: info, ali: null, score: Core.rankScore(null, info) };
          if (!bestFallback || fb.score > bestFallback.score) bestFallback = fb;

          if (!refResolved) {
            setPanel('busy', '正在获取英文字幕并准备时间轴…', '');
            var nat = await nativeRefPromise;
            if (token !== state.runToken) return;
            if (nat && nat.cues && nat.cues.length >= 3) {
              refs = [{ cues: nat.cues, sub: null, origin: 'native', url: nat.url }];
            } else {
              refs = await osRefsPromise;
              if (token !== state.runToken) return;
            }
            refResolved = true;
          }
          if (refs.length) {
            setPanel('busy', '正在对齐时间轴…', cand.subtitleFileName || '');
            // Try every English reference for this Chinese candidate and keep the best alignment;
            // the reference with the best alignment wins across candidates.
            var bestForCand = null;
            for (var ridx = 0; ridx < refs.length; ridx++) {
              var ali = null;
              try { ali = Core.alignSubtitles(refs[ridx].cues, cues, {}); } catch (e) { ali = null; }
              if (ali && ali.ok && ali.score.hit >= 0.45 && ali.score.iou >= 0.2) {
                if (!bestForCand || ali.quality > bestForCand.q) bestForCand = { ali: ali, refIdx: ridx, q: ali.quality };
              }
            }
            if (bestForCand) {
              var entry = { cand: cand, cues: cues, info: info, ali: bestForCand.ali, refIdx: bestForCand.refIdx, score: Core.rankScore(bestForCand.ali, info) };
              if (!bestAligned || entry.score > bestAligned.score) bestAligned = entry;
              if (!entry.info.mtFlag && !entry.info.sparse && !entry.info.bilingual && entry.info.script !== 'traditional' && entry.score >= 0.93) break;
            }
          } else if (evaluated >= 3) {
            if (bestFallback && !bestFallback.info.mtFlag && !bestFallback.info.sparse && !bestFallback.info.bilingual && bestFallback.info.script !== 'traditional') break;
          }
        }
        if (token !== state.runToken) return;
        if (!bestAligned && !bestFallback) throw new Error('下载到的中文字幕都无法解析为有效字幕');
        // Prefer a usable, unflagged translation even if a suspicious candidate aligns better.
        if (bestAligned && bestAligned.info.mtFlag && bestFallback && !bestFallback.info.mtFlag) bestAligned = null;

        var chosen, alpha = 1, beta = 0, aligned = false, note = '';
        if (bestAligned) {
          chosen = bestAligned;
          alpha = bestAligned.ali.alpha;
          beta = bestAligned.ali.beta;
          aligned = true;
        } else {
          chosen = bestFallback;
          note = refs.length ? '未能可靠对齐时间轴，已按原始时间轴导入' : '未取得英文参考字幕，已按原始时间轴导入';
        }
        var refUsed = null;
        if (aligned && bestAligned.refIdx < refs.length) refUsed = refs[bestAligned.refIdx];
        else if (refs.length) refUsed = refs[0];

        var finalCues = Core.transformCues(chosen.cues, alpha, beta, { stripNonCjk: !!chosen.info.bilingual });
        if (!finalCues.length) throw new Error('对齐后的字幕内容为空');
        if (finalCues.length > 20000) throw new Error('生成的字幕条数超过播放器上限（20000 条）');
        var srt = Core.buildSrt(finalCues);
        if (!srt) throw new Error('生成的字幕内容为空');
        if (Core.utf8Length(srt) > 2 * 1024 * 1024) throw new Error('生成的字幕超过播放器 2 MiB 上限');
        var fileName = 'reelix-zh-' + Core.hashString(srt) + '.srt';

        // English payload: only imported into the player when it has no native English track.
        var enPayload = null;
        if (refUsed && refUsed.cues && refUsed.cues.length >= 3 && refUsed.cues.length <= 20000) {
          var enSrt = Core.buildSrt(refUsed.cues);
          if (enSrt && Core.utf8Length(enSrt) <= 2 * 1024 * 1024) {
            enPayload = { fileName: 'reelix-en-' + Core.hashString(enSrt) + '.srt', srt: enSrt, origin: refUsed.origin };
          }
        }

        setPanel('busy', '正在导入播放器…', '');
        var result = await applyToPlayer(fileName, srt, { force: force, token: token, en: enPayload });
        if (token !== state.runToken) return;

        var parts = [];
        if (chosen.info.mtFlag) parts.push('当前可用候选均疑似机翻，已降级选用；启发式检测不能确认译者来源');
        else if (suspectCount) parts.push('已避开 ' + suspectCount + ' 个疑似机翻候选');
        if (chosen.info.sparse) parts.push('中文字幕条数偏少，可能不完整');
        if (aligned) {
          var lastEnd = chosen.cues[chosen.cues.length - 1].e;
          var offA = alpha * 300 + beta - 300;
          var offB = alpha * lastEnd + beta - lastEnd;
          var line = '时间轴校正：片头 ' + fmtOff(offA) + ' → 片尾 ' + fmtOff(offB);
          if (Math.abs(alpha - 1) > 0.0002) line += '（帧率比例 ' + alpha.toFixed(5) + '）';
          parts.push(line);
        } else if (note) {
          parts.push(note);
        }
        if (result.english === 'imported') {
          if (refUsed && refUsed.origin === 'native') parts.push('英文轨：已用与视频同源的英文字幕导入为副字幕');
          else parts.push(aligned ? '英文轨：已下载并导入为副字幕（中文已对齐到该英文轨）' : '英文轨：已下载并导入为副字幕');
        } else if (result.english === 'none' && !result.enError) {
          parts.push('字幕库里没有可用的英文字幕，仅显示中文');
        }
        if (result.enError) parts.push('英文字幕导入失败：' + result.enError);
        var langLabel = chosen.info.script === 'traditional' ? '繁体' : '简体';
        var reuse = result.already && result.enReused ? '，沿用已导入文件'
          : result.already ? '，中文沿用已导入文件'
          : result.enReused ? '，英文沿用已导入文件' : '';
        if (result.enError) {
          setPanel('warn', '中文字幕已就绪，但英文字幕未能导入', parts.join('；'), {
            label: '重试',
            onClick: function () { state.panelHidden = false; startJob(true); },
          });
        } else {
          var bilingual = result.english === 'native' || result.english === 'imported';
          var title = bilingual
            ? '双语字幕已就绪（' + langLabel + '中文' + (result.english === 'imported' ? ' + 英文' : '') + reuse + '）'
            : '中文字幕已就绪（' + langLabel + '，未找到英文字幕' + reuse + '）';
          setPanel(chosen.info.mtFlag || chosen.info.sparse ? 'warn' : 'ok', title, parts.join('；'));
        }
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

  // ---------------------------------------------------------------------
  //  Embed players (VidBolt / Vidy / VidLink / ...): bilingual subtitle track + speed-based quality
  // ---------------------------------------------------------------------
  function initEmbed() {
    var perf = (uw && uw.performance) || performance;
    var state = {
      meta: null, parsed: null, running: false, activeKey: null, lastDoneKey: null,
      runToken: 0, force: false, auto: true,
      panel: null, panelState: null, panelHidden: false, hideTimer: null, action: null,
      trackHash: '', trackBlobUrl: '', trackVideo: null, guardTimer: null,
      mediaUrls: [], mediaSet: new Set(), lastSpeed: 0,
      quality: { appliedKey: '', busyKey: '', info: '' },
    };
    try { state.auto = GM_getValue('rsubs:auto', true) !== false; } catch (e) {}

    function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function hostOf(u) { try { return new URL(u).hostname; } catch (e) { return '?'; } }
    function waitFor(fn, timeout, step) {
      var t0 = Date.now();
      timeout = timeout || 5000; step = step || 120;
      return (async function () {
        while (Date.now() - t0 < timeout) {
          var v;
          try { v = fn(); } catch (e) { v = null; }
          if (v) return v;
          await sleep(step);
        }
        return null;
      })();
    }
    function getVideo() {
      var list = [].slice.call(document.querySelectorAll('video'));
      if (!list.length) return null;
      list.sort(function (a, b) {
        var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        return (rb.width * rb.height) - (ra.width * ra.height);
      });
      return list[0];
    }
    function videoDuration() {
      var v = getVideo();
      return (v && isFinite(v.duration) && v.duration > 0) ? v.duration : 0;
    }

    // ---- network hooks: collect media segment URLs for bandwidth probing ----
    function noteMedia(u) {
      if (!u) return;
      var abs;
      try { abs = new URL(String(u), location.href).href; } catch (e) { return; }
      var low = abs.toLowerCase();
      if (/\.m3u8(\?|$)/.test(low)) return;
      var isSeg = /\.(m4s|ts|mp4|webm|mkv)(\?|$)/.test(low) ||
        /\/v\/main\/[^?#]+\.(png|js)(\?|$)/.test(low) ||
        /\/audio\/[^?#]+\.(js|ts|m4s)(\?|$)/.test(low) ||
        (/\.(png|js)(\?|$)/.test(low) && /(video|audio|stream|hls|seg|chunk)/.test(low));
      if (!isSeg) return;
      if (state.mediaSet.has(abs)) return;
      state.mediaSet.add(abs);
      state.mediaUrls.push(abs);
      if (state.mediaUrls.length > 24) state.mediaUrls.shift();
    }
    function hookMedia() {
      try {
        var origFetch = uw.fetch;
        if (typeof origFetch === 'function') {
          uw.fetch = function (input, init) {
            try { noteMedia(typeof input === 'string' ? input : (input && input.url) || String(input)); } catch (e) {}
            return origFetch.apply(this, arguments);
          };
        }
      } catch (e) {}
      try {
        var X = uw.XMLHttpRequest;
        if (X && X.prototype && X.prototype.open) {
          var origOpen = X.prototype.open;
          X.prototype.open = function (method, url) {
            try { noteMedia(String(url)); } catch (e) {}
            return origOpen.apply(this, arguments);
          };
        }
      } catch (e) {}
    }
    function listMediaCandidates() {
      var out = [], seen = new Set();
      function add(u) {
        if (!u || seen.has(u)) return;
        var low = u.toLowerCase();
        if (/\.m3u8(\?|$)/.test(low)) return;
        seen.add(u); out.push(u);
      }
      for (var i = state.mediaUrls.length - 1; i >= 0; i--) add(state.mediaUrls[i]);
      try {
        var ents = perf.getEntriesByType('resource');
        for (var j = ents.length - 1; j >= 0; j--) {
          var n = ents[j].name || '';
          var ln = n.toLowerCase();
          if (/\.(m4s|ts|mp4|webm)(\?|$)/.test(ln) || /\/v\/main\/[^?#]+\.(png|js)(\?|$)/.test(ln) || /\/audio\/[^?#]+\.(js|ts|m4s)(\?|$)/.test(ln)) add(n);
        }
      } catch (e) {}
      // prefer video-ish, larger segments over audio
      out.sort(function (a, b) {
        var sa = /video|\/v\/main\//i.test(a) ? 0 : 1, sb = /video|\/v\/main\//i.test(b) ? 0 : 1;
        return sa - sb;
      });
      return out.slice(0, 4);
    }
    function probeSegment(url, timeoutMs) {
      return new Promise(function (resolve) {
        var ctl = null;
        try { ctl = new AbortController(); } catch (e) {}
        var done = false;
        function finish(v) { if (done) return; done = true; resolve(v); }
        var timer = setTimeout(function () { try { ctl && ctl.abort(); } catch (e) {} finish(null); }, timeoutMs || 4500);
        var t0 = 0, bytes = 0;
        (async function () {
          try {
            t0 = performance.now();
            var init = { headers: { Range: 'bytes=0-524287' }, cache: 'no-store', credentials: 'omit' };
            if (ctl) init.signal = ctl.signal;
            var res = await fetch(url, init);
            if (!res.ok && res.status !== 206) { clearTimeout(timer); finish(null); return; }
            var reader = (res.body && res.body.getReader) ? res.body.getReader() : null;
            if (reader) {
              while (bytes < 524288) {
                var step = await reader.read();
                if (step.done) break;
                if (step.value && step.value.byteLength) bytes += step.value.byteLength;
              }
              try { reader.cancel(); } catch (e) {}
            } else {
              var ab = await res.arrayBuffer();
              bytes = ab.byteLength || 0;
            }
            var ms = performance.now() - t0;
            clearTimeout(timer);
            if (bytes < 20000 || ms < 1) { finish(null); return; }
            finish({ bytes: bytes, ms: ms, mbps: bytes * 8 / ms / 1000 });
          } catch (e) { clearTimeout(timer); finish(null); }
        })();
      });
    }
    function gmProbeSegment(url, timeoutMs) {
      return new Promise(function (resolve) {
        var done = false, handle = null, t0 = 0, bytes = 0;
        function finish(v) { if (done) return; done = true; resolve(v); }
        var timer = setTimeout(function () { try { handle && handle.abort && handle.abort(); } catch (e) {} finish(null); }, timeoutMs || 5000);
        try {
          t0 = performance.now();
          handle = GM_xmlhttpRequest({
            method: 'GET', url: url, headers: { Range: 'bytes=0-524287' }, responseType: 'arraybuffer', timeout: timeoutMs || 5000,
            onprogress: function (res) {
              bytes = Math.max(bytes, +res.loaded || 0);
              if (bytes >= 524288) {
                try { handle && handle.abort && handle.abort(); } catch (e) {}
                clearTimeout(timer);
                var ms = performance.now() - t0;
                finish(ms > 1 ? { bytes: bytes, ms: ms, mbps: bytes * 8 / ms / 1000 } : null);
              }
            },
            onload: function (res) {
              clearTimeout(timer);
              var n = (res && res.response && res.response.byteLength) || bytes;
              var ms = performance.now() - t0;
              finish(n > 20000 && ms > 1 ? { bytes: n, ms: ms, mbps: n * 8 / ms / 1000 } : null);
            },
            onerror: function () { clearTimeout(timer); finish(null); },
            ontimeout: function () { clearTimeout(timer); finish(null); },
          });
        } catch (e) { clearTimeout(timer); finish(null); }
      });
    }
    async function measureSpeed(token) {
      var cands = listMediaCandidates();
      for (var i = 0; i < cands.length && i < 3; i++) {
        if (token !== state.runToken) return 0;
        var r = await probeSegment(cands[i], 4500);
        if (!r) r = await gmProbeSegment(cands[i], 5000);
        if (r && r.bytes >= 40000 && r.ms >= 20 && r.mbps > 0.05 && r.mbps < 2500) {
          state.lastSpeed = r.mbps;
          return r.mbps;
        }
      }
      try {
        var c = navigator.connection;
        if (c && +c.downlink > 0) { state.lastSpeed = +c.downlink; return +c.downlink; }
      } catch (e) {}
      state.lastSpeed = 0;
      return 0;
    }

    // ---- player-specific quality menus ----
    function closeVbPanel() {
      var sc = document.querySelector('.vb-scrim');
      if (sc) { try { sc.click(); } catch (e) {} }
    }
    function cleanVbLabel(b) {
      var lab = b.querySelector('.vb-label');
      if (!lab) return (b.textContent || '').replace(/\s+/g, ' ').trim();
      var txt = '';
      for (var i = 0; i < lab.childNodes.length; i++) {
        var n = lab.childNodes[i];
        if (n.nodeType === 3) txt += n.nodeValue;
      }
      return txt.replace(/\s+/g, ' ').trim();
    }
    function findVbQualityState() {
      var panels = document.querySelectorAll('.vb-panel[aria-label="Quality and server"]');
      for (var i = 0; i < panels.length; i++) {
        var panel = panels[i];
        if (!panel.offsetParent && !panel.getClientRects().length) continue;
        var col = panel.querySelector('.vb-col');
        var items = col ? [].slice.call(col.querySelectorAll('button.vb-item')) : [];
        if (items.length) {
          return items.map(function (b) {
            return { el: b, label: cleanVbLabel(b), checked: b.getAttribute('aria-checked') === 'true' };
          });
        }
      }
      return null;
    }
    async function vidboltQualityItems() {
      var items = findVbQualityState();
      if (items) return items;
      var btn = document.querySelector('button[aria-label="Quality and server"]');
      if (!btn) return null;
      try { btn.click(); } catch (e) {}
      await waitFor(function () { return findVbQualityState(); }, 1800, 120);
      return findVbQualityState();
    }
    async function applyVidboltQuality(speed, token) {
      var items = await vidboltQualityItems();
      if (!items || !items.length) return null;
      var labels = items.map(function (x) { return x.label; });
      var target = Core.chooseQuality(speed, labels);
      if (target) {
        var it = items.filter(function (x) { return x.label.toLowerCase() === target.toLowerCase(); })[0];
        if (it && !it.checked) { try { it.el.click(); } catch (e) {} await sleep(500); }
      }
      var now = await vidboltQualityItems();
      var chosen = now && now.filter(function (x) { return x.checked; })[0];
      closeVbPanel();
      return { label: chosen ? chosen.label : (target || '自动'), items: labels };
    }
    // generic text-menu quality helper used by Vidy / VidLink-style players
    function textQualityItems() {
      var out = [];
      var els = document.querySelectorAll('button,[role="menuitemradio"],[role="option"]');
      for (var i = 0; i < els.length; i++) {
        var b = els[i];
        var txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
        if (/^Quality/i.test(txt)) continue;
        var m = txt.match(/^(Auto|4K|\d{3,4}p)(?:\s|$)/i);
        if (!m) continue;
        var label = m[1];
        if (/^\d{3,4}p$/i.test(label)) label = label.toLowerCase();
        if (label.toLowerCase() === 'auto') label = 'Auto';
        if (label.toLowerCase() === '4k') label = '4K';
        // avoid nested duplicate wrappers: keep the element whose own text is just the label-ish
        out.push({ el: b, label: label, text: txt.slice(0, 40), checked: b.getAttribute('aria-checked') === 'true' || b.getAttribute('aria-pressed') === 'true' || /\b(selected|active|is-active)\b/.test(String(b.className || '')) });
      }
      // dedupe labels
      var seen = {}, uniq = [];
      for (var j = 0; j < out.length; j++) { if (!seen[out[j].label]) { seen[out[j].label] = 1; uniq.push(out[j]); } }
      return uniq;
    }
    async function applyTextQuality(speed, token, openerRe) {
      var items = textQualityItems();
      var opener = null;
      var btns = document.querySelectorAll('button,[role="button"]');
      for (var i = 0; i < btns.length; i++) {
        var t = (btns[i].textContent || '').replace(/\s+/g, ' ').trim();
        if (openerRe.test(t) && !/^(Auto|4K|\d{3,4}p)(?:\s|$)/i.test(t)) { opener = btns[i]; break; }
      }
      // open quality submenu if labels are not visible/present yet
      if ((!items.length || items.every(function (x) { var r = x.el.getBoundingClientRect(); return !r.width || !r.height; })) && opener) {
        try { opener.click(); } catch (e) {}
        await sleep(450);
        items = textQualityItems();
      }
      if (!items.length) return null;
      var labels = items.map(function (x) { return x.label; });
      var target = Core.chooseQuality(speed, labels);
      if (!target) { try { opener && opener.click(); } catch (e) {} return null; }
      var pick = items.filter(function (x) { return x.label.toLowerCase() === target.toLowerCase(); })[0];
      if (!pick) return null;
      var picked = false;
      if (!pick.checked) {
        try { pick.el.click(); picked = true; } catch (e) {}
        await sleep(500);
      }
      // close menu if it is still open
      try { if (opener) opener.click(); } catch (e) {}
      return { label: target, items: labels, picked: picked };
    }

    // ---- embed subtitle track ----
    function cleanupEmbedTrack() {
      var old = document.getElementById('reelix-embed-track');
      if (old && old.parentNode) { try { old.parentNode.removeChild(old); } catch (e) {} }
      if (state.trackBlobUrl) { try { URL.revokeObjectURL(state.trackBlobUrl); } catch (e) {} state.trackBlobUrl = ''; }
      state.trackHash = '';
    }
    function ensureTrackGuard() {
      if (state.guardTimer) return;
      state.guardTimer = setInterval(function () {
        var trEl = document.getElementById('reelix-embed-track');
        if (!trEl || !state.trackHash) return;
        var v = getVideo();
        if (v && trEl.parentNode !== v) {
          try { for (var i = 0; i < v.textTracks.length; i++) if (v.textTracks[i].mode === 'showing') v.textTracks[i].mode = 'disabled'; } catch (e) {}
          try { v.appendChild(trEl); } catch (e) {}
        }
        if (!trEl.track) return;
        try {
          if (trEl.track.mode !== 'showing') trEl.track.mode = 'showing';
          if (v) {
            for (var j = 0; j < v.textTracks.length; j++) {
              var t = v.textTracks[j];
              if (t !== trEl.track && t.mode === 'showing') t.mode = 'disabled';
            }
          }
        } catch (e) {}
      }, 700);
    }
    async function applyEmbedSubtitle(vtt, fileName, token, force) {
      var api = { already: false, uploaded: false };
      var video = await waitFor(getVideo, 15000, 200);
      if (!video) throw new Error('播放器里还没有出现视频元素');
      if (token !== state.runToken) return api;
      var existing = document.getElementById('reelix-embed-track');
      if (!force && state.trackHash === fileName && existing && existing.parentNode) {
        api.already = true;
        if (existing.track) { try { existing.track.mode = 'showing'; } catch (e) {} }
        return api;
      }
      cleanupEmbedTrack();
      try {
        for (var i = 0; i < video.textTracks.length; i++) if (video.textTracks[i].mode === 'showing') video.textTracks[i].mode = 'disabled';
      } catch (e) {}
      var blob = new Blob([vtt], { type: 'text/vtt' });
      state.trackBlobUrl = URL.createObjectURL(blob);
      var tr = document.createElement('track');
      tr.id = 'reelix-embed-track';
      tr.kind = 'subtitles';
      tr.label = 'Reelix 中英双语';
      tr.srclang = 'zh';
      tr.default = true;
      tr.src = state.trackBlobUrl;
      video.appendChild(tr);
      await sleep(120);
      try { tr.track.mode = 'showing'; } catch (e) {}
      var ok = await waitFor(function () {
        try { return tr.track && tr.track.cues && tr.track.cues.length > 0; } catch (e) { return false; }
      }, 8000, 150);
      if (!ok) throw new Error('双语字幕轨加载失败');
      try { tr.track.mode = 'showing'; } catch (e) {}
      state.trackHash = fileName;
      state.trackVideo = video;
      api.uploaded = true;
      ensureTrackGuard();
      return api;
    }

    // ---- GM helpers ----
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
              onabort: function () { if (finished) return; finished = true; reject(new Error('请求被取消 @ ' + hostOf(url))); },
            });
          } catch (e) { if (!finished) { finished = true; reject(e); } }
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

    // ---- metadata ----
    function parseEmbedLocation() {
      var p = location.pathname || '';
      var m = p.match(/\/(?:embed\/)?movie\/(\d+)/i);
      if (m) return { type: 'movie', id: m[1], season: '', episode: '', key: 'movie:' + m[1] };
      m = p.match(/\/(?:embed\/)?tv\/(\d+)\/(\d+)\/(\d+)/i);
      if (m) return { type: 'tv', id: m[1], season: m[2], episode: m[3], key: 'tv:' + m[1] + ':' + m[2] + ':' + m[3] };
      try {
        var sp = new URLSearchParams(location.search || '');
        var vid = sp.get('video_id') || sp.get('tmdb') || sp.get('id') || '';
        var isTmdb = sp.get('tmdb') === '1' || sp.has('video_id');
        if (vid && /^\d+$/.test(vid) && isTmdb) {
          var s = sp.get('season') || sp.get('s') || '', e = sp.get('episode') || sp.get('e') || '';
          if (s && e) return { type: 'tv', id: vid, season: String(s), episode: String(e), key: 'tv:' + vid + ':' + s + ':' + e };
          return { type: 'movie', id: vid, season: '', episode: '', key: 'movie:' + vid };
        }
      } catch (e) {}
      return null;
    }
    function normalizeMeta(m) {
      if (!m) return null;
      var type = String(m.type || '').toLowerCase();
      var id = String(m.tmdbId || m.id || '');
      if (!type || !id) return null;
      return { type: type, tmdbId: id, title: String(m.title || ''), year: String(m.year || ''), season: String(m.season || ''), episode: String(m.episode || ''), episodeTitle: String(m.episodeTitle || '') };
    }
    function locFromMeta(m) {
      if (!m) return null;
      if (m.type === 'tv' && m.season && m.episode) return { type: 'tv', id: m.tmdbId, season: m.season, episode: m.episode, key: 'tv:' + m.tmdbId + ':' + m.season + ':' + m.episode };
      return { type: m.type, id: m.tmdbId, season: m.season || '', episode: m.episode || '', key: m.type + ':' + m.tmdbId };
    }
    function metaMatches(loc) {
      return !!(state.meta && loc && state.meta.type === loc.type && state.meta.tmdbId === loc.id);
    }
    function requestMeta() {
      try { if (window.parent && window.parent !== window) window.parent.postMessage({ channel: CH, kind: 'need-meta', key: state.parsed && state.parsed.key }, '*'); } catch (e) {}
    }
    function onPageMessage(e) {
      var d = e && e.data;
      if (!d || d.channel !== CH) return;
      var origin = String((e && e.origin) || '');
      if (!/^https:\/\/([a-z0-9-]+\.)?reelix\.ac$/i.test(origin)) return;
      if (d.kind !== 'meta' || !d.meta) return;
      var m = normalizeMeta(d.meta);
      if (!m) return;
      state.meta = m;
      if (!state.parsed) state.parsed = locFromMeta(m);
      if (state.parsed && state.auto && state.lastDoneKey !== state.parsed.key && !state.running) startJob(false);
    }
    function loadImdbMap() { var map = null; try { map = GM_getValue('rsubs:imdbMap', null); } catch (e) {} return (map && typeof map === 'object') ? map : {}; }
    function saveImdbMap(map) { try { GM_setValue('rsubs:imdbMap', map); } catch (e) {} }
    async function wikidataImdb(loc) {
      var prop = loc.type === 'movie' ? 'P4947' : 'P4983';
      var q = 'SELECT ?imdb WHERE { ?item wdt:' + prop + ' "' + loc.id + '". ?item wdt:P345 ?imdb. }';
      var url = 'https://query.wikidata.org/sparql?query=' + encodeURIComponent(q) + '&format=json';
      var res = await gmFetch(url, { binary: false, timeout: 9000, retries: 0, headers: { Accept: 'application/sparql-results+json', 'User-Agent': 'ReelixBilingualSubs/1.2 (Tampermonkey userscript)' } });
      var data = JSON.parse(resToText(res));
      var b = (data && data.results && data.results.bindings) || [];
      for (var i = 0; i < b.length; i++) { var v = b[i] && b[i].imdb && b[i].imdb.value; if (/^tt\d{5,}$/.test(v || '')) return v; }
      return null;
    }
    function normTitle(s) { return String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
    async function imdbSuggest(title, year, type) {
      var clean = String(title || '').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) return null;
      var queries = [clean]; if (year) queries.push(clean + ' ' + year);
      var nt = normTitle(title), wantSeries = type === 'tv';
      for (var qi = 0; qi < queries.length; qi++) {
        var url = 'https://v3.sg.media-imdb.com/suggestion/x/' + encodeURIComponent(queries[qi]) + '.json';
        var data;
        try { var res = await gmFetch(url, { binary: false, timeout: 9000, retries: 0, headers: { Accept: 'application/json' } }); data = JSON.parse(resToText(res)); } catch (e) { continue; }
        var list = ((data && data.d) || []).filter(function (x) { return x && /^tt\d+$/.test(x.id || ''); });
        var best = null, bestScore = -1;
        for (var i = 0; i < list.length; i++) {
          var x = list[i], nl = normTitle(x.l || '');
          if (!nl) continue;
          var ts = nl === nt ? 100 : (nl.indexOf(nt) >= 0 || nt.indexOf(nl) >= 0) ? 40 : 0;
          if (!ts) continue;
          var q = String(x.qid || x.q || '').toLowerCase();
          var isSeries = /tvseries|tvminiseries|tvspecial/.test(q) || /tv series|tv mini/.test(q);
          var isMovie = /movie|short/.test(q) || /movie|short/.test(q);
          if (wantSeries ? !isSeries : !isMovie) { if (!(nl === nt && !q)) continue; }
          var score = ts + ((wantSeries ? isSeries : isMovie) ? 50 : 0);
          if (x.y && year) { var dy = Math.abs(+x.y - +year); score += dy === 0 ? 40 : dy <= 1 ? 25 : dy <= 2 ? 10 : -dy * 3; }
          if (score > bestScore) { bestScore = score; best = x; }
        }
        if (best && bestScore >= 100) return best.id;
      }
      return null;
    }
    async function resolveImdb(loc, meta) {
      var cacheKey = loc.type + ':' + loc.id;
      var map = loadImdbMap(), hit = map[cacheKey];
      if (hit && hit.imdb && /^tt\d+$/.test(hit.imdb) && Date.now() - (hit.t || 0) < 30 * 864e5) return hit.imdb;
      var imdb = null;
      try { imdb = await wikidataImdb(loc); } catch (e) {}
      if (!imdb && meta && meta.title) { try { imdb = await imdbSuggest(meta.title, meta.year, loc.type); } catch (e) {} }
      if (imdb) { map[cacheKey] = { imdb: imdb, t: Date.now() }; saveImdbMap(map); }
      return imdb;
    }

    // ---- subtitle sources for embed ----
    async function fetchOsList(imdb, loc) {
      var id = loc.type === 'movie' ? imdb : (imdb + ':' + loc.season + ':' + loc.episode);
      var kind = loc.type === 'movie' ? 'movie' : 'series';
      var url = 'https://opensubtitles-v3.strem.io/subtitles/' + kind + '/' + id + '.json';
      var res = await gmFetch(url, { binary: false, timeout: 15000, retries: 1, headers: { Accept: 'application/json' } });
      var data;
      try { data = JSON.parse(resToText(res)); } catch (e) { throw new Error('字幕接口返回了无法解析的数据'); }
      return (data && Array.isArray(data.subtitles)) ? data.subtitles : [];
    }
    async function fetchTsdbItems(loc, lang) {
      var bn = loc.type === 'movie' ? ('movie/' + loc.id) : ('tv/' + loc.id + '/season/' + loc.season + '/episode/' + loc.episode);
      var url = 'https://api.thesubtitledb.org/v1/by-tmdb/' + bn + '?limit=100&lang=' + encodeURIComponent(lang);
      var res = await gmFetch(url, { binary: false, timeout: 12000, retries: 1, headers: { Accept: 'application/json' } });
      var data = JSON.parse(resToText(res));
      return (data && data.subtitles && Array.isArray(data.subtitles.items)) ? data.subtitles.items : [];
    }
    async function fetchTsdbEnglishRefs(loc, token, waitMs) {
      var dur = videoDuration();
      if (!dur && waitMs > 0) {
        var t0 = Date.now();
        while (Date.now() - t0 < waitMs && token === state.runToken) {
          dur = videoDuration();
          if (dur) break;
          await sleep(200);
        }
      }
      if (token !== state.runToken) return [];
      var items = [];
      try { items = await fetchTsdbItems(loc, 'en'); } catch (e) { items = []; }
      if (token !== state.runToken) return [];
      var ranked = Core.rankTsdbEnglish(items, dur).slice(0, 3);
      var jobs = ranked.map(async function (item) {
        try {
          var u = Core.tsdbFileUrl(item);
          var res = await gmFetch(u, { timeout: 20000, retries: 1 });
          var dec = Core.decodeBytes(resToArrayBuffer(res));
          var cues = Core.parseSubtitle(dec.text);
          if (cues.length >= 3) return { cues: cues, sub: item, url: u, origin: 'tsdb' };
        } catch (e) {}
        return null;
      });
      var settled = await Promise.all(jobs);
      if (token !== state.runToken) return [];
      return settled.filter(Boolean);
    }
    async function fetchOsEnglishRefs(engList, token, maxN) {
      var picked = (engList || []).slice(0, maxN || 3);
      if (!picked.length) return [];
      var jobs = picked.map(async function (sub) {
        try {
          var res = await gmFetch(sub.url, { timeout: 20000, retries: 1 });
          var dec = Core.decodeBytes(resToArrayBuffer(res));
          var cues = Core.parseSubtitle(dec.text);
          if (cues.length >= 3) return { cues: cues, sub: sub, url: sub.url, origin: 'os' };
        } catch (e) {}
        return null;
      });
      var settled = await Promise.all(jobs);
      if (token !== state.runToken) return [];
      return settled.filter(Boolean);
    }

    // ---- panel ----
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
      '#reelix-subs-panel .rs-detail{margin-top:4px;color:#b9c2cc;font-size:12px;word-break:break-word}',
      '#reelix-subs-panel .rs-foot{margin-top:8px}',
      '#reelix-subs-panel .rs-btn{background:#2b6cb0;color:#fff;border:0;border-radius:6px;padding:4px 12px;font-size:12px;cursor:pointer}',
      '@keyframes rs-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}',
      'video::cue{background:rgba(0,0,0,.72);color:#fff;font-family:"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;font-weight:600;text-shadow:0 1px 2px rgba(0,0,0,.9)}',
    ].join('\n');
    function ensurePanel() {
      if (state.panel && document.body && document.body.contains(state.panel)) return state.panel;
      if (!document.body) return null;
      var style = document.getElementById('reelix-subs-panel-style');
      if (!style) { style = document.createElement('style'); style.id = 'reelix-subs-panel-style'; style.textContent = PANEL_CSS; (document.head || document.documentElement).appendChild(style); }
      var el = document.createElement('div');
      el.id = 'reelix-subs-panel';
      el.setAttribute('role', 'status');
      el.innerHTML = '<div class="rs-head"><span class="rs-icon"></span><span class="rs-text"></span><button type="button" class="rs-close" title="隐藏" aria-label="隐藏提示">×</button></div><div class="rs-detail"></div><div class="rs-foot"><button type="button" class="rs-btn rs-action" hidden></button></div>';
      document.body.appendChild(el);
      state.panel = el;
      el.querySelector('.rs-close').addEventListener('click', function () { state.panelHidden = true; el.style.display = 'none'; });
      el.querySelector('.rs-action').addEventListener('click', function () { if (typeof state.action === 'function') { var f = state.action; state.action = null; f(); } });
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
      el.style.display = 'block'; el.style.opacity = '1';
      el.dataset.kind = s.kind;
      el.querySelector('.rs-icon').textContent = ICONS[s.kind] || '';
      el.querySelector('.rs-text').textContent = s.text || '';
      var det = el.querySelector('.rs-detail');
      var detail = s.detail || '';
      if (state.quality.info) detail += (detail ? '；' : '') + state.quality.info;
      det.textContent = detail;
      det.style.display = detail ? 'block' : 'none';
      var btn = el.querySelector('.rs-action');
      if (s.action) { btn.hidden = false; btn.textContent = s.action.label; state.action = s.action.onClick; } else { btn.hidden = true; state.action = null; }
      if (s.kind === 'ok' || s.kind === 'warn') {
        state.hideTimer = setTimeout(function () {
          if (state.panel) {
            state.panel.style.opacity = '0';
            setTimeout(function () { if (state.panel && state.panel.style.opacity === '0') state.panel.style.display = 'none'; }, 450);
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
    async function waitForBody(ms) { var t0 = Date.now(); while (!document.body && Date.now() - t0 < ms) await sleep(80); return !!document.body; }
    function hidePanelNow() { if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; } if (state.panel) { state.panel.style.display = 'none'; state.panel.style.opacity = '0'; } }
    function fmtOff(x) { return (x < 0 ? '-' : '+') + Math.abs(x).toFixed(1) + 's'; }

    // ---- auto quality ----
    async function applyAutoQuality(v, key) {
      var speed = await measureSpeed(state.runToken);
      var host = (location.hostname || '').toLowerCase();
      var res = null;
      if (/(^|\.)vidbolt\.(xyz|pro|st)$/i.test(host)) res = await applyVidboltQuality(speed, state.runToken);
      else if (/(^|\.)vidy\.st$/i.test(host)) res = await applyTextQuality(speed, state.runToken, /^Quality(\s|$)/i);
      else if (/(^|\.)vidlink\.pro$/i.test(host)) res = await applyTextQuality(speed, state.runToken, /^Quality/i);
      if (!res || !res.label) { state.quality.info = '画质：由播放器自动调节'; state.quality.appliedKey = key; renderPanel(); return; }
      var spd = speed > 0 ? ('实测 ' + (speed >= 10 ? speed.toFixed(0) : speed.toFixed(1)) + ' Mbps') : '测速不可用';
      state.quality.info = '画质：' + res.label + '（' + spd + '）';
      state.quality.appliedKey = key;
      renderPanel();
    }
    function startQualityMonitor() {
      setInterval(function () {
        var v = getVideo();
        if (!v || v.paused || v.readyState < 2 || !state.parsed) return;
        var key = state.parsed.key + '|' + (Math.round(v.duration || 0));
        if (state.quality.appliedKey === key || state.quality.busyKey === key) return;
        state.quality.busyKey = key;
        applyAutoQuality(v, key).catch(function () {}).then(function () { if (state.quality.busyKey === key) state.quality.busyKey = ''; });
      }, 1500);
    }

    // ---- main job ----
    async function runEmbedJob(loc) {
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
          for (var wi = 0; wi < 5 && token === state.runToken && !metaMatches(loc); wi++) { requestMeta(); await sleep(320); }
        }
        if (token !== state.runToken) return;
        var meta = metaMatches(loc) ? state.meta : null;

        var imdb = await resolveImdb(loc, meta);
        if (token !== state.runToken) return;
        if (!imdb) throw new Error('无法识别这部影片的 IMDb 编号，暂时无法匹配字幕');

        setPanel('busy', '正在搜索中文字幕…', 'IMDb ' + imdb);
        var subs = await fetchOsList(imdb, loc);
        if (token !== state.runToken) return;
        var zhList = Core.rankChinese(subs);
        if (!zhList.length) throw new Error('字幕库里暂时没有这部影片的中文字幕');

        var refsPromise = (async function () {
          try { return await fetchTsdbEnglishRefs(loc, token, 2200); } catch (e) { return []; }
        })();

        var maxCand = Math.min(zhList.length, 8);
        var refs = [], refResolved = false;
        var bestAligned = null, bestFallback = null, evaluated = 0, suspectCount = 0;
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
          var cname = [cand.subtitleFileName, cand.releaseGroup, cand.movieReleaseName, cand.releaseOther].filter(Boolean).join(' ');
          var info = Core.analyzeCues(cues, cname, videoDuration());
          if (info.cjkCues < 3 || info.cjkRatio < 0.3) continue;
          if (info.mtFlag) suspectCount++;
          evaluated++;
          var fb = { cand: cand, cues: cues, info: info, ali: null, score: Core.rankScore(null, info) };
          if (!bestFallback || fb.score > bestFallback.score) bestFallback = fb;
          if (!refResolved) {
            setPanel('busy', '正在获取英文参考字幕…', '');
            refs = await refsPromise;
            if (token !== state.runToken) return;
            if (!refs || !refs.length) {
              try { refs = await fetchOsEnglishRefs(Core.rankEnglish(subs, zhList), token, 3); } catch (e) { refs = []; }
            }
            refResolved = true;
            if (token !== state.runToken) return;
          }
          if (refs.length) {
            setPanel('busy', '正在对齐时间轴…', cand.subtitleFileName || '');
            var bestForCand = null;
            for (var ridx = 0; ridx < refs.length; ridx++) {
              var ali = null;
              try { ali = Core.alignSubtitles(refs[ridx].cues, cues, {}); } catch (e) { ali = null; }
              if (ali && ali.ok && ali.score.hit >= 0.45 && ali.score.iou >= 0.2) {
                if (!bestForCand || ali.quality > bestForCand.q) bestForCand = { ali: ali, refIdx: ridx, q: ali.quality };
              }
            }
            if (bestForCand) {
              var entry = { cand: cand, cues: cues, info: info, ali: bestForCand.ali, refIdx: bestForCand.refIdx, score: Core.rankScore(bestForCand.ali, info) };
              if (!bestAligned || entry.score > bestAligned.score) bestAligned = entry;
              if (!entry.info.mtFlag && !entry.info.sparse && !entry.info.bilingual && entry.info.script !== 'traditional' && entry.score >= 0.93) break;
            }
          } else if (evaluated >= 3) {
            if (bestFallback && !bestFallback.info.mtFlag && !bestFallback.info.sparse && !bestFallback.info.bilingual && bestFallback.info.script !== 'traditional') break;
          }
        }
        if (token !== state.runToken) return;
        if (!bestAligned && !bestFallback) throw new Error('下载到的中文字幕都无法解析为有效字幕');
        if (bestAligned && bestAligned.info.mtFlag && bestFallback && !bestFallback.info.mtFlag) bestAligned = null;

        var chosen, alpha = 1, beta = 0, aligned = false, note = '';
        if (bestAligned) {
          chosen = bestAligned; alpha = bestAligned.ali.alpha; beta = bestAligned.ali.beta; aligned = true;
        } else {
          chosen = bestFallback;
          note = refs.length ? '未能可靠对齐时间轴，已按原始时间轴导入' : '未取得英文参考字幕，已按原始时间轴导入';
        }
        var refUsed = null;
        if (aligned && refs[bestAligned.refIdx]) refUsed = refs[bestAligned.refIdx];
        else if (refs.length) refUsed = refs[0];

        var finalZh = Core.transformCues(chosen.cues, alpha, beta, { stripNonCjk: !!chosen.info.bilingual });
        if (!finalZh.length) throw new Error('对齐后的字幕内容为空');
        if (finalZh.length > 20000) throw new Error('生成的字幕条数超过播放器上限（20000 条）');
        var enCues = (refUsed && refUsed.cues && refUsed.cues.length <= 20000) ? refUsed.cues : [];
        var merged = Core.combineBilingual(finalZh, enCues);
        var vtt = Core.buildVtt(merged);
        if (!vtt || !merged.length) throw new Error('生成的字幕内容为空');
        if (Core.utf8Length(vtt) > 4 * 1024 * 1024) throw new Error('生成的字幕超过 4 MiB 上限');
        var fileName = 'reelix-bi-' + Core.hashString(vtt) + '.vtt';

        setPanel('busy', '正在挂载双语字幕轨…', '');
        var result = await applyEmbedSubtitle(vtt, fileName, token, force);
        if (token !== state.runToken) return;

        var parts = [];
        if (chosen.info.mtFlag) parts.push('当前可用候选均疑似机翻，已降级选用；启发式检测不能确认译者来源');
        else if (suspectCount) parts.push('已避开 ' + suspectCount + ' 个疑似机翻候选');
        if (chosen.info.sparse) parts.push('中文字幕条数偏少，可能不完整');
        if (aligned) {
          var lastEnd = chosen.cues[chosen.cues.length - 1].e;
          var offA = alpha * 300 + beta - 300, offB = alpha * lastEnd + beta - lastEnd;
          var line = '时间轴校正：片头 ' + fmtOff(offA) + ' → 片尾 ' + fmtOff(offB);
          if (Math.abs(alpha - 1) > 0.0002) line += '（帧率比例 ' + alpha.toFixed(5) + '）';
          parts.push(line);
        } else if (note) parts.push(note);
        if (enCues.length) {
          parts.push(refUsed && refUsed.origin === 'tsdb' ? '英文轨：已采用播放器同源字幕库英文轨，中英双语同屏' : '英文轨：已下载英文字幕，中英双语同屏');
        } else {
          parts.push('未取得英文字幕，仅显示中文');
        }
        var langLabel = chosen.info.script === 'traditional' ? '繁体' : '简体';
        var title = enCues.length
          ? '双语字幕已就绪（' + langLabel + '中文 + 英文' + (result.already ? '，沿用已挂载字幕' : '') + '）'
          : '中文字幕已就绪（' + langLabel + (result.already ? '，沿用已挂载字幕' : '') + '）';
        setPanel(chosen.info.mtFlag || chosen.info.sparse || !enCues.length ? 'warn' : 'ok', title, parts.join('；'));
        state.lastDoneKey = loc.key;
      } catch (err) {
        if (token !== state.runToken) return;
        var msg = (err && err.message) ? err.message : String(err);
        setPanel('error', '双语字幕加载失败：' + msg, 'Embed 播放器：可点击重试，或切换其他 Embed 服务器', {
          label: '重试',
          onClick: function () { state.panelHidden = false; startJob(false); },
        });
        state.lastDoneKey = loc.key;
      } finally {
        if (token === state.runToken) { state.running = false; state.activeKey = null; }
      }
    }

    function startJob(force) {
      var loc = state.parsed || locFromMeta(state.meta);
      if (!loc) return;
      state.force = !!force;
      state.panelHidden = false;
      runEmbedJob(loc);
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
        state.runToken++; state.running = false; state.activeKey = null;
        setPanel('warn', '自动双语字幕已关闭', '可在油猴菜单里重新开启', { label: '启用', onClick: enableAuto });
      } else if (state.parsed) startJob(false);
    }
    function onLocationMaybeChanged() {
      var loc = parseEmbedLocation() || locFromMeta(state.meta);
      var prevKey = state.parsed && state.parsed.key;
      var newKey = loc && loc.key;
      if (newKey === prevKey) return;
      state.runToken++;
      state.parsed = loc;
      state.running = false; state.activeKey = null; state.lastDoneKey = null; state.force = false;
      state.quality.appliedKey = ''; state.quality.info = '';
      cleanupEmbedTrack();
      if (state.hideTimer) { clearTimeout(state.hideTimer); state.hideTimer = null; }
      if (!loc) { hidePanelNow(); return; }
      requestMeta();
      if (state.auto) startJob(false);
      else setPanel('warn', '自动双语字幕已关闭', '可在油猴菜单里重新开启', { label: '启用', onClick: enableAuto });
    }

    // ---- boot ----
    hookMedia();
    try { uw.addEventListener('message', onPageMessage); } catch (e) { window.addEventListener('message', onPageMessage); }
    state.parsed = parseEmbedLocation();
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('立即重新同步双语字幕', function () { state.panelHidden = false; startJob(true); });
        GM_registerMenuCommand('关闭/开启自动双语字幕', function () { toggleAuto(); });
        GM_registerMenuCommand('清除 IMDb 映射缓存', function () {
          try { GM_deleteValue('rsubs:imdbMap'); } catch (e) {}
          setPanel('ok', '已清除 IMDb 映射缓存', '下次加载会重新查询影片编号');
        });
      }
    } catch (e) {}
    startQualityMonitor();
    requestMeta();
    if (state.parsed) startJob(false);
    else {
      var waitMetaTries = 0;
      var waitMeta = setInterval(function () {
        requestMeta();
        if (state.parsed || ++waitMetaTries > 40) clearInterval(waitMeta);
        if (state.parsed && state.auto) { clearInterval(waitMeta); startJob(false); }
      }, 500);
    }
    setInterval(onLocationMaybeChanged, 600);
  }

  // =====================================================================
  //  Entry
  // =====================================================================
  if (IS_REELIX) initReelixTop();
  else if (IS_VIDCORE) initVidcore();
  else if (IS_EMBED) initEmbed();
})();
