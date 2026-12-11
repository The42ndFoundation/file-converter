// 本地文件压缩 / 格式转换器 —— 只监听 127.0.0.1，文件不会离开这台电脑
const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 5178;
const OUT_DIR = path.join(__dirname, '转换结果'); // 结果放在程序文件夹里
const TMP_DIR = path.join(os.tmpdir(), `file-converter-${PORT}`); // 按端口区分，多开互不干扰
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(TMP_DIR, { recursive: true, force: true }); // 清掉上次运行留下的临时文件
fs.mkdirSync(TMP_DIR, { recursive: true });

// ---------- 外部工具 ----------
const SEARCH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/usr/sbin', '/Applications/LibreOffice.app/Contents/MacOS'];
const ENV = { ...process.env, PATH: SEARCH.join(':') + ':' + (process.env.PATH || '') };
function findBin(name) {
  for (const dir of SEARCH) {
    const p = path.join(dir, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
const bins = () => ({
  ffmpeg: findBin('ffmpeg'),
  ffprobe: findBin('ffprobe'),
  gs: findBin('gs'),
  soffice: findBin('soffice'),
  sips: findBin('sips'),
  zip: findBin('zip'),
});

// ---------- 文件分类 ----------
const TYPES = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'tif', 'tiff', 'heic', 'heif', 'bmp', 'svg'],
  video: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'ts', 'mts'],
  audio: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'wma', 'aiff', 'aif'],
  pdf: ['pdf'],
  doc: ['doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf', 'txt', 'csv', 'html'],
};
const extOf = (name) => path.extname(name).slice(1).toLowerCase();
function categoryOf(name) {
  const e = extOf(name);
  return Object.keys(TYPES).find((k) => TYPES[k].includes(e)) || 'other';
}

