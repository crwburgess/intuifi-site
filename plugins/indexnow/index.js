const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');

const settings = require('./settings.json');
const origin = 'https://' + settings.host;
const marker = '/indexnow-state.json';
const digest = value => createHash('sha256').update(value).digest('hex');
const cachePath = '.netlify/indexnow-accepted.json';
const tmpPath = () => path.join(os.tmpdir(), 'indexnow-' + digest(process.env.DEPLOY_ID || 'local') + '.json');
const production = constants => !constants.IS_LOCAL && process.env.CONTEXT === 'production' && Boolean(process.env.DEPLOY_ID);
const decode = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
function publicUrl(value) {
  const u = new URL(value);
  if (u.origin !== origin || u.search || u.hash) throw new Error('Non-canonical sitemap URL: ' + value);
  return u;
}
function eligible(u) {
  return !/^\/(?:reports|app(?:\.html)?|thanks|\.netlify|prompts|plugins)(?:\/|$)/i.test(u.pathname);
}
function localPath(root, urlPath) {
  const p = path.resolve(root, '.' + decodeURIComponent(urlPath));
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Path outside publish directory');
  return p;
}
async function sitemapUrls(root) {
  const visited = new Set(), urls = new Set();
  async function visit(name) {
    if (visited.has(name)) return;
    visited.add(name);
    if (visited.size > 100) throw new Error('Too many sitemap files');
    const xml = await fs.readFile(localPath(root, name), 'utf8');
    const isIndex = /<sitemapindex\b/i.test(xml);
    if (!isIndex && !/<urlset\b/i.test(xml)) throw new Error('Invalid sitemap: ' + name);
    for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)) {
      const u = publicUrl(decode(match[1]));
      if (isIndex) await visit(u.pathname);
      else if (eligible(u)) urls.add(u.href);
    }
  }
  await visit(settings.sitemap);
  if (!urls.size) throw new Error('No eligible public URLs in sitemap');
  return [...urls].sort();
}
async function pageBytes(root, u) {
  const p = localPath(root, u.pathname);
  const candidates = u.pathname.endsWith('/') ? [path.join(p, 'index.html')] : [p, p + '.html', path.join(p, 'index.html')];
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(candidate)).isFile()) return await fs.readFile(candidate);
    } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
  }
  throw new Error('Sitemap URL has no published file: ' + u.href);
}
async function snapshot(root) {
  const pages = {};
  for (const url of await sitemapUrls(root)) {
    const bytes = await pageBytes(root, publicUrl(url));
    const tags = bytes.toString('utf8').match(/<meta\b[^>]*>/gi) || [];
    if (tags.some(t => /\bname\s*=\s*["'](?:robots|bingbot)["']/i.test(t) && /\bnoindex\b/i.test(t))) continue;
    pages[url] = digest(bytes);
  }
  if (!Object.keys(pages).length) throw new Error('No indexable sitemap pages');
  return pages;
}
function validState(state) {
  return state && state.host === settings.host && state.pages && typeof state.pages === 'object' && !Array.isArray(state.pages)
    && Object.keys(state.pages).length > 0
    && Object.entries(state.pages).every(([url, hash]) => {
      try { return eligible(publicUrl(url)) && /^[a-f0-9]{64}$/.test(hash); } catch { return false; }
    });
}
async function liveText(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000), cache: 'no-store', redirect: 'error', headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' fetching ' + url);
  return r.text();
}
async function previousState(utils) {
  try {
    if (await utils.cache.restore(cachePath)) {
      const saved = JSON.parse(await fs.readFile(cachePath, 'utf8'));
      if (validState(saved)) return saved;
    }
  } catch (e) { console.warn('IndexNow cache unavailable:', e.message); }
  try {
    const previous = JSON.parse(await liveText(origin + marker));
    if (validState(previous)) return previous;
  } catch (e) { console.log('IndexNow: no previous public snapshot:', e.message); }
  return null;
}
function changedUrls(pages, previous) {
  if (!previous) return settings.initialPaths.map(p => origin + p).filter(url => Object.hasOwn(pages, url));
  const old = previous.pages;
  return [...new Set([...Object.keys(pages).filter(url => pages[url] !== old[url]), ...Object.keys(old).filter(url => !Object.hasOwn(pages, url))])].sort();
}
async function saveAccepted(utils, state) {
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  await fs.writeFile(cachePath, JSON.stringify(state));
  await utils.cache.save(cachePath);
}
async function onPostBuild({ constants, utils }) {
  try {
    const root = path.resolve(constants.PUBLISH_DIR);
    const pages = await snapshot(root);
    console.log('IndexNow: validated ' + Object.keys(pages).length + ' public sitemap pages.');
    if (!production(constants)) {
      console.log('IndexNow: preview/local build; no notification.');
      return;
    }
    const previous = await previousState(utils);
    const state = { host: settings.host, deployId: process.env.DEPLOY_ID, pages };
    const pending = changedUrls(pages, previous);
    await fs.writeFile(tmpPath(), JSON.stringify({ state, pending, previous }));
    await fs.writeFile(localPath(root, marker), JSON.stringify(state));
    console.log('IndexNow: ' + pending.length + ' new, changed or removed public URLs queued.');
  } catch (e) {
    console.warn('IndexNow: preparation skipped: ' + e.message);
  }
}
async function onSuccess({ constants, utils }) {
  if (!production(constants)) return;
  try {
    const { state, pending, previous } = JSON.parse(await fs.readFile(tmpPath(), 'utf8'));
    const live = JSON.parse(await liveText(origin + marker + '?deploy=' + encodeURIComponent(state.deployId)));
    if (!validState(live) || live.deployId !== state.deployId || JSON.stringify(live.pages) !== JSON.stringify(state.pages)) {
      throw new Error('Production URL is not serving this deploy; no notification sent.');
    }
    if ((await liveText(origin + '/' + settings.key + '.txt')).trim() !== settings.key) throw new Error('Verification key not yet live.');
    if (pending.length) {
      for (let i = 0; i < pending.length; i += 1000) {
        const urlList = pending.slice(i, i + 1000);
        const res = await fetch('https://api.indexnow.org/indexnow', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ host: settings.host, key: settings.key, keyLocation: origin + '/' + settings.key + '.txt', urlList })
        });
        if (res.status !== 200 && res.status !== 202) throw new Error('IndexNow rejected notification: HTTP ' + res.status);
        console.log('IndexNow: accepted ' + urlList.length + ' URLs (HTTP ' + res.status + ').');
      }
    } else console.log('IndexNow: no page changes since the last snapshot.');
    await saveAccepted(utils, state);
  } catch (e) {
    console.warn('IndexNow: notification not completed: ' + e.message);
    // Keep the last accepted snapshot where available so the next deployment retries changed pages.
  } finally { await fs.rm(tmpPath(), { force: true }).catch(() => {}); }
}
module.exports = { onPostBuild, onSuccess };
