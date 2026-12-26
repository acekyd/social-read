import assert from 'node:assert/strict';
import test from 'node:test';
import { readLink } from '../lib/read.mjs';

const page = (text, status = 200) => ({ status, text });
const json = value => page(JSON.stringify(value));
const preview = page('<title>A preview</title>');
const x = 'https://x.com/author/status/123/photo/1?t=private';
function stub(...responses) {
  const calls = [];
  const fetch = async (url, headers) => {
    calls.push({url, headers});
    const result = responses.shift();
    if (result instanceof Error) throw result;
    return result;
  };
  return { calls, fetch };
}

test('X defaults to one request and never expands a profile', async () => {
  const { calls, fetch } = stub(preview, preview);
  const result = await readLink(x, { fetch });
  assert.equal(result.status, 'preview');
  assert.match(result.notes[0], /--expand-x/);
  const profile = 'https://twitter.com/author';
  await readLink(profile, { fetch, expand: true });
  assert.deepEqual(calls.map(c => c.url), [x, profile]);
});

test('X expansion sends only the ID and separates quotes, articles and media', async () => {
  const tweet = {
    id: '123', text: 'Post', quote: { text: 'Quoted' },
    article: { title: 'Title', content: { blocks: [{ text: 'One' }, { text: 'Two' }] } },
    media: { all: [{ type: 'video', url: 'https://example.com/clip' }] },
  };
  const { calls, fetch } = stub(preview, json({tweet}));
  const r = await readLink(x, { fetch, expand: true });
  assert.equal(r.status, 'post');
  assert.equal(r.post.quote.text, 'Quoted');
  assert.equal(r.post.article.text, 'One\nTwo');
  assert.equal(r.post.media[0].url, 'https://example.com/clip');
  assert.match(r.notes.join(' '), /links only.*Thread replies/);
  assert.equal(calls[1].url, 'https://api.fxtwitter.com/status/123');
  assert.doesNotMatch(JSON.stringify(r), /private/);
});

test('invalid, unrelated or failed X responses preserve preview without attribution', async () => {
  for (const response of [page('', 429), json({tweet:{id:'999',text:'wrong'}}), page('{'), new Error()]) {
    const { fetch } = stub(preview, response);
    const r = await readLink(x, { fetch, expand: true });
    assert.equal(r.status, 'preview');
    assert.equal(r.post, undefined);
  }
});

test('a failed X page can still yield an article preview', async () => {
  const { fetch } = stub(new Error(), json({ tweet: { id: '123', article: { preview_text: 'Intro' } } }));
  const r = await readLink(x, { fetch, expand: true });
  assert.equal(r.post.article.preview, 'Intro');
  assert.match(r.notes.join(' '), /Article body unavailable/);
});

const id = 'jNQXAC9IVRw';
test('YouTube URL formats use keyless oEmbed without share parameters', async () => {
  for (const path of ['youtu.be/' + id, 'youtube.com/watch?v=' + id, ...['shorts','embed','live'].map(p => 'm.youtube.com/' + p + '/' + id)]) {
    const { fetch, calls } = stub(json({title: 'Title', author_name: 'Creator', html: '<iframe>'}));
    const r = await readLink('https://' + path + (path.includes('?') ? '&' : '?') + 'si=secret', { fetch });
    assert.equal(r.video_id, id);
    assert.equal(r.embed.author, 'Creator');
    assert.equal(r.status, 'preview');
    assert.equal(r.embed.html, undefined);
    assert.doesNotMatch(calls[0].url, /secret/);
  }
});

test('YouTube API key only goes to Google in a header', async () => {
  const { fetch, calls } = stub(json({ items: [{
    id, snippet: {title: 'Title', description: 'a'.repeat(800)}, statistics: {viewCount:'10'},
  }]}));
  const r = await readLink('https://youtu.be/' + id, { key:'sample-key', fetch });
  assert.equal(r.status, 'metadata');
  assert.equal(r.api.views, '10');
  assert.equal(r.api.description.length, 600);
  assert.equal(new URL(calls[0].url).hostname, 'www.googleapis.com');
  assert.equal(calls[0].headers['X-Goog-Api-Key'], 'sample-key');
  assert.doesNotMatch(JSON.stringify(r) + calls[0].url, /sample-key/);
});

test('YouTube API failure falls back without passing on credentials', async () => {
  const { fetch, calls } = stub(page('',403), json({title:'Title'}));
  const r = await readLink('https://youtu.be/' + id, {key:'sample-key', fetch});
  assert.equal(r.status, 'preview');
  assert.match(r.notes[0], /403/);
  assert.equal(calls[1].headers, undefined);
});

test('Instagram, Threads, LinkedIn and other page tags can use either attribute order', async () => {
  for (const platform of ['instagram', 'threads', 'linkedin', 'facebook', 'web']) {
    const { fetch } = stub(page('<META content="One &amp; two &#x1F44B;" property="og:title"><meta name=description content=\'example\'><body><meta name="description" content="bad">'));
    const host = platform === 'web' ? 'fakeyoutube' : platform;
    const r = await readLink('https://www.' + host + '.com/p/Ab_1/', { fetch });
    assert.equal(r.platform, platform);
    assert.equal(r.public['og:title'], 'One & two 👋');
    assert.equal(r.public.description, 'example');
    if (platform === 'instagram') assert.equal(r.shortcode, 'Ab_1');
  }
});

test('TikTok uses a canonical link even after a short share redirects', async () => {
  const url = new URL('https://www.tiktok.com/@author/video/123?share=secret');
  const { fetch, calls } = stub({...preview, url}, json({title:'Caption'}));
  const r = await readLink('https://vm.tiktok.com/code/', { fetch });
  assert.equal(r.embed.title, 'Caption');
  assert.equal(new URL(calls[1].url).searchParams.get('url'), url.origin + url.pathname);
});

test('wall, missing tags and server errors are unavailable', async () => {
  for (const response of [page('<title>Sign in</title>'), page(''), page('<title>Oops</title>',403), new Error('secret')]) {
    const { fetch } = stub(response);
    const r = await readLink('https://example.com/', { fetch });
    assert.equal(r.status, 'unavailable');
    assert.deepEqual(r.sources, []);
    assert.doesNotMatch(JSON.stringify(r), /secret/);
  }
});

test('TikTok embed IDs and generic titles are not captions', async () => {
  const { fetch } = stub(json({embed_product_id:'123'}), page('<title>TikTok - Make Your Day</title>'));
  const r = await readLink('https://www.tiktok.com/@author/video/123', { fetch });
  assert.equal(r.status, 'unavailable');
  assert.match(r.notes.join(' '), /no title or caption/);
});
