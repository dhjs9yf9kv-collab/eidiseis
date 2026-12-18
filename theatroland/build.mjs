// Μαζεύει τα άρθρα και τον οδηγό παραστάσεων του theatroland.gr (WordPress REST API)
// και γράφει τα δεδομένα της εφαρμογής Theatroland στο _site/theatroland/.
import fs from 'node:fs/promises';
import path from 'node:path';
import { UA } from '../scripts/lib.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '_site', 'theatroland');
const API = 'https://theatroland.gr/wp-json/wp/v2/';
const PREV = process.env.PAGES_URL ? process.env.PAGES_URL + 'theatroland/' : '';
const POST_PAGES = 3; // 3 × 100 πιο πρόσφατα άρθρα
const RUN = Date.now();

// Κατηγορίες άρθρων του site -> ομάδα της εφαρμογής. Νέες κατηγορίες του site πάνε στα «Άρθρα».
const GROUP = {
  nea: 'arthra', kritikes: 'arthra', 'theatro-ston-kosmo': 'arthra', broadway: 'arthra', 'west-end': 'arthra',
  synenteuxeis: 'arthra', eipan: 'arthra', afieromata: 'arthra', proskliseis: 'arthra', theatrologio: 'arthra',
  'video-tis-imeras': 'media', 'fotografia-tis-imeras': 'media',
  play: 'games', quiz: 'games', theatrolexa: 'games', staurolexa: 'games', polls: 'games', 'και-ποια-χρονιά': 'games',
};
const slugOf = (c) => { try { return decodeURIComponent(c.slug); } catch { return c.slug; } };
const SKIP = new Set(['proti-selida']); // «Πρώτη Σελίδα» δεν είναι θέμα· σημαίνει ότι το άρθρο είναι προβεβλημένο
const NAME = { kritikes: 'Κριτικές · Με τη ματιά του TheatroLand' };

const strip = (h) => (h || '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/\s+/g, ' ').trim();
const okUrl = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

// Το site απαντά 429 σε πολλά αιτήματα μαζί: ζητάμε ένα-ένα, με μικρή παύση, και περιμένουμε όσο λέει (Retry-After).
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let last = 0;
async function api(p, tries = 6) {
  for (let k = 1; ; k++) {
    const wait = last + 1500 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    let r;
    try {
      r = await fetch(API + p, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'el,en;q=0.8' }, signal: AbortSignal.timeout(60000) });
    } catch (e) {
      if (k >= tries) throw e;
      await sleep(5000 * k);
      continue;
    }
    if (r.status === 400) return { list: [], pages: 0 }; // σελίδα πέρα από το τέλος
    if (r.ok) return { list: await r.json(), pages: +r.headers.get('x-wp-totalpages') || 1 };
    if (k >= tries || (r.status !== 429 && r.status < 500)) throw new Error('HTTP ' + r.status + ' ' + p.split('?')[0]);
    const ra = +r.headers.get('retry-after');
    console.log('Theatroland: HTTP', r.status, '· νέα προσπάθεια σε', ra > 0 ? ra : 15 * k, 'δευτ.');
    await sleep(Math.min(120, ra > 0 ? ra : 15 * k) * 1000);
  }
}
async function all(p, maxPages = 50) {
  const first = await api(p + '&page=1');
  const out = [...first.list];
  for (let n = 2; n <= Math.min(first.pages, maxPages); n++) out.push(...(await api(p + '&page=' + n)).list);
  return out;
}
const termMap = async (tax) => Object.fromEntries((await all(tax + '?per_page=100&_fields=id,name,slug,count,parent,link')).map((t) => [t.id, t]));

