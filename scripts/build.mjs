// Μαζεύει τα άρθρα από όλες τις πηγές και γράφει τα δεδομένα της εφαρμογής στο _site/.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import Parser from 'rss-parser';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '_site');
const PREV = process.env.PAGES_URL || ''; // διεύθυνση της προηγούμενης έκδοσης, για να μην ξαναφέρνουμε πλήρη κείμενα
const PER_SOURCE = 25;
const MAX_FULLTEXT = Number(process.env.MAX_FULLTEXT || 200);
const RUN = Date.now();
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

const sources = JSON.parse(await fs.readFile(path.join(ROOT, 'sources.json'), 'utf8'));
const parser = new Parser({
  timeout: 20000,
  customFields: { item: [['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumb'], ['content:encoded', 'contentEncoded']] },
});
const vc = new VirtualConsole();

async function get(url, ms = 20000) {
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

const looksFeed = (t) => /<(rss|feed|rdf:RDF)[\s>]/i.test(t.slice(0, 4000));
async function tryFeed(url) {
  try {
    const { txt } = await get(url);
    if (!looksFeed(txt)) return null;
    const f = await parser.parseString(txt.replace(/^\uFEFF?\s+/, ''));
    return f.items?.length ? f : null;
  } catch { return null; }
}
async function discover(site) {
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

const strip = (h) => (h || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/\s+/g, ' ').trim();
const okUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

function image(it, html) {
  const c = [];
  if (it.enclosure?.url && /image/i.test(it.enclosure.type || 'image')) c.push(it.enclosure.url);
  for (const m of it.mediaContent || []) if (m?.$?.url && (!m.$.medium || m.$.medium === 'image')) c.push(m.$.url);
  if (it.mediaThumb?.$?.url) c.push(it.mediaThumb.$.url);
  const m = (html || '').match(/<img[^>]+src=["']([^"']+)["']/i);
  if (m) c.push(m[1].replace(/&amp;/g, '&'));
  return c.find((u) => okUrl(u) && !/feedburner|pixel|stats\.wordpress|gravatar|1x1/i.test(u)) || '';
}

async function pool(list, n, fn) {
  const q = [...list];
  await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); }));
}

const meta = [];
const items = [];
const content = {}; // id πηγής -> { id άρθρου: html }
let prevFeedMap = {};
const prevDates = new Map();
try {
  const prev = await (await fetch(PREV + 'feeds.json')).json();
  prevFeedMap = prev.feedMap || {};
  for (const i of prev.items || []) prevDates.set(i.id, i.d);
} catch {}

// Για sites χωρίς RSS (π.χ. News 24/7): παίρνουμε τους τίτλους από την αρχική σελίδα.
async function scrape(s) {
  try {
    const { txt, url } = await get(s.url);
    const host = new URL(url).hostname.replace(/^www\./, '');
    const dom = new JSDOM(txt, { url, virtualConsole: vc });
    const seen = new Set(), out = [];
    for (const a of dom.window.document.querySelectorAll('a[href]')) {
      let u; try { u = new URL(a.href); } catch { continue; }
      u.hash = '';
      const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
      if (u.hostname.replace(/^www\./, '') !== host || t.length < 35 || t.length > 220 || u.pathname.split('/').filter(Boolean).length < 2 || seen.has(u.href)) continue;
      seen.add(u.href);
      out.push({ title: t, link: u.href });
      if (out.length >= PER_SOURCE) break;
    }
    dom.window.close();
    return out.length >= 5 ? { items: out, scraped: true } : null;
  } catch { return null; }
}
const feedMap = {};

