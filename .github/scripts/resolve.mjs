import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';

const SITE = 'https://joaba-offline-tools-26766f.freebuff.site';
const MAX_JOBS = Number(process.env.MAX_JOBS || 2);
const LOOP_MIN = Number(process.env.TUBE_LOOP_MINUTES || 330);
const MAX_BYTES = 400 * 1024 * 1024;
const PART = 40 * 1024 * 1024;
const UA_IOS = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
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
async function note(v) { try { await post(SITE + '/api/tube/note', {v: String(v).slice(0, 900)}, 15000); } catch (e) {} }

function trimInfo(j, base) {
  const fmts = ((j.adaptiveFormats || j.formats || []).filter((f) => f && typeof f.url === 'string' && /^https:\/\//i.test(f.url)))
    .map((f) => {
      const parts = String(f.size || '').split('x');
      const mm = String(f.mimeType || f.type || '');
      const mime = /video/.test(mm) ? 'video/mp4' : /audio/.test(mm) ? 'audio/mp4' : mm;
      return {
        itag: f.itag,
        mimeType: mime,
        codecs: mm,
        width: Number(f.width) || parseInt(parts[0], 10) || 0,
        height: Number(f.height) || parseInt(parts[1], 10) || parseInt(f.resolution, 10) || 0,
        fps: Number(f.fps) || 0,
        bitrate: Number(f.bitrate) || 0,
        contentLength: Number(f.contentLength || f.clen) || 0,
        url: f.url
      };
    });
  if (!fmts.length) return null;
  const vd = j.videoDetails || {};
  return {base, title: vd.title || j.title, author: vd.author || j.author, lengthSeconds: Number(vd.lengthSeconds || j.lengthSeconds) || 0, genre: vd.genre || j.genre || '', liveNow: !!(vd.isLiveContent && vd.isLive) || !!j.liveNow, adaptiveFormats: fmts};
}
async function viaInvidious(vid) {
  try {
    const ctrl = new AbortController(); const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 20000);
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
    const ctrl = new AbortController(); const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 15000);
    try {
      const r = await fetch('https://www.youtube.com/youtubei/v1/player?key=AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8', {method: 'POST', headers: {'Content-Type': 'application/json', 'User-Agent': UA_IOS}, body: JSON.stringify({context: {client: ctx}, videoId: vid, contentCheckOk: true, racyCheckOk: true}), signal: ctrl.signal});
      if (!r.ok) return {info: null, why: 'yt:' + r.status};
      const j = await r.json();
      if (!j.streamingData) return {info: null, why: 'yt:' + ((j.playabilityStatus && j.playabilityStatus.status) || 'noformats')};
      return {info: trimInfo(j.streamingData, 'https://www.youtube.com'), why: 'yt:ok'};
    } finally { clearTimeout(tm); }
  } catch (e) { return {info: null, why: 'yt:err ' + String((e && e.message) || e).slice(0, 40)}; }
}
function viaYtDlp(vid) {
  return new Promise((resolve) => {
    execFile('yt-dlp', ['-J', '--no-warnings', '--no-playlist', '--socket-timeout', '20', vid], {timeout: 70000, maxBuffer: 64 * 1024 * 1024}, (err, stdout, stderr) => {
      if (err) { resolve({info: null, why: 'dlp:err ' + String((stderr || err.message || '')).replace(/\s+/g, ' ').slice(0, 90)}); return; }
      try {
        const j = JSON.parse(stdout);
        const fmts = (j.formats || []).filter((f) => f && f.url && (f.ext === 'mp4' || f.ext === 'm4a'));
        const mapped = fmts.map((f) => ({
          itag: String(f.format_id || ''),
          mimeType: (f.vcodec && f.vcodec !== 'none') ? 'video/mp4' : 'audio/mp4',
          codecs: String(f.vcodec || ''),
          width: f.width || 0, height: f.height || 0, fps: f.fps || 0,
          bitrate: Math.round((Number(f.tbr || f.abr || f.vbr) || 0) * 1000),
          contentLength: Number(f.filesize || f.filesize_approx) || 0,
          url: f.url
        }));
        if (!mapped.length) { resolve({info: null, why: 'dlp:noformats'}); return; }
        resolve({info: {base: 'https://www.youtube.com', title: j.title, author: j.uploader, lengthSeconds: Number(j.duration) || 0, genre: '', liveNow: !!j.is_live, adaptiveFormats: mapped}, why: 'dlp:ok'});
      } catch (e) { resolve({info: null, why: 'dlp:parse'}); }
    });
  });
}