function image(it, size = 'medium_large') {
  const m = it._embedded?.['wp:featuredmedia']?.[0];
  const u = m?.media_details?.sizes?.[size]?.source_url || m?.media_details?.sizes?.large?.source_url || m?.source_url;
  if (okUrl(u)) return u;
  const im = (it.content?.rendered || '').match(/<img[^>]+src=["']([^"']+)["']/i);
  return im && okUrl(im[1]) ? im[1] : '';
}
// Τα βίντεο του YouTube γίνονται εικόνα με σύνδεσμο (η εφαρμογή δεν φορτώνει iframes).
const YT = /<iframe[^>]+src=["']https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]+)[^"']*["'][^>]*>\s*<\/iframe>/gi;
const tidy = (h) => h.replace(YT, (_, v) => `<p><a href="https://www.youtube.com/watch?v=${v}"><img src="https://i.ytimg.com/vi/${v}/hqdefault.jpg" alt="Βίντεο"></a></p><p><a href="https://www.youtube.com/watch?v=${v}">▶ Δες το βίντεο στο YouTube</a></p>`);
const ytThumb = (h) => { const v = [...(h || '').matchAll(YT)][0]?.[1]; return v ? `https://i.ytimg.com/vi/${v}/hqdefault.jpg` : ''; };
const ymd = (s) => (/^\d{8}$/.test(s || '') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '');
const today = new Date(RUN + 2 * 36e5).toISOString().slice(0, 10); // ώρα Ελλάδας (περίπου)

