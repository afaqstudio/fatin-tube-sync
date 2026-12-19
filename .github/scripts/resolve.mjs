const SITE = 'https://joaba-offline-tools-26766f.freebuff.site';
const MAX_JOBS = Number(process.env.MAX_JOBS || 5);
const UA_IOS = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
async function post(url, body, ms) {
  const ctrl = new AbortController();
  const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, ms);
  try {
    const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body), signal: ctrl.signal});
    const t = await r.text();
    return {status: r.status, ok: r.ok, text: t};
  } finally { clearTimeout(tm); }
}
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
      if (!r.ok) return null;
      const j = await r.json();
      return trimInfo(j, 'https://yt.chocolatemoo53.com');
    } finally { clearTimeout(tm); }
  } catch (e) { return null; }
}
async function viaInnerTube(vid) {
  try {
    const ctx = {clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82', hl: 'en', gl: 'US', userAgent: UA_IOS};
    const ctrl = new AbortController(); const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 20000);
    try {
      const r = await fetch('https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8', {method: 'POST', headers: {'Content-Type': 'application/json', 'User-Agent': UA_IOS}, body: JSON.stringify({context: {client: ctx}, videoId: vid, contentCheckOk: true, racyCheckOk: true}), signal: ctrl.signal});
      if (!r.ok) return null;
      const j = await r.json();
      if (!j.streamingData) return null;
      return trimInfo(j.streamingData, 'https://www.youtube.com');
    } finally { clearTimeout(tm); }
  } catch (e) { return null; }
}
async function main() {
  const pr = await fetch(SITE + '/api/tube/pending?limit=' + MAX_JOBS);
  const pd = await pr.json();
  const jobs = (pd && pd.jobs) || [];
  console.log('pending jobs:', jobs.length);
  for (const job of jobs) {
    let info = await viaInvidious(job.vid); let src = 'invidious';
    if (!info) { info = await viaInnerTube(job.vid); src = 'youtube'; }
    if (!info) { console.log(job.vid, 'resolve failed'); try { await post(SITE + '/api/tube/import', {vid: job.vid, fail: 'resolve_failed'}, 30000); } catch (e) {} continue; }
    let res = null;
    try { res = await post(SITE + '/api/tube/import', {vid: job.vid, info}, 240000); } catch (e) { console.log(job.vid, src, 'import error', String((e && e.message) || e)); continue; }
    console.log(job.vid, src, res.status, (res.text || '').slice(0, 180));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
