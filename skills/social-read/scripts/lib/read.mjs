import { fetchText, parseLink } from './http.mjs';

function platformOf({ hostname }) {
  const match = domain => hostname === domain || hostname.endsWith('.' + domain);
  if (match('youtube.com') || match('youtu.be') || match('youtube-nocookie.com')) return 'youtube';
  if (match('x.com') || match('twitter.com')) return 'x';
  if (match('threads.net') || match('threads.com')) return 'threads';
  return ['instagram', 'linkedin', 'tiktok', 'facebook'].find(p => match(p + '.com')) || 'web';
}

function decode(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (_, code) => {
    if (code[0] !== '#') return entities[code.toLowerCase()];
    const n = Number(code.slice(1).replace(/^x/i, '0x'));
    return n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD';
  }).trim();
}

function preview(html) {
  const head = html.split(/<\/head\s*>|<body\b/i, 1)[0].slice(0, 256000)
    .replace(/<!--.*?-->|<script\b[^>]*>.*?<\/script\s*>/gis, '');
  const tags = {};
  for (const [tag] of head.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = Object.create(null);
    for (const [, name, value] of tag.matchAll(/\s([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g)) {
      attrs[name.toLowerCase()] = value.replace(/^["']|["']$/g, '');
    }
    const key = (attrs.name || attrs.property || '').toLowerCase();
    if (/^(?:(?:og|twitter):(?:title|description|image|site_name)|description)$/.test(key) && attrs.content) {
      tags[key] ??= decode(attrs.content.slice(0, 4096));
    }
  }
  const title = head.match(/<title\b[^>]*>([^<]*)<\/title>/i)?.[1];
  if (title) tags.title = decode(title.slice(0, 1024));
  return tags;
}

async function getJSON(fetch, url, notes, label, headers) {
  try {
    const { status, text } = await fetch(url, headers);
    if (status === 200) return JSON.parse(text);
    notes.push(label + ' returned HTTP ' + status + '.');
  } catch {
    notes.push(label + ' request failed or returned invalid JSON.');
  }
}

async function readPage(url, result, fetch) {
  try {
    const page = await fetch(url.href);
    result.http = page.status;
    const tags = preview(page.text);
    const wall = /\b(?:log ?in|sign ?in|captcha|enable javascript|access denied|just a moment)\b/i;
    const generic = /^(?:x|twitter|instagram|facebook|threads|linkedin|tiktok(?: - make your day)?|youtube)$/i;
    const useful = ['og:title', 'twitter:title', 'title', 'og:description', 'twitter:description', 'description']
      .some(k => tags[k] && !generic.test(tags[k]));
    if (page.status !== 200 || !useful ||
        wall.test(tags.title || tags['og:title'] || '') || /\/(?:login|signin|challenge)\b/i.test(page.url?.pathname || '')) {
      result.notes.push('Limited or walled public page (HTTP ' + page.status + ').');
    } else {
      result.public = tags;
      result.status = 'preview';
      result.sources.push('public page tags');
    }
    return page.url;
  } catch {
    result.notes.push('Public page request failed, timed out or was blocked.');
  }
}

async function readEmbed(url, platform, result, fetch) {
  const endpoint = 'https://www.' + platform + '.com/oembed?url=' + encodeURIComponent(url);
  const data = await getJSON(fetch, endpoint, result.notes, platform + ' oEmbed');
  if (typeof data?.title !== 'string' || !data.title.trim()) {
    if (data) result.notes.push(platform + ' oEmbed supplied no title or caption.');
    return false;
  }
  result.embed = { title: data.title, author: data.author_name, thumbnail: data.thumbnail_url };
  result.status = 'preview';
  result.sources.push(platform + ' oEmbed');
  return true;
}

async function youtube(url, result, key, fetch) {
  const id = /(^|\.)youtu\.be$/.test(url.hostname) ? url.pathname.split('/')[1]
    : url.pathname === '/watch' ? url.searchParams.get('v')
    : url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1];
  if (!/^[\w-]{11}$/.test(id || '')) {
    result.notes.push('No supported YouTube video ID. Checking the page only.');
    return readPage(url, result, fetch);
  }
  result.video_id = id;
  if (key) {
    const endpoint = 'https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=' + id;
    const data = await getJSON(fetch, endpoint, result.notes, 'YouTube Data API', { 'X-Goog-Api-Key': key });
    const video = data?.items?.[0];
    if (video?.id === id && video.snippet?.title) {
      const { title, channelTitle, publishedAt, description } = video.snippet;
      result.api = {
        title, channel: channelTitle, published: publishedAt, duration: video.contentDetails?.duration,
        views: video.statistics?.viewCount, likes: video.statistics?.likeCount,
        comments: video.statistics?.commentCount, description: description?.slice(0, 600),
      };
      result.status = 'metadata';
      result.sources.push('YouTube Data API');
      return;
    }
    result.notes.push('No matching API metadata. Trying a public preview.');
  } else {
    result.notes.push('Set YOUTUBE_API_KEY for duration, description and public counts.');
  }
  const canonical = 'https://www.youtube.com/watch?v=' + id;
  if (!await readEmbed(canonical, 'youtube', result, fetch)) await readPage(new URL(canonical), result, fetch);
}

async function expandX(url, result, fetch) {
  const id = url.pathname.match(/^\/(?:\w+|i\/web)\/status\/(\d{1,20})(?:\/|$)/)?.[1];
  if (!id) {
    result.notes.push('No supported X status ID.');
    return;
  }
  // The opt-in provider receives the numeric ID only, never the input URL.
  const data = await getJSON(fetch, 'https://api.fxtwitter.com/status/' + id, result.notes, 'FxTwitter');
  const tweet = data?.tweet;
  if (tweet?.id !== id) {
    result.notes.push('No matching post from FxTwitter.');
    return;
  }
  const post = { id, author: tweet.author?.screen_name, text: tweet.text };
  if (tweet.quote) post.quote = { url: tweet.quote.url, text: tweet.quote.text };
  if (tweet.article) {
    const { title, content, preview_text } = tweet.article;
    const blocks = Array.isArray(content?.blocks) ? content.blocks : [];
    const text = blocks.map(b => b?.text).filter(Boolean).join('\n').trim();
    post.article = text ? { title, text } : { title, preview: preview_text };
    if (!text) result.notes.push('Article body unavailable.');
  }
  if (Array.isArray(tweet.media?.all) && tweet.media.all.length) {
    post.media = tweet.media.all.filter(Boolean).map(({ type, url, duration }) => ({ type, url, duration }));
    result.notes.push('Media links only. Attachments were not inspected.');
  }
  if (!(post.text || post.media?.length || post.article || post.quote?.text)) {
    result.notes.push('FxTwitter returned an empty post.');
    return;
  }
  result.post = post;
  result.status = 'post';
  result.sources.push('FxTwitter (public post)');
  result.notes.push('Single post only. Thread replies not retrieved.');
}

export async function readLink(input, { key, expand = false, fetch = fetchText } = {}) {
  const url = parseLink(input);
  const platform = platformOf(url);
  const result = { platform, status: 'unavailable', sources: [], notes: [] };
  if (platform === 'youtube') {
    await youtube(url, result, key, fetch);
  } else if (platform === 'tiktok') {
    // Resolve short shares before sending a canonical, query-free video URL to oEmbed.
    const path = /^\/@[\w.-]+\/video\/\d+\/?$/;
    const direct = path.test(url.pathname);
    const target = direct ? url : await readPage(url, result, fetch);
    if (target && platformOf(target) === 'tiktok' && path.test(target.pathname)) {
      const ok = await readEmbed('https://www.tiktok.com' + target.pathname, 'tiktok', result, fetch);
      if (!ok && direct) await readPage(url, result, fetch);
    }
  } else {
    if (platform === 'instagram') {
      result.shortcode = url.pathname.match(/\/(?:p|reels?|tv)\/([\w-]+)/)?.[1] || null;
    }
    await readPage(url, result, fetch);
    if (platform === 'x') {
      if (expand) await expandX(url, result, fetch);
      else result.notes.push('Use --expand-x to look up a public post ID via FxTwitter.');
    }
  }
  if (result.status === 'preview') result.notes.push('Preview only. Text may be truncated or generic.');
  return result;
}
