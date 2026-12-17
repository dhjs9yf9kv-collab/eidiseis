// Αφαιρεί ένα site από το sources.json, από αίτημα της εφαρμογής (GitHub issue με «id: sNN»).
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const text = `${process.env.ISSUE_TITLE || ''}\n${process.env.ISSUE_BODY || ''}`;
const out = async (msg, added = false) => {
  await fs.writeFile(path.join(ROOT, 'result.md'), msg + '\n\n---\n_Αυτόματο μήνυμα της εφαρμογής Ειδήσεις_');
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `added=${added ? 1 : 0}\n`);
  console.log(msg);
};
const id = text.match(/\bid:\s*(s\d+)\b/i)?.[1];
const file = path.join(ROOT, 'sources.json');
const sources = JSON.parse(await fs.readFile(file, 'utf8'));
const k = sources.findIndex((s) => s.id === id);
if (!id || k < 0) { await out('Δεν βρήκα αυτό το site στη λίστα. Ίσως έχει ήδη αφαιρεθεί.'); process.exit(0); }
const [s] = sources.splice(k, 1);
await fs.writeFile(file, JSON.stringify(sources, null, 1) + '\n');
await out(`Αφαίρεσα το **${s.name}** (${s.url}). Αν το θέλεις ξανά, πρόσθεσέ το από την εφαρμογή.`, true);