function pickFormats(info) {
  const fmts = info.adaptiveFormats || [];
  const size = (f) => Number(f.contentLength) || 0;
  const avc = (f) => /avc1/i.test(String(f.codecs || f.mimeType || '')) ? 1 : 0;
  const vids = fmts.filter((f) => /video\/mp4/.test(f.mimeType) && f.url && f.height > 0);
  const small = vids.filter((f) => f.height <= 480 && (!size(f) || size(f) <= MAX_BYTES)).sort((a, b) => b.height - a.height || avc(b) - avc(a) || (b.fps || 0) - (a.fps || 0) || (b.bitrate || 0) - (a.bitrate || 0));
  let v = small[0] || null;
  if (!v) {
    const any = vids.filter((f) => !size(f) || size(f) <= MAX_BYTES).sort((a, b) => (a.height || 9999) - (b.height || 9999) || avc(b) - avc(a) || (a.bitrate || 0) - (b.bitrate || 0));
    v = any[0] || null;
  }
  const auds = fmts.filter((f) => /audio\/mp4/.test(f.mimeType) && f.url).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
  let a = auds.find((f) => (f.itag === '140' && (!size(f) || size(f) <= 60 * 1024 * 1024)) || !size(f) || size(f) <= 60 * 1024 * 1024) || auds[auds.length - 1] || null;
  if (a && size(a) > 85 * 1024 * 1024) a = auds[auds.length - 1] || null;
  return {v, a};
}

async function downloadTo(url, file, capBytes) {
  let lastWhy = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const ctrl = new AbortController();
      const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 300000);
      try {
        const r = await fetch(url, {headers: {'User-Agent': UA_WEB, 'Accept': '*/*'}, signal: ctrl.signal});
        if (!r.ok) { lastWhy = 'st' + r.status; try { await r.arrayBuffer(); } catch (e) {} continue; }
        const out = fs.createWriteStream(file);
        let n = 0;
        const stream = Readable.fromWeb(r.body);
        await new Promise((res, rej) => {
          stream.on('data', (ch) => { n += ch.length; if (n > capBytes) { try { stream.destroy(); } catch (e) {} rej(new Error('too_big')); } });
          stream.on('error', rej);
          out.on('error', rej);
          out.on('finish', res);
          stream.pipe(out);
        });
        if (n < 1000) { lastWhy = 'empty'; continue; }
        return {ok: true, size: n, why: 'ok'};
      } finally { clearTimeout(tm); }
    } catch (e) { lastWhy = String((e && e.message) || e).slice(0, 40); }
    await sleep(1200 * attempt);
  }
  return {ok: false, size: 0, why: lastWhy || 'dl_failed'};
}

async function uploadFile(vid, kind, file) {
  try {
    const size = fs.statSync(file).size;
    const st = await post(SITE + '/api/tube/up/start', {vid, kind, size}, 30000);
    const sj = JSON.parse(st.text || '{}');
    if (!sj.ok || !sj.uploadId) return {ok: false, why: 'start ' + st.status + ' ' + String(st.text || '').slice(0, 60)};
    const uploadId = sj.uploadId;
    const parts = [];
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(PART);
      let partNo = 0;
      while (true) {
        const n = fs.readSync(fd, buf, 0, PART, partNo * PART);
        if (n <= 0) break;
        partNo++;
        let okPart = null;
        for (let att = 1; att <= 3 && !okPart; att++) {
          try {
            const ctrl = new AbortController();
            const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 180000);
            try {
              const r = await fetch(SITE + '/api/tube/up/part?vid=' + vid + '&kind=' + kind + '&uploadId=' + encodeURIComponent(uploadId) + '&part=' + partNo, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: buf.subarray(0, n), signal: ctrl.signal});
              const t = await r.text();
              const pj = JSON.parse(t || '{}');
              if (r.ok && pj.ok) okPart = pj;
            } finally { clearTimeout(tm); }
          } catch (e) { await sleep(1000 * att); }
        }
        if (!okPart) return {ok: false, why: 'part' + partNo};
        parts.push({part: okPart.part, etag: okPart.etag});
      }
    } finally { try { fs.closeSync(fd); } catch (e) {} }
    if (!parts.length) return {ok: false, why: 'empty'};
    const fin = await post(SITE + '/api/tube/up/finish', {vid, kind, uploadId, parts}, 60000);
    try { const fj = JSON.parse(fin.text || '{}'); if (fj.ok) return {ok: true, size: fj.size || size}; } catch (e) {}
    return {ok: false, why: 'finish ' + fin.status};
  } catch (e) { return {ok: false, why: 'up-err ' + String((e && e.message) || e).slice(0, 60)}; }
}