// ---------- 工具函数 ----------
function uniquePath(dir, base, ext) {
  fs.mkdirSync(dir, { recursive: true }); // 输出文件夹可能被删掉了，每次保存前确认它在
  let p = path.join(dir, `${base}.${ext}`);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i}).${ext}`);
  return p;
}
const lastLines = (s, n = 6) => s.trim().split('\n').slice(-n).join('\n');

function run(cmd, args, job, onStdout, env = ENV) {
  return new Promise((resolve, reject) => {
    if (job.status === 'canceled') return reject(new Error('已取消'));
    const p = spawn(cmd, args, { env });
    job.proc = p;
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    p.stdout.on('data', (d) => onStdout && onStdout(d.toString()));
    p.on('error', reject);
    p.on('close', (code) => {
      job.proc = null;
      if (job.status === 'canceled') reject(new Error('已取消'));
      else if (code === 0) resolve();
      else reject(new Error(lastLines(err) || `${path.basename(cmd)} 退出码 ${code}`));
    });
  });
}

function probeDuration(file) {
  return new Promise((resolve) => {
    const b = bins().ffprobe;
    if (!b) return resolve(0);
    const p = spawn(b, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { env: ENV });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.on('close', () => resolve(parseFloat(out) || 0));
    p.on('error', () => resolve(0));
  });
}

// ---------- 各类处理 ----------
const Q = { high: 90, balanced: 78, small: 60 };

async function processImage(job, input, o) {
  const inExt = extOf(job.name);
  let src = input;
  // sharp 读不了 HEIC / BMP，先用 macOS 自带的 sips 转成 PNG
  if (['heic', 'heif', 'bmp'].includes(inExt)) {
    const sips = bins().sips;
    if (!sips) throw new Error('找不到 sips，无法读取 HEIC/BMP');
    src = path.join(TMP_DIR, `${job.id}-pre.png`);
    job.tmp.push(src);
    await run(sips, ['-s', 'format', 'png', input, '--out', src], job);
  }
  const norm = { jpeg: 'jpg', tif: 'tiff', heic: 'jpg', heif: 'jpg', bmp: 'png', svg: 'png' };
  const fmt = o.imageFormat === 'keep' ? (norm[inExt] || inExt) : o.imageFormat;
  const q = Q[o.quality] || 78;
  const animated = ['gif', 'webp'].includes(inExt) && ['gif', 'webp'].includes(fmt);

  let img = sharp(src, { animated, limitInputPixels: false });
  if (!animated) img = img.rotate(); // 按 EXIF 方向摆正
  const max = Number(o.imageMax) || 0;
  if (max) img = img.resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true });
  if (fmt === 'jpg') img = img.flatten({ background: '#ffffff' }).jpeg({ quality: q, mozjpeg: true });
  else if (fmt === 'png') img = img.png({ compressionLevel: 9, palette: o.quality !== 'high', quality: q, effort: 8 });
  else if (fmt === 'webp') img = img.webp({ quality: q, effort: 5 });
  else if (fmt === 'avif') img = img.avif({ quality: Math.max(30, q - 20), effort: 5 });
  else if (fmt === 'gif') img = img.gif({ effort: 8 });
  else if (fmt === 'tiff') img = img.tiff({ quality: q, compression: 'jpeg' });
  else throw new Error(`不支持输出 ${fmt}`);

  const out = path.join(TMP_DIR, `${job.id}-out.${fmt}`);
  await img.toFile(out);
  job.progress = 1;
  const alias = { jpeg: 'jpg', tif: 'tiff' };
  return { out, ext: fmt, sameFormat: (alias[inExt] || inExt) === fmt };
}

const CRF = {
  h264: { high: 20, balanced: 24, small: 30 },
  h265: { high: 22, balanced: 27, small: 32 },
  vp9: { high: 28, balanced: 34, small: 40 },
};
const ABR = { high: '192k', balanced: '128k', small: '96k' };
const AUDIO_BR = { high: '256k', balanced: '192k', small: '128k' };

function audioArgs(fmt, quality) {
  const br = AUDIO_BR[quality] || '192k';
  switch (fmt) {
    case 'mp3': return ['-c:a', 'libmp3lame', '-b:a', br];
    case 'm4a': return ['-c:a', 'aac', '-b:a', br];
    case 'wav': return ['-c:a', 'pcm_s16le'];
    case 'flac': return ['-c:a', 'flac'];
    case 'ogg': return ['-c:a', 'libopus', '-b:a', br];
    default: throw new Error(`不支持输出 ${fmt}`);
  }
}

async function ffmpegJob(job, input, args, outExt) {
  const ff = bins().ffmpeg;
  if (!ff) throw new Error('还没装 FFmpeg：终端运行 brew install ffmpeg');
  const dur = await probeDuration(input);
  const out = path.join(TMP_DIR, `${job.id}-out.${outExt}`);
  let buf = '';
  await run(ff, ['-y', '-hide_banner', '-i', input, ...args, '-progress', 'pipe:1', '-nostats', out], job, (chunk) => {
    buf += chunk;
    const m = [...buf.matchAll(/out_time_us=(\d+)/g)].pop();
    if (m && dur) job.progress = Math.min(0.99, Number(m[1]) / 1e6 / dur);
    buf = buf.slice(-500);
  });
  job.progress = 1;
  return out;
}

async function processVideo(job, input, o) {
  const inExt = extOf(job.name);
  const q = o.quality || 'balanced';
  let fmt = o.videoFormat;
  if (fmt === 'keep') fmt = ['mp4', 'mov', 'mkv', 'webm'].includes(inExt) ? inExt : 'mp4';

  if (['mp3', 'm4a'].includes(fmt)) {
    const out = await ffmpegJob(job, input, ['-vn', ...audioArgs(fmt, q)], fmt);
    return { out, ext: fmt, sameFormat: false };
  }

  const h = Number(o.videoHeight) || 0;
  if (fmt === 'gif') {
    const gh = h || 480;
    const fps = q === 'high' ? 15 : q === 'balanced' ? 12 : 10;
    const vf = `fps=${fps},scale=-2:min(ih\\,${gh}):flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer`;
    const out = await ffmpegJob(job, input, ['-vf', vf, '-loop', '0'], 'gif');
    return { out, ext: 'gif', sameFormat: inExt === 'gif' };
  }

  const vf = h ? ['-vf', `scale=-2:min(ih\\,${h})`] : [];
  let args;
  if (fmt === 'webm') {
    args = [...vf, '-c:v', 'libvpx-vp9', '-crf', String(CRF.vp9[q]), '-b:v', '0', '-row-mt', '1',
      '-deadline', 'good', '-cpu-used', '4', '-c:a', 'libopus', '-b:a', ABR[q]];
  } else {
    const codec = o.videoCodec === 'h265' ? 'h265' : 'h264';
    args = [...vf,
      '-c:v', codec === 'h265' ? 'libx265' : 'libx264',
      '-crf', String(CRF[codec][q]), '-preset', 'medium', '-pix_fmt', 'yuv420p',
      ...(codec === 'h265' ? ['-tag:v', 'hvc1', '-x265-params', 'log-level=error'] : []),
      '-c:a', 'aac', '-b:a', ABR[q]];
    if (fmt !== 'mkv') args.push('-movflags', '+faststart');
  }
  const out = await ffmpegJob(job, input, args, fmt);
  return { out, ext: fmt, sameFormat: fmt === inExt };
}

async function processAudio(job, input, o) {
  const inExt = extOf(job.name);
  let fmt = o.audioFormat;
  if (fmt === 'keep') fmt = ['mp3', 'm4a', 'wav', 'flac', 'ogg'].includes(inExt) ? inExt : 'mp3';
  if (['wav', 'flac'].includes(fmt) && fmt === inExt) {
    job.hint = `${fmt.toUpperCase()} 本身不会变小，想压缩请把输出格式选成 MP3 或 M4A`;
  }
  const out = await ffmpegJob(job, input, ['-vn', ...audioArgs(fmt, o.quality)], fmt);
  return { out, ext: fmt, sameFormat: fmt === inExt };
}

async function processPdf(job, input, o) {
  const gs = bins().gs;
  if (!gs) throw new Error('还没装 Ghostscript：终端运行 brew install ghostscript');
  const preset = { high: '/printer', balanced: '/ebook', small: '/screen' }[o.quality] || '/ebook';
  const out = path.join(TMP_DIR, `${job.id}-out.pdf`);
  await run(gs, ['-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.5', `-dPDFSETTINGS=${preset}`,
    '-dNOPAUSE', '-dQUIET', '-dBATCH', '-dDetectDuplicateImages=true', `-sOutputFile=${out}`, input], job);
  job.progress = 1;
  return { out, ext: 'pdf', sameFormat: true };
}

async function processDoc(job, input, o) {
  const so = bins().soffice;
  if (!so) throw new Error('文档转 PDF 需要 LibreOffice：终端运行 brew install --cask libreoffice');
  const dir = path.join(TMP_DIR, `${job.id}-doc`);
  fs.mkdirSync(dir, { recursive: true });
  job.tmp.push(dir);
  // LibreOffice 按原文件名输出，先复制成带正确扩展名的文件
  const named = path.join(dir, `input.${extOf(job.name)}`);
  fs.copyFileSync(input, named);
  // LibreOffice 自带的 fontconfig 找不到 macOS 字体（中文会变空白），用项目里的 fonts.conf 指路
  const env = { ...ENV, FONTCONFIG_FILE: path.join(__dirname, 'fonts.conf') };
  await run(so, ['--headless', `-env:UserInstallation=file://${dir}/profile`, '--convert-to', 'pdf', '--outdir', dir, named], job, null, env);
  const out = path.join(dir, 'input.pdf');
  if (!fs.existsSync(out)) throw new Error('LibreOffice 没有生成 PDF');
  job.progress = 1;
  return { out, ext: 'pdf', sameFormat: false };
}

