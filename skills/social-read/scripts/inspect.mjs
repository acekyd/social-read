#!/usr/bin/env node
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseLink } from './lib/http.mjs';
import { readLink } from './lib/read.mjs';
import { tools, collectImages, imageTargets, inspectFile, retrieve } from './lib/media.mjs';

function argumentsForInspection() {
  const {values, positionals} = parseArgs({allowPositionals:true, options:{
    check:{type:'boolean'}, file:{type:'string'}, at:{type:'string'},
    images:{type:'boolean'}, captions:{type:'boolean'}, transcribe:{type:'boolean'},
    'expand-x':{type:'boolean'}, lang:{type:'string',default:'en'},
  }});
  if (values.check && process.argv.length === 3) return values;
  if (values.check || values.lang.toLowerCase() === 'all' || (values.file ? positionals.length !== 0 : positionals.length !== 1) ||
      !/^[a-z]{2,3}(-[a-z0-9]{2,8}){0,2}$/i.test(values.lang) ||
      (values.images && (values.captions || values.transcribe || values.at)) ||
      (values.captions && (values.file || values.transcribe || values.at))) throw new Error();
  if (values.at !== undefined) {
    const times = values.at.split(',');
    if (times.length > 20 || times.some(t => !/^\d{1,6}(\.\d{1,3})?$/.test(t))) throw new Error();
    values.at = [...new Set(times.map(Number))];
  }
  if (!values.file) values.url = parseLink(positionals[0]);
  return values;
}

async function main(options) {
  if (options.check) {
    console.log(JSON.stringify({node: process.versions.node, ...tools()}, null, 2));
    return;
  }
  const directory = mkdtempSync(join(tmpdir(), 'social-read-'));
  const report = {directory, images:[], frames:[], notes:[]};
  try {
    let path = options.file;
    const url = options.url;
    if (url && /\.(?:jpe?g|png|gif|webp)$/i.test(url.pathname)) {
      await collectImages(report, [{url,kind:'direct image'}]);
    } else if (url) {
      report.post = await readLink(url, {key:process.env.YOUTUBE_API_KEY?.trim(), expand:options['expand-x']});
      if (!options.captions) await collectImages(report, imageTargets(report.post));
      if (!options.images) path = await retrieve(report, url, options);
    }
    if (path) inspectFile(report, path, options);
    if (options.images && !report.images.length) report.notes.push('No accessible photo or preview image.');
  } catch {
    report.notes.push('Inspection failed. Check source access and installed tools.');
  }
  console.log(JSON.stringify(report, null, 2));
  if (!report.images.length && !report.media && !report.transcript) process.exitCode = 1;
}

let options;
try { options = argumentsForInspection(); } catch {
  console.error('Usage: inspect.mjs --check | (HTTPS_URL | --file PATH) [--images | --captions | --transcribe] [--at 0,1.5,4] [--lang en] [--expand-x]');
  process.exitCode = 2;
}
if (options) await main(options);
