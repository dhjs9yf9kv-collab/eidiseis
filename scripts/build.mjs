// Μαζεύει τα άρθρα από όλες τις πηγές και γράφει τα δεδομένα της εφαρμογής στο _site/.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { JSDOM } from 'jsdom';
import { get, tryFeed, discover, vc } from './lib.mjs';
import { Readability } from '@mozilla/readability';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '_site');
const PREV = process.env.PAGES_URL || ''; // διεύθυνση της προηγούμενης έκδοσης, για να μην ξαναφέρνουμε πλήρη κείμενα
const PER_SOURCE = 25;
const MAX_FULLTEXT = Number(process.env.MAX_FULLTEXT || 200);
const RUN = Date.now();

const sources = JSON.parse(await fs.readFile(path.join(ROOT, 'sources.json'), 'utf8'));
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
    // Πρώτα μέσα στο <main> της σελίδας (π.χ. AMLA, όπου τα άρθρα είναι σε διευθύνσεις ενός επιπέδου), αλλιώς σε όλη τη σελίδα.
    const pick = (root, depth) => {
      const seen = new Set(), out = [];
      for (const a of root.querySelectorAll('a[href]')) {
        let u; try { u = new URL(a.href); } catch { continue; }
        u.hash = '';
        const t = (a.textContent || '').replace(/\s+/g, ' ').trim();
        if (u.hostname.replace(/^www\./, '') !== host || t.length < 35 || t.length > 220 || u.pathname.split('/').filter(Boolean).length < depth || seen.has(u.href)) continue;
        seen.add(u.href);
        out.push({ title: t, link: u.href });
        if (out.length >= PER_SOURCE) break;
      }
      return out;
    };
    const doc = dom.window.document, main = doc.querySelector('main');
    let out = main ? pick(main, 1) : [];
    if (out.length < 5) out = pick(doc, 2);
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
  // Ροή Google News (για sites που μπλοκάρουν την αυτόματη ανάγνωση, π.χ. FATF): πιο πρόσφατα πρώτα, χωρίς « - FATF» στον τίτλο.
  const gnews = /^https:\/\/news\.google\.com\//.test(used);
  if (gnews) feed.items.sort((a, b) => (Date.parse(b.isoDate || b.pubDate) || 0) - (Date.parse(a.isoDate || a.pubDate) || 0));
  // r: η θέση του άρθρου στη ροή ή στην αρχική σελίδα του site (0 = πρώτο), για τη βαθμολογία σημαντικότητας.
  let r = 0;
  for (const it of feed.items.slice(0, PER_SOURCE)) {
    const link = okUrl(it.link) ? it.link : okUrl(it.guid) ? it.guid : '';
    const title = (gnews ? strip(it.title).replace(/\s+-\s+[^-]+$/, '') : strip(it.title)) || '(χωρίς τίτλο)';
    const html = it.contentEncoded || it.content || it.summary || '';
    const id = s.id + '-' + hash(link || title);
    const d = Date.parse(it.isoDate || it.pubDate || '') || prevDates.get(id) || (feed.scraped ? RUN : 0);
    content[s.id][id] = html;
    items.push({ id, s: s.id, t: title, l: link, d, r: r++, x: strip(html).slice(0, 300), img: image(it, html), len: strip(html).length });
  }
  console.log('✓', s.name, feed.items.length, used);
});

// Πλήρες κείμενο για άρθρα με σύντομη περίληψη: κρατάμε όσα βρήκαμε την προηγούμενη φορά.
const prevContent = {};
await pool(Object.keys(content), 8, async (sid) => {
  try { prevContent[sid] = await (await fetch(PREV + 'content/' + sid + '.json')).json(); } catch { prevContent[sid] = {}; }
});
const need = [];
for (const it of items) {
  if (it.len > 1200 || !it.l || /^https:\/\/news\.google\.com\//.test(it.l)) continue;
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

// Θέματα που καλύπτουν πολλά sites: ομαδοποιούμε άρθρα των τελευταίων 48 ωρών με κοινές λέξεις στον τίτλο.
// k = κλειδί θέματος, v = πόσα διαφορετικά sites το γράφουν. Η εφαρμογή τα χρησιμοποιεί για το «Σημαντικά».
const STOP = new Set('αυτο αυτη αυτα αυτοι οποιο οποια οποιος μετα κατα προς απο στην στον στις στους τους της των οτι οπως ειναι εχει εχουν μιας ενας πολυ ολοι ολες ολα πριν μεσα οταν αλλα τωρα νεος νεα νεες νεοι νεο ακομα μονο ποιο ποια ποιος γιατι πως που with that this from have will what about after over into more their they your says said than been were when which would could there first year years news amid'.split(' '));
const toks = (s) => [...new Set(s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ς/g, 'σ').split(/[^a-zα-ω0-9]+/)
  .filter((w) => w.length >= 4 && !STOP.has(w) && !STOP.has(w.replace(/σ$/, 'ς'))).map((w) => w.slice(0, 6)))];
{
  const recent = items.filter((i) => RUN - (i.d || 0) < 48 * 36e5);
  const T = new Map(recent.map((i) => [i.id, toks(i.t)])), inv = new Map();
  for (const i of recent) for (const w of T.get(i.id)) { if (!inv.has(w)) inv.set(w, []); inv.get(w).push(i); }
  const par = new Map(recent.map((i) => [i.id, i.id]));
  const find = (x) => { while (par.get(x) !== x) { par.set(x, par.get(par.get(x))); x = par.get(x); } return x; };
  for (const i of recent) {
    const cnt = new Map(), a = T.get(i.id);
    for (const w of a) { const l = inv.get(w); if (l.length > 40) continue; for (const j of l) if (j.s !== i.s && j.id > i.id) cnt.set(j, (cnt.get(j) || 0) + 1); }
    for (const [j, c] of cnt) { const b = T.get(j.id); if (c >= 3 || (c >= 2 && c / Math.min(a.length, b.length) >= 0.5)) par.set(find(i.id), find(j.id)); }
  }
  const groups = new Map();
  for (const i of recent) { const r = find(i.id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
  let n = 0;
  for (const g of [...groups.values()].filter((g) => new Set(g.map((i) => i.s)).size > 1).sort((a, b) => b.length - a.length)) {
    const v = new Set(g.map((i) => i.s)).size, k = 't' + (n++).toString(36);
    for (const i of g) { i.k = k; i.v = v; }
    if (n <= 12) console.log('Θέμα σε', v, 'sites:', g.slice(0, 3).map((i) => i.t.slice(0, 70)).join(' | '));
  }
}
const ok = Object.fromEntries(meta.map((m) => [m.id, m.ok]));
await fs.writeFile(path.join(OUT, 'feeds.json'), JSON.stringify({
  updated: Date.now(),
  sources: sources.map((s) => ({ id: s.id, name: s.name, url: s.url, group: s.group, ok: s.feeds ? !!ok[s.id] : null })),
  feedMap,
  items,
}));
console.log('Άρθρα:', items.length, 'Πηγές με ροή:', meta.filter((m) => m.ok).length + '/' + meta.length);