async function passthrough(job, input) {
  const out = path.join(TMP_DIR, `${job.id}-out.${extOf(job.name) || 'bin'}`);
  fs.copyFileSync(input, out);
  job.progress = 1;
  return { out, ext: extOf(job.name), sameFormat: true, staging: true };
}

// ---------- 任务队列 ----------
const jobs = new Map();
const queue = [];
let running = 0;
const CONCURRENCY = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4)));

function publicJob(j) {
  const { proc, tmp, input, opts, outPath, ...rest } = j;
  return rest;
}

async function execute(job) {
  job.status = 'running';
  job.startedAt = Date.now();
  const o = job.opts;
  try {
    let r;
    if (o.mode === 'zip') r = await passthrough(job, job.input);
    else if (job.category === 'image') r = await processImage(job, job.input, o);
    else if (job.category === 'video') r = await processVideo(job, job.input, o);
    else if (job.category === 'audio') r = await processAudio(job, job.input, o);
    else if (job.category === 'pdf') r = await processPdf(job, job.input, o);
    else if (job.category === 'doc') r = await processDoc(job, job.input, o);
    else throw new Error('不认识这种文件格式');

    const base = path.basename(job.name, path.extname(job.name));
    let outSize = fs.statSync(r.out).size;
    // 压缩后反而变大：保留原文件
    if (r.sameFormat && !r.staging && outSize >= job.inSize) {
      fs.copyFileSync(job.input, r.out);
      outSize = job.inSize;
      job.note = '原文件已经很精简，保留原文件';
    }
    if (job.hint) job.note = job.hint;
    if (r.staging) {
      job.outPath = r.out;
    } else {
      job.outPath = uniquePath(OUT_DIR, r.sameFormat ? `${base}_compressed` : base, r.ext);
      fs.renameSync(r.out, job.outPath);
    }
    job.outName = path.basename(job.outPath);
    job.outSize = outSize;
    job.status = 'done';
  } catch (e) {
    if (job.status !== 'canceled') {
      job.status = 'error';
      job.error = String(e.message || e);
    }
  } finally {
    job.elapsed = Date.now() - job.startedAt;
    for (const t of [job.input, ...job.tmp]) fs.rm(t, { recursive: true, force: true }, () => {});
  }
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift();
    if (job.status !== 'queued') continue;
    running++;
    execute(job).finally(() => { running--; pump(); });
  }
}

