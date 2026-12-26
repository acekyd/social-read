import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  canonicalVideo, collectImages, imageTargets, sampling, tools, retrieve, inspectFile,
} from '../skills/social-read/scripts/lib/media.mjs';

const root = resolve('skills/social-read');
const dirFor = t => {
  const dir = mkdtempSync(join(tmpdir(), 'sr-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
};
const call = (dir, ...args) => spawnSync(process.execPath, [join(dir,'scripts/inspect.mjs'), ...args], {
  encoding:'utf8', env:{...process.env,TMPDIR:dir, TEMP:dir, TMP:dir, PATH:''},
});

test('the copied skill works alone, even without optional applications', t => {
  const dir = dirFor(t);
  cpSync(root, dir, {recursive:true});
  const result = call(dir,'--check');
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).ffmpeg, false);
  const local = join(dir,'frame with spaces.png');
  writeFileSync(local, Buffer.from('89504e470d0a1a0a','hex'));
  assert.equal(JSON.parse(call(dir,'--file',local).stdout).images[0].path, local);
  const audio = join(dir,'test.wav');
  writeFileSync(audio, 'test');
  const unavailable = call(dir,'--file',audio,'--transcribe');
  assert.equal(unavailable.status,1);
  assert.match(JSON.parse(unavailable.stdout).notes[0],/ffprobe/);
});

test('invalid input cannot select a different network target or inject tool options', t => {
  const dir = dirFor(t);
  cpSync(root, dir, {recursive:true});
  for (const args of [['--captions','http://localhost'],['--file','x','--at','-5'],
    ['--images','--transcribe','https://example.com'],['--lang','all','--file','x'],['--file','x','--at','0;echo'],
    ['--lang','en,.*','https://example.com/'],['https://example.com','https://example.org']]) {
    assert.equal(call(dir,...args).status, 2);
  }
});

test('only specific public video routes reach yt-dlp, without share tokens or playlists', () => {
  const links = [
    ['https://youtu.be/jNQXAC9IVRw?list=test','https://www.youtube.com/watch?v=jNQXAC9IVRw'],
    ['https://youtube.com/shorts/jNQXAC9IVRw','https://www.youtube.com/watch?v=jNQXAC9IVRw'],
    ['https://twitter.com/person/status/123/video/1','https://x.com/person/status/123'],
    ['https://instagram.com/reels/xx_1/?share=token','https://www.instagram.com/reel/xx_1/'],
    ['https://www.tiktok.com/@abc/video/123?token=x','https://www.tiktok.com/@abc/video/123'],
  ];
  for (const [url, expected] of links) assert.equal(canonicalVideo(url), expected);
  for (const url of ['https://example.org/video.mp4','https://youtube.com.evil.example/watch?v=jNQXAC9IVRw',
    'https://youtube.com/playlist?list=x','https://x.com/user','https://instagram.com/abc/']) {
    assert.equal(canonicalVideo(url), undefined);
  }
});

test('covers and photo attachments are labelled separately, invalid bodies rejected', async t => {
  const directory = dirFor(t);
  const report = {directory, images:[], notes:[]};
  const url = 'https://example.com/photo';
  const page = {public:{'og:image':url}};
  const post = {...page, post:{media:[{url,type:'photo'},{url,type:'video'}]}};
  assert.deepEqual(imageTargets(page), [{url,kind:'preview'}]);
  assert.deepEqual(imageTargets(post), [{url,kind:'attachment'}]);
  const data = Buffer.from('89504e470d0a1a0a','hex');
  await collectImages(report, imageTargets(post), async () => data);
  await collectImages(report, imageTargets(page), async () => Buffer.from('<html>'));
  assert.equal(report.images.length, 1);
  assert.deepEqual(readFileSync(report.images[0].path),data);
  assert.equal(report.notes.length, 1);
});

test('sampling remains bounded, covers the opening and stays within the clip', () => {
  for (const seconds of [0.02,1,6,37,1200]) {
    const times = sampling(seconds);
    assert.equal(times[0],0);
    assert.ok(times.length <= 12 && times.at(-1) < seconds);
    assert.equal(new Set(times).size,times.length);
  }
});

const available = tools();
const noVideo = !available.ffmpeg || !available.ffprobe;
test('real FFmpeg extracts requested frames and handles silent video', {skip:noVideo}, t => {
  const directory = dirFor(t);
  const path = join(directory,'my clip.mp4');
  const result = spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=128x72:d=2',
    '-c:v','mpeg4',path]);
  assert.equal(result.status,0,result.stderr.toString());
  const report = {directory,frames:[],notes:[]};
  inspectFile(report,path,{at:[0,1.5,10],transcribe:true});
  assert.equal(report.media.audio,false);
  assert.deepEqual(report.frames.map(f => f.seconds),[0,1.5]);
  assert.equal(readFileSync(report.frames[0].path).readUInt16BE(),0xffd8);
  assert.match(report.notes.join(' '),/No audio/);
});

test('subtitles-only retrieval skips video and preserves timecodes', {skip:process.platform === 'win32'}, async t => {
  const directory = dirFor(t);
  const tool = join(directory,'yt-dlp');
  const old = process.env.PATH;
  t.after(() => { process.env.PATH = old; });
  process.env.PATH = directory;
  writeFileSync(tool,'#!/bin/sh\ncase " $* " in\n*" --skip-download "*) printf "WEBVTT\\n\\n00:00:00.000 --> 00:00:01.000\\nHello\\n" >captions.en.vtt;;\n*) echo download >unexpected;;\nesac\n',{mode:0o755});
  const report = {directory,notes:[]};
  await retrieve(report,'https://youtu.be/jNQXAC9IVRw',{captions:true,lang:'en'});
  assert.equal(report.transcript.path,join(directory,'captions.en.vtt'));
  assert.deepEqual(readdirSync(directory).sort(),['captions.en.vtt','yt-dlp']);
});

test('a successful download goes through the real frame pipeline without a second transcription',
  {skip: noVideo || process.platform === 'win32'}, async t => {
    const directory = dirFor(t);
    const old = process.env.PATH;
    t.after(() => { process.env.PATH = old; });
    process.env.PATH = directory + ':' + old;
    writeFileSync(join(directory, 'yt-dlp'), `#!/bin/sh
case " $* " in
  *" --skip-download "*) printf 'WEBVTT\\n\\n00:00:00.000 --> 00:00:01.000\\nStart\\n' >captions.en.vtt ;;
  *) ffmpeg -v error -f lavfi -i color=green:s=128x72:d=2 -c:v mpeg4 media.mp4 ;;
esac
`, {mode:0o755});
    const report = {directory, notes:[], frames:[]};
    const path = await retrieve(report, 'https://www.instagram.com/reel/abc/', {lang:'en'});
    assert.equal(path, join(directory,'media.mp4'));
    inspectFile(report, path, {at:[1],transcribe:true});
    assert.equal(report.frames.length,1);
    assert.equal(report.transcript.path,join(directory,'captions.en.vtt'));
    assert.deepEqual(report.notes,[]);
  });
