// Lato B: digest musicale da feed RSS + r/indieheads [FRESH].
// Uso: node digest.mjs  -> scrive lato-b.html (pagina completa) e artifact.html (frammento per Claude Artifact)
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(await readFile(join(DIR, 'config.json'), 'utf8'));
const NOW = Date.now();
const H = 3600e3;
const UA = 'Mozilla/5.0 (LatoB RSS digest)';

// ---------- fetch ----------
async function get(url, retry = true, ua = UA) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 25000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': ua, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }, signal: ctl.signal });
    if (r.status === 429 && retry) {
      // rispetta il limite: aspetta quanto chiede il server (max 60 s) e riprova una volta
      const wait = Math.min(60, Number(r.headers.get('x-ratelimit-reset') || r.headers.get('retry-after')) || 30);
      clearTimeout(t);
      await new Promise(res => setTimeout(res, (wait + 2) * 1000));
      return get(url, false, ua);
    }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } finally { clearTimeout(t); }
}

// ---------- parsing ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', eacute: 'é', egrave: 'è', agrave: 'à', ograve: 'ò', ugrave: 'ù', igrave: 'ì', laquo: '«', raquo: '»' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  });
}
const cdata = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? cdata(m[1]).trim() : '';
}
const text = html => decode(decode(html).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  return blocks.map(b => {
    let link = tag(b, 'link');
    if (!link) { const m = b.match(/<link[^>]*href="([^"]+)"/i); link = m ? m[1] : ''; }
    const cats = [...b.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)].map(m => text(cdata(m[1])))
      .concat([...b.matchAll(/<category[^>]*term="([^"]+)"/gi)].map(m => decode(m[1])));
    const date = tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'published') || tag(b, 'updated');
    const rawDesc = tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content');
    const image = (b.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*type=["']image\//i) || b.match(/<(?:media:content|media:thumbnail)[^>]+url=["']([^"']+)["']/i) || rawDesc.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] || '';
    const pathDate = b.match(/\/(20\d\d)\/(\d\d)\/(\d\d)\//); // feed senza date (The Wire): data dal percorso immagini
    const ts = Date.parse(date) || (pathDate ? Date.parse(`${pathDate[1]}-${pathDate[2]}-${pathDate[3]}T12:00:00Z`) : 0);
    let cover = decode(image);
    const yt = cover.match(/youtube\.com\/embed\/([\w-]{11})/i);
    if (yt) cover = `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
    if (!/^https?:\/\//i.test(cover)) cover = '';
    return { title: text(tag(b, 'title')), link: decode(link.trim()), cats, ts, rawDesc, image: cover };
  });
}

// Il Giornale della Musica non ha un feed RSS: le pagine sezione hanno card HTML
// (article[data-component="cards.simple"]) con titolo nell'attributo title del link,
// data GG-MM-AAAA nel testo e immagine in srcset. Restituisce item come parseFeed.
function parseHtmlCards(html) {
  return [...html.matchAll(/<article\b[^>]*data-component="cards\.simple"[^>]*>([\s\S]*?)<\/article>/gi)].map(m => {
    const c = m[1];
    const a = c.match(/<a[^>]+href="([^"]+)"[^>]*\btitle="([^"]*)"/i);
    const d = text(c).match(/\b(\d{2})-(\d{2})-(20\d\d)\b/);
    const img = c.match(/srcset="([^"\s]+)/i);
    let image = img ? decode(img[1]) : '';
    if (!/^https?:\/\//i.test(image)) image = '';
    return {
      title: a ? decode(a[2]).trim() : '',
      link: a ? decode(a[1]) : '',
      cats: [],
      ts: d ? Date.parse(`${d[3]}-${d[2]}-${d[1]}T11:00:00Z`) : 0,
      rawDesc: '',
      image,
    };
  }).filter(x => x.title && x.link && x.ts);
}

function excerpt(raw, title) {
  let s = text(raw)
    .replace(/The post .* appeared first on .*$/i, '')
    .replace(/L['’]articolo .* proviene da .*$/i, '')
    .replace(/Continue reading.*$/i, '').replace(/\[…\]|\[\.\.\.\]/g, '…').trim();
  if (!s || s === title) return '';
  if (s.length > 230) s = s.slice(0, 230).replace(/\s+\S*$/, '') + '…';
  return s;
}

// ---------- filtri ----------
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const genreRe = new RegExp(`(^|[^\\p{L}])(${cfg.blockGenres.map(esc).join('|')})([^\\p{L}]|$)`, 'iu');
const artistRe = new RegExp(`(^|[^\\p{L}])(${cfg.blockArtists.map(esc).join('|')})([^\\p{L}]|$)`, 'u');
const blocked = it => genreRe.test(it.title + ' | ' + it.cats.join(' | ')) || artistRe.test(it.title);

// ---------- classificazione ----------
const RE = {
  dischi: /\b(reviews?|recension[ei]|chroniques?|album of the week|albums|disques?|reviewed|disco della settimana|best new music)\b/i,
  brani: /\b(ascolta|guarda|anteprima|premiere|video|clip|vidéos?|track|tracks|song|songs|single|singolo|brano|listen|watch|shares|new music|morceau|titre inédit)\b/i,
  notizie: /\b(news|notizie|brevi|infos?|announces?|annuncia|tour|reissue|ristampa|festival|dies|morto|morta|lineup)\b/i,
};
function classify(it, feed) {
  const cats = it.cats.join(' | ');
  const linkHint = /\/(reviews?|recensioni|chroniques?)\//i.test(it.link);
  const songTitle = /^track:|\b(new (song|single|track|video)|shares?|nuovo singolo|nuovo brano|ascolta|guarda il video|premiere|anteprima|unveils?)\b/i.test(it.title);
  if (feed.kind === 'dischi' || feed.kind === 'brani') return feed.kind;
  if (feed.kind === 'approfondimenti') return 'approfondimenti';
  if (feed.kind === 'notizie') return songTitle ? 'brani' : 'notizie';
  if (RE.dischi.test(cats) || linkHint || /\breview\b/i.test(it.title)) return 'dischi';
  if (RE.brani.test(cats) || songTitle) return 'brani';
  if (RE.notizie.test(cats)) return 'notizie';
  if (feed.name === 'OndaRock' && / - /.test(it.title)) return 'dischi'; // "Artista - Titolo" = recensione
  if (RE.notizie.test(it.title)) return 'notizie';
  return 'approfondimenti';
}

// ---------- raccolta ----------
// archivio delle recensioni (45 giorni) per "Più recensiti": i feed mostrano solo le ultime
const ARCHIVE = join(DIR, 'reviews-db.json');
const ARCHIVE_DAYS = 45;
let archive = {};
try { archive = JSON.parse(await readFile(ARCHIVE, 'utf8')); } catch {}
for (const r of Object.values(archive)) {
  const yt = String(r.image || '').match(/youtube\.com\/embed\/([\w-]{11})/i);
  if (yt) r.image = `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
}

const status = [];
const seen = new Set();
const items = [];
await Promise.all(cfg.feeds.map(async feed => {
  try {
    const parsed = feed.format === 'html-cards' ? parseHtmlCards(await get(feed.url)) : parseFeed(await get(feed.url));
    let n = 0;
    for (const it of parsed) {
      if (!it.title || !it.link || seen.has(it.link)) { if (process.env.DEBUG === feed.name) console.error('vuoto/dup', it.title, it.link); continue; }
      const section = classify(it, feed);
      const win = (section === 'dischi' ? cfg.windowHours * 2 : cfg.windowHours) * H;
      const dbg = process.env.DEBUG === feed.name;
      if (blocked(it)) { if (dbg) console.error('bloccato', it.title); continue; }
      if (section === 'dischi') {
        if (!archive[it.link]) archive[it.link] = { src: feed.name, title: it.title, link: it.link, ts: it.ts || NOW, ex: excerpt(it.rawDesc, it.title), image: it.image };
        else if (it.image && !archive[it.link].image) archive[it.link].image = it.image;
      }
      if (it.ts && NOW - it.ts > win) { if (dbg) console.error('vecchio', it.title, new Date(it.ts).toISOString(), section); continue; }
      seen.add(it.link);
      items.push({ src: feed.name, lang: feed.lang, section, title: it.title, link: it.link, ts: it.ts, ex: excerpt(it.rawDesc, it.title), image: it.image });
      n++;
    }
    status.push({ name: feed.name, url: feed.url, ok: true, n, total: parsed.length });
  } catch (e) { status.push({ name: feed.name, ok: false, err: String(e.message || e) }); }
}));

// ---------- disco del giorno (Bandcamp Daily, rubrica "Album of the Day") ----------
const aotd = [];
try {
  for (const it of parseFeed(await get(cfg.bandcampFeed, true, 'LatoB-digest/1.0'))) {
    // descrizione: <img> copertina + un paragrafo di presentazione
    const paras = [...decode(it.rawDesc).matchAll(/<p>([\s\S]*?)<\/p>/g)].map(p => text(p[1])).filter(p => p && !/^Read full story/i.test(p));
    const image = (decode(it.rawDesc).match(/<img[^>]+src="([^"]+)"/) || [])[1] || it.image || '';
    if (!it.cats.some(c => /album of the day/i.test(c)) && !/\/album-of-the-day\//.test(it.link)) {
      // liste mensili (Best Punk, Best Ambient…), Essential Releases, speciali: in Approfondimenti
      if (it.ts && NOW - it.ts < cfg.windowHours * 2 * H && !blocked({ title: it.title, cats: it.cats }))
        items.push({ src: 'Bandcamp Daily', lang: 'en', section: 'approfondimenti', title: it.title, link: it.link, ts: it.ts, ex: [it.cats[0], paras[0]].filter(Boolean).join(' · '), image });
      continue;
    }
    // titolo "Artista, “Album”"
    const m = it.title.match(/^(.+?),\s*[“"](.+?)[”"]\s*$/);
    aotd.push({ artist: m ? m[1].trim() : '', album: m ? m[2].trim() : it.title, link: it.link, ex: paras[0] || '', image, ts: it.ts });
  }
  status.push({ name: 'Bandcamp Daily', ok: true, n: aotd.length });
} catch (e) { status.push({ name: 'Bandcamp Daily', ok: false, err: String(e.message || e) }); }
aotd.sort((a, b) => b.ts - a.ts);

// storico "disco del giorno": oggi + i 7 giorni precedenti, salvato tra un'esecuzione e l'altra
const AOTD_DB = join(DIR, 'disco-giorno.json');
let aotdHist = {};
try { aotdHist = JSON.parse(await readFile(AOTD_DB, 'utf8')); } catch {}
for (const a of aotd) aotdHist[a.link] = a;
for (const [k, a] of Object.entries(aotdHist)) if (NOW - a.ts > 7 * 24 * H) delete aotdHist[k];
await writeFile(AOTD_DB, JSON.stringify(aotdHist));
const giorno = Object.values(aotdHist).sort((a, b) => b.ts - a.ts).slice(0, 8);

// ---------- più recensiti ----------
for (const [k, r] of Object.entries(archive)) if (NOW - r.ts > ARCHIVE_DAYS * 24 * H) delete archive[k];
await writeFile(ARCHIVE, JSON.stringify(archive));

const norm = s => ' ' + s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\./g, '').replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
const unquote = s => s.replace(/^[\s‘'"“«]+|[\s’'"”»]+$/g, '').replace(/\s*[([].*?[)\]]\s*/g, ' ').trim();
// artista e album dai titoli strutturati: "Artista – Album", "Artista : Album", "Album by Artista", slug di Pitchfork
function albumKey(r) {
  const t = r.title.replace(/^(album of the week|album review|ep review|review|first listen)\s*:\s*/i, '').replace(/\s+(ep\s+)?review$/i, '');
  let m = t.match(/^(.+?)\s+[-–—:]\s+(.+)$/);
  // "Album (2026) Etichetta" (Distorsioni): via anno ed etichetta
  if (m && !/\breview\b/i.test(t)) return { artist: unquote(m[1]), album: unquote(m[2].replace(/\s*\((19|20)\d\d\).*$/, '').replace(/\s*\/\s*rece$/i, '')) };
  m = t.match(/^(.+?)\s+by\s+(.+)$/);
  if (m && r.src === 'The Quietus') return { artist: unquote(m[2]), album: unquote(m[1]) };
  if (r.src === 'Pitchfork') {
    const slug = (r.link.match(/\/reviews\/albums\/([^/]+)/) || [])[1] || '';
    const albumSlug = norm(unquote(t)).trim().replace(/ /g, '-');
    if (albumSlug && slug.endsWith('-' + albumSlug)) return { artist: slug.slice(0, -albumSlug.length - 1).replace(/-/g, ' '), album: unquote(t) };
  }
  return null;
}
const reviews = Object.values(archive).filter(r => !blocked({ title: r.title, cats: [] })).map(r => ({ ...r, hay: norm(`${r.title} ${r.link.split('/').filter(Boolean).slice(-2).join(' ').replace(/-/g, ' ')} ${r.ex}`) }));
const consensus = [];
const claimed = new Set();
for (const r of reviews.filter(r => albumKey(r)).sort((a, b) => b.ts - a.ts)) {
  if (claimed.has(r.link)) continue;
  const { artist, album } = albumKey(r);
  const na = norm(artist), nb = norm(album);
  if (na.trim().length < 2 || nb.trim().length < 2) continue;
  const bySrc = new Map();
  for (const o of reviews) if (!claimed.has(o.link) && o.hay.includes(na) && o.hay.includes(nb) && !bySrc.has(o.src)) bySrc.set(o.src, o);
  if (bySrc.size < 2) continue;
  const list = [...bySrc.values()].sort((a, b) => a.ts - b.ts);
  list.forEach(o => claimed.add(o.link));
  // il nome scritto da una rivista è più fedele di quello ricavato dallo slug di Pitchfork
  const better = list.map(o => o.src !== 'Pitchfork' && albumKey(o)).find(Boolean);
  const label = better || { artist: r.src === 'Pitchfork' ? artist.replace(/\b\w/g, c => c.toUpperCase()) : artist, album };
  consensus.push({ artist: label.artist, album: label.album, list, last: Math.max(...list.map(o => o.ts)), ex: (list.find(o => o.ex) || {}).ex || '', image: (list.find(o => o.image) || {}).image || '' });
}
consensus.sort((a, b) => b.list.length - a.list.length || b.last - a.last);

// ---------- YouTube concert: KEXP (Full Performance) e NPR Tiny Desk ----------
// Il feed di un canale dà solo gli ultimi 15 video (KEXP ne pubblica ~6 per sessione), quindi i concerti visti
// si conservano in concerts-cache.json; se la cache è scarsa si usa anche la ricerca nel canale (data approssimata).
const CONC_CACHE = join(DIR, 'concerts-cache.json');
const concWin = (cfg.concertDays || 60) * 24 * H;
let concerts = {};
try { concerts = JSON.parse(await readFile(CONC_CACHE, 'utf8')); } catch {}
const ytLong = id => `https://www.youtube.com/feeds/videos.xml?playlist_id=UULF${id.slice(2)}`; // solo video lunghi, niente Shorts
const REL = { s: 1 / 3600, m: 1 / 60, min: 1 / 60, h: 1, d: 24, w: 168, mo: 720, y: 8760 };
const relTs = t => { const m = (t || '').match(/(\d+)\s*(mo|min|[smhdwy])\w*\s+ago/i); return m ? NOW - Number(m[1]) * REL[m[2].toLowerCase()] * H : 0; };
async function ytSearch(id, q) {
  const r = await fetch(`https://www.youtube.com/channel/${id}/search?query=${encodeURIComponent(q)}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' }, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const m = (await r.text()).match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!m) throw new Error('pagina senza dati');
  const out = [];
  (function walk(o) { if (!o || typeof o !== 'object') return; if (o.videoRenderer) { const v = o.videoRenderer; out.push({ vid: v.videoId, title: v.title?.runs?.[0]?.text || '', ts: relTs(v.publishedTimeText?.simpleText) }); } for (const k in o) walk(o[k]); })(JSON.parse(m[1]));
  return out;
}
await Promise.all((cfg.concerts || []).map(async c => {
  const want = t => t.toLowerCase().includes(c.match.toLowerCase()) && !blocked({ title: t, cats: [] });
  const add = (vid, title, ts, approx) => {
    const prev = concerts[vid];
    // la data esatta del feed vince su quella approssimata della ricerca; una data approssimata già salvata non si sposta
    if (prev && (!prev.approx || approx)) return;
    concerts[vid] = approx ? { src: c.name, vid, title, ts, approx: true } : { src: c.name, vid, title, ts };
  };
  let n = 0;
  try {
    for (const it of parseFeed(await get(ytLong(c.id)))) {
      const vid = (it.link.match(/[?&]v=([\w-]{11})/) || [])[1];
      if (vid && want(it.title)) { add(vid, it.title, it.ts || NOW, false); n++; }
    }
    status.push({ name: c.name + ' (YouTube)', ok: true, n });
  } catch (e) { status.push({ name: c.name + ' (YouTube)', ok: false, err: String(e.message || e) }); }
  const have = Object.values(concerts).filter(x => x.src === c.name && NOW - x.ts < concWin).length;
  if (have < (cfg.concertPerSource || 12) && c.search) {
    try { for (const v of await ytSearch(c.id, c.search)) if (v.vid && v.ts && want(v.title)) add(v.vid, v.title, v.ts, true); }
    catch (e) { status.push({ name: c.name + ' (ricerca YouTube)', ok: false, err: String(e.message || e) }); }
  }
}));
for (const [vid, x] of Object.entries(concerts)) if (NOW - x.ts > concWin) delete concerts[vid];
await writeFile(CONC_CACHE, JSON.stringify(concerts));
const concertsBy = Object.fromEntries((cfg.concerts || []).map(c => [c.name,
  Object.values(concerts).filter(x => x.src === c.name).sort((a, b) => b.ts - a.ts).slice(0, cfg.concertPerSource || 12)]));

items.sort((a, b) => b.ts - a.ts);

// ---------- viste editoriali derivate dai dati reali ----------
// Non sono classifiche editoriali inventate: aggregano soltanto citazioni e date già presenti nei feed.
const artistFrom = it => {
  const parsed = albumKey(it);
  if (parsed?.artist) return parsed.artist;
  const m = it.title.match(/^(.+?)\s+[-–—:]\s+.+$/);
  return m ? unquote(m[1]) : '';
};
const emergingMap = new Map();
for (const r of reviews) {
  const artist = artistFrom(r);
  if (!artist || artist.length < 2) continue;
  const key = norm(artist);
  const x = emergingMap.get(key) || { artist, sources: new Set(), citations: [], last: r.ts, link: r.link, title: r.title };
  x.sources.add(r.src); if (!x.citations.some(c => c.src === r.src)) x.citations.push({ src: r.src, link: r.link }); x.last = Math.max(x.last, r.ts); emergingMap.set(key, x);
}
const emerging = [...emergingMap.values()].filter(x => x.sources.size >= 2).sort((a, b) => b.sources.size - a.sources.size || b.last - a.last).slice(0, 12);
const releaseCandidates = items.filter(i => ['dischi', 'brani'].includes(i.section)).slice(0, 24);
const trendMap = new Map();
for (const r of reviews) {
  const artist = artistFrom(r); if (!artist) continue;
  const key = norm(artist); const x = trendMap.get(key) || { artist, recent: 0, previous: 0, sources: new Set(), citations: [], link: r.link, title: r.title };
  if (NOW - r.ts < 7 * 24 * H) x.recent++; else if (NOW - r.ts < 30 * 24 * H) x.previous++;
  x.sources.add(r.src); if (!x.citations.some(c => c.src === r.src)) x.citations.push({ src: r.src, link: r.link }); trendMap.set(key, x);
}
const trends = [...trendMap.values()].filter(x => x.recent && x.sources.size >= 2).sort((a, b) => (b.recent - b.previous) - (a.recent - a.previous) || b.recent - a.recent).slice(0, 10);

// ---------- notizia del giorno: cluster di almeno tre fonti ----------
const newsStop = new Set('the a an and or of to in on for from with is are was were has have this that new news music album single announces announced announce share shares shared video tour festival dates date show shows live song songs release releases released publishing la il lo i gli le un una e di del della dei delle su per con da che nuovo nuova nuovi nuove annuncia annunciato annunciano pubblica pubblicato torna tornano nuovo nuova aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' '));
const newsTokens = title => [...new Set(norm(title).split(' ').filter(w => w.length >= 4 && !newsStop.has(w)))];
const newsItems = items.filter(i => i.section === 'notizie');
const newsClusters = [];
for (const item of newsItems) {
  const toks = new Set(newsTokens(item.title));
  // Tutti gli articoli del cluster devono condividere due parole-soggetto.
  // Manteniamo l'intersezione, non l'unione, per evitare fusioni transitive tra temi diversi.
  let cluster = newsClusters.find(c => [...c.common].filter(t => toks.has(t)).length >= 2);
  if (!cluster) { cluster = { items: [], common: new Set(toks) }; newsClusters.push(cluster); }
  cluster.items.push(item);
  cluster.common = new Set([...cluster.common].filter(t => toks.has(t)));
}
const newsDayCluster = newsClusters
  .map(c => ({ ...c, sources: [...new Set(c.items.map(i => i.src))], latest: Math.max(...c.items.map(i => i.ts || 0)) }))
  .filter(c => c.sources.length >= 3)
  .sort((a, b) => b.sources.length - a.sources.length || b.latest - a.latest)[0] || null;
const newsRelatedClusters = newsClusters
  .map(c => ({ ...c, sources: [...new Set(c.items.map(i => i.src))], latest: Math.max(...c.items.map(i => i.ts || 0)) }))
  .filter(c => c.sources.length >= 3 && (!newsDayCluster || c.items.every(i => !newsDayCluster.items.includes(i))))
  .sort((a, b) => b.latest - a.latest)
  .slice(0, 2);
const newsLead = newsDayCluster ? newsDayCluster.items.sort((a, b) => (b.ts || 0) - (a.ts || 0))[0] : null;
const newsDay = newsDayCluster ? {
  title: newsLead.title,
  // L'immagine deve appartenere all'articolo principale, non a un articolo casuale del cluster.
  image: newsLead.image || '',
  latest: newsDayCluster.latest,
  sources: newsDayCluster.sources,
  items: newsDayCluster.items,
  sourceItems: [...new Map(newsDayCluster.items.map(i => [i.src, i])).values()]
} : null;
const newsDayLinks = new Set((newsDay?.items || []).map(i => i.link));

// ---------- Scelto da Muse: una notizia scelta da Muse (assistente.json) ----------
// Per aggiornarla basta modificare assistente.json (titolo, testo, fonte {nome, url}, data).
// Se il file manca, è vuoto o non valido, la sezione non viene renderizzata (come il Disco del giorno).
let assistente = null;
try {
  const a = JSON.parse(await readFile(join(DIR, 'assistente.json'), 'utf8'));
  const url = new URL(a?.fonte?.url);
  const data = Date.parse(a?.data);
  if ([a?.titolo, a?.testo, a?.fonte?.nome].every(v => typeof v === 'string' && v.trim()) && /^https?:$/.test(url.protocol) && data)
    assistente = { titolo: a.titolo.trim(), testo: a.testo.trim(), fonteNome: a.fonte.nome.trim(), fonteUrl: url.href, data };
} catch {}

// ---------- Playlist settimanale di Vinyl (spotify-playlist.json) ----------
// Il file viene aggiornato separatamente dal digest. Nessun dato non validato entra nell'embed.
let spotifyPlaylist = null;
try {
  const p = JSON.parse(await readFile(join(DIR, 'spotify-playlist.json'), 'utf8'));
  if (typeof p?.id === 'string' && /^[A-Za-z0-9]{22}$/.test(p.id) &&
      typeof p?.titolo === 'string' && p.titolo.trim())
    spotifyPlaylist = { id: p.id, titolo: p.titolo.trim(), data: typeof p.data === 'string' ? p.data.trim() : '' };
} catch {}

// ---------- render ----------
const h = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shareBtn = (url, title) => `<button type="button" class="share-btn" data-share-url="${h(url)}" data-share-title="${h(title)}">Condividi</button>`;
const spotifyBlock = spotifyPlaylist ? `<section class="sec lb-spotify" id="playlist-settimanale">
<header><span class="editorial-label">Playlist settimanale · Vinyl</span><h2>${h(spotifyPlaylist.titolo)}</h2>${spotifyPlaylist.data ? `<p>${h(spotifyPlaylist.data)}</p>` : ''}</header>
<div class="lb-spotify-controls"><button type="button" class="lb-spotify-load" data-spotify-id="${h(spotifyPlaylist.id)}">▶ Carica il player Spotify</button><a href="https://open.spotify.com/playlist/${h(spotifyPlaylist.id)}" target="_blank" rel="noopener noreferrer">Apri su Spotify ↗</a></div>
<p class="lb-spotify-note">Il player si collega a Spotify solo quando lo carichi.</p>
<div class="lb-spotify-frame" hidden></div>
</section>` : '';
const fmt = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtLong = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'short' });
const fmtDate = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'long', year: 'numeric' });
const isNew = ts => ts && NOW - ts < cfg.newHours * H;
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const LANG = { it: 'IT', en: 'EN', fr: 'FR' };

const SECTIONS = [
  { id: 'notizia-del-giorno', title: 'Notizia del giorno', sub: 'Un tema riportato da almeno tre fonti indipendenti' },
  { id: 'assistente-consiglia', title: "Scelto da Muse", sub: 'Una notizia scelta da Muse, con il link alla fonte' },
  { id: 'disco-del-giorno', title: 'Disco del giorno', sub: 'La scelta quotidiana di Bandcamp Daily: oggi e i 7 giorni precedenti, da scorrere' },
  { id: 'piu-recensiti', title: 'Più recensiti', sub: `Album recensiti da almeno due riviste negli ultimi ${ARCHIVE_DAYS} giorni` },
  { id: 'concerti', title: 'YouTube concert', sub: `Ultime sessioni complete di KEXP e concerti NPR Tiny Desk (ultimi ${cfg.concertDays || 60} giorni)` },
  { id: 'uscite', title: 'Nuove uscite', sub: 'Album, EP e singoli segnalati dalle fonti monitorate' },
  { id: 'emergenti', title: 'Artisti emergenti', sub: 'Artisti citati da almeno due fonti indipendenti' },
  { id: 'termometro', title: 'Termometro musicale', sub: 'Crescita delle citazioni negli ultimi 7 giorni rispetto ai 30 precedenti' },
  { id: 'dischi', title: 'Dischi', sub: `Recensioni e uscite, ultimi ${cfg.windowHours * 2 / 24} giorni` },
  { id: 'brani', title: 'Brani e video', sub: 'Singoli, anteprime, clip' },
  { id: 'notizie', title: 'Notizie', sub: 'Annunci, tour, ristampe' },
  { id: 'approfondimenti', title: 'Approfondimenti', sub: 'Interviste, speciali, rubriche' },
];

function row(it) {
  return `<li class="it" data-src="${h(slug(it.src))}"${isNew(it.ts) ? ' data-new' : ''}>
  <div class="meta"><span class="src">${h(it.src)}</span><span class="lang">${LANG[it.lang] || ''}</span>${it.ts ? `<time>${h(fmt.format(it.ts))}</time>` : ''}${isNew(it.ts) ? '<span class="pill">nuovo</span>' : ''}</div>
  <div class="body"><a class="t" href="${h(it.link)}" target="_blank" rel="noopener">${h(it.title)}</a>${it.ex ? `<p class="ex">${h(it.ex)}</p>` : ''}</div>
</li>`;
}
function aotdCover(a, big) {
  return IMAGES && a.image ? `<img referrerpolicy="no-referrer" src="${h(a.image)}" onerror="this.hidden=true;this.parentNode.classList.add('img-failed')" alt="Cover di ${h(a.album)}" loading="${big ? 'eager' : 'lazy'}">` : `<span class="cover-ph" aria-hidden="true">${h(a.album.slice(0, 2))}</span>`;
}
// "Russian Circles - Full Performance (Live on KEXP)" / "CMAT: Tiny Desk Concert" -> artista + etichetta
function concertCard(c) {
  const artist = c.title.replace(/\s*[-–—:|]\s*(Full Performance.*|Tiny Desk Concert.*)$/i, '').replace(/\s*\(Live on KEXP\)\s*$/i, '').trim() || c.title;
  const label = c.src === 'KEXP' ? 'Full Performance · Live on KEXP' : 'Tiny Desk Concert';
  const thumb = IMAGES ? `<img referrerpolicy="no-referrer" src="https://i.ytimg.com/vi/${h(c.vid)}/hqdefault.jpg" onerror="this.hidden=true;this.parentNode.classList.add('img-failed')" alt="" loading="lazy" width="480" height="360">` : '<span class="ph" aria-hidden="true">▶</span>';
  const when = c.approx ? `<span title="data approssimativa">≈ ${h(fmtDay.format(c.ts))}</span>` : `<time>${h(fmt.format(c.ts))}</time>`;
  return `<li class="card" data-src="${h(slug(c.src))}"${isNew(c.ts) ? ' data-new' : ''}><a href="https://www.youtube.com/watch?v=${h(c.vid)}" target="_blank" rel="noopener"><span class="thumb">${thumb}${isNew(c.ts) ? '<span class="pill solid">nuovo</span>' : ''}</span><span class="ct">${h(artist)}</span></a><span class="cm">${h(label)} · ${when}</span></li>`;
}
function editorialRow(x, label, detail) {
  const links = (x.citations || []).map(c => `<a href="${h(c.link)}" target="_blank" rel="noopener">${h(c.src)}</a>`).join(' · ');
  return `<li class="editorial-row"><div><span class="editorial-label">${h(label)}</span><a class="t" href="${h(x.link)}" target="_blank" rel="noopener">${h(x.artist || x.title)}</a><span class="editorial-detail">${h(detail)}</span>${links ? `<span class="editorial-sources">Fonti: ${links}</span>` : ''}</div></li>`;
}
function section(s) {
  let inner, count;
  if (s.id === 'notizia-del-giorno') {
    count = newsDay ? 1 : 0;
    inner = newsDay ? `<article class="aotd news-aotd">
  <a class="aotd-cover" href="${h(newsLead.link)}" target="_blank" rel="noopener">${newsDay.image && IMAGES ? `<img referrerpolicy="no-referrer" src="${h(newsDay.image)}" alt="Immagine della notizia: ${h(newsDay.title)}" loading="eager">` : `<span class="cover-ph" aria-hidden="true">NEWS</span>`}</a>
  <div class="aotd-body">
    <span class="editorial-label">${newsDay.sources.length} fonti · ${h(fmtDay.format(newsDay.latest))}</span>
    <h3><a href="${h(newsLead.link)}" target="_blank" rel="noopener"><span class="aotd-album">${h(newsDay.title)}</span></a></h3>
    <p class="ex">La stessa notizia è stata individuata in articoli pubblicati da ${h(newsDay.sources.join(' · '))}.</p>
    <div class="news-source-links">${newsDay.sourceItems.map(i => `<a href="${h(i.link)}" target="_blank" rel="noopener">${h(i.src)}</a>`).join(' · ')}</div>${shareBtn(newsLead.link, newsDay.title)}
    ${newsRelatedClusters.length ? `<div class="news-related"><span class="editorial-label">Altre notizie riportate da almeno 3 fonti</span><ul>${newsRelatedClusters.map(c => { const first = c.items.sort((a, b) => (b.ts || 0) - (a.ts || 0))[0]; return `<li><a href="${h(first.link)}" target="_blank" rel="noopener">${h(first.title)}</a><span>${c.sources.length} fonti · ${h(fmtDay.format(c.latest))}</span></li>`; }).join('')}</ul></div>` : ''}
  </div>
</article>` : '<p class="empty">Nessuna notizia è stata riportata da almeno tre fonti in questa finestra.</p>';
  } else if (s.id === 'assistente-consiglia') {
    count = assistente ? 1 : 0;
    inner = assistente ? `<article class="assistente">
  <div class="aotd-body">
    <span class="editorial-label">Scelto il ${h(fmtDate.format(assistente.data))}</span>
    <h3><a href="${h(assistente.fonteUrl)}" target="_blank" rel="noopener"><span class="aotd-album">${h(assistente.titolo)}</span></a></h3>
    <p class="ex">${h(assistente.testo)}</p>
    <a class="aotd-read" href="${h(assistente.fonteUrl)}" target="_blank" rel="noopener">Leggi su ${h(assistente.fonteNome)} →</a>${shareBtn(assistente.fonteUrl, assistente.titolo)}
  </div>
</article>` : ''; // senza dati validi la sezione non viene renderizzata (vedi filtri SECTIONS)
  } else if (s.id === 'disco-del-giorno') {
    count = giorno.length;
    const slides = giorno.map((a, i) => `<article class="aotd">
  <a class="aotd-cover" href="${h(a.link)}" target="_blank" rel="noopener">${aotdCover(a, i === 0)}</a>
  <div class="aotd-body">
    <span class="editorial-label">Bandcamp Daily · ${h(fmtDay.format(a.ts))}${i === 0 && isNew(a.ts) ? ' · <span class="pill">nuovo</span>' : ''}</span>
    <h3><a href="${h(a.link)}" target="_blank" rel="noopener">${a.artist ? `<span class="aotd-artist">${h(a.artist)}</span>` : ''}<span class="aotd-album">${h(a.album)}</span></a></h3>
    ${a.ex ? `<p class="ex">${h(a.ex)}</p>` : ''}
    <a class="aotd-read" href="${h(a.link)}" target="_blank" rel="noopener">Leggi la recensione e ascolta →</a>${shareBtn(a.link, `${a.artist ? a.artist + ' – ' : ''}${a.album}`)}
  </div>
</article>`).join('');
    inner = giorno.length ? `<div class="aotd-car">
  <div class="aotd-track" tabindex="0" aria-label="Dischi del giorno: scorri per sfogliare i giorni precedenti">${slides}</div>
  <div class="aotd-nav"><button type="button" data-dir="-1" aria-label="Disco precedente">←</button><span class="aotd-count" aria-live="polite">1 / ${giorno.length}</span><button type="button" data-dir="1" aria-label="Disco successivo">→</button></div>
</div>`
      : ''; // senza disco del giorno la sezione non viene renderizzata (vedi filtri SECTIONS)
  } else if (s.id === 'piu-recensiti') {
    count = consensus.length;
    // data-src elenca tutte le riviste che hanno recensito l'album: il filtro lo mostra se una di queste è scelta
    inner = count ? `<ol class="review-list">${consensus.map(c => `<li class="review-card ca" data-src="${h([...new Set(c.list.map(o => slug(o.src)))].join(' '))}">
  <a href="${h((c.list.find(o => o.image) || c.list[0]).link)}" target="_blank" rel="noopener" title="${h(c.album)}">
    <span class="cover">${c.image && IMAGES ? `<img referrerpolicy="no-referrer" src="${h(c.image)}" onerror="this.hidden=true;this.parentNode.classList.add('img-failed')" alt="Cover di ${h(c.album)}" loading="lazy">` : `<span class="cover-ph" aria-hidden="true">${h(c.album.slice(0, 2))}</span>`}</span>
    <span class="review-title">${h(c.artist)} – ${h(c.album)}</span>
  </a>
  <span class="review-count"><b>${c.list.length}</b> recensioni</span>
  <span class="review-meta">${c.list.map(o => `<a href="${h(o.link)}" target="_blank" rel="noopener">${h(o.src)}</a>`).join(' · ')}</span>${shareBtn((c.list[0] || {}).link, `${c.artist} – ${c.album}`)}
</li>`).join('')}</ol>`
      : `<p class="empty">Nessun album recensito da più riviste per ora. L'archivio si riempie a ogni aggiornamento: in pochi giorni compariranno i primi.</p>`;
  } else if (s.id === 'concerti') {
    const groups = Object.entries(concertsBy);
    count = groups.reduce((n, [, l]) => n + l.length, 0);
    inner = count ? `<div class="tabs" role="tablist" aria-label="Canale">
${groups.map(([name, l], i) => `  <button type="button" role="tab" data-tab="c-${slug(name)}" aria-selected="${i ? 'false' : 'true'}">${h(name)} <span class="n">${l.length}</span></button>`).join('\n')}
</div>
${groups.map(([name, l], i) => `<div id="c-${slug(name)}" class="tp"${i ? ' hidden' : ''}>${l.length ? `<ul class="cards">${l.map(concertCard).join('')}</ul>` : '<p class="empty">Nessun concerto in questa finestra.</p>'}</div>`).join('\n')}`
      : '<p class="empty">YouTube non ha risposto a questo giro: riprova al prossimo aggiornamento.</p>';
  } else if (s.id === 'uscite') {
    count = releaseCandidates.length;
    inner = count ? `<ul class="editorial-list">${releaseCandidates.map(i => `<li class="editorial-row"><div><span class="editorial-label">${h(i.section === 'dischi' ? 'ALBUM / EP' : 'SINGOLO')}</span><a class="t" href="${h(i.link)}" target="_blank" rel="noopener">${h(i.title)}</a><span class="editorial-detail">${h(i.src)} · ${h(fmt.format(i.ts))}</span></div></li>`).join('')}</ul>` : '<p class="empty">Nessuna uscita segnalata in questa finestra.</p>';
  } else if (s.id === 'emergenti') {
    count = emerging.length;
    inner = count ? `<ul class="editorial-list">${emerging.map(x => editorialRow(x, `${x.sources.size} fonti`, `ultima citazione ${fmt.format(x.last)}`)).join('')}</ul>` : '<p class="empty">Non ci sono ancora artisti con citazioni incrociate sufficienti.</p>';
  } else if (s.id === 'termometro') {
    count = trends.length;
    inner = count ? `<ul class="editorial-list">${trends.map(x => editorialRow(x, `+${x.recent - x.previous} citazioni`, `${x.recent} negli ultimi 7 giorni · ${x.sources.size} fonti`)).join('')}</ul>` : '<p class="empty">Dati insufficienti per calcolare una tendenza verificabile.</p>';
  } else {
    const list = items.filter(i => i.section === s.id);
    count = list.length;
    const newsOnly = s.id === 'notizie';
    inner = list.length ? `<ul class="list">${newsOnly ? list.map(i => `<li class="news-title"><a href="${h(i.link)}" target="_blank" rel="noopener">${h(i.title)}</a>${i.ts ? `<time class="news-time" datetime="${new Date(i.ts).toISOString()}">${h(fmt.format(i.ts))}</time>` : ""}</li>`).join('') : list.map(row).join('')}</ul>` : '<p class="empty">Niente di nuovo in questa finestra.</p>';
  }
  return `<section id="${s.id}" class="sec">
<header class="sh"><h2>${h(s.title)}</h2><span class="count">${count}</span><p>${h(s.sub)}</p><button type="button" class="sec-toggle" aria-expanded="true" aria-controls="${s.id}-body">Chiudi</button></header>
<div id="${s.id}-body" class="sec-body">
${inner}
</div>
</section>`;
}

// fonti selezionabili nel filtro: riviste e i canali dei concerti se hanno voci
const sources = [...new Set([...items.map(i => i.src), ...Object.keys(concertsBy).filter(k => concertsBy[k].length)])]
  .sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
const newCount = items.filter(i => isNew(i.ts)).length + aotd.filter(a => isNew(a.ts)).length;
// ---------- Player: video YouTube degli artisti citati (ricerca pubblica, senza chiavi) ----------
// Per ogni artista tiene i video più recenti tra i risultati della ricerca; la cache dura 24 ore per non interrogare YouTube a ogni giro.
const VID_CACHE = join(DIR, 'videos-cache-v7.json'); // cache stabile; il filtro finale mantiene solo Official Video / Visualizer
let vidCache = {};
try { vidCache = JSON.parse(await readFile(VID_CACHE, 'utf8')); } catch {}
// Artisti delle recensioni, dei dischi/brani e dei concerti YouTube.
// Le recensioni restano prioritarie; le altre sezioni ampliano il bacino del Player.
const concertArtist = title => title.replace(/\s*[-–—:|]\s*(Full Performance.*|Tiny Desk Concert.*)$/i, '').replace(/\s*\(Live on KEXP\)\s*$/i, '').trim();
const playerCandidates = [
  ...consensus.map(c => c.artist),
  ...items.filter(i => ['dischi', 'brani'].includes(i.section)).map(artistFrom),
  ...Object.values(concerts).map(c => concertArtist(c.title))
].filter(Boolean);
const playerArtists = [...new Set(playerCandidates)].slice(0, 50);
const playerSources = new Map(consensus.map(c => [c.artist, [...new Map(c.list.map(o => [o.src, { src: o.src, link: o.link }])).values()]]));
// esclude album completi, spot/pubblicità e video oltre 12 minuti
const secondsOf = s => s.split(':').reduce((t, x) => t * 60 + Number(x), 0);
// titoli di album completi, spot e contenuti promozionali; oltre 12 minuti non è un singolo
const AD_RE = /\bfull\b|\bfull[- ]?(album|lp|ep|set|concert|show|movie|film)\b|\bpubblicit|\breklam|\bsponsor|\badvert|\bcommercial|\bspot\b|\bpromo\b|\bpromotion|\bteaser\b|\btrailer\b|\bad\b|\bads\b|\bcampaign|\bcampagna|\bbrand\b|\bsponsored\b|\bshop\s+now|\bbuy\s+now|\bout\s+now\s+on\b|\bpre[- ]?save\b|\bgiveaway\b|\bcontest\b|\bconcorso\b|\breview\b|\bvlog\b|\bdocumentary\b|\binterview\b|\bpodcast\b|\breaction\b|\bpresents?\b|\bamazon\b|\bspotify\b|\bapple\s+music\b|\bdeezer\b|\btidal\b|\byoutube\s+music\b|\bcalvin\s+klein\b|\bnike\b|\badidas\b|\bgucci\b|\bsony\b|\bcollab\s+with\b|\bblack\s+friday\b|\bcyber\s+monday\b|\bsconti?\b|\boffert[ae]\b|\bsaldi\b|\bpromozione\b|\bcoupon\b|\bnespresso\b|\b\d+\s?%|\b[a-z0-9-]+\.(it|com|net|eu|shop|store)\b|\b(fiat|ford|toyota|bmw|mercedes|audi|volkswagen|renault|peugeot|citro[eë]n|opel|volvo|tesla|hyundai|kia|nissan|honda|mazda|skoda|dacia|porsche|lamborghini|alfa\s+romeo|kinder|nutella|ferrero|barilla|mulino\s+bianco|pringles|coca[- ]cola|pepsi|red\s+bull|lindt|oreo|lay'?s|doritos|mcdonald'?s|burger\s+king|kfc|starbucks|heineken|haribo|milka|nesquik|ikea|zara|h\s*&\s*m)\b|\bsession\s+sponsored\b/i;
const isAd = (title, len) => AD_RE.test(title) || secondsOf(len) > 12 * 60;
const PLAYER_RE = /\bofficial\s+(?:(?:music|lyric)\s+)?video\b|\bofficial\s+visuali[sz]er\b/i;
const titleArtistMatches = (title, artist) => { const key = normName(artist); const first = normName(String(title).split(/[-–—:|]/)[0]); return first.startsWith(key) || normName(title).startsWith(key); };
// ---- ricerca del video più recente: prima il canale ufficiale dell'artista (scheda Video, ordinata dal più recente), poi i risultati di ricerca ----
const UA_YT = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' };
async function ytData(url) {
  const r = await fetch(url, { headers: UA_YT, signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const m = (await r.text()).match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!m) throw new Error('pagina senza dati');
  return JSON.parse(m[1]);
}
const normName = s => (s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const PROMO_KEYS = ['promotedSparklesWebRenderer', 'promotedVideoRenderer', 'adSlotRenderer', 'searchPyvRenderer', 'promotedSparklesTextSearchRenderer', 'carouselAdRenderer', 'displayAdRenderer'];
// raccoglie tutti i video (ricerca o pagina canale), saltando i blocchi pubblicitari
function ytVideos(root) {
  const out = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    if (PROMO_KEYS.some(k => k in o)) return;
    const v = o.videoRenderer || o.gridVideoRenderer;
    if (v && v.videoId) {
      const owner = v.ownerText?.runs?.[0] || {};
      const badgeText = JSON.stringify([v.badges || [], v.ownerBadges || [], v.sponsoredBadge || '', v.adBadge || '']);
      out.push({
        id: v.videoId, title: v.title?.runs?.[0]?.text || v.title?.simpleText || '', length: v.lengthText?.simpleText || '',
        ts: relTs(v.publishedTimeText?.simpleText), owner: owner.text || '', ownerId: owner.navigationEndpoint?.browseEndpoint?.browseId || '',
        badged: /sponsor|annuncio|advert|"ad"|pubblicit|promot/i.test(badgeText)
      });
    }
    for (const k in o) walk(o[k]);
  })(root);
  return out;
}
// il canale è dell'artista se il nome coincide, o è il canale "Artista - Topic" / VEVO / ufficiale
const isArtistOwner = (name, key) => { const k = normName(name); return !!key && (k === key || (k.startsWith(key) && /topic|vevo|official|records|music/i.test(name))); };
async function ytLatest(artist) {
  const key = normName(artist);
  const search = await ytData(`https://www.youtube.com/results?search_query=${encodeURIComponent(artist + ' official video')}`);
  const hits = ytVideos(search).filter(v => !v.badged && v.length);
  const channel = hits.find(v => v.ownerId && isArtistOwner(v.owner, key));
  let picked = [];
  if (channel) {
    // scheda Video del canale: i video più recenti sono i primi
    await new Promise(r => setTimeout(r, 1200));
    const page = await ytData(`https://www.youtube.com/channel/${channel.ownerId}/videos`);
    picked = ytVideos(page).filter(v => v.length && !v.badged && !isAd(v.title, v.length) && PLAYER_RE.test(v.title));
  }
  if (!picked.length) {
    // ripiego: risultati di ricerca di canali dell'artista o titoli che lo nominano
    picked = hits.filter(v => (isArtistOwner(v.owner, key) || titleArtistMatches(v.title, artist)) && !isAd(v.title, v.length) && PLAYER_RE.test(v.title)).sort((a, b) => b.ts - a.ts);
  }
  const seen = new Set();
  return picked.filter(v => !seen.has(v.id) && seen.add(v.id)).slice(0, 3).map((v, i) => ({ id: v.id, title: v.title, length: v.length, owner: v.owner || '', ts: v.ts, latest: i === 0 }));
}
const refreshPlayer = async artist => {
  const c = vidCache[artist];
  if (c && NOW - c.t < 24 * H) return;
  try {
    const videos = await Promise.race([
      ytLatest(artist),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout player')), 12000))
    ]);
    vidCache[artist] = { t: NOW, videos };
    status.push({ name: artist + ' (player)', ok: true, n: videos.length });
  } catch (e) {
    // Conserva la cache precedente se una ricerca YouTube è lenta o non risponde.
    if (!c) vidCache[artist] = { t: NOW, videos: [] };
    status.push({ name: artist + ' (player)', ok: false, err: String(e.message || e) });
  }
};
await Promise.all(playerArtists.map(refreshPlayer));
await writeFile(VID_CACHE, JSON.stringify(vidCache));
const playerVideos = playerArtists.flatMap(a => (vidCache[a]?.videos || []).filter(v => PLAYER_RE.test(v.title) && titleArtistMatches(v.title, a)).map(v => ({ ...v, artist: a, citedBy: playerSources.get(a) || [] })));
const playerBlock = playerVideos.length ? `<section id="player" class="sec pl-compact">
<header class="sh"><h2>Player</h2><span class="count" id="pl-count"></span><p>Gli ultimi video degli artisti citati, in ordine casuale ad ogni visita</p></header>
<div class="pl-controls"><select id="pl-artist" aria-label="Filtra per artista"><option value="">Tutti gli artisti</option>${[...new Set(playerVideos.map(v => v.artist))].sort().map(a => `<option value="${h(a)}">${h(a)}</option>`).join('')}</select><button type="button" id="pl-prev">◀ Precedente</button><button type="button" id="pl-next">Successivo ▶</button><button type="button" id="pl-shuffle">Rimescola</button><button type="button" id="pl-expand" aria-expanded="false">Ingrandisci</button><button type="button" id="pl-close">Chiudi</button></div>
<div class="pl-frame"><div id="pl-yt"></div><button type="button" id="pl-load" class="pl-load" aria-label="Carica e guarda il video su YouTube"><span class="pl-play" aria-hidden="true">▶</span><span class="pl-load-t">Guarda il video</span><span class="pl-load-s">Il player YouTube si carica solo al click, in modalità senza cookie</span></button></div><p class="pl-now" id="pl-now"></p><p class="pl-cited" id="pl-cited"></p><a class="pl-youtube" id="pl-youtube" href="#" target="_blank" rel="noopener">Apri il video su YouTube ↗</a>
<style>.pl-controls{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}.pl-controls select,.pl-controls button{max-width:100%;font:600 14px/1 var(--body);min-height:44px;padding:0 14px;border-radius:999px;border:1px solid var(--rule);background:var(--chip);color:var(--ink);cursor:pointer}.pl-frame{max-width:100%;position:relative;aspect-ratio:16/9;background:#000;border-radius:8px;overflow:hidden}.pl-frame iframe,#pl-yt{position:absolute;inset:0;width:100%;height:100%}.pl-now{margin:10px 0 3px;font:500 14px/1.4 var(--mono);color:var(--muted)}.pl-youtube{font:600 13px/1.4 var(--mono);color:var(--accent)}#player.pl-floating{position:fixed;right:20px;bottom:20px;width:min(320px,calc(100vw - 32px));z-index:70;margin:0;padding:12px;background:var(--paper);box-shadow:0 8px 30px rgba(0,0,0,.3);border:1px solid var(--rule)}#player.pl-floating .sh p{display:none}#player.pl-floating .sh{padding-bottom:5px}#player.pl-floating .pl-controls{margin:6px 0}#player.pl-floating .pl-now{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#player.pl-expanded{position:fixed;inset:6vh 8vw;z-index:80;overflow:auto;margin:0;padding:24px;background:var(--paper);box-shadow:0 18px 60px rgba(0,0,0,.35);border:1px solid var(--rule)}#player.pl-expanded .pl-frame{max-height:70vh}#player.pl-expanded #pl-expand{background:var(--ink);color:var(--paper)}@media (max-width:640px){#player.pl-floating{right:16px;bottom:16px;width:calc(100vw - 32px)}}.pl-load{position:absolute;inset:0;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:16px;border:0;cursor:pointer;color:#f5f3ed;background:radial-gradient(120% 140% at 20% 0%,#2b3140 0%,#171a21 55%,#0d0f13 100%);font:600 15px/1.3 var(--body);text-align:center}.pl-load:hover .pl-play{background:var(--hot,#b93a0e);transform:scale(1.06)}.pl-play{display:grid;place-items:center;width:64px;height:64px;border-radius:50%;background:rgba(245,243,237,.14);border:1px solid rgba(245,243,237,.45);font-size:24px;padding-left:4px;transition:transform .15s,background .15s}.pl-load-s{font:400 12px/1.4 var(--mono);color:#aeb4c2;max-width:34ch}.pl-load[hidden]{display:none}</style>
<script>window.PLAYER_VIDEOS=${JSON.stringify(playerVideos).replace(/</g, '\\u003c')};</script>
<script>
(function(){
  var all=window.PLAYER_VIDEOS||[], list=[], pos=0, player=null, ready=false, started=false, loading=false;
  function shuffle(a){for(var i=a.length-1;i>0;i--){var j=Math.floor(Math.random()*(i+1));var t=a[i];a[i]=a[j];a[j]=t;}return a;}
  var cur=null; // id del video in riproduzione
  // rimescola senza rimettere in testa il video appena suonato
  function reshuffle(lastId){shuffle(list);if(list.length>1&&list[0].id===lastId){var t=list[0];list[0]=list[1];list[1]=t;}}
  function applyFilter(){var v=document.getElementById('pl-artist').value,seenIds={};list=all.filter(function(x){if(v&&x.artist!==v)return false;if(seenIds[x.id])return false;seenIds[x.id]=1;return true;});reshuffle(cur);pos=0;document.getElementById('pl-count').textContent=list.length;play(0);}
  function play(i){if(!list.length){document.getElementById('pl-now').textContent='Nessun video per questo artista';document.getElementById('pl-cited').textContent='';document.getElementById('pl-youtube').removeAttribute('href');var lb=document.getElementById('pl-load');if(lb&&!started)lb.hidden=true;if(ready)player.pauseVideo();return;}if(i>=list.length){reshuffle(cur);i=0;}if(i<0)i=list.length-1;pos=i;var x=list[pos];cur=x.id;var c=document.getElementById('pl-cited');document.getElementById('pl-now').textContent=x.artist+' · '+(x.owner||'Canale ufficiale')+' — '+x.title+' ('+x.length+')';c.textContent='Artista citato da: ';(x.citedBy||[]).forEach(function(src,n){if(n)c.appendChild(document.createTextNode(' · '));var a=document.createElement('a');a.href=src.link;a.target='_blank';a.rel='noopener';a.textContent=src.src;c.appendChild(a)});document.getElementById('pl-youtube').href='https://www.youtube.com/watch?v='+encodeURIComponent(x.id);var lb=document.getElementById('pl-load');if(lb){lb.hidden=started;lb.setAttribute('aria-label','Carica e guarda su YouTube: '+x.artist+' — '+x.title);}if(ready)player.loadVideoById(x.id);}
  function skip(){play(pos+1);}
  document.getElementById('pl-next').onclick=skip;
  document.getElementById('pl-prev').onclick=function(){play(pos-1);};
  document.getElementById('pl-shuffle').onclick=function(){reshuffle(cur);play(0);};
  document.getElementById('pl-artist').onchange=applyFilter;
  applyFilter();
  // click-to-load: script e iframe YouTube esistono solo dopo il click sul segnaposto;
  // prima nessun contatto con YouTube/Google dal player (niente miniatura remota, niente autoplay).
  function startPlayer(){
    if(started||loading||!list.length)return;
    loading=true;
    var lb=document.getElementById('pl-load');
    if(lb){lb.querySelector('.pl-load-t').textContent='Carico il player…';}
    window.onYouTubeIframeAPIReady=function(){
      player=new YT.Player('pl-yt',{host:'https://www.youtube-nocookie.com',playerVars:{rel:0,playsinline:1,modestbranding:1,autoplay:1},events:{
        onReady:function(){ready=true;started=true;loading=false;var frame=document.querySelector('#pl-yt iframe');if(frame){frame.setAttribute('allow','autoplay; encrypted-media; picture-in-picture');frame.setAttribute('title','Player YouTube');}if(lb)lb.hidden=true;if(list.length)play(pos);},
        onStateChange:function(e){if(e.data===YT.PlayerState.ENDED)skip();},
        onError:function(){skip();}}});
    };
    var s=document.createElement('script');s.src='https://www.youtube.com/iframe_api';
    s.onerror=function(){loading=false;if(lb){lb.querySelector('.pl-load-t').textContent='Player non caricato: riprova';}};
    document.head.appendChild(s);
  }
  document.getElementById('pl-load').onclick=startPlayer;
  var box=document.getElementById('player'), expandBtn=document.getElementById('pl-expand'), closeBtn=document.getElementById('pl-close'), reopenBtn=document.getElementById('pl-reopen'), anchor=box.offsetTop+box.offsetHeight;
  var drag={active:false,x:0,y:0,left:0,top:0};
  function resetFloating(){box.classList.remove('pl-floating','pl-dragging');['width','height','left','top','right','bottom'].forEach(function(k){box.style[k]='';});}
  function float(){resetFloating();} // player bloccato: resta agganciato nella colonna, non si stacca più in basso a destra quando si scorre
  var dragHandle=box.querySelector('.sh');
  dragHandle.addEventListener('pointerdown',function(e){if(!box.classList.contains('pl-floating')||e.target.closest('button,a,select'))return;var r=box.getBoundingClientRect();drag={active:true,x:e.clientX,y:e.clientY,left:r.left,top:r.top};box.classList.add('pl-dragging');dragHandle.setPointerCapture(e.pointerId);e.preventDefault();});
  dragHandle.addEventListener('pointermove',function(e){if(!drag.active)return;var left=Math.max(8,Math.min(window.innerWidth-box.offsetWidth-8,drag.left+e.clientX-drag.x)),top=Math.max(8,Math.min(window.innerHeight-box.offsetHeight-8,drag.top+e.clientY-drag.y));box.style.left=left+'px';box.style.top=top+'px';box.style.right='auto';box.style.bottom='auto';});
  function endDrag(){if(!drag.active)return;drag.active=false;box.classList.remove('pl-dragging');}
  dragHandle.addEventListener('pointerup',endDrag);dragHandle.addEventListener('pointercancel',endDrag);
  window.addEventListener('scroll',float,{passive:true});
  expandBtn.onclick=function(){var open=box.classList.toggle('pl-expanded');resetFloating();expandBtn.setAttribute('aria-expanded',String(open));expandBtn.textContent=open?'Riduci':'Ingrandisci';};
  closeBtn.onclick=function(){if(ready)player.pauseVideo();box.classList.remove('pl-floating','pl-expanded');expandBtn.textContent='Ingrandisci';expandBtn.setAttribute('aria-expanded','false');box.hidden=true;reopenBtn.hidden=false};
  document.addEventListener('keydown',function(e){if(e.key==='Escape'&&box.classList.contains('pl-expanded'))expandBtn.click();});
  reopenBtn.onclick=function(){box.hidden=false;reopenBtn.hidden=true;box.scrollIntoView({behavior:'smooth',block:'nearest'})};
})();
</script>
</section>` : '';
// striscia a scorrimento tipo TG (solo telefono): le ultime notizie, ripetute due volte per un loop continuo
const tickerNews = items.filter(i => i.section === 'notizie').slice(0, 15);
const tickerOne = tickerNews.map(i => `<a href="${h(i.link)}" target="_blank" rel="noopener">${h(i.title)}</a>`).join('');
const tickerHtml = tickerNews.length ? `<div class="ticker" aria-label="Ultime notizie"><a class="tk-label" href="#notizie">Notizie</a><div class="ticker-clip"><div class="ticker-track">${tickerOne}<span aria-hidden="true">${tickerOne}</span></div></div></div>` : '';
const failed = status.filter(s => !s.ok);

let IMAGES = true;
const page = () => `<title>Lato B</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
#player.pl-compact{background:#12151b;color:#f5f3ed;border:1px solid #343946;border-radius:18px;padding:18px;box-shadow:0 18px 40px rgba(0,0,0,.18)}
#player.pl-compact .sh{border-color:#343946;padding-bottom:12px}
#player.pl-compact .sh h2{font-size:clamp(30px,4vw,48px);letter-spacing:-.04em}
#player.pl-compact .sh p{color:#aeb4c2}
#player.pl-compact .pl-frame{border-radius:12px;box-shadow:0 10px 24px rgba(0,0,0,.28)}
#player.pl-compact .pl-controls{gap:7px;margin:12px 0 8px}
#player.pl-compact .pl-controls select,#player.pl-compact .pl-controls button{min-height:36px;padding:0 12px;border-color:#343946;background:#1c2028;color:#f5f3ed;font-size:12px}
#player.pl-compact .pl-controls button:hover{background:#2b3140;border-color:var(--accent)}
#player.pl-compact .pl-now{font-size:13px;color:#d9dce4;margin:8px 0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#player.pl-compact .pl-cited{font-size:12px;color:#9da5b5;margin:0 0 5px}
#player.pl-compact .pl-cited a{color:#b8c2ff}
#player.pl-compact .pl-youtube{font-size:12px;color:#b8c2ff}
#player.pl-compact .count{color:#b8c2ff}
@media (min-width:761px){#player.pl-compact.pl-floating{width:min(320px,calc(100vw - 32px));padding:14px;border-radius:16px}#player.pl-compact.pl-floating .pl-frame{aspect-ratio:16/10}}
#player.pl-compact.pl-floating .sh{cursor:grab;user-select:none;touch-action:none}
#player.pl-compact.pl-floating.pl-dragging .sh{cursor:grabbing}
@media (min-width:761px){#player.pl-compact.pl-floating{resize:both;overflow:auto;min-width:280px;min-height:220px;max-width:min(720px,calc(100vw - 24px));max-height:calc(100vh - 24px)}}
/* Layout: una colonna da "scaletta" — testata da manifesto, indice a chip, sezioni come elenchi con colonna meta a sinistra */
:root{
  --paper:#EDEFEA; --ink:#16181B; --muted:#5B6168; --rule:#D0D4CD; --accent:#2338C4; --hot:#B93A0E; --chip:#E1E4DE;
  --display:"Arial Narrow", "Liberation Sans Narrow", "Roboto Condensed", "HelveticaNeue-CondensedBold", Impact, system-ui, sans-serif;
  --body:system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono:ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
}
:root:not([data-theme="light"]){--paper:#111316;--ink:#E6E8E3;--muted:#99A0A7;--rule:#2A2E33;--accent:#97A6FF;--hot:#FF8A5B;--chip:#1C1F23;color-scheme:dark}
:root[data-theme="dark"]{--paper:#111316;--ink:#E6E8E3;--muted:#99A0A7;--rule:#2A2E33;--accent:#97A6FF;--hot:#FF8A5B;--chip:#1C1F23;color-scheme:dark}
body{background:var(--paper);color:var(--ink);font:15px/1.5 var(--body)}
/* indispensabile per i filtri: senza, display:grid di .it/.ca vince sull'attributo hidden e le voci restano visibili */
[hidden]{display:none!important}
.wrap{max-width:1600px;margin:0 auto;padding-block:28px 64px;padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
a{color:inherit}
a:focus-visible,button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.mast{display:grid;gap:10px;border-bottom:3px solid var(--ink);padding-bottom:18px}
.mast h1{font:900 clamp(64px,14vw,132px)/.82 var(--display);letter-spacing:-.01em;margin:0;text-transform:uppercase}
.mast h1 span{color:var(--accent)}
.mast h1:focus{outline:none}
.mast .tag{font:500 13px/1.4 var(--mono);color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin:0}
.stats{display:flex;flex-wrap:wrap;gap:6px 18px;font:400 13px/1.4 var(--mono);color:var(--muted);margin:0}
.stats b{color:var(--ink);font-weight:500}
/* indice fisso in alto: una riga sola, scorrevole in orizzontale sul telefono */
body::before{content:"";position:fixed;inset:0 0 auto;height:env(safe-area-inset-top,0px);z-index:10;background:var(--paper)}
nav.toc{position:sticky;top:env(safe-area-inset-top,0px);z-index:5;display:flex;gap:8px;margin:18px 0 6px;padding-block:10px;background:var(--paper);border-bottom:1px solid var(--rule);overflow-x:auto;scrollbar-width:none}
nav.toc::-webkit-scrollbar{display:none}
nav.toc a{flex:none;font:600 13px/1 var(--body);text-decoration:none;padding:8px 12px;border:1px solid var(--rule);border-radius:999px;background:var(--chip)}
nav.toc a:hover{border-color:var(--ink)}
nav.toc a[aria-current="true"]{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.totop{position:fixed;z-index:6;right:calc(16px + env(safe-area-inset-right,0px));bottom:calc(16px + env(safe-area-inset-bottom,0px));font:600 13px/1 var(--body);color:var(--paper);background:var(--accent);border:0;border-radius:999px;padding:12px 16px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.25)}
.totop:hover{filter:brightness(1.1)}
.filters{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:10px 0 0;font:400 12px/1 var(--mono);color:var(--muted)}
.filters button{font:500 12px/1 var(--mono);color:var(--ink);background:transparent;border:1px solid var(--rule);border-radius:4px;padding:6px 8px;cursor:pointer}
/* filtro "mostra solo": le fonti selezionate sono piene; con nessuna selezionata si vede tutto */
.filters button:hover{border-color:var(--ink)}
.filters button[aria-pressed="true"]{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.filters button.only[aria-pressed="true"]{background:var(--hot);border-color:var(--hot);color:var(--paper)}
.filters button.reset{border-style:dashed;color:var(--accent)}
.fnote{margin:14px 0 0;font:400 13px/1.4 var(--mono);color:var(--muted)}
.filter-drawer{margin-top:10px;font:400 12px/1 var(--mono);color:var(--muted)}
.filter-drawer summary{display:inline-block;cursor:pointer;padding:8px 10px;border:1px solid var(--rule);border-radius:999px;background:var(--chip);color:var(--ink);font-weight:600;list-style:none}
.filter-drawer summary::-webkit-details-marker{display:none}
.filter-drawer summary::after{content:' +';color:var(--accent)}
.filter-drawer[open] summary::after{content:' −'}
.filter-drawer .filters{margin-top:10px}
.content-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:32px;align-items:start}
.news-side{position:sticky;top:68px;min-width:0;max-height:calc(100vh - 84px);overflow-y:auto;padding-right:8px;scrollbar-width:thin}
.news-side .sec{margin-top:44px}
.news-side .sh{position:sticky;top:0;z-index:2;background:var(--paper);padding-top:4px}
.news-side .list{margin-top:4px}
.news-side .news-title{padding:12px 0;border-bottom:1px solid var(--rule)}
.news-side .news-title a{font-weight:600;font-size:16px;line-height:1.35;text-decoration:none;display:block}
.news-side .news-title a:hover{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:3px}
.news-side .news-time{display:block;margin-top:4px;font:400 12px/1.4 var(--mono);color:var(--muted)}
.ticker{display:flex;align-items:stretch;margin:14px -16px 0;background:var(--ink);color:var(--paper);font:600 13px/1 var(--body)}
.ticker .tk-label{flex:none;display:grid;place-items:center;padding:0 12px;background:var(--hot);color:#fff;text-decoration:none;font:700 12px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em}
.ticker-clip{flex:1;min-width:0;overflow:hidden}
.ticker-track{display:flex;width:max-content;padding:11px 0;white-space:nowrap;animation:tick 90s linear infinite}
.ticker-track a{color:inherit;text-decoration:none;padding-right:36px}
.ticker-track a::before{content:"•";color:var(--hot);margin-right:10px}
.ticker:hover .ticker-track,.ticker:focus-within .ticker-track{animation-play-state:paused}
@keyframes tick{from{transform:translateX(0)}to{transform:translateX(-50%)}}
.review-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:24px 18px;list-style:none;margin:0;padding:0}
.review-card{display:grid;grid-template-columns:96px minmax(0,1fr);grid-template-rows:auto auto auto;gap:5px 12px;align-items:start;min-width:0;padding:14px 0;border-bottom:1px solid var(--rule)}
.review-card a{display:contents;text-decoration:none}
.cover{aspect-ratio:1/1;overflow:hidden;border-radius:4px;background:var(--chip);display:block}
.review-card .cover{grid-column:1;grid-row:1 / span 3}
.cover img{width:100%;height:100%;object-fit:cover;display:block}
.cover-ph{height:100%;display:grid;place-items:center;color:var(--accent);font:900 42px/.9 var(--display);text-transform:uppercase;padding:16px;text-align:center}
.review-title,.review-count,.review-meta{grid-column:2;min-width:0}
.review-title{font-weight:600;font-size:16px;line-height:1.3}
.review-count{display:block;margin-top:2px;font:500 12px/1.4 var(--mono);color:var(--accent)}
.review-meta{display:flex;flex-wrap:wrap;gap:3px 8px;font:400 12px/1.5 var(--mono);color:var(--muted)}
.sec{margin-top:44px;scroll-margin-top:calc(64px + env(safe-area-inset-top,0px));background:var(--chip);border:1px solid var(--rule);border-radius:10px;padding:18px 20px}
/* Spotify: piccolo player indipendente dalla griglia e dal player YouTube. */
.lb-spotify{margin:18px 0;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 18px;align-items:center;background:#171a21;color:#f2f1eb;border-color:#343946}
.lb-spotify h2{margin:5px 0 0;font:900 clamp(19px,3vw,26px)/1.1 var(--display);overflow-wrap:anywhere}
.lb-spotify header p,.lb-spotify-note{font:400 12px/1.5 var(--mono);color:#aeb4c2;margin:3px 0 0}
.lb-spotify-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.lb-spotify-load{background:var(--accent);color:#171a21;border:0;border-radius:999px;min-height:44px;padding:0 15px;font:600 13px/1 var(--body);cursor:pointer}
.lb-spotify-controls a{color:#c4ccff;font:500 12px/1.4 var(--mono)}
.lb-spotify-note,.lb-spotify-frame{grid-column:1/-1}
.lb-spotify-frame iframe{display:block;width:100%;height:152px;border:0;border-radius:12px}
@media(max-width:640px){.lb-spotify{grid-template-columns:1fr;padding:16px;gap:10px}.lb-spotify-controls{gap:8px 12px}}
/* homepage editoriale / radar */
.mast{border-bottom:0;padding:24px 0 12px;gap:14px}
.mast h1{font-size:clamp(72px,13vw,150px);letter-spacing:-.055em}
.mast .stats{display:flex;flex-wrap:wrap;gap:8px 18px;font-size:12px}
.ticker{margin:8px 0 0;border-radius:999px;overflow:hidden}
nav.toc{margin-top:14px;border:0;border-radius:999px;padding:8px;background:var(--chip)}
.content-grid{grid-template-columns:minmax(0,1fr) 340px;gap:24px}
.content-grid main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;align-items:start}
.content-grid main>.sec{margin-top:0;min-width:0}
#notizia-del-giorno,#assistente-consiglia,#disco-del-giorno{grid-column:1 / -1}
#notizia-del-giorno{background:var(--ink);color:var(--paper);border-color:var(--ink);padding:26px 28px}
#notizia-del-giorno .sh{border-color:currentColor}
#notizia-del-giorno .sh p,.news-aotd .ex{color:inherit;opacity:.72}
#disco-del-giorno{background:var(--accent);border-color:var(--accent);padding:26px 28px}
#assistente-consiglia{padding:26px 28px;border:2px solid var(--accent)}
.assistente{margin-top:16px}
.assistente h3{margin:0}
.assistente h3 a{text-decoration:none}
.assistente h3 a:hover .aotd-album{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:4px}
.assistente .aotd-album{font-size:clamp(30px,4.5vw,44px)}
.assistente .ex{font-size:16px;color:inherit;opacity:.85}
#piu-recensiti,#concerti,#emergenti,#termometro{background:var(--paper)}
.news-side{padding-left:0}
.news-side>.sec{background:var(--chip);border-radius:10px;padding:18px}
#player{border:2px solid var(--accent)}
.review-list{gap:0 18px}
.review-card{padding:16px 0}
@media (max-width:760px){
  .content-grid main{display:block}
  .content-grid main>.sec{margin-top:18px}
  #notizia-del-giorno,#assistente-consiglia,#disco-del-giorno{padding:20px}
}
/* tutte le card restano su fondo scuro */
.content-grid main>.sec,.news-side>.sec,#notizia-del-giorno,#disco-del-giorno,#piu-recensiti,#concerti,#emergenti,#termometro{background:#171a21;color:#f2f1eb;border-color:#343946}
.content-grid main>.sec .sh,.news-side>.sec .sh{border-color:#596071}
.content-grid main>.sec .sh p,.news-side>.sec .sh p{color:#aeb4c2}
.content-grid main>.sec a,.news-side>.sec a{color:#c4ccff}
.content-grid main>.sec .muted,.news-side>.sec .muted{color:#aeb4c2}
.content-grid main>.sec .more,.news-side>.sec .more{background:#202531;color:#f2f1eb;border-color:#596071}
.sh{display:grid;grid-template-columns:auto auto 1fr;align-items:baseline;gap:4px 12px;border-bottom:1px solid var(--ink);padding-bottom:8px}
.sec-toggle{grid-column:1/-1;justify-self:start;margin-top:6px;font:600 12px/1 var(--mono);min-height:44px;padding:0 16px;border-radius:999px;border:1px solid var(--rule);background:var(--chip);color:var(--ink);cursor:pointer}
.sec.sec-collapsed .sec-body{display:none}
.lb-cut li.lb-extra{display:none}
.more-btn{display:block;margin:14px 0 0;font:600 12px/1 var(--mono);min-height:44px;padding:0 16px;border-radius:999px;border:1px solid var(--rule);background:var(--chip);color:var(--ink);cursor:pointer}
.sh h2{font:900 40px/1 var(--display);text-transform:uppercase;margin:0;text-wrap:balance}
.sh .count{font:500 14px/1 var(--mono);color:var(--accent)}
.sh p{grid-column:1/-1;margin:0;color:var(--muted);font-size:13px}
ul{list-style:none;margin:0;padding:0}
.list .it{display:grid;grid-template-columns:170px 1fr;gap:4px 20px;padding:14px 0;border-bottom:1px solid var(--rule)}
.meta{display:flex;flex-wrap:wrap;gap:4px 8px;align-content:start;font:400 12px/1.4 var(--mono);color:var(--muted)}
.meta .src{color:var(--ink);font-weight:500;width:100%}
.lang{border:1px solid var(--rule);border-radius:3px;padding:0 4px;font-size:10px;letter-spacing:.06em}
.pill{font:500 10px/1.6 var(--mono);text-transform:uppercase;letter-spacing:.08em;color:var(--hot);border:1px solid currentColor;border-radius:3px;padding:0 5px}
.body{min-width:0}
.t{font-weight:600;font-size:16px;line-height:1.35;text-decoration:none;text-wrap:pretty}
.t:hover{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:3px}
.ex{margin:4px 0 0;color:var(--muted);font-size:14px;max-width:65ch}
.n{font:500 12px/1 var(--mono);color:var(--accent)}
.aotd{display:grid;grid-template-columns:minmax(0,320px) 1fr;gap:20px 28px;align-items:start;margin-top:16px}
.aotd-cover{display:block;aspect-ratio:1/1;border-radius:4px;overflow:hidden;background:var(--chip)}
.aotd-cover img{width:100%;height:100%;object-fit:cover;display:block}
.img-failed{background:var(--chip)}.img-failed::after{content:'Immagine non disponibile';display:grid;place-items:center;height:100%;min-height:80px;font:500 11px/1.2 var(--mono);color:var(--muted);text-align:center;padding:8px;box-sizing:border-box}
.share-btn{font:600 12px/1 var(--mono);color:var(--accent);background:transparent;border:1px solid var(--rule);border-radius:999px;padding:7px 10px;cursor:pointer;width:max-content}.share-btn:hover{background:var(--chip);border-color:var(--ink)}
.aotd-car{margin-top:16px}
.aotd-track{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain}
.aotd-track::-webkit-scrollbar{display:none}
.aotd-track .aotd{flex:0 0 100%;scroll-snap-align:start;margin-top:0;padding-right:2px;box-sizing:border-box}
.aotd-nav{display:flex;align-items:center;gap:14px;margin-top:18px;font:500 13px/1 var(--mono)}
.aotd-nav button{font:inherit;width:38px;height:38px;border-radius:999px;border:1px solid var(--ink);background:none;color:var(--ink);cursor:pointer}
.aotd-nav button:hover{background:var(--ink);color:var(--paper,#fff)}
.aotd-count{min-width:56px;text-align:center;color:var(--muted)}
.aotd-body{min-width:0;display:grid;gap:10px}
.aotd h3{margin:0}
.aotd h3 a{text-decoration:none;display:grid;gap:4px}
.aotd h3 a:hover .aotd-album{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:4px}
.aotd-artist{font:600 18px/1.3 var(--body)}
.aotd-album{font:900 clamp(36px,6vw,56px)/.95 var(--display);text-transform:uppercase;text-wrap:balance;overflow-wrap:anywhere}
.aotd .ex{font-size:16px;color:var(--ink)}
.aotd-read{font:500 13px/1.4 var(--mono);color:var(--accent)}
.editorial-sources{display:block;margin-top:7px;font:400 12px/1.5 var(--mono);color:var(--muted)}.editorial-sources a{color:var(--accent);text-decoration:none}.editorial-sources a:hover{text-decoration:underline;text-underline-offset:3px}
.news-source-links{font:500 13px/1.5 var(--mono);color:var(--accent)}
.news-source-links a{text-decoration:none}
.news-source-links a:hover{text-decoration:underline;text-underline-offset:3px}
.news-related{margin-top:18px;padding-top:14px;border-top:1px solid var(--rule)}
.news-related ul{display:grid;gap:10px;margin-top:8px}
.news-related li{display:grid;gap:2px}
.news-related li a{font-weight:600;text-decoration:none}
.news-related li a:hover{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:3px}
.news-related li span{font:400 12px/1.4 var(--mono);color:var(--muted)}
.aotd-prev{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:18px 14px;margin-top:26px;padding-top:18px;border-top:1px solid var(--rule)}
.aotd-prev a{text-decoration:none;display:grid;gap:6px}
.aotd-prev .review-title{font-size:14px}
.aotd-prev .cover-ph{font-size:30px}
.cons{list-style:none;margin:0;padding:0}
.ca{display:grid;grid-template-columns:56px 1fr;gap:4px 16px;padding:14px 0;border-bottom:1px solid var(--rule)}
.cn{font:900 44px/.9 var(--display);color:var(--accent);font-variant-numeric:tabular-nums}
.cat{margin:0;font-size:17px;line-height:1.35}
.cat b{font-weight:600}
.revs{display:flex;flex-wrap:wrap;gap:4px 8px;margin:6px 0 0;font:400 12px/1.5 var(--mono);color:var(--muted)}
.revs a{color:var(--accent);font-weight:500}
.revs time{margin-left:4px}
.links a{color:var(--accent)}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:16px 0 14px}
.tabs button{font:600 14px/1 var(--body);color:var(--ink);background:var(--chip);border:1px solid var(--rule);border-radius:999px;padding:9px 14px;cursor:pointer}
.tabs button[aria-selected="true"]{background:var(--ink);color:var(--paper);border-color:var(--ink)}
.tabs .n{margin-left:4px}
.tabs button[aria-selected="true"] .n{color:inherit;opacity:.75}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:22px 18px}
.card{min-width:0}
.card a{text-decoration:none;display:grid;gap:8px}
.thumb{position:relative;display:block;aspect-ratio:16/9;overflow:hidden;border-radius:4px;background:var(--chip)}
.thumb img{width:100%;height:100%;object-fit:cover;display:block}
.ph{position:absolute;inset:0;display:grid;place-items:center;font-size:28px;color:var(--accent)}
.pill.solid{position:absolute;top:8px;left:8px;background:var(--hot);border-color:var(--hot);color:#fff}
.ct{font-weight:600;font-size:16px;line-height:1.3;text-wrap:pretty}
.card a:hover .ct{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:3px}
.cm{display:block;margin-top:4px;font:400 12px/1.5 var(--mono);color:var(--muted)}
.editorial-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0 24px}
.editorial-row{padding:14px 0;border-bottom:1px solid var(--rule);min-width:0}
.editorial-row .t{display:block;margin-top:2px}
.editorial-label{display:block;font:500 11px/1.3 var(--mono);letter-spacing:.06em;text-transform:uppercase;color:var(--accent)}
.editorial-detail{display:block;margin-top:4px;font:400 12px/1.4 var(--mono);color:var(--muted)}
.note,.empty{color:var(--muted);font-size:13px}
footer{margin-top:56px;padding-top:14px;border-top:3px solid var(--ink);font:400 12px/1.6 var(--mono);color:var(--muted)}
footer ul{display:flex;flex-wrap:wrap;gap:4px 14px}
footer .ko{color:var(--hot)}
footer .privacy{margin-top:18px;padding-top:12px;border-top:1px solid var(--rule);max-width:78ch}
footer .privacy h2{font:600 12px/1.4 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--ink);margin:0 0 6px}
footer .privacy p{margin:0 0 6px}
footer .privacy a{color:var(--accent)}
@media (max-width:640px){
  html,body{overflow-x:hidden;overflow-y:auto;max-width:100%;-webkit-overflow-scrolling:touch}
  #player.pl-expanded{position:relative;inset:auto;overflow:visible;margin:0;padding:0;box-shadow:none;border:0}
  .list .it{grid-template-columns:1fr}
  .meta .src{width:auto}
  .aotd{grid-template-columns:1fr}
  .sh h2{font-size:34px}
  .content-grid{display:grid;grid-template-columns:minmax(0,1fr);grid-template-areas:'player' 'main' 'news';min-width:0}
  .content-grid main{grid-area:main;min-width:0}
  .news-side{display:contents;position:static;max-height:none;overflow:visible;padding-right:0}
  .news-side #player{grid-area:player}
  .news-side > .sec:last-child{grid-area:news}
  .review-list{grid-template-columns:1fr;gap:0}
  .review-card{grid-template-columns:84px minmax(0,1fr);gap:5px 10px}
}
@media (prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
@media (prefers-reduced-motion:reduce){.ticker-track{animation:none}.ticker-clip{overflow-x:auto}}
</style>
<div class="wrap">
<header class="mast">
  <p class="tag">Digest musicale personale · aggiornato ogni ora</p>
  <h1 tabindex="-1">Lato <span>B</span></h1>
  <p class="stats"><span>Aggiornato <b>${h(fmtLong.format(NOW))}</b></span><span><b>${items.length + aotd.length}</b> segnalazioni</span><span><b>${newCount}</b> nelle ultime ${cfg.newHours} ore</span><span><b>${status.filter(s => s.ok).length}</b> fonti attive</span></p>
</header>
${tickerHtml}
<nav class="toc" aria-label="Sezioni">${spotifyBlock && IMAGES ? '<a href="#playlist-settimanale">Playlist settimanale</a>' : ''}${playerBlock ? '<button type="button" id="pl-reopen" class="pl-open" hidden>Player</button>' : ''}${SECTIONS.filter(s => s.id !== 'notizie' && (s.id !== 'notizia-del-giorno' || newsDay) && (s.id !== 'assistente-consiglia' || assistente) && (s.id !== 'disco-del-giorno' || giorno.length)).map(s => `<a href="#${s.id}">${h(s.title)}</a>`).join('')}<a href="#notizie">Notizie</a></nav>
<details class="filter-drawer"><summary>Mostra solo: filtri fonti</summary><div class="filters" role="group" aria-label="Mostra solo le fonti selezionate"><span>Fonti:</span>${sources.map(s => `<button type="button" id="f-${slug(s)}" data-src="${slug(s)}" aria-pressed="false">${h(s)}</button>`).join('')}<button type="button" id="f-onlynew" class="only" aria-pressed="false">solo nuovi</button><button type="button" id="f-all" class="reset" hidden>tutte le fonti</button></div></details>
<p class="fnote" id="fnote" hidden></p>
${IMAGES ? spotifyBlock : ''}
<div class="content-grid"><main>${SECTIONS.filter(s => s.id !== 'notizie' && (s.id !== 'notizia-del-giorno' || newsDay) && (s.id !== 'assistente-consiglia' || assistente) && (s.id !== 'disco-del-giorno' || giorno.length)).map(section).join('\n')}</main><aside class="news-side" aria-label="Notizie">${playerBlock || ''}${section(SECTIONS.find(s => s.id === 'notizie'))}</aside></div>
<script>(function(){var b=document.querySelector('.lb-spotify-load');if(!b)return;b.addEventListener('click',function(){var id=b.dataset.spotifyId;if(!/^[A-Za-z0-9]{22}$/.test(id))return;var box=document.querySelector('.lb-spotify-frame');var f=document.createElement('iframe');f.title='Playlist settimanale di Lato B su Spotify';f.src='https://open.spotify.com/embed/playlist/'+id+'?theme=0';f.allow='autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture';f.referrerPolicy='no-referrer';f.setAttribute('allowfullscreen','');box.replaceChildren(f);box.hidden=false;b.hidden=true;});})();</script>
<script>(function(){function equalize(){var ref=document.getElementById('piu-recensiti'),boxes=[].slice.call(document.querySelectorAll('.content-grid main>.sec:not(#notizia-del-giorno):not(#assistente-consiglia):not(#disco-del-giorno)'));if(!ref)return;boxes.forEach(function(b){b.style.minHeight='';b.style.maxHeight='';b.style.overflow='';});if(window.innerWidth<=760)return;var h=ref.getBoundingClientRect().height;boxes.forEach(function(b){b.style.minHeight=h+'px';b.style.maxHeight=h+'px';b.style.overflow='auto';});}window.addEventListener('load',equalize);window.addEventListener('resize',equalize);equalize();})();</script>
<script>(function(){var K='lb-collapsed';function read(){try{return JSON.parse(localStorage.getItem(K)||'[]')}catch(e){return []}}function write(a){try{localStorage.setItem(K,JSON.stringify(a))}catch(e){}}function apply(id,c){var sec=document.getElementById(id);if(!sec||!sec.classList.contains('sec'))return;sec.classList.toggle('sec-collapsed',c);var b=sec.querySelector('.sec-toggle');if(b){b.setAttribute('aria-expanded',String(!c));b.textContent=c?'Mostra':'Chiudi';}}function setSaved(id,c){var s=read().filter(function(x){return x!==id});if(c)s.push(id);write(s);}read().forEach(function(id){apply(id,true)});document.addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('.sec-toggle');if(!b)return;var sec=b.closest('section.sec');var c=!sec.classList.contains('sec-collapsed');apply(sec.id,c);setSaved(sec.id,c);});function openHash(){var id=location.hash.slice(1);var sec=id&&document.getElementById(id);if(sec&&sec.classList.contains('sec-collapsed')){apply(id,false);setSaved(id,false);}}window.addEventListener('hashchange',openHash);openHash();})();</script>
<footer>
  <p>Fonti: ${status.filter(s => s.ok).map(s => `${h(s.name)} (${s.n})`).join(' · ')}</p>
  ${failed.length ? `<p class="ko">Non raggiunte a questo giro: ${failed.map(s => `${h(s.name)} – ${h(s.err)}`).join(' · ')}</p>` : ''}
  <p>Esclusi in automatico metal e grandi nomi mainstream (lista modificabile in config.json). Finestra: ${cfg.windowHours} ore per notizie e brani, ${cfg.windowHours * 2 / 24} giorni per le recensioni.</p>
  <div class="privacy" id="privacy">
    <h2>Privacy</h2>
    <p>Lato B è un sito personale di Davide: nessun account, nessun modulo, nessuna newsletter, nessun cookie proprio e nessuno strumento di analisi o tracciamento. Le uniche preferenze salvate sono tecniche e restano nel tuo browser (localStorage: sezioni chiuse, scheda concerti e filtri fonti), solo quando le cambi tu; puoi cancellarle svuotando i dati del sito dal browser.</p>
    <p>Il sito è ospitato su GitHub Pages: GitHub registra dati tecnici di connessione, come l'indirizzo IP, per sicurezza e funzionamento del servizio (<a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement" target="_blank" rel="noopener">informativa GitHub</a>). Copertine e miniature arrivano dai domini delle testate e dei servizi citati, che quindi ricevono la richiesta dell'immagine dal tuo browser.</p>
    <p>Il player YouTube non si carica finché non lo avvii tu: al click si collega a YouTube in modalità senza cookie (youtube-nocookie.com) e da quel momento valgono le regole di Google/YouTube (<a href="https://policies.google.com/privacy" target="_blank" rel="noopener">informativa Google</a>). Anche i link alle fonti e ai video portano a siti di terzi, con le loro informative.</p>
    ${spotifyBlock && IMAGES ? '<p>Il player Spotify si carica solo quando lo attivi: da quel momento il tuo browser si collega a Spotify e si applica la relativa <a href="https://www.spotify.com/it/legal/privacy-policy/" target="_blank" rel="noopener">informativa sulla privacy</a>.</p>' : ''}
    <p>Per esercitare i diritti previsti dal GDPR (accesso, rettifica, cancellazione, opposizione) puoi contattare Davide tramite il profilo GitHub <a href="https://github.com/daveSnob" target="_blank" rel="noopener">daveSnob</a>. Puoi inoltre proporre reclamo al <a href="https://www.garanteprivacy.it" target="_blank" rel="noopener">Garante per la protezione dei dati personali</a>.</p>
  </div>
</footer>
</div>
<button type="button" class="totop" id="totop" hidden aria-label="Torna all'inizio della pagina">↑ inizio</button>
<script>
(function(){
  // schede di "YouTube concert" (KEXP / NPR Tiny Desk), ricordate tra una visita e l'altra
  var TK='latob-concerti', tabs=document.querySelectorAll('.tabs button[data-tab]'), cur=null;
  try{cur=localStorage.getItem(TK)}catch(e){}
  function showTab(id,keep){
    if(!document.getElementById(id)&&tabs.length)id=tabs[0].dataset.tab;
    tabs.forEach(function(b){var on=b.dataset.tab===id;b.setAttribute('aria-selected',on?'true':'false');document.getElementById(b.dataset.tab).hidden=!on});
    if(!keep)try{localStorage.setItem(TK,id)}catch(e){}
  }
  tabs.forEach(function(b){b.addEventListener('click',function(){showTab(b.dataset.tab)})});
  if(tabs.length)showTab(cur,true); // all'apertura non si scrive nulla: si salva solo la scelta dell'utente

  // filtro "mostra solo": sel = fonti scelte (vuoto = tutte). Una voce può avere più fonti (album "Più recensiti").
  // Con un filtro attivo spariscono le sezioni rimaste vuote, con la loro voce nell'indice.
  document.querySelectorAll('.share-btn').forEach(function(b){b.addEventListener('click',async function(){var u=b.dataset.shareUrl,t=b.dataset.shareTitle||document.title;try{if(navigator.share)await navigator.share({title:t,url:u});else{await navigator.clipboard.writeText(u);var old=b.textContent;b.textContent='Link copiato';setTimeout(function(){b.textContent=old},1600)}}catch(e){}})});
  var KEY='latob-filters', sel={}, onlyNew=false, ITEMS='.it,.card,.ca';
  try{var s=JSON.parse(localStorage.getItem(KEY)||'{}');sel=s.sel||{};onlyNew=!!s.onlyNew}catch(e){}
  var btns=document.querySelectorAll('.filters button[data-src]'), nb=document.getElementById('f-onlynew'), all=document.getElementById('f-all'), note=document.getElementById('fnote');
  for(var k in sel)if(!document.querySelector('.filters button[data-src="'+k+'"]'))delete sel[k]; // fonte non più presente
  btns.forEach(function(b){if(sel[b.dataset.src])sel[b.dataset.src]=b.textContent});
  var visible=function(li){return !li.hidden};
  function apply(save){
    var picked=Object.keys(sel), filtering=picked.length>0||onlyNew;
    btns.forEach(function(b){b.setAttribute('aria-pressed',sel[b.dataset.src]?'true':'false')});
    nb.setAttribute('aria-pressed',onlyNew?'true':'false');
    all.hidden=!picked.length;
    document.querySelectorAll(ITEMS).forEach(function(li){
      var srcs=(li.dataset.src||'').split(' ');
      var bySrc=picked.length&&!srcs.some(function(x){return sel[x]});
      var byNew=onlyNew&&!li.classList.contains('ca')&&!li.hasAttribute('data-new'); // "Più recensiti" non ha data di novità
      li.hidden=!!(bySrc||byNew);
    });
    // se la scheda concerti aperta è rimasta vuota, si passa alla prima che ha voci (senza cambiare quella ricordata)
    var open=[].filter.call(tabs,function(b){return b.getAttribute('aria-selected')==='true'})[0];
    if(open&&![].some.call(document.getElementById(open.dataset.tab).querySelectorAll(ITEMS),visible)){
      var alt=[].filter.call(tabs,function(b){return [].some.call(document.getElementById(b.dataset.tab).querySelectorAll(ITEMS),visible)})[0];
      if(alt)showTab(alt.dataset.tab,true);
    }
    document.querySelectorAll('section.sec').forEach(function(sec){
      if(sec.id==='playlist-settimanale')return;
      var show=!filtering||[].some.call(sec.querySelectorAll(ITEMS),visible);
      sec.hidden=!show;
      var a=document.querySelector('nav.toc a[href="#'+sec.id+'"]'); if(a)a.hidden=!show;
    });
    note.hidden=!picked.length;
    if(picked.length)note.textContent='Mostro solo '+picked.map(function(k){return sel[k]}).join(', ')+(onlyNew?' · solo nuovi':'')+': '+document.querySelectorAll('.it:not([hidden]),.card:not([hidden]),.ca:not([hidden])').length+' voci. Tocca di nuovo una fonte per toglierla, o «tutte le fonti».';
    if(save)try{localStorage.setItem(KEY,JSON.stringify({sel:sel,onlyNew:onlyNew}))}catch(e){}
  }
  btns.forEach(function(b){b.addEventListener('click',function(){if(sel[b.dataset.src])delete sel[b.dataset.src];else sel[b.dataset.src]=b.textContent;apply(true)})});
  nb.addEventListener('click',function(){onlyNew=!onlyNew;apply(true)});
  all.addEventListener('click',function(){sel={};apply(true)});
  apply();

  // pulsante "torna all'inizio" e sezione corrente evidenziata nell'indice
  var top=document.getElementById('totop'), links=document.querySelectorAll('nav.toc a');
  function onScroll(){top.hidden=window.scrollY<600}
  window.addEventListener('scroll',onScroll,{passive:true});onScroll();
  top.addEventListener('click',function(){window.scrollTo({top:0});document.querySelector('.mast h1').focus({preventScroll:true})});
  document.querySelectorAll('.aotd-car').forEach(function(car){
    var tr=car.querySelector('.aotd-track'),ct=car.querySelector('.aotd-count');
    tr.addEventListener('scroll',function(){ct.textContent=(Math.round(tr.scrollLeft/tr.clientWidth)+1)+' / '+tr.children.length},{passive:true});
    car.querySelectorAll('[data-dir]').forEach(function(b){b.addEventListener('click',function(){tr.scrollBy({left:Number(b.dataset.dir)*tr.clientWidth,behavior:'smooth'})})});
  });
  if('IntersectionObserver' in window){
    var io=new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting)return;
      links.forEach(function(a){var on=a.getAttribute('href')==='#'+e.target.id;a.setAttribute('aria-current',on?'true':'false');if(on&&a.scrollIntoView)a.parentNode.scrollTo({left:a.offsetLeft-16})})})},{rootMargin:'-30% 0px -65% 0px'});
    document.querySelectorAll('.sec').forEach(function(s){io.observe(s)});
  }
})();
</script>
`;

// l'artifact di Claude non carica immagini remote: lì le anteprime dei concerti diventano un segnaposto
IMAGES = false;
await writeFile(join(DIR, 'artifact.html'), page());
IMAGES = true;
await writeFile(join(DIR, 'lato-b.html'), `<!doctype html>\n<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='10' fill='%231c1f22'/%3E%3Cpath d='M17 14h12v25a10 10 0 1 1-6-9V14h24v12H35v13a10 10 0 1 1-6-9V14z' fill='%23d7ff38'/%3E%3C/svg%3E">\n${page().replace('</style>', '</style></head><body>')}<script>(function(){var LIM=10;function vis(li){return !li.hidden}document.querySelectorAll('.sec-body ol, .sec-body ul').forEach(function(list){var lis=[].slice.call(list.children).filter(function(c){return c.tagName==='LI'});var shown=lis.filter(vis);if(shown.length<=LIM)return;var k=0;shown.forEach(function(li){k++;if(k>LIM)li.classList.add('lb-extra')});list.classList.add('lb-cut');var extra=shown.length-LIM;var btn=document.createElement('button');btn.type='button';btn.className='more-btn';btn.setAttribute('aria-expanded','false');btn.textContent='Mostra di più ('+extra+')';btn.addEventListener('click',function(){var cut=!list.classList.contains('lb-cut');list.classList.toggle('lb-cut',cut);btn.setAttribute('aria-expanded',String(!cut));btn.textContent=cut?'Mostra di più ('+extra+')':'Mostra meno'});list.insertAdjacentElement('afterend',btn)})})();</script></body></html>\n`);
console.log(JSON.stringify({ items: items.length, bySection: Object.fromEntries(['dischi', 'brani', 'notizie', 'approfondimenti'].map(k => [k, items.filter(i => i.section === k).length])), aotd: aotd.length, status }, null, 1));