async function build() {
  const cats = await termMap('categories'), eidos = await termMap('eidos'), perioxi = await termMap('perioxi'), theatra = await termMap('theatro_onoma');

  // ── Άρθρα ──
  const posts = await all('posts?per_page=100&_embed=wp:featuredmedia', POST_PAGES);
  const used = new Map();
  const items = [], content = {};
  for (const p of posts) {
    const cs = p.categories.map((id) => cats[id]).filter(Boolean);
    // Η πιο συγκεκριμένη κατηγορία (π.χ. Broadway αντί για Θέατρο στον Κόσμο)
    const main = cs.filter((c) => !SKIP.has(c.slug)).sort((a, b) => (b.parent ? 1 : 0) - (a.parent ? 1 : 0))[0] || cs[0];
    if (!main) continue;
    const sid = 'c' + main.id;
    used.set(sid, main);
    let html = tidy(p.content?.rendered || '');
    // Παιχνίδια (quiz, θεατρόλεξο κ.λπ.) λειτουργούν μόνο στο site: κρατάμε την εισαγωγή τους και η εφαρμογή δείχνει «Παίξε στο site».
    const cut = html.search(/<form\b|<div[^>]+class=["'][^"']*(forminator|tlx-)/i);
    const play = cut >= 0 ? 1 : 0;
    if (play) html = html.slice(0, cut);
    const id = 'a' + p.id;
    (content[sid] ||= {})[id] = { html, full: play ? 0 : 1 };
    items.push({
      id, s: sid, t: strip(p.title?.rendered) || '(χωρίς τίτλο)', l: p.link,
      d: Date.parse(p.date_gmt + 'Z') || 0,
      // r: θέση για τη σημαντικότητα· τα άρθρα της «Πρώτης Σελίδας» του site είναι τα πιο προβεβλημένα
      r: cs.some((c) => SKIP.has(c.slug)) ? 0 : 4,
      x: (strip(p.excerpt?.rendered) || strip(html)).replace(/\s*\[…\]$|\s*\[&hellip;\]$/, '…').slice(0, 300),
      img: image(p) || ytThumb(p.content?.rendered),
      ...(play ? { play } : {}),
    });
  }

  // ── Οδηγός παραστάσεων ──
  const shows = await all('parastaseis?per_page=100&_embed=wp:featuredmedia');
  content.shows = {};
  const genres = {};
  for (const p of shows) {
    const a = p.acf || {};
    const st = ymd(a.enarxi_parastaseon), en = ymd(a.lixi_parastaseon);
    const mod = Date.parse(p.modified_gmt + 'Z') || 0;
    // Κρατάμε όσες παίζονται ή θα παιχτούν· χωρίς ημερομηνίες, όσες ενημερώθηκαν τους τελευταίους 4 μήνες.
    if (en ? en < today : RUN - mod > 120 * 864e5) continue;
    const ge = (p.eidos || []).map((i) => eidos[i]?.name).filter(Boolean);
    const ar = (p.perioxi || []).map((i) => perioxi[i]).filter(Boolean).sort((x, y) => (x.parent ? 1 : 0) - (y.parent ? 1 : 0) || y.count - x.count).map((t) => t.name);
    const th = (p.theatro_onoma || []).map((i) => theatra[i]?.name).filter(Boolean).join(', ');
    for (const g of ge) genres[g] = (genres[g] || 0) + 1;
    const id = 'p' + p.id;
    const tix = okUrl(a.link_eisitirion) ? a.link_eisitirion : '';
    content.shows[id] = { html: tidy(p.content?.rendered || ''), full: 1 };
    items.push({
      id, s: 'shows', t: strip(p.title?.rendered) || '(χωρίς τίτλο)', l: p.link,
      d: Date.parse(p.date_gmt + 'Z') || 0,
      x: [th, ar.slice(-1)[0], ge.join(', '), strip(a.meres_kai_ores)].filter(Boolean).join(' · ').slice(0, 300),
      img: image(p),
      sh: {
        st, en, th, ar, ge, when: strip(a.meres_kai_ores), dur: strip(a.diarkeia), wr: strip(a.syggrapheas), dir: strip(a.skinothesia),
        cr: (a.sintelestes || '').replace(/\r/g, '').replace(/<[^>]+>/g, '').trim().slice(0, 4000), tix,
        top: !!a['top_παράσταση'], tour: (p.typos_parastasis || []).length > 0,
      },
    });
  }

  // Πηγές = κατηγορίες άρθρων που έχουν άρθρα + ο οδηγός παραστάσεων
  const order = Object.keys(GROUP);
  const sources = [...used.entries()]
    .sort((a, b) => ((x) => (x < 0 ? 99 : x))(order.indexOf(slugOf(a[1]))) - ((x) => (x < 0 ? 99 : x))(order.indexOf(slugOf(b[1]))))
    .map(([sid, c]) => ({ id: sid, name: NAME[c.slug] || strip(c.name), url: c.link || `https://theatroland.gr/category/${c.slug}/`, group: GROUP[slugOf(c)] || 'arthra', ok: true }));
  sources.push({ id: 'shows', name: 'Παραστάσεις', url: 'https://theatroland.gr/όλες-οι-παραστάσεις/', group: 'shows', ok: true });

  items.sort((a, b) => b.d - a.d);
  await fs.mkdir(path.join(OUT, 'content'), { recursive: true });
  for (const [sid, map] of Object.entries(content)) await fs.writeFile(path.join(OUT, 'content', sid + '.json'), JSON.stringify(map));
  await fs.writeFile(path.join(OUT, 'feeds.json'), JSON.stringify({ updated: RUN, today, sources, genres, items }));
  console.log('Theatroland: άρθρα', items.filter((i) => i.s !== 'shows').length, '· παραστάσεις', Object.keys(content.shows).length, '· κατηγορίες', sources.length - 1);
}

try {
  await build();
} catch (e) {
  // Αν το site δεν απαντά, κρατάμε τα δεδομένα της προηγούμενης δημοσίευσης ώστε η εφαρμογή να μη μείνει άδεια.
  console.log('Theatroland: σφάλμα', e.message || e);
  // Δεν σταματάμε τη δημοσίευση των Ειδήσεων εξαιτίας αυτής της εφαρμογής.
  await fs.mkdir(path.join(OUT, 'content'), { recursive: true });
  try {
    const prev = await (await fetch(PREV + 'feeds.json')).json();
    await fs.writeFile(path.join(OUT, 'feeds.json'), JSON.stringify(prev));
    for (const sid of new Set(prev.items.map((i) => i.s))) {
      try { await fs.writeFile(path.join(OUT, 'content', sid + '.json'), await (await fetch(PREV + 'content/' + sid + '.json')).text()); } catch {}
    }
    console.log('Theatroland: κράτησα τα προηγούμενα δεδομένα');
  } catch {
    await fs.writeFile(path.join(OUT, 'feeds.json'), JSON.stringify({ updated: 0, sources: [], genres: {}, items: [] }));
    console.log('Theatroland: δεν υπάρχουν προηγούμενα δεδομένα');
  }
}
