import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fetchText, publicIP, parseLink } from '../lib/http.mjs';

test('require a public HTTPS hostname with no credentials or custom port', () => {
  for (const url of ['file:///tmp/file', 'http://example.org', 'https://localhost.',
    'https://127.1', 'https://[::1]', 'https://example.org:8888', 'https://user:pass@example.org',
    'https://service.internal', 'https://169.254.169.254/']) {
    assert.throws(() => parseLink(url));
  }
  assert.equal(parseLink('https://example.org/#frag').href, 'https://example.org/');
});

test('filter private and special-use DNS answers', () => {
  for (const ip of ['127.0.0.1','10.1.1.1','192.168.10.1','172.31.0.1','169.254.169.254',
    '0.0.0.0','100.64.1.1','::1','::ffff:127.0.0.1','fe80::a','fd00::1','2001:db8::1','2002::1']) {
    assert.equal(publicIP(ip), false, ip);
  }
  for (const ip of ['1.1.1.1','2606:4700:4700::1111']) assert.equal(publicIP(ip), true);
});

test('reject private redirects and never forward API headers', async () => {
  for (const [location, headers] of [['https://127.0.0.1', {}], ['https://example.org', {'X-Goog-Api-Key':'test'}]]) {
    let calls = 0;
    await assert.rejects(fetchText('https://example.com', headers, async () => {
      calls++;
      return {location, status:302};
    }));
    assert.equal(calls, 1);
  }
});

test('resolve relative redirects and bound redirect loops', async () => {
  const page = await fetchText('https://example.com', {}, async url =>
    url.pathname === '/' ? {location:'/post', status:301} : {status:200, text:'ok'});
  assert.equal(page.url.pathname, '/post');
  await assert.rejects(fetchText('https://example.com', {}, async () => ({location:'/',status:302})), /Too many/);
});

test('CLI reports help and bad input without echoing private links', () => {
  const run = (...args) => spawnSync(process.execPath, ['social-read.mjs', ...args], {encoding:'utf8'});
  assert.equal(run('--help').status, 0);
  for (const args of [[], ['--typo', 'https://example.org'], ['https://user:secret@example.com'], ['secret']]) {
    const r = run(...args);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.doesNotMatch(r.stderr, /secret/);
  }
});
