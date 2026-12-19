const SITE = 'https://joaba-offline-tools-26766f.freebuff.site';
const MAX_JOBS = Number(process.env.MAX_JOBS || 3);
const LOOP_MIN = Number(process.env.TUBE_LOOP_MINUTES || 300);
const UA_IOS = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function post(url, body, ms) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, ms);
  try {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: ctrl.signal});
    const t = await r.text();
    return {status: r.status, ok: r.ok, text: t};
  } finally { clearTimeout(tm); }
}
async function note(v) { try { await post(SITE + '/api/tube/note', {v: String(v).slice(0, 850)}, 15000); } catch (e) {} }
function trimInfo(j, base) {
  const fmts = ((j.adaptiveFormats || j.formats || []).filter((f) => f && typeof f.url === 'string' && /^https:\/\//i.test(f.url)))
    .map((f) => ({itag: f.itag, mimeType: f.mimeType || f.type || '', width: f.width || 0, height: f.height || 0, fps: f.fps || 0, bitrate: f.bitrate || 0, contentLength: f.contentLength || f.clen || 0, url: f.url}));
  if (!fmts.length) return null;
  const vd = j.videoDetails || {};
  return {base, title: vd.title || j.title, author: vd.author || j.author, lengthSeconds: Number(vd.lengthSeconds || j.lengthSeconds) || 0, genre: vd.genre || j.genre || '', liveNow: !!(vd.isLiveContent && vd.isLive) || !!j.liveNow, adaptiveFormats: fmts};
}
async function viaInvidious(vid) {
  try {
    const ctrl = new AbortController(); const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 25000);
    try {
      const r = await fetch('https://yt.chocolatemoo53.com/api/v1/videos/' + encodeURIComponent(vid), {headers: {'User-Agent': 'Mozilla/5.0'}, signal: ctrl.signal});
      if (!r.ok) return {info: null, why: 'inv:' + r.status};
      const j = await r.json();
      return {info: trimInfo(j, 'https://yt.chocolatemoo53.com'), why: 'inv:noformats'};
    } finally { clearTimeout(tm); }
  } catch (e) { return {info: null, why: 'inv:err ' + String((e && e.message) || e).slice(0, 40)}; }
}
async function viaInnerTube(vid) {
  try {
    const ctx = {clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'en', gl: 'US', userAgent: UA_IOS};
    const ctrl = new AbortController(); const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 20000);
    try {
      const r = await fetch('https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8', {method: 'POST', headers: {'Content-Type': 'application/json', 'User-Agent': UA_IOS}, body: JSON.stringify({context: {client: ctx}, videoId: vid, contentCheckOk: true, racyCheckOk: true}), signal: ctrl.signal});
      if (!r.ok) return {info: null, why: 'yt:' + r.status};
      const j = await r.json();
      if (!j.streamingData) return {info: null, why: 'yt:' + ((j.playabilityStatus && j.playabilityStatus.status) || 'noformats')};
      return {info: trimInfo(j.streamingData, 'https://www.youtube.com'), why: 'yt:ok'};
    } finally { clearTimeout(tm); }
  } catch (e) { return {info: null, why: 'yt:err ' + String((e && e.message) || e).slice(0, 40)}; }
}
// Returns: 'done' when handled, 'transient' when rate limited (try again later), 'none' when idle.
async function processBatch() {
  const pr = await fetch(SITE + '/api/tube/pending?limit=' + MAX_JOBS + '&v=2');
  const pd = await pr.json();
  const jobs = (pd && pd.jobs) || [];
  if (!jobs.length) return 'none';
  const lines = ['jobs:' + jobs.length];
  let transient = false;
  for (const job of jobs) {
    const a = await viaInvidious(job.vid);
    let info = a.info, src = 'inv', why = a.why;
    if (!info) { const b = await viaInnerTube(job.vid); info = b.info; src = 'yt'; why = a.why + ' ' + b.why; }
    if (!info) {
      const t = /429|LOGIN_REQUIRED|inv:err|yt:err|inv:5\d\d|yt:5\d\d/.test(why);
      if (t) { lines.push(job.vid + ' wait ' + why); transient = true; continue; }
      lines.push(job.vid + ' no-resolve ' + why);
      try { await post(SITE + '/api/tube/import', {vid: job.vid, fail: 'resolve_failed'}, 30000); } catch (e) {}
      continue;
    }
    let res = null;
    try { res = await post(SITE + '/api/tube/import', {vid: job.vid, info}, 200000); } catch (e) { lines.push(job.vid + ' ' + src + ' import-err ' + String((e && e.message) || e).slice(0, 50)); continue; }
    lines.push(job.vid + ' ' + src + ' ' + res.status + ' ' + String(res.text || '').slice(0, 110));
    if (/Too many subrequests/.test(res.text || '')) await sleep(4000);
    else await sleep(2500);
  }
  await note(lines.join(' | '));
  console.log(lines.join('\n'));
  return transient ? 'transient' : 'done';
}
async function main() {
  const end = Date.now() + LOOP_MIN * 60000;
  while (Date.now() < end) {
    let st = 'none';
    try { st = await processBatch(); } catch (e) { console.log('batch error', String((e && e.message) || e)); }
    if (st === 'transient') await sleep(90000);
    else if (st === 'none') await sleep(30000);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