await pool(sources.filter((s) => s.feeds), 8, async (s) => {
  const tried = new Set();
  let feed = null, used = null;
  for (const u of [prevFeedMap[s.id] !== 'scrape' && prevFeedMap[s.id], ...s.feeds].filter(Boolean)) {
    if (tried.has(u)) continue; tried.add(u);
    if ((feed = await tryFeed(u))) { used = u; break; }
  }
  if (!feed) for (const u of await discover(s.url)) {
    if (tried.has(u)) continue; tried.add(u);
    if ((feed = await tryFeed(u))) { used = u; break; }
  }
  if (!feed && s.group !== 'blog') { feed = await scrape(s); if (feed) used = 'scrape'; }
  meta.push({ id: s.id, ok: !!feed });
  if (!feed) { console.log('✗', s.name); return; }
  feedMap[s.id] = used;
  content[s.id] = {};
  for (const it of feed.items.slice(0, PER_SOURCE)) {
    const link = okUrl(it.link) ? it.link : okUrl(it.guid) ? it.guid : '';
    const title = strip(it.title) || '(χωρίς τίτλο)';
    const html = it.contentEncoded || it.content || it.summary || '';
    const id = s.id + '-' + hash(link || title);
    const d = Date.parse(it.isoDate || it.pubDate || '') || prevDates.get(id) || (feed.scraped ? RUN : 0);
    content[s.id][id] = html;
    items.push({ id, s: s.id, t: title, l: link, d, x: strip(html).slice(0, 300), img: image(it, html), len: strip(html).length });
  }
  console.log('✓', s.name, feed.items.length);
});

// Πλήρες κείμενο για άρθρα με σύντομη περίληψη: κρατάμε όσα βρήκαμε την προηγούμενη φορά.
const prevContent = {};
await pool(Object.keys(content), 8, async (sid) => {
  try { prevContent[sid] = await (await fetch(PREV + 'content/' + sid + '.json')).json(); } catch { prevContent[sid] = {}; }
});
const need = [];
for (const it of items) {
  if (it.len > 1200 || !it.l) continue;
  const old = prevContent[it.s]?.[it.id];
  if (old?.full) { content[it.s][it.id] = old.html; it.full = 1; continue; }
  need.push(it);
}
need.sort((a, b) => b.d - a.d);
let done = 0;
await pool(need.slice(0, MAX_FULLTEXT), 6, async (it) => {
  try {
    const { txt, url } = await get(it.l, 15000);
    const dom = new JSDOM(txt, { url, virtualConsole: vc });
    const r = new Readability(dom.window.document).parse();
    if (r?.content && (r.textContent || '').trim().length > Math.max(400, it.len)) {
      if (r.publishedTime && !prevDates.has(it.id)) { const pd = Date.parse(r.publishedTime); if (pd) it.d = pd; }
      if (!it.x) it.x = (r.excerpt || r.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      content[it.s][it.id] = r.content;
      it.full = 1;
      if (!it.img) { const m = r.content.match(/<img[^>]+src=["']([^"']+)["']/i); if (m && okUrl(m[1])) it.img = m[1]; }
      done++;
    }
    dom.window.close();
  } catch {}
});
console.log('Πλήρη κείμενα:', done, 'νέα από', need.length);

await fs.mkdir(path.join(OUT, 'content'), { recursive: true });
for (const [sid, map] of Object.entries(content)) {
  const out = {};
  for (const [id, html] of Object.entries(map)) out[id] = { html, full: items.find((i) => i.id === id)?.full || 0 };
  await fs.writeFile(path.join(OUT, 'content', sid + '.json'), JSON.stringify(out));
}
for (const it of items) delete it.len;
items.sort((a, b) => b.d - a.d);
const ok = Object.fromEntries(meta.map((m) => [m.id, m.ok]));
await fs.writeFile(path.join(OUT, 'feeds.json'), JSON.stringify({
  updated: Date.now(),
  sources: sources.map((s) => ({ id: s.id, name: s.name, url: s.url, group: s.group, ok: s.feeds ? !!ok[s.id] : null })),
  feedMap,
  items,
}));
console.log('Άρθρα:', items.length, 'Πηγές με ροή:', meta.filter((m) => m.ok).length + '/' + meta.length);
