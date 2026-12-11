import { lookup } from 'node:dns/promises';

// 内部ネットワークへのアクセスを防ぐ
const isPublic = (ip) => {
  if (ip.includes(':')) return /^[23]/.test(ip) && !ip.startsWith('2002:');
  const [a, b] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) || (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19)));
};

async function getPage(start) {
  let url = new URL(start);
  const signal = AbortSignal.timeout(8000);
  for (let n = 0; n < 5; n++) {
    if (!/^https?:$/.test(url.protocol) || url.port) throw new Error('bad url');
    const ips = await lookup(url.hostname, { all: true });
    if (!ips.every((r) => isPublic(r.address))) throw new Error('blocked');
    const res = await fetch(url, {
      redirect: 'manual', signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; WishListPreview/1.0)', 'accept': 'text/html', 'accept-language': 'ja' },
    });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) { url = new URL(next, url); continue; }
    if (!res.ok) throw new Error('site returned ' + res.status);
    if (!res.headers.get('content-type')?.includes('text/html')) throw new Error('not a page');
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      chunks.push(chunk);
      if ((size += chunk.length) > 2_000_000) break;
    }
    return { html: Buffer.concat(chunks).toString('utf8'), url };
  }
  throw new Error('too many redirects');
}

function findImage(html) {
  for (const [tag] of html.matchAll(/<(?:meta|link)\b[^>]*>/gi)) {
    const attr = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attr[m[1].toLowerCase()] = m[2] ?? m[3];
    const key = (attr.property || attr.name || attr.itemprop || attr.rel || '').toLowerCase();
    if (['og:image', 'og:image:secure_url', 'twitter:image', 'image'].includes(key) && attr.content) return attr.content;
    if (key === 'image_src' && attr.href) return attr.href;
  }
  // Amazon向け
  return html.match(/data-old-hires="(https:[^"]+)"/)?.[1];
}

export default {
  async fetch(request) {
    const site = request.headers.get('sec-fetch-site');
    if (site && !['same-origin', 'none'].includes(site)) return new Response('forbidden', { status: 403 });
    try {
      const { html, url } = await getPage(new URL(request.url).searchParams.get('url'));
      const found = findImage(html);
      const image = found ? new URL(found.replaceAll('&amp;', '&'), url).href : '';
      return Response.json({ image }, { headers: { 'cache-control': 's-maxage=86400' } });
    } catch (e) {
      return Response.json({ image: '', error: String(e.message) }, { status: 502 });
    }
  },
};
