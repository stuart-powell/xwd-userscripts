// ==UserScript==
// @name         Times TARDIS Feeds Scanner (adaptive only)
// @namespace    xwd-snitch
// @version      1.0.0
// @description  Adaptive date-by-date finder for Times puzzles via the feeds API; no page extraction.
// @match        https://www.thetimes.com/*
// @match        https://www.thetimes.co.uk/*
// @match        https://feeds.thetimes.com/*
// @run-at       document-idle
// @grant        GM_setClipboard
// @grant        GM_download
// ==/UserScript==

(() => {
  'use strict';

  // ---------- small utils ----------
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const $ = (sel, root = document) => root.querySelector(sel);

  const dateToYmd = d => {
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  };
  const ymdToDate = ymd => new Date(Date.UTC(+ymd.slice(0,4), +ymd.slice(4,6)-1, +ymd.slice(6,8)));
  const addDays = (d, days) => new Date(d.getTime() + days*86400000);
  const isSunday = d => d.getUTCDay() === 0;

  // ---------- UI (bottom-left) ----------
  function mountUI() {
    if (document.getElementById('tardis-feeds-panel')) return;

    const panel = document.createElement('div');
    panel.id = 'tardis-feeds-panel';
    Object.assign(panel.style, {
      position: 'fixed', left: '18px', bottom: '18px', zIndex: 2147483647,
      background: '#fff', border: '1px solid #999', borderRadius: '12px',
      font: '12px/1.3 system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
      boxShadow: '0 2px 10px rgba(0,0,0,.18)', padding: '10px', width: '320px'
    });

    panel.innerHTML = `
      <div style="font-weight:600;margin-bottom:6px;">Times TARDIS Feeds Scanner</div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
        <label style="display:flex;flex-direction:column;gap:4px;">
          <span>From (YYYYMMDD)</span>
          <input id="tf-from" type="text" placeholder="20250922" style="padding:6px;border:1px solid #bbb;border-radius:8px;">
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;">
          <span>To (YYYYMMDD)</span>
          <input id="tf-to" type="text" placeholder="20250927" style="padding:6px;border:1px solid #bbb;border-radius:8px;">
        </label>
      </div>

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
        <label style="display:flex;flex-direction:column;gap:4px;">
          <span>Type</span>
          <select id="tf-type" style="padding:6px;border:1px solid #bbb;border-radius:8px;">
            <option value="crosswordcryptic">Cryptic</option>
            <option value="crosswordquickcryptic">Quick</option>
          </select>
        </label>
        <label style="display:flex;flex-direction:column;gap:4px;">
          <span>Polite delay (ms)</span>
          <input id="tf-delay" type="number" min="0" value="10" style="padding:6px;border:1px solid #bbb;border-radius:8px;">
        </label>
      </div>

      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input id="tf-skip-sun" type="checkbox" checked>
          <span>Skip Sundays</span>
        </label>
      </div>

      <div style="display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap;">
        <button id="tf-scan" style="padding:8px 10px;border:1px solid #999;border-radius:8px;background:#1867f7;color:#fff;cursor:pointer;">Scan</button>
        <button id="tf-stop" style="padding:8px 10px;border:1px solid #999;border-radius:8px;background:#eee;cursor:pointer;">Stop</button>
        <button id="tf-copy" title="Copy URLs as text" style="padding:8px 10px;border:1px solid #999;border-radius:8px;background:#06a77d;color:#fff;cursor:pointer;">Copy</button>
        <button id="tf-dl-json" style="padding:8px 10px;border:1px solid #999;border-radius:8px;background:#444;color:#fff;cursor:pointer;">Download JSON</button>
        <button id="tf-dl-csv" style="padding:8px 10px;border:1px solid #999;border-radius:8px;background:#444;color:#fff;cursor:pointer;">Download CSV</button>
      </div>

      <div id="tf-status" style="font-size:11px;color:#444;margin-bottom:6px;">Idle.</div>
      <div id="tf-results" style="max-height:260px;overflow:auto;border:1px solid #ddd;border-radius:8px;padding:6px;font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;font-size:11px;"></div>
    `;

    document.body.appendChild(panel);

    $('#tf-scan').addEventListener('click', onScanFeeds);
    $('#tf-stop').addEventListener('click', () => { stopFlag = true; setStatus('Stopping…'); });
    $('#tf-copy').addEventListener('click', copyList);
    $('#tf-dl-json').addEventListener('click', () => downloadList('json'));
    $('#tf-dl-csv').addEventListener('click', () => downloadList('csv'));
  }

  // ---------- Adaptive TARDIS (feeds-only) ----------
  let stopFlag = false;

  const cfg = {
    baseUrl: 'https://feeds.thetimes.com/puzzles/sp/', // + type + ymd + id + '/'
    initialId: 73900,      // starting guess for first day
    firstRange: 400,       // breadth on first day when no lastHit
    narrowBack: 10,        // on subsequent days: start a bit before lastHit
    narrowCount: 30,       // scan forward this many
    widenStep: 30,         // expand left/right if not found in the narrow pass
    widenMax: 30           // total widening limit per side
  };

  const found = []; // {ymd, id, url}

  function setStatus(msg) { const el = $('#tf-status'); if (el) el.textContent = msg; }
  function addLine(text) {
    const box = $('#tf-results'); if (!box) return;
    const div = document.createElement('div'); div.textContent = text;
    box.appendChild(div); box.scrollTop = box.scrollHeight;
  }

  // HEAD/GET to test if a feed entry exists
  async function feedExists(url, politeMs) {
    try {
      const r = await fetch(url, { method: 'GET', credentials: 'include', cache: 'no-store' });
      if (politeMs) await sleep(politeMs);
      return r.ok;
    } catch {
      if (politeMs) await sleep(politeMs);
      return false;
    }
  }

  async function scanWindow(ymd, type, startId, count, politeMs) {
    const base = `${cfg.baseUrl}${type}/${ymd}/`;
    const end = startId + count;
    for (let id = Math.max(1, startId); id < end; id++) {
      const url = `${base}${id}/`;
      if (await feedExists(url, politeMs)) return { id, url };
      if (stopFlag) return null;
    }
    return null;
  }

  async function findForDate(ymd, type, lastHitId, politeMs) {
    if (lastHitId) {
      // try tight window around previous day’s hit
      const start = Math.max(1, lastHitId - cfg.narrowBack);
      const hit = await scanWindow(ymd, type, start, cfg.narrowCount + cfg.narrowBack, politeMs);
      if (hit || stopFlag) return hit;

      // widen left/right in steps
      for (let w = cfg.widenStep; w <= cfg.widenMax; w += cfg.widenStep) {
        const L = await scanWindow(ymd, type, Math.max(1, lastHitId - (cfg.narrowBack + w)), cfg.widenStep, politeMs);
        if (L || stopFlag) return L;
        const R = await scanWindow(ymd, type, lastHitId + cfg.narrowCount + (w - cfg.widenStep), cfg.widenStep, politeMs);
        if (R || stopFlag) return R;
      }
      return null;
    }
    // first day: wide probe
    return await scanWindow(ymd, type, cfg.initialId, cfg.firstRange, politeMs);
  }

  async function onScanFeeds() {
    stopFlag = false;
    found.length = 0;
    $('#tf-results').innerHTML = '';

    const from = $('#tf-from').value.trim();
    const to   = $('#tf-to').value.trim();
    const type = $('#tf-type').value;
    const skipSun = $('#tf-skip-sun').checked;
    const polite = Math.max(0, +$('#tf-delay').value || 0);

    const start = ymdToDate(from);
    const end   = ymdToDate(to);
    if (!(from && to) || isNaN(start) || isNaN(end) || start > end) {
      setStatus('Bad date range.');
      return;
    }

    setStatus('Scanning feeds… (adaptive)');
    let lastHitId = null, dayCount = 0, hitCount = 0;

    for (let d = start; d <= end && !stopFlag; d = addDays(d, 1)) {
      if (skipSun && isSunday(d)) continue;
      const ymd = dateToYmd(d);
      setStatus(`Scanning ${ymd}…`);
      const hit = await findForDate(ymd, type, lastHitId, polite);
      if (stopFlag) break;
      dayCount++;
      if (hit) {
        found.push({ ymd, id: hit.id, url: hit.url });
        lastHitId = hit.id;
        hitCount++;
        addLine(`✔ ${ymd}  → ${hit.url}`);
      } else {
        addLine(`✖ ${ymd}  (not found in window)`);
      }
    }
    setStatus(stopFlag ? 'Stopped.' : `Done. Days scanned: ${dayCount}. Hits: ${hitCount}.`);
  }

  // ---------- export helpers (no extraction) ----------
  function copyList() {
    if (!found.length) { setStatus('Nothing to copy. Run Scan first.'); return; }
    const text = found.map(x => x.url).join('\n');
    (async () => {
      try {
        if (typeof GM_setClipboard === 'function') GM_setClipboard(text);
        else if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
        setStatus(`Copied ${found.length} URL(s) to clipboard.`);
      } catch {
        setStatus('Copy failed (permissions). You can still Download.');
      }
    })();
  }

  function downloadList(fmt) {
    if (!found.length) { setStatus('Nothing to download. Run Scan first.'); return; }
    const stamp = new Date().toISOString().replace(/[:.]/g,'-');
    if (fmt === 'json') {
      const blob = JSON.stringify(found, null, 2);
      saveData(`times-feeds-${stamp}.json`, 'application/json', blob);
    } else {
      const header = 'date,id,url\n';
      const csv = header + found.map(x => `${x.ymd},${x.id},${x.url}`).join('\n');
      saveData(`times-feeds-${stamp}.csv`, 'text/csv', csv);
    }
  }

  function saveData(filename, mime, text) {
    const url = 'data:' + mime + ';charset=utf-8,' + encodeURIComponent(text);
    if (typeof GM_download === 'function') {
      GM_download({ url, name: filename, saveAs: false });
    } else {
      // fallback
      const a = document.createElement('a');
      a.href = url; a.download = filename; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
    }
  }

  // ---------- boot ----------
  (function init() { if (document.body) mountUI(); })();
})();