async function handleJob(job) {
  const vid = job.vid;
  let info = null, src = '', why = '';
  const ir = await viaInvidious(vid);
  if (ir.info) { info = ir.info; src = 'inv'; }
  if (!info) {
    const dr = await viaYtDlp(vid);
    if (dr.info) { info = dr.info; src = 'dlp'; }
    else {
      const b = await viaInnerTube(vid);
      info = b.info; src = 'yt';
      why = ir.why + ' ' + dr.why + ' ' + b.why;
    }
  }
  if (!info) {
    const t = /429|403|LOGIN_REQUIRED|inv:err|yt:err|dlp:err|inv:5\d\d|yt:5\d\d|timeout/i.test(why);
    if (t) {
      try { await post(SITE + '/api/tube/import', {vid, fail: 'wait_' + why.slice(0, 40)}, 30000); } catch (e) {}
      await note(vid + ' wait ' + why);
      return 'transient';
    }
    try { await post(SITE + '/api/tube/import', {vid, fail: 'resolve_failed'}, 30000); } catch (e) {}
    await note(vid + ' no-resolve ' + why);
    return 'done';
  }
  if (info.liveNow) { try { await post(SITE + '/api/tube/import', {vid, fail: 'live'}, 30000); } catch (e) {} await note(vid + ' live'); return 'done'; }
  const picked = pickFormats(info);
  const v = picked.v, au = picked.a;
  if (!v || !au) { try { await post(SITE + '/api/tube/import', {vid, fail: 'noformats'}, 30000); } catch (e) {} await note(vid + ' noformats ' + src); return 'done'; }
  // Try the Invidious companion proxy first (serves from its own network), then the direct link.
  const proxyU = (f) => /^\d+$/.test(String(f.itag || '')) ? ('https://yt.chocolatemoo53.com/latest_version?id=' + vid + '&itag=' + f.itag + '&local=true') : f.url;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-'));
  const fv = path.join(dir, 'v.mp4'), fa = path.join(dir, 'a.m4a'), ft = path.join(dir, 't.jpg');
  try {
    let dv = await downloadTo(proxyU(v), fv, MAX_BYTES);
    if (!dv.ok) dv = await downloadTo(v.url, fv, MAX_BYTES);
    if (!dv.ok) { await note(vid + ' ' + src + ' dlv ' + dv.why); try { await post(SITE + '/api/tube/import', {vid, fail: 'dl_' + dv.why}, 30000); } catch (e) {} return 'done'; }
    let da = await downloadTo(proxyU(au), fa, 95 * 1024 * 1024);
    if (!da.ok) da = await downloadTo(au.url, fa, 95 * 1024 * 1024);
    if (!da.ok) { await note(vid + ' ' + src + ' dla ' + da.why); try { await post(SITE + '/api/tube/import', {vid, fail: 'dl_' + da.why}, 30000); } catch (e) {} return 'done'; }
    let tOk = false;
    try {
      const tr = await fetch('https://i.ytimg.com/vi/' + vid + '/hqdefault.jpg', {headers: {'User-Agent': UA_WEB}, signal: AbortSignal.timeout(15000)});
      if (tr.ok) { fs.writeFileSync(ft, Buffer.from(await tr.arrayBuffer())); tOk = true; }
    } catch (e) {}
    const uv = await uploadFile(vid, 'v', fv);
    if (!uv.ok) { await note(vid + ' upv ' + uv.why); try { await post(SITE + '/api/tube/import', {vid, fail: 'up_' + uv.why}, 30000); } catch (e) {} return 'done'; }
    const ua = await uploadFile(vid, 'a', fa);
    if (!ua.ok) { await note(vid + ' upa ' + ua.why); try { await post(SITE + '/api/tube/import', {vid, fail: 'up_' + ua.why}, 30000); } catch (e) {} return 'done'; }
    if (tOk) { try { await uploadFile(vid, 't', ft); } catch (e) {} }
    const dn = await post(SITE + '/api/tube/done', {vid, title: info.title, duration: info.lengthSeconds, genre: info.genre}, 40000);
    await note(vid + ' ' + src + ' ' + (v.height || '?') + 'p v' + Math.round(dv.size / 1048576) + 'MB a' + Math.round(da.size / 1048576) + 'MB done ' + dn.status + ' ' + String(dn.text || '').slice(0, 90));
    return 'done';
  } finally { try { fs.rmSync(dir, {recursive: true, force: true}); } catch (e) {} }
}

async function processBatch() {
  const pr = await fetch(SITE + '/api/tube/pending?limit=' + MAX_JOBS + '&v=7');
  const pd = await pr.json();
  const jobs = (pd && pd.jobs) || [];
  if (!jobs.length) return 'none';
  let transient = false;
  for (const job of jobs) {
    try {
      const st = await handleJob(job);
      if (st === 'transient') transient = true;
    } catch (e) { console.log('job error', job.vid, String((e && e.message) || e)); }
    await sleep(2000);
  }
  return transient ? 'transient' : 'done';
}
async function main() {
  const end = Date.now() + LOOP_MIN * 60000;
  while (Date.now() < end) {
    let st = 'none';
    try { st = await processBatch(); } catch (e) { console.log('batch error', String((e && e.message) || e)); }
    if (st === 'transient') await sleep(25000);
    else if (st === 'none') await sleep(20000);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
