#!/usr/bin/env node
import { readLink } from './lib/read.mjs';

const usage = `Usage: social-read [--expand-x] [--json] <https-url>

Read one public link. Output is always JSON.
  --expand-x   Also send a public X post ID to FxTwitter
  --json       Accepted for compatibility
  -h, --help   Show this help

Optional environment variable: YOUTUBE_API_KEY`;

const args = process.argv.slice(2);
const links = args.filter(arg => !arg.startsWith('-'));
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage);
} else if (links.length !== 1 || args.some(a => a.startsWith('-') && !['--json', '--expand-x'].includes(a))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  try {
    const result = await readLink(links[0], {
      key: process.env.YOUTUBE_API_KEY?.trim(), expand: args.includes('--expand-x'),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === 'unavailable') process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof TypeError && error.code !== 'ERR_INVALID_URL'
      ? 'Could not process the response.' : 'Expected a public HTTPS URL with no credentials or custom port.');
    process.exitCode = error instanceof TypeError && error.code !== 'ERR_INVALID_URL' ? 1 : 2;
  }
}
