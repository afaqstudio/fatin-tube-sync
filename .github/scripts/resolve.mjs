import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const SITE = 'https://joaba-offline-tools-26766f.freebuff.site';
const MAX_JOBS = Number(process.env.MAX_JOBS || 2);
const LOOP_MIN = Number(process.env.TUBE_LOOP_MINUTES || 330);
const MAX_BYTES = 900 * 1024 * 1024;
const MAX_AUDIO_BYTES = 260 * 1024 * 1024;
const PART = 40 * 1024 * 1024;
const GATE = '9';
const INV_BASE = 'https://yt.chocolatemoo53.com';
const UA_IOS = 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_SHORT = 'Mozilla/5.0';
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

const HEIGHTS = {'160':144,'133':240,'134':360,'135':480,'136':720,'137':1080,'264':1440,'298':720,'299':1080,'394':144,'395':240,'396':360,'397':480,'398':720,'399':1080};

function trimInfo(j, base) {
  const list = j && (j.adaptiveFormats || j.formats) || [];
  const fmts = [];
  for (const f of list) {
    if (!f || typeof f.url !== 'string' || !/^https:\/\//i.test(f.url)) continue;
    const raw = String(f.mimeType || f.type || '');
    const mime = raw.split(';')[0].trim().toLowerCase();
    if (!/^(video|audio)\/mp4$/i.test(mime)) continue;
    const parts = String(f.size || '').split('x');
    const itag = String(f.itag || '');
    const height = Number(f.height) || parseInt(parts[1], 10) || parseInt(String(f.resolution || f.qualityLabel || ''), 10) || HEIGHTS[itag] || 0;
    const width = Number(f.width) || parseInt(parts[0], 10) || 0;
    fmts.push({
      itag,
      mimeType: mime,
      codecs: raw,
      width,
      height,
      fps: Number(f.fps) || 0,
      bitrate: Number(f.bitrate) || 0,
      contentLength: Number(f.contentLength || f.clen) || 0,
      url: f.url
    });
  }
  if (!fmts.length) return null;
  const vd = j.videoDetails || {};
  return {
    base,
    title: vd.title || j.title,
    author: vd.author || j.author,
    lengthSeconds: Number(vd.lengthSeconds || j.lengthSeconds) || 0,
    genre: vd.genre || j.genre || '',
    liveNow: !!(vd.isLiveContent && vd.isLive) || !!j.liveNow,
    adaptiveFormats: fmts
  };
}

async function fetchInvidious(vid, ua) {
  try {
    const ctrl = new AbortController();
    const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 30000);
    try {
      const r = await fetch(INV_BASE + '/api/v1/videos/' + encodeURIComponent(vid), {
        headers: {'User-Agent': ua, 'Accept': 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', 'Referer': INV_BASE + '/'},
        signal: ctrl.signal
      });
      if (!r.ok) return {info: null, why: 'inv:' + r.status};
      const j = await r.json();
      const info = trimInfo(j, INV_BASE);
      return {info, why: info ? 'inv:ok' : 'inv:noformats'};
    } finally { clearTimeout(tm); }
  } catch (e) {
    return {info: null, why: 'inv:err ' + String((e && e.message) || e).slice(0, 50)};
  }
}

async function viaInvidious(vid) {
  let last = {info: null, why: 'inv:fail'};
  const uas = [UA_WEB, UA_SHORT, UA_WEB];
  for (let i = 0; i < uas.length; i++) {
    const r = await fetchInvidious(vid, uas[i]);
    if (r.info) return r;
    last = r;
    if (i + 1 < uas.length) await sleep(2500 * (i + 1));
  }
  return last;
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
  const avc = (f) => /avc1/i.test(String(f.codecs || '')) ? 1 : 0;
  const vids = fmts.filter((f) => /^video\/mp4$/i.test(f.mimeType || '') && f.url && f.height > 0 && (!size(f) || size(f) <= MAX_BYTES));
  const small = vids.filter((f) => f.height <= 480).sort((a, b) => (b.height - a.height) || (avc(b) - avc(a)) || ((b.fps || 0) - (a.fps || 0)) || ((b.bitrate || 0) - (a.bitrate || 0)));
  let v = small[0] || null;
  if (!v) {
    v = vids.slice().sort((a, b) => (a.height - b.height) || (avc(b) - avc(a)) || ((a.bitrate || 0) - (b.bitrate || 0)))[0] || null;
  }
  const auds = fmts.filter((f) => /^audio\/mp4$/i.test(f.mimeType || '') && f.url && (!size(f) || size(f) <= MAX_AUDIO_BYTES));
  const a140 = auds.find((f) => String(f.itag) === '140');
  const a = a140 || auds.slice().sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0] || null;
  return {v, a};
}

