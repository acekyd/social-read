import { lookup } from 'node:dns';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';

const excluded = new BlockList();
for (const cidr of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24',
  '203.0.113.0/24', '224.0.0.0/3',
]) {
  const [ip, bits] = cidr.split('/');
  excluded.addSubnet(ip, Number(bits));
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
excluded.addSubnet('2001::', 23, 'ipv6');
excluded.addSubnet('2001:db8::', 32, 'ipv6');
excluded.addSubnet('2002::', 16, 'ipv6');
excluded.addSubnet('3fff::', 20, 'ipv6');

export function publicIP(ip) {
  if (isIP(ip) === 4) return !excluded.check(ip);
  return isIP(ip) === 6 && globalV6.check(ip, 'ipv6') && !excluded.check(ip, 'ipv6');
}

export function parseLink(input) {
  const url = new URL(input);
  const host = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      isIP(host.replace(/^\[|\]$/g, '')) || !host.includes('.') ||
      /(?:^|\.)(localhost|local|internal|home|lan)$/.test(host)) {
    throw new Error('Expected a public HTTPS hostname without credentials or a custom port.');
  }
  url.hostname = host;
  url.hash = '';
  return url;
}

// Filter the addresses returned directly to the TLS socket, including on redirects.
function publicLookup(host, options, done) {
  lookup(host, { all: true, family: options.family || 0 }, (err, records) => {
    if (err) return done(err);
    const safe = records.filter(record => publicIP(record.address));
    if (!safe.length) return done(new Error('No public address'));
    if (options.all) return done(null, safe);
    done(null, safe[0].address, safe[0].family);
  });
}

function request(url, headers, signal, image = false) {
  return new Promise((resolve, reject) => {
    const req = get(url, {
      agent: false, lookup: publicLookup, signal,
      headers: { 'User-Agent': 'social-read/0.2 (+https://github.com/acekyd/social-read)', ...headers },
    }, res => {
      res.on('error', reject);
      const status = res.statusCode;
      const location = res.headers.location;
      const allowed = image ? /^image\/(?:png|jpeg|webp|gif)\b/i
        : /^(?:text\/html|application\/(?:json|xhtml\+xml))\b/i;
      if (status !== 200 || !allowed.test(res.headers['content-type'] || '')) {
        resolve({ status, location, text: '' });
        res.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        if ((size += chunk.length) > (image ? 10 : 2) * 1024 * 1024) {
          res.destroy(new Error('Response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status, text: image ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}

export async function fetchText(input, headers = {}, send = request) {
  let url = parseLink(input);
  const signal = AbortSignal.timeout(12000);
  for (let hop = 0; hop <= 4; hop++) {
    const result = await send(url, headers, signal);
    if (![301, 302, 303, 307, 308].includes(result.status) || !result.location) {
      return { ...result, url };
    }
    if (Object.keys(headers).length) throw new Error('Refusing to redirect a keyed request');
    url = parseLink(new URL(result.location, url));
  }
  throw new Error('Too many redirects');
}

// Use the same socket-level address checks for CDN redirects as for post pages.
export async function fetchImage(input) {
  const { text } = await fetchText(input, {}, (url, headers, signal) =>
    request(url, headers, signal, true));
  if (!Buffer.isBuffer(text)) throw new Error('No public image');
  return text;
}
