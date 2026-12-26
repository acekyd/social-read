import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join, resolve } from 'node:path';
import { parseLink, fetchImage, fetchText } from './http.mjs';

function binary(name) {
  const paths = isAbsolute(name) ? [name] : (process.env.PATH || '').split(delimiter)
    .filter(isAbsolute).map(dir => join(dir, name + (process.platform === 'win32' ? '.exe' : '')));
  return paths.find(path => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch { return false; }
  });
}

export function tools() {
  const names = ['ffmpeg', 'ffprobe', 'yt-dlp', 'deno', 'whisper', 'parakeet-mlx'];
  return Object.fromEntries(names.map(name => [name, Boolean(binary(name))]));
}

// Never interpolate post data into shell commands or expose process diagnostics
// containing signed links. Keep execution inside the per-invocation output folder.
function run(dir, tool, args, timeout = 30000) {
  const exe = binary(tool);
  if (!exe) return null;
  const env = {};
  for (const key of ['PATH','HOME','USERPROFILE','SystemRoot','TEMP','TMP','TMPDIR','LANG',
    'LC_ALL','HF_HOME','HF_HUB_OFFLINE','XDG_CACHE_HOME']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const proc = spawnSync(exe, args, {
    cwd: dir, env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'],
    timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, windowsHide: true,
  });
  return proc.status === 0 ? proc.stdout : null;
}

export function canonicalVideo(input) {
  const u = parseLink(input);
  const host = u.hostname.replace(/^(?:www|m|mobile)\./, '');
  const path = u.pathname;
  if (['youtu.be','youtube.com','youtube-nocookie.com'].includes(host)) {
    const id = host === 'youtu.be' ? path.slice(1).split('/')[0] : path === '/watch'
      ? u.searchParams.get('v') : path.match(/^\/(?:embed|shorts|live)\/([\w-]+)/)?.[1];
    if (/^[\w-]{11}$/.test(id || '')) return 'https://www.youtube.com/watch?v=' + id;
  }
  if (host === 'instagram.com' && /^\/(?:reels?|p|tv)\/[\w-]+\/?$/.test(path)) {
    return 'https://www.instagram.com' + path.replace('/reels/', '/reel/');
  }
  if (host === 'tiktok.com' && /^\/@[\w.-]+\/video\/\d+\/?$/.test(path)) {
    return 'https://www.tiktok.com' + path;
  }
  if (host === 'x.com' || host === 'twitter.com') {
    const post = path.match(/^\/(\w+|i\/web)\/status\/(\d{1,20})(?:\/|$)/);
    if (post) return 'https://x.com/' + post[1] + '/status/' + post[2];
  }
}

async function videoTarget(url) {
  const direct = canonicalVideo(url);
  if (direct) return direct;
  const u = parseLink(url);
  const share = /^(?:www\.)?instagram\.com$/.test(u.hostname) && u.pathname.startsWith('/share/');
  const short = /^(?:vm|vt|www)\.tiktok\.com$/.test(u.hostname);
  if (!share && !short) return;
  const final = canonicalVideo((await fetchText(u)).url);
  if (final?.startsWith(share ? 'https://www.instagram.com/' : 'https://www.tiktok.com/')) return final;
}

export function imageType(bytes) {
  const sig = bytes.subarray(0, 12).toString('hex');
  if (sig.startsWith('ffd8ff')) return 'jpg';
  if (sig.startsWith('89504e470d0a1a0a')) return 'png';
  if (/^47494638(37|39)61/.test(sig)) return 'gif';
  if (/^52494646.{8}57454250/.test(sig)) return 'webp';
}

export function imageTargets(post) {
  const photos = (post.post?.media || []).filter(m => m.type === 'photo' && typeof m.url === 'string');
  if (photos.length) return photos.slice(0, 4).map(p => ({ url: p.url, kind: 'attachment' }));
  const thumbnail = post.platform === 'youtube' && post.video_id
    ? 'https://i.ytimg.com/vi/' + post.video_id + '/hqdefault.jpg' : undefined;
  const url = post.public?.['og:image'] || post.public?.['twitter:image'] || post.embed?.thumbnail || thumbnail;
  return url ? [{url, kind:'preview'}] : [];
}

export async function collectImages(report, targets, get = fetchImage) {
  for (const {url, kind} of targets) {
    try {
      const bytes = await get(parseLink(url));
      const type = imageType(bytes);
      if (!type) throw new Error();
      const path = join(report.directory, 'image-' + (report.images.length + 1) + '.' + type);
      writeFileSync(path, bytes, {flag:'wx'});
      report.images.push({kind, path});
    } catch {
      report.notes.push('Could not retrieve a supported public image.');
    }
  }
}

function subtitle(dir) {
  const file = readdirSync(dir).find(f => /^captions\.[\w.-]+\.(?:vtt|srt)$/.test(f));
  if (!file) return;
  const path = join(dir, file);
  if (statSync(path).size <= 5_000_000 && /\d\d:\d\d[.,]\d+ -->/.test(readFileSync(path, 'utf8'))) {
    return {path, source:'platform subtitles (may be automatic)'};
  }
}

export async function retrieve(report, url, options) {
  const dir = report.directory;
  const target = await videoTarget(url).catch(() => undefined);
  if (!target) {
    report.notes.push('No supported single-video URL. A local file can be inspected instead.');
    return;
  }
  if (!binary('yt-dlp')) {
    report.notes.push('Install yt-dlp for public video and caption retrieval.');
    return;
  }
  const common = ['--ignore-config','--no-plugin-dirs','--no-remote-components','--no-cache-dir',
    '--no-playlist','--playlist-items','1','--no-progress','--socket-timeout','12',
    '--retries','1','--fragment-retries','1','--extractor-retries','1',
    '--match-filters','!is_live & duration <=? 1200'];
  const captions = ['--skip-download','--write-subs','--write-auto-subs','--sub-langs',options.lang,
    '--sub-format','vtt/srt','--max-filesize','5M','-o','captions.%(ext)s'];
  run(dir, 'yt-dlp', [...common, ...captions, '--', target], 60000);
  report.transcript = subtitle(dir);
  if (!report.transcript) report.notes.push('No usable platform subtitles in ' + options.lang + '.');
  if (options.captions) return;
  const format = 'best[height<=720]/bestvideo[height<=720]+bestaudio/best[height<=1080]';
  const ok = run(dir, 'yt-dlp', [...common, '--max-filesize','100M','-f',format,
    '-o','media.%(ext)s','--',target], 150000);
  const file = readdirSync(dir).find(f => /^media\.(?:mp4|mov|webm|mkv|m4v)$/i.test(f));
  if (ok !== null && file && nonempty(join(dir, file))) return join(dir, file);
  report.notes.push('Video unavailable, restricted or above download limits. Try an authorized local file.');
}

// Reject manifests and network protocols even for files disguised as videos.
const restricted = ['-protocol_whitelist','file','-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,flac,ogg,aac,aiff,avi,asf,mpeg,mpegts,gif'];
const quiet = ['-nostdin','-v','error','-n'];
const nonempty = path => existsSync(path) && statSync(path).size > 0;

export function sampling(duration) {
  const count = Math.min(12, Math.max(1, Math.ceil(duration * 2)));
  return Array.from({length:count}, (_,i) =>
    Number((i * Math.max(0, duration - Math.min(0.15, duration / 4)) / Math.max(1,count - 1)).toFixed(3)));
}

export function inspectFile(report, input, options) {
  const dir = report.directory;
  const path = resolve(input);
  if (!statSync(path).isFile()) throw new Error('Expected file');
  if (/\.(png|jpe?g|gif|webp)$/i.test(extname(path))) {
    report.images.push({path,kind:'local image'});
    return;
  }
  if (options.images) return;
  const info = run(dir,'ffprobe',['-v','error',...restricted,'-show_entries',
    'format=duration:stream=codec_type:stream_disposition=attached_pic','-of','json','-i',path]);
  const data = info && JSON.parse(info);
  const duration = Number(data?.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) {
    report.notes.push('Cannot probe media. Check the file format and ffprobe installation.');
    return;
  }
  const video = data.streams.some(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = data.streams.some(s => s.codec_type === 'audio');
  report.media = {path, duration, video, audio};
  if (video) {
    const times = options.at || sampling(duration);
    for (const seconds of times) {
      if (seconds >= duration) continue;
      const frame = join(dir, 'frame-' + seconds + '.jpg');
      const ok = run(dir,'ffmpeg',[...quiet, ...restricted, '-ss',String(seconds),'-i',path,
        '-frames:v','1','-vf','scale=min(1440\\,iw):-2','-q:v','2',frame]);
      if (ok !== null && nonempty(frame)) report.frames.push({seconds,path:frame});
    }
    if (report.frames.length < times.length) report.notes.push('Some frames unavailable. Check timestamps and FFmpeg.');
  }
  if (report.transcript || !options.transcribe) return;
  if (!audio || duration > 1200) {
    report.notes.push(audio ? 'Local transcription is limited to 20 minutes per clip.' : 'No audio stream.');
    return;
  }
  const engine = binary('parakeet-mlx') ? 'parakeet-mlx' : binary('whisper') ? 'whisper' : null;
  if (!engine) {
    report.notes.push('For local transcription add whisper or parakeet-mlx to PATH.');
    return;
  }
  const wav = join(dir, 'speech.wav');
  const extracted = run(dir,'ffmpeg',[...quiet,...restricted,'-i',path,'-vn','-t','1200',
    '-ac','1','-ar','16000','-c:a','pcm_s16le',wav],90000);
  const args = engine === 'whisper'
    ? [wav,'--model','base','--output_dir',dir,'--output_format','srt','--verbose','False']
    : [wav,'--output-dir',dir,'--output-format','srt','--output-template','{filename}'];
  const transcript = join(dir,'speech.srt');
  if (extracted === null || run(dir,engine,args,600000) === null || !nonempty(transcript)) {
    report.notes.push('Local recognition failed or returned no speech. Check the model and audio.');
    return;
  }
  report.transcript = {path:transcript,source:engine + ' (local automatic speech recognition)'};
}
