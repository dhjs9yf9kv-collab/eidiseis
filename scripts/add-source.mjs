// Προσθέτει ένα site στο sources.json από ένα αίτημα της εφαρμογής (GitHub issue).
// Γράφει το μήνυμα για τον χρήστη στο result.md και, αν προστέθηκε, βγαίνει με κωδικό 0 και ADDED=1 στο GITHUB_OUTPUT.
import fs from 'node:fs/promises';
import path from 'node:path';
import { get, tryFeed, discover } from './lib.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GROUPS = { news: 'Ειδήσεις', mag: 'Περιοδικά & πολιτισμός', blog: 'Blogs', fincrime: 'Financial Crime' };
const text = `${process.env.ISSUE_TITLE || ''}\n${process.env.ISSUE_BODY || ''}`;
const out = async (msg, added = false) => {
  await fs.writeFile(path.join(ROOT, 'result.md'), msg + '\n\n---\n_Αυτόματο μήνυμα της εφαρμογής Ειδήσεις_');
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `added=${added ? 1 : 0}\n`);
  console.log(msg);
};

let raw = text.match(/https?:\/\/[^\s<>"']+/i)?.[0] || text.match(/\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>"']*)?/i)?.[0];
if (!raw) { await out('Δεν βρήκα διεύθυνση (url) στο αίτημα.'); process.exit(0); }
if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
let url;
try { url = new URL(raw); } catch { await out(`Η διεύθυνση «${raw}» δεν είναι σωστή.`); process.exit(0); }
const group = text.match(/^group:\s*([a-z0-9_-]+)\s*$/im)?.[1]?.toLowerCase() || 'news';
const groupName = text.match(/^groupname:\s*(.+)$/im)?.[1]?.trim();

const file = path.join(ROOT, 'sources.json');
const sources = JSON.parse(await fs.readFile(file, 'utf8'));
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const dup = sources.find((s) => host(s.url) === host(url.href) && (new URL(s.url).pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '') || url.pathname === '/'));
if (dup) { await out(`Το «${dup.name}» υπάρχει ήδη στη λίστα.`); process.exit(0); }

// Βρίσκουμε τη ροή RSS: πρώτα η ίδια η διεύθυνση, μετά ανίχνευση από τη σελίδα.
let feed = await tryFeed(url.href), feedUrl = feed ? url.href : null;
let site = url.href;
if (!feed) {
  for (const u of await discover(url.href)) { if ((feed = await tryFeed(u))) { feedUrl = u; break; } }
} else {
  site = feed.link && /^https?:/.test(feed.link) ? feed.link : url.origin + '/';
}

const pth = (u) => { try { return new URL(u).pathname.replace(/\/$/, ''); } catch { return ''; } };
const dup2 = sources.find((s) => (feedUrl && s.feeds?.includes(feedUrl)) || (host(s.url) === host(site) && pth(s.url) === pth(site)));
if (dup2) { await out(`Το «${dup2.name}» υπάρχει ήδη στη λίστα.`); process.exit(0); }

let name = (feed?.title || '').trim();
let pageOk = false;
if (!name || !feed) {
  try {
    const { txt } = await get(site);
    pageOk = true;
    const t = txt.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i)?.[1] || txt.match(/<title[^>]*>([^<]+)/i)?.[1] || '';
    name = name || t.replace(/\s+/g, ' ').split(/\s[|–—-]\s/)[0].trim();
  } catch {}
}
name = (name || host(site)).replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'").slice(0, 60);

if (!feed && (group === 'blog' || !pageOk)) {
  await out(`Δεν μπόρεσα να βρω άρθρα στο ${url.href}. ${pageOk ? 'Η σελίδα δεν έχει ροή RSS.' : 'Η σελίδα δεν άνοιξε.'} Δεν το πρόσθεσα.`);
  process.exit(0);
}

// Νέο id που δεν έχει ξαναδοθεί ποτέ: οι συσκευές θυμούνται τα ids των sites που αφαιρέθηκαν και θα έκρυβαν ένα νέο site με παλιό id.
const id = 's' + Math.max(Math.floor(Date.now() / 1000), ...sources.map((s) => (+s.id.slice(1) || 0) + 1));
const entry = { name, url: site, group, feeds: feedUrl ? [feedUrl] : [], id };
// μπαίνει στο τέλος της ομάδας του, πριν από τους απλούς συνδέσμους
const at = sources.findLastIndex((s) => s.group === group);
sources.splice(at < 0 ? sources.findIndex((s) => s.group === 'other') : at + 1, 0, entry);
await fs.writeFile(file, JSON.stringify(sources, null, 1) + '\n');
await out(`Πρόσθεσα το **${name}** στην ομάδα «${GROUPS[group] || groupName || group}»${feed ? ` (ροή RSS: ${feedUrl}, ${feed.items.length} άρθρα)` : ' (χωρίς RSS: θα παίρνω τους τίτλους από την αρχική σελίδα)'}. Θα εμφανιστεί στην εφαρμογή σε λίγα λεπτά.`, true);