// ---------- HTTP ----------
const app = express();

// 安全检查：服务只监听本机，但浏览器里打开的任何网页都能向 localhost 发请求。
// 1) Host 必须是本机地址 —— 防止 DNS 重绑定
// 2) 浏览器带了 Origin 的话，必须是本程序自己的页面 —— 防止别的网站偷偷提交转换任务
const LOCAL_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
app.use((req, res, next) => {
  if (!LOCAL_HOSTS.has(String(req.headers.host || '').toLowerCase())) {
    return res.status(403).send('Forbidden: bad Host header');
  }
  const origin = req.headers.origin;
  if (origin && !LOCAL_HOSTS.has(origin.replace(/^https?:\/\//i, '').toLowerCase())) {
    return res.status(403).send('Forbidden: cross-origin request');
  }
  next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const upload = multer({ dest: TMP_DIR });

app.get('/api/capabilities', (req, res) => {
  const b = bins();
  res.json({ ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, !!v])), outDir: OUT_DIR, types: TYPES });
});

app.post('/api/jobs', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有收到文件' });
  // 某些 multer 版本把 UTF-8 文件名当 latin1 解析；只在确实是这种情况时还原
  let name = req.file.originalname;
  if (/^[\x00-\xff]*$/.test(name) && /[\x80-\xff]/.test(name)) {
    const fixed = Buffer.from(name, 'latin1').toString('utf8');
    if (!fixed.includes('�')) name = fixed;
  }
  let opts = {};
  try { opts = JSON.parse(req.body.options || '{}'); } catch {}
  const job = {
    id: crypto.randomUUID(), name, category: categoryOf(name), inSize: req.file.size,
    status: 'queued', progress: 0, input: req.file.path, opts, tmp: [], createdAt: Date.now(),
  };
  jobs.set(job.id, job);
  queue.push(job);
  pump();
  res.json(publicJob(job));
});

app.get('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.status(404).json({ error: '任务不存在' });
  res.json(publicJob(j));
});

