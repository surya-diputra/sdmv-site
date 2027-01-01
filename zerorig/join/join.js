/* ZeroRig group invite page (protocol/RIDE.md 13.8, draft). Reads the part after `#` in this browser only: nothing is sent anywhere
   (no fetch, no XHR, no beacon, no forms, no cookies, no storage, no logging), the group's name is put on the page as text only
   (never as HTML), and the invite is taken out of the address bar. The reader below follows protocol/vectors/group-invite-v1.json, as
   the iPhone's GroupInvite.swift and Android's GroupInvite.kt do. */
(function () {
  "use strict";

  var HTTPS_PREFIX = "https://sdmv.my.id/zerorig/join/#";
  var APP_PREFIX = "zerorig://join#";
  var MAX_LINK = 1024;
  // Store links, from the project's docs: the App Store page (store/social/threads-posts.md, checked 21 Dec 2026, id6847377546);
  // Google Play: the closed test's page, because com.sdmv.zerorig has no public Play page yet (404 for everybody who is not a tester, 1 Jan 2027). When the
  // app is public on Play: "https://play.google.com/store/apps/details?id=com.sdmv.zerorig" and ANDROID_TEST_ONLY = false.
  var APP_STORE = "https://apps.apple.com/app/id6847377546";
  var GOOGLE_PLAY = "https://play.google.com/apps/testing/com.sdmv.zerorig";
  var ANDROID_TEST_ONLY = true;

  // ---------------------------------------------------------------- the reader

  var STRIPPED = {};
  [0x061C, 0x200B, 0x200E, 0x200F, 0x2028, 0x2029, 0x2060, 0xFEFF].forEach(function (c) { STRIPPED[c] = true; });
  for (var c = 0x202A; c <= 0x202E; c++) STRIPPED[c] = true;
  for (c = 0x2066; c <= 0x2069; c++) STRIPPED[c] = true;
  var BLANKS = {};
  [0x20, 0xA0, 0x1680, 0x202F, 0x205F, 0x3000].forEach(function (c) { BLANKS[c] = true; });
  for (c = 0x2000; c <= 0x200A; c++) BLANKS[c] = true;

  function isB64url(ch) { return /^[A-Za-z0-9_-]$/.test(ch); }

  function decodeBinary(payload) {                      // base64url without padding -> string of bytes, or null
    if (payload.length % 4 === 1) return null;
    var s = payload.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    try { return atob(s); } catch (e) { return null; }
  }
  function decodeAscii(payload) {                       // the same, and only when every byte is ASCII (the invite's text is)
    var bin = decodeBinary(payload);
    if (bin === null) return null;
    for (var i = 0; i < bin.length; i++) if (bin.charCodeAt(i) > 0x7F) return null;
    return bin;
  }

  function percentDecode(s) {
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (ch === "%" && /^[0-9A-Fa-f]{2}$/.test(s.substr(i + 1, 2))) { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
      else bytes.push(s.charCodeAt(i) & 0x7F);          // the text is ASCII (checked), so this is the character itself
    }
    return new TextDecoder("utf-8").decode(new Uint8Array(bytes));
  }

  function cut24(s) {                                    // at most 24 UTF-8 bytes, on a character boundary
    var out = "", n = 0, cps = Array.from(s);
    for (var i = 0; i < cps.length; i++) {
      var b = new TextEncoder().encode(cps[i]).length;
      if (n + b > 24) break;
      out += cps[i]; n += b;
    }
    return out;
  }

  function cleanName(raw, code) {
    var cps = Array.from(cut24(percentDecode(raw || ""))).filter(function (ch) {
      var v = ch.codePointAt(0);
      return v >= 0x20 && !(v >= 0x7F && v <= 0x9F) && !STRIPPED[v];
    });
    while (cps.length && BLANKS[cps[0].codePointAt(0)]) cps.shift();
    while (cps.length && BLANKS[cps[cps.length - 1].codePointAt(0)]) cps.pop();
    if (cps.length) return cps.join("");
    var w = code.split("-")[0].toLowerCase();
    return w.charAt(0).toUpperCase() + w.slice(1) + " group";
  }

  function tailscale(entry) {                            // "100.64.0.1" or "100.64.0.1:47200" -> true when 100.64/10 and well formed
    var m = /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})(?::([0-9]{1,5}))?$/.exec(entry);
    if (!m) return false;
    var o = [m[1], m[2], m[3], m[4]].map(Number);
    if (o.some(function (n) { return n > 255; })) return false;
    if (!(o[0] === 100 && o[1] >= 64 && o[1] <= 127)) return false;
    if (m[5] !== undefined) { var p = Number(m[5]); if (p < 1 || p > 65535) return false; }
    return true;
  }

  // The invite's text (what is inside the link) -> { result: "valid" | "expired" | "unreadable", name }
  function readText(text, nowMs) {
    var unreadable = { result: "unreadable" };
    var fields = text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "").split(";");
    if (fields[0] !== "SDMVRIDE:1") return unreadable;
    var f = {};
    for (var i = 1; i < fields.length; i++) {
      var k = fields[i].indexOf(":");
      if (k < 1) continue;
      var tag = fields[i].slice(0, k);
      if (tag.length !== 1 || "CKNAVX".indexOf(tag) < 0) continue;
      if (Object.prototype.hasOwnProperty.call(f, tag)) return unreadable;     // a repeated known field
      f[tag] = fields[i].slice(k + 1);
    }
    var code = f.C || "", key = f.K || "";
    if (!code || !/^[A-Za-z0-9_-]{43}$/.test(key)) return unreadable;
    var kb = decodeBinary(key);
    if (kb === null || kb.length !== 32) return unreadable;
    if (f.V !== "1") return unreadable;
    if (!/^[0-9]{1,10}$/.test(f.X || "")) return unreadable;
    var hasTailscale = (f.A || "").split(",").some(function (e) { return tailscale(e.replace(/^[ \t]+|[ \t]+$/g, "")); });
    if (!hasTailscale) return unreadable;
    code = code.toUpperCase();
    var name = cleanName(f.N, code);
    if (nowMs >= Number(f.X) * 60000) return { result: "expired", name: name };
    return { result: "valid", name: name };
  }

  // A pasted message or just a link: the first link in it that still works wins, else the first expired one. -> { result, name, payload (valid only) }
  function readMessage(message, nowMs) {
    var prefixes = [HTTPS_PREFIX, APP_PREFIX], late = null;
    for (var i = 0; i < message.length; i++) {
      var p = null;
      for (var q = 0; q < prefixes.length; q++) if (message.substr(i, prefixes[q].length) === prefixes[q]) { p = prefixes[q]; break; }
      if (p === null) continue;
      var j = i + p.length;
      while (j < message.length && isB64url(message.charAt(j))) j++;
      var payload = message.slice(i + p.length, j);
      if (!payload || p.length + payload.length > MAX_LINK) continue;
      var text = decodeAscii(payload);
      if (text === null) continue;
      var r = readText(text, nowMs);
      if (r.result === "valid") { r.payload = payload; return r; }
      if (r.result === "expired" && !late) late = r;
    }
    return late || { result: "unreadable" };
  }

  // ---------------------------------------------------------------- the words (EN, ID: docs/ID-GLOSSARY.md)

  var WORDS = {
    en: {
      open: "OPEN ZERORIG",
      validSub: "Open it in ZeroRig to join.",
      expiredTitle: "This invite is too old.", expiredSub: "Ask for a new one.",
      brokenTitle: "This invite can't be read.", brokenSub: "Ask for a new one.",
      noApp: "Don't have it?",
      testOnly: "(testers only for now)",
      helpTitle: "The button does nothing?",
      helpSteps: ["Copy the whole message you were sent.", "Open ZeroRig and tap JOIN GROUP.", "Tap PASTE INVITE."]
    },
    id: {
      open: "BUKA ZERORIG",
      validSub: "Buka di ZeroRig untuk gabung.",
      expiredTitle: "Undangan ini sudah terlalu lama.", expiredSub: "Minta undangan baru.",
      brokenTitle: "Undangan ini tidak bisa dibaca.", brokenSub: "Minta undangan baru.",
      noApp: "Belum punya?",
      testOnly: "(untuk penguji dulu)",
      helpTitle: "Tombol tidak berfungsi?",
      helpSteps: ["Salin seluruh pesan yang kamu terima.", "Buka ZeroRig, ketuk GABUNG GRUP.", "Ketuk TEMPEL UNDANGAN."]
    }
  };

  function browserLanguage() {
    var list = (navigator.languages && navigator.languages.length) ? navigator.languages : [navigator.language || "en"];
    for (var i = 0; i < list.length; i++) {
      var primary = String(list[i]).toLowerCase().split("-")[0];
      if (primary === "id" || primary === "in") return "id";   // "in" is Android's old code for Indonesian
      if (primary === "en") return "en";
    }
    return "en";
  }

  // ---------------------------------------------------------------- the page

  var state = { lang: browserLanguage(), reading: { result: "unreadable" } };

  function el(id) { return document.getElementById(id); }

  function render() {
    var w = WORDS[state.lang], r = state.reading;
    document.documentElement.lang = state.lang;
    var title, sub, open = null;
    if (r.result === "valid") { title = r.name; sub = w.validSub; open = APP_PREFIX + r.payload; }
    else if (r.result === "expired") { title = w.expiredTitle; sub = w.expiredSub; }
    else { title = w.brokenTitle; sub = w.brokenSub; }
    el("title").textContent = title;                      // text only, never HTML
    el("sub").textContent = sub;
    var a = el("open");
    if (open) { a.href = open; a.textContent = w.open; a.hidden = false; } else { a.removeAttribute("href"); a.textContent = ""; a.hidden = true; }

    var stores = el("stores");
    stores.textContent = w.noApp + " ";
    [["App Store", APP_STORE], ["Google Play", GOOGLE_PLAY]].forEach(function (s, i) {
      if (i) stores.appendChild(document.createTextNode(" · "));
      var l = document.createElement("a");
      l.href = s[1]; l.textContent = s[0]; l.rel = "noreferrer noopener";
      stores.appendChild(l);
    });
    if (ANDROID_TEST_ONLY) stores.appendChild(document.createTextNode(" " + w.testOnly));

    var help = el("help");
    help.hidden = r.result !== "valid";
    el("help-title").textContent = w.helpTitle;
    var steps = el("help-steps");
    while (steps.firstChild) steps.removeChild(steps.firstChild);
    w.helpSteps.forEach(function (t) { var li = document.createElement("li"); li.textContent = t; steps.appendChild(li); });

    Array.prototype.forEach.call(document.querySelectorAll(".lang button"), function (b) {
      b.setAttribute("aria-pressed", b.getAttribute("data-lang") === state.lang ? "true" : "false");
    });
  }

  function takeInviteFromAddress() {
    var hash = location.hash.replace(/^#/, "");
    state.reading = hash ? readMessage(HTTPS_PREFIX + hash, Date.now()) : { result: "unreadable" };
    if (hash) {                                           // out of the address bar and the history entry
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* nothing to do */ }
    }
    render();
  }

  window.ZeroRigInvite = { readMessage: readMessage };    // for the page's own test (tools/join-page/test.mjs)

  Array.prototype.forEach.call(document.querySelectorAll(".lang button"), function (b) {
    b.addEventListener("click", function () { state.lang = b.getAttribute("data-lang"); render(); });
  });
  window.addEventListener("hashchange", function () { if (location.hash.length > 1) takeInviteFromAddress(); });
  takeInviteFromAddress();
})();
