// MASAAR news relay. Google News refuses requests from Cloudflare, so the engine cannot read it directly.
// This job reads the same Google News feeds from a GitHub machine and saves the newest items as one file
// on the "relay" branch. The engine reads that file (one request) instead of each Google feed.
import fs from 'fs';
// masaar-30 is private, so the job cannot read the engine file. The Google feed list is kept here in feeds.json
// (17 feeds, copied from FEEDS in cloudflare-worker.js on 25 Nov 2026). Keys must match the engine URLs exactly.
// v2 · the engine publishes its own Google feed list (/api/relay-feeds), so a feed added there is relayed with no change here.
// feeds.json is the fallback when the engine does not answer.
let urls = JSON.parse(fs.readFileSync(new URL('./feeds.json', import.meta.url), 'utf8'));
try {
  const r = await fetch('https://masaar-ai-proxy.basemome.workers.dev/api/relay-feeds', { signal: AbortSignal.timeout(10000) });
  const j = r.ok ? await r.json() : null;
  if (j && Array.isArray(j.urls) && j.urls.length >= 3) urls = j.urls;
} catch (e) {}
if (!urls.length) { console.error('feed list is empty'); process.exit(1); }
// v3 · 21 Dec 2026: GitHub runs a 15 minute schedule only every 3 to 6 hours, so one job now keeps going for several rounds
// and publishes after each one. Google answers 429 when asked too fast, so requests are spaced and a 429 is retried once.
import { execSync } from 'child_process';
const ROUNDS = +(process.env.ROUNDS || 1), GAP_MIN = +(process.env.GAP_MIN || 15);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url) {
  for (let t = 0; t < 2; t++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36' }, signal: AbortSignal.timeout(20000) });
      if (r.status === 429 && t === 0) { await sleep(20000); continue; }
      return r.ok ? await r.text() : null;
    } catch (e) { if (t) return null; }
  }
  return null;
}
async function round() {
  const feeds = {}; let ok = 0;
  for (const url of urls) {
    const xml = await get(url);
    const items = xml ? (xml.match(/<item[\s\S]*?<\/item>/gi) || []).slice(0, 14) : [];
    if (items.length) { feeds[url] = '<rss><channel>' + items.join('') + '</channel></rss>'; ok++; }
    if (url.startsWith('https://news.google.com/')) await sleep(2500);
  }
  return { feeds, ok };
}
function publish() {
  const tok = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPOSITORY;
  if (!tok || !repo) return;
  execSync('cd out && rm -rf .git && git init -q -b relay && git add news.json && git -c user.name=masaar-relay -c user.email=relay@users.noreply.github.com commit -q -m "news relay ' + new Date().toISOString() + '" && git push -q -f "https://x-access-token:' + tok + '@github.com/' + repo + '.git" relay', { stdio: 'inherit' });
}
let good = 0;
for (let i = 0; i < ROUNDS; i++) {
  const t0 = Date.now(), { feeds, ok } = await round();
  if (ok >= 3) {
    fs.mkdirSync('out', { recursive: true });
    fs.writeFileSync('out/news.json', JSON.stringify({ at: new Date().toISOString(), count: ok, of: urls.length, feeds }));
    console.log('round', i + 1, 'relay', ok, '/', urls.length, 'feeds'); publish(); good++;
  } else console.error('round', i + 1, 'too few feeds answered', ok, '/', urls.length);
  if (i < ROUNDS - 1) await sleep(Math.max(0, GAP_MIN * 60000 - (Date.now() - t0)));
}
if (!good) process.exit(1);
