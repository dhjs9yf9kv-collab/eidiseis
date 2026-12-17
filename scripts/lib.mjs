// Κοινές συναρτήσεις για τη λήψη και την ανίχνευση ροών RSS.
import Parser from 'rss-parser';
import { VirtualConsole } from 'jsdom';

export const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
export const parser = new Parser({
  timeout: 20000,
  customFields: { item: [['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumb'], ['content:encoded', 'contentEncoded']] },
});
export const vc = new VirtualConsole();

export async function get(url, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { signal: ac.signal, redirect: 'follow', headers: { 'User-Agent': UA, 'Accept-Language': 'el,en;q=0.8', Accept: '*/*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    // σέβεται charset (π.χ. windows-1253) από header ή από τη δήλωση XML/HTML
    const head = buf.subarray(0, 2000).toString('latin1');
    const cs = (r.headers.get('content-type') || '').match(/charset=([\w-]+)/i)?.[1] || head.match(/encoding=["']([\w-]+)/i)?.[1] || head.match(/charset=["']?([\w-]+)/i)?.[1] || 'utf-8';
    let txt;
    try { txt = new TextDecoder(cs).decode(buf); } catch { txt = buf.toString('utf8'); }
    return { txt, url: r.url };
  } finally { clearTimeout(t); }
}

export const looksFeed = (t) => /<(rss|feed|rdf:RDF)[\s>]/i.test(t.slice(0, 4000));
export async function tryFeed(url) {
  try {
    const { txt } = await get(url);
    if (!looksFeed(txt)) return null;
    const f = await parser.parseString(txt.replace(/^\uFEFF?\s+/, ''));
    return f.items?.length ? f : null;
  } catch { return null; }
}
export async function discover(site) {
  try {
    const { txt, url } = await get(site);
    const out = [];
    for (const m of txt.matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      if (!/rel=["']?[^"'>]*alternate/i.test(tag) || !/type=["']?application\/(rss|atom)\+xml/i.test(tag)) continue;
      const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
      if (href) try { out.push(new URL(href.replace(/&amp;/g, '&'), url).href); } catch {}
    }
    const o = new URL(url).origin;
    return [...out, o + '/feed/', o + '/rss', o + '/rss.xml', o + '/feed.xml', o + '/index.xml'];
  } catch { return []; }
}