app.delete('/api/jobs/:id', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j) return res.status(404).json({ error: '任务不存在' });
  if (j.status === 'queued' || j.status === 'running') {
    j.status = 'canceled';
    if (j.proc) j.proc.kill('SIGKILL');
  }
  res.json(publicJob(j));
});

app.get('/api/jobs/:id/download', (req, res) => {
  const j = jobs.get(req.params.id);
  if (!j || j.status !== 'done' || !fs.existsSync(j.outPath)) return res.status(404).send('文件不存在');
  res.download(j.outPath, j.outName);
});

app.post('/api/zip', async (req, res) => {
  const list = (req.body.ids || []).map((id) => jobs.get(id)).filter((j) => j && j.status === 'done' && fs.existsSync(j.outPath));
  if (!list.length) return res.status(400).json({ error: '没有可打包的文件' });
  // 用 Python zipfile 打包：它会给中文文件名打上 UTF-8 标记，Windows 解压也不乱码
  const py = findBin('python3');
  if (!py) return res.status(500).json({ error: '找不到 python3' });
  // 先把文件按最终名字放进临时目录，避免重名和奇怪的路径
  const stage = path.join(TMP_DIR, `zip-${crypto.randomUUID()}`);
  fs.mkdirSync(stage);
  const used = new Set();
  for (const j of list) {
    let n = j.opts.mode === 'zip' ? j.name : j.outName;
    const ext = path.extname(n), b = path.basename(n, ext);
    for (let i = 1; used.has(n); i++) n = `${b} (${i})${ext}`;
    used.add(n);
    fs.copyFileSync(j.outPath, path.join(stage, n));
  }
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
  const zipPath = uniquePath(OUT_DIR, `打包-${stamp}`, 'zip');
  try {
    const level = req.body.quality === 'small' ? '9' : '6';
    const script = [
      'import os, sys, zipfile',
      'out, src, lvl = sys.argv[1], sys.argv[2], int(sys.argv[3])',
      'with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=lvl) as z:',
      '    for n in sorted(os.listdir(src)):',
      '        z.write(os.path.join(src, n), n)',
    ].join('\n');
    await new Promise((resolve, reject) => {
      const p = spawn(py, ['-I', '-c', script, zipPath, stage, level], { env: ENV });
      p.on('close', (c) => (c === 0 ? resolve() : reject(new Error('zip 失败'))));
      p.on('error', reject);
    });
    const zjob = {
      id: crypto.randomUUID(), name: path.basename(zipPath), status: 'done', outPath: zipPath,
      outName: path.basename(zipPath), outSize: fs.statSync(zipPath).size, opts: {}, tmp: [],
    };
    jobs.set(zjob.id, zjob);
    res.json({ id: zjob.id, name: zjob.outName, size: zjob.outSize });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    fs.rm(stage, { recursive: true, force: true }, () => {});
  }
});

app.post('/api/reveal', (req, res) => {
  const j = req.body.id && jobs.get(req.body.id);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const target = j && j.outPath && fs.existsSync(j.outPath) && !j.outPath.startsWith(TMP_DIR) ? ['-R', j.outPath] : [OUT_DIR];
  spawn('open', target).on('error', () => {});
  res.json({ ok: true });
});

// 网页每 30 秒报一次到；所有页面都关掉、也没有任务在跑，10 分钟后自动退出
let lastSeen = Date.now();
const IDLE_EXIT_MS = 10 * 60 * 1000;
app.post('/api/ping', (req, res) => { lastSeen = Date.now(); res.json({ ok: true }); });
setInterval(() => {
  if (Date.now() - lastSeen > IDLE_EXIT_MS && running === 0 && queue.length === 0) {
    console.log('页面已关闭一段时间，自动退出');
    process.exit(0);
  }
}, 60 * 1000).unref();

const server = app.listen(PORT, '127.0.0.1', () => {
  console.log(`文件转换器已启动：http://localhost:${PORT}`);
  console.log(`输出目录：${OUT_DIR}`);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log('转换器已经在运行了'); process.exit(0); }
  throw e;
});
