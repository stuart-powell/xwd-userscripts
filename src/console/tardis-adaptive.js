// Adaptive TARDIS (quiet). Paste into DevTools Console on https://feeds.thetimes.com/...
(() => {
  // ---- CONFIG ----
  const cfg = {
    fromDate: '20250929',                          // inclusive YYYYMMDD
    toDate:   '20251004',                          // inclusive YYYYMMDD
    baseUrl:  'https://feeds.thetimes.com/puzzles/sp/crosswordcryptic/', // use crosswordquickcryptic/ for Quick
    initialId: 73900,                              // first-day wide search starts here
    firstSearchRange: 400,                         // first-day wide search length
    narrowBack: 10,                                // after first hit: start 10 below lastHit
    narrowCount: 30,                               // after first hit: scan 30 IDs forward
    widenStep: 30,                                 // if narrow window fails, widen by this many IDs
    widenMax: 30,                                  // don't widen beyond this total width
    skipSundays: true,
    politeDelayMs: 10                              // be gentle to the server
  };

  // ---- UTILS ----
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ymdToDate = y => new Date(`${y.slice(0,4)}-${y.slice(4,6)}-${y.slice(6,8)}T00:00:00Z`);
  const dateToYmd = d => `${d.getUTCFullYear()}${String(d.getUTCMonth()+1).padStart(2,'0')}${String(d.getUTCDate()).padStart(2,'0')}`;
  const addDays = (d,n)=>{const x=new Date(d);x.setUTCDate(x.getUTCDate()+n);return x;};
  const isSunday = d => d.getUTCDay() === 0;

  // Quiet probe: GET only, swallow misses. No abort signal (avoids ERR_ABORTED spam).
  async function exists(url) {
    try {
      const r = await fetch(url, { method: 'GET', credentials: 'include', cache: 'no-store' });
      return r.ok;
    } catch { return false; }
  }

  // Linear window scan: startId .. startId+count-1
  async function scanWindow(ymd, startId, count) {
    const base = cfg.baseUrl + ymd + '/';
    const end = startId + count;
    for (let id = Math.max(1, startId); id < end; id++) {
      const url = `${base}${id}/`;
      if (await exists(url)) return { id, url };
      if (cfg.politeDelayMs) await sleep(cfg.politeDelayMs);
      if (stopFlag) return null;
    }
    return null;
  }

  // Adaptive finder for a date:
  //  - If we have a lastHit, try a tight window [lastHit - narrowBack, + narrowCount)
  //  - If that fails, widen symmetrically in steps up to widenMax total width
  //  - If no lastHit yet do the first-day wide search from initialId
  async function findForDate(ymd, lastHit) {
    // Try narrow window around lastHit first
    if (lastHit) {
      const start0 = Math.max(1, lastHit - cfg.narrowBack);
      const hit0 = await scanWindow(ymd, start0, cfg.narrowCount);
      if (hit0) return hit0;

      // Widen symmetrically
      let totalWidth = cfg.narrowCount;
      while (totalWidth < cfg.widenMax && !stopFlag) {
        totalWidth = Math.min(cfg.widenMax, totalWidth + cfg.widenStep);
        const start = Math.max(1, lastHit - Math.floor(totalWidth/2));
        const hit = await scanWindow(ymd, start, totalWidth);
        if (hit) return hit;
      }
    } else {
        // Full first-day sweep
        return await scanWindow(ymd, cfg.initialId, cfg.firstSearchRange);
    }
    return null;
  }

  // ---- RUN ----

  let stopFlag = false;
  window.tardisStop = () => { stopFlag = true; };

  const start = ymdToDate(cfg.fromDate), end = ymdToDate(cfg.toDate);
  if (isNaN(start) || isNaN(end) || start > end) { console.error('Bad date range.'); return; }

  (async () => {
    let lastHit = null;
    for (let d = start; d <= end && !stopFlag; d = addDays(d, 1)) {
      if (cfg.skipSundays && isSunday(d)) continue;
      const ymd = dateToYmd(d);
      const hit = await findForDate(ymd, lastHit);
      if (stopFlag) break;
      if (hit) {
        lastHit = hit.id;                               // carry forward; usually stays within ~±10
        console.log(`Found puzzle at: ${hit.url}`);
      }
    }
    console.log('Search complete. (Use tardisStop() to cancel early.)');
  })();
})();