function runCurl(args, timeoutMs) {
  return new Promise((resolve) => {
    execFile('curl', args, {timeout: timeoutMs, maxBuffer: 1024 * 1024}, (err, stdout, stderr) => {
      resolve({ok: !err, code: err && err.code, stdout: String(stdout || ''), stderr: String(stderr || '')});
    });
  });
}

async function downloadTo(url, file, capBytes, maxAttempts = 3) {
  let lastWhy = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try { fs.rmSync(file, {force: true}); } catch (e) {}
    const args = [
      '-L', '--fail', '--silent', '--show-error',
      '--retry', '3', '--retry-delay', '4', '--retry-all-errors',
      '--connect-timeout', '30', '--max-time', '600',
      '-A', UA_WEB,
      '-H', 'Accept: */*',
      '-H', 'Accept-Language: en-US,en;q=0.9',
      '-H', 'Referer: ' + INV_BASE + '/',
      '-o', file,
      '-w', '%{http_code} %{size_download}',
      url
    ];
    const r = await runCurl(args, 610000);
    let size = 0;
    try { size = fs.statSync(file).size; } catch (e) {}
    if (r.ok && size >= 1000) {
      if (size > capBytes) {
        lastWhy = 'toobig_' + size;
        try { fs.rmSync(file, {force: true}); } catch (e) {}
        return {ok: false, size: 0, why: lastWhy};
      }
      try {
        const fd = fs.openSync(file, 'r');
        const head = Buffer.alloc(12);
        fs.readSync(fd, head, 0, 12, 0);
        fs.closeSync(fd);
        if (head.slice(4, 8).toString('latin1') !== 'ftyp') {
          lastWhy = 'bad_content';
          try { fs.rmSync(file, {force: true}); } catch (e) {}
        } else {
          return {ok: true, size, why: 'ok'};
        }
      } catch (e) {
        lastWhy = 'check_err';
      }
    } else {
      lastWhy = (r.stderr || '').replace(/\s+/g, ' ').trim().slice(-80) || ('curl_' + (r.code || 'fail'));
      if (r.stdout) lastWhy += ' [' + r.stdout.trim() + ']';
    }
    if (attempt < maxAttempts) await sleep(3000 * attempt);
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
        for (let att = 1; att <= 4 && !okPart; att++) {
          try {
            const ctrl = new AbortController();
            const tm = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 180000);
            try {
              const r = await fetch(SITE + '/api/tube/up/part?vid=' + vid + '&kind=' + kind + '&uploadId=' + encodeURIComponent(uploadId) + '&part=' + partNo, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: buf.subarray(0, n), signal: ctrl.signal});
              const t = await r.text();
              const pj = JSON.parse(t || '{}');
              if (r.ok && pj.ok) okPart = pj;
            } finally { clearTimeout(tm); }
          } catch (e) { await sleep(1500 * att); }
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
  const proxyU = (f) => /^\d+$/.test(String(f.itag || '')) ? (INV_BASE + '/latest_version?id=' + encodeURIComponent(vid) + '&itag=' + f.itag + '&local=true') : f.url;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-'));
  const fv = path.join(dir, 'v.mp4'), fa = path.join(dir, 'a.m4a'), ft = path.join(dir, 't.jpg');
  try {
    let dv = await downloadTo(proxyU(v), fv, MAX_BYTES);
    if (!dv.ok) dv = await downloadTo(v.url, fv, MAX_BYTES, 2);
    if (!dv.ok) { await note(vid + ' ' + src + ' dlv ' + dv.why); try { await post(SITE + '/api/tube/import', {vid, fail: 'dl_' + dv.why}, 30000); } catch (e) {} return 'done'; }
    let da = await downloadTo(proxyU(au), fa, MAX_AUDIO_BYTES);
    if (!da.ok) da = await downloadTo(au.url, fa, MAX_AUDIO_BYTES, 2);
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
    await note(vid + ' ' + src + ' ' + (v.height || '?') + 'p/i' + (v.itag || '?') + ' v' + Math.round(dv.size / 1048576) + 'MB a' + Math.round(da.size / 1048576) + 'MB done ' + dn.status + ' ' + String(dn.text || '').slice(0, 90));
    return 'done';
  } finally { try { fs.rmSync(dir, {recursive: true, force: true}); } catch (e) {} }
}

async function processBatch() {
  const pr = await fetch(SITE + '/api/tube/pending?limit=' + MAX_JOBS + '&v=' + GATE);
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
