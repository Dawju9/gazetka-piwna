import { mkdir, readFile, writeFile, copyFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const DIST_IMG = path.join(DIST, 'assets', 'img');
const SEED = path.join(ROOT, 'data');
const SEED_IMG = path.join(SEED, 'img');
const OUT_FILE = path.join(DIST, 'data', 'news.json');
const SEED_FILE = path.join(SEED, 'news.json');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const NOW = new Date();

const FEEDS = [
  { id: 'premiery', name: 'Premiery', query: '"new beer release" OR "beer launch" brewery 2026', hl: 'en-US', gl: 'US', ceid: 'US:en', priority: 6, limit: 18 },
  { id: 'kraft-polska', name: 'Kraft Polska', query: 'piwo kraftowe polski browar premiera nowość', hl: 'pl', gl: 'PL', ceid: 'PL:pl', priority: 5, limit: 16 },
  { id: 'swiat-piwa', name: 'Świat piwa', query: 'craft brewery beer news new', hl: 'en-US', gl: 'US', ceid: 'US:en', priority: 4, limit: 18 },
  { id: 'ipa-ale', name: 'IPA & Ale', query: 'new IPA stout pale ale sour beer release', hl: 'en-US', gl: 'US', ceid: 'US:en', priority: 4, limit: 14 },
  { id: 'lager-klasyki', name: 'Lager i klasyki', query: 'new lager pilsner beer release brewery', hl: 'en-US', gl: 'US', ceid: 'US:en', priority: 3, limit: 12 },
  { id: 'wydarzenia', name: 'Rankingi i wydarzenia', query: 'best beers ranking beer festival awards 2026', hl: 'en-US', gl: 'US', ceid: 'US:en', priority: 3, limit: 12 }
];

const BEER_RE = /\b(beer|beers|brewery|brewing|brewer|piwo|piwa|piwne|piwny|piwem|browar|browaru|lager|pilsner|pils|ipa|ale|stout|porter|sour|gose|witbier|saison|tripel|dubbel|koźlak|kozlak|marzen|märzen|hefe|keg|taproom|untappd|chmiel|hops|brewmaster|pinta|neipa)\b/i;
const NON_BEER_RE = /\b(cider|hard seltzer|seltzer|soda|cocktail|rtd|spirits|vodka|whisky|whiskey|wine bar|winery|wines?\b|wino|cannabis|thc|hemp|delta-?8|delta-?9|liquor|meadery|mead\b)\b/i;
const BUSINESS_ONLY_RE = /\b(closes?|closing|shut(?:s|ting)? down|bankrupt|for sale|lawsuit|sues?|ban(?:ned|s)?|tax|tariff|strike|union|laws?\b|acquires?|acquisition|merger|investment|funding|grant|earnings|profit margin|market share|distribution deal|expand(?:s|ed|ing|sion)?|opens? new location|taproom double|headquarters|brewpub expansion)\b/i;
const FOCUS_RE = /\b(premiera|premierę|nowość|nowosc|new release|launch(?:es|ed|ing)?|releases?|debuts?|introduces?|unveil(?:s|ed)?|limited edition|collab|collaboration|wypuszcza|wydaje|nowa puszka|new canned|arrives|hits shelves|ranking|best\b|top\b|award|awards|konkurs|festiwal|festival|medal|tasting|ranked|najlepsze|podsumowanie|picks|review|recenzja|piwo|beer|ipa|lager|stout|ale|pilsner|porter|sour)\b/i;

function isBeerArticle(article) {
  const hay = `${article.title} ${article.source} ${(article.related || []).map((r) => r.title).join(' ')}`;
  if (!BEER_RE.test(hay)) return false;
  if (NON_BEER_RE.test(hay)) return false;
  // drop pure business/legal stories with no beer/product focus
  if (BUSINESS_ONLY_RE.test(hay) && !/(new release|launch|debuts|introduces|unveil|nowe piwo|new beer|limited|collab|ipa|lager|stout|ale|pilsner|porter|sour|ranking|best beers|festival|award)/i.test(hay)) return false;
  return FOCUS_RE.test(hay);
}

const feedUrl = (feed) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(feed.query + ' when:7d')}&hl=${feed.hl}&gl=${feed.gl}&ceid=${feed.ceid}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function decodeEntities(input = '') {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function tag(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

function stripTags(value = '') {
  return decodeEntities(value.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function hashId(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

function normalizeTitle(value) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseRelated(description) {
  const items = [...description.matchAll(/<li>([\s\S]*?)<\/li>/gi)]
    .map((match) => {
      const link = match[1].match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      const source = match[1].match(/<font[^>]*>([\s\S]*?)<\/font>/i);
      if (!link) return null;
      return {
        title: stripTags(link[2]),
        source: source ? stripTags(source[1]) : '',
        url: decodeEntities(link[1])
      };
    })
    .filter((item) => item && item.title);
  return items.slice(1, 4);
}

const CATEGORY_RULES = [
  { id: 'kraft-polska', name: 'Kraft Polska', re: /\b(polska|polski|polskie|poland|polish|warszaw|krakow|kraków|wrocław|wroclaw|gdańsk|gdansk|poznań|poznan|łódź|lodz|śląsk|slask|browar polski|polskim browarze|polskich browar)\b/i },
  { id: 'premiery', name: 'Premiery', re: /\b(premiera|premierę|nowość|nowosc|new release|launch(?:es|ed|ing)?|releases?|debuts?|introduces?|unveil(?:s|ed)?|nowe piwo|nowy piw|limited edition|collab|collaboration|wypuszcza|wydaje|na rynku|nowa puszka|new canned)\b/i },
  { id: 'ipa-ale', name: 'IPA & Ale', re: /\b(double ipa|neipa|hazy ipa|west coast ipa|session ipa|ipa\b|ipas\b|pale ale|ale\b|ales\b|stout|porter|sour\b|sours\b|gose|weizen|pszeniczn|witbier|saison|tripel|dubbel|amber ale|brown ale|blonde ale|imperial stout)\b/i },
  { id: 'lager-klasyki', name: 'Lager i klasyki', re: /\b(lager|pilsner|pils\b|helles|bock|koźlak|marzen|märzen|dark lager|jasne pełne|jasny lager|ciemny lager)\b/i },
  { id: 'wydarzenia', name: 'Rankingi i wydarzenia', re: /\b(ranking|best\b|top\b|award|awards|konkurs|festiwal|festival|medal|tasting|ranked|najlepsze|podsumowanie|list|guide|picks|best beers)\b/i },
  { id: 'swiat-piwa', name: 'Świat piwa', re: /\b(beer|beers|brewery|breweries|brewing|brewer|piwo|piwa|piwn|browar|craft beer|taproom)\b/i }
];

function classify(article, feed) {
  const hay = `${article.title} ${article.source} ${(article.related || []).map((r) => r.title).join(' ')}`;
  const matches = CATEGORY_RULES.filter((rule) => rule.re.test(hay));

  let chosen = matches[0] || { id: feed.id, name: feed.name };
  const hasLaunch = /\b(premiera|premierę|nowość|nowosc|new release|launch(?:es|ed|ing)?|releases?|debuts?|introduces?|unveil(?:s|ed)?|limited edition|collab|collaboration|wypuszcza|wydaje|nowa puszka|new canned|arrives|hits shelves)\b/i.test(hay);
  const isStyle = matches.some((rule) => rule.id === 'ipa-ale' || rule.id === 'lager-klasyki');
  const isEvent = matches.some((rule) => rule.id === 'wydarzenia');

  if (hasLaunch && !isEvent) {
    chosen = CATEGORY_RULES.find((rule) => rule.id === 'premiery');
  } else if (isStyle) {
    chosen = matches.find((rule) => rule.id === 'ipa-ale' || rule.id === 'lager-klasyki');
  } else if (isEvent) {
    chosen = CATEGORY_RULES.find((rule) => rule.id === 'wydarzenia');
  } else if (matches[0]) {
    chosen = matches[0];
  }

  article.category = chosen.id;
  article.categoryName = chosen.name;
  return article;
}

function parseFeed(xml, feed) {
  const blocks = xml.split('<item>').slice(1);
  const articles = [];

  for (const raw of blocks) {
    const block = raw.split('</item>')[0];
    const rawTitle = tag(block, 'title');
    const sourceNode = block.match(/<source\s+url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/i);
    const source = sourceNode ? stripTags(sourceNode[2]) : rawTitle.split(' - ').pop().trim();
    let title = sourceNode ? rawTitle : rawTitle.replace(/\s+-\s+[^-]+$/, '');
    if (title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    title = stripTags(title);
    const url = tag(block, 'link');
    const publishedAt = new Date(tag(block, 'pubDate'));
    const age = NOW.getTime() - publishedAt.getTime();

    if (!title || !url || Number.isNaN(age) || age < -60 * 60 * 1000 || age > WEEK_MS) continue;

    const article = {
      id: hashId(url),
      title,
      source,
      sourceUrl: sourceNode ? decodeEntities(sourceNode[1]) : '',
      url,
      publishedAt: publishedAt.toISOString(),
      category: feed.id,
      categoryName: feed.name,
      related: parseRelated(tag(block, 'description')),
      ageHours: age / 3600000,
      categoryPriority: feed.priority
    };
    classify(article, feed);
    if (isBeerArticle(article)) articles.push(article);
  }

  return articles;
}

async function fetchFeed(feed) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(feedUrl(feed), {
      signal: controller.signal,
      headers: { 'User-Agent': 'GazetkaPiwna/1.0 (+https://github.com)', Accept: 'application/rss+xml, application/xml' }
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const parsed = parseFeed(await response.text(), feed);
    console.log(`  ${feed.name}: ${parsed.length} wiadomości z ostatnich 7 dni`);
    return parsed;
  } catch (error) {
    console.warn(`  ${feed.name}: pominięto (${error.message})`);
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function uniqueArticles(articles) {
  const seen = new Set();
  return articles
    .sort((a, b) => a.ageHours - b.ageHours)
    .filter((article) => {
      const key = normalizeTitle(article.title);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const CATEGORY_WEIGHT = {
  premiery: 14,
  'kraft-polska': 12,
  'ipa-ale': 10,
  'lager-klasyki': 8,
  wydarzenia: 8,
  'swiat-piwa': 4
};

function score(article) {
  const hay = `${article.title} ${(article.related || []).map((r) => r.title).join(' ')}`.toLowerCase();
  let bonus = CATEGORY_WEIGHT[article.category] || 0;
  if (/(premiera|nowość|new release|launch|debut|limited|collab|nowe piwo)/i.test(hay)) bonus += 10;
  if (/(ranking|best|top|award|festiwal|festival|najlepsze)/i.test(hay)) bonus += 6;
  if (/(ipa|stout|lager|pils|ale|porter|sour|pszenic)/i.test(hay)) bonus += 3;
  return Math.max(0, 100 - article.ageHours * 0.75) + article.related.length * 2 + article.categoryPriority * 2 + bonus;
}

const NEWS_UA = 'Mozilla/5.0 (compatible; GazetkaPiwna/1.0)';
const NEWS_COOKIE = 'CONSENT=YES+cb; SOCS=CAI';

async function fetchHtml(url, cookie) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': NEWS_UA,
        Accept: 'text/html',
        ...(cookie ? { Cookie: cookie } : {})
      }
    });
    return response.ok ? response.text() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function extractImages(html, base) {
  const found = [];
  const add = (value, kind = 'photo') => {
    if (!value) return;
    try {
      const url = new URL(decodeEntities(value.trim()), base).href;
      if (/^https?:\/\//.test(url) && !found.some((item) => item.url === url)) found.push({ url, kind });
    } catch {}
  };

  const patterns = [
    /<meta[^>]+property=["']og:image(?::url)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image(?::url)?["']/i,
    /<meta[^>]+name=["']twitter:image(?::src)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image(?::src)?["']/i,
    /<meta[^>]+itemprop=["']image["'][^>]+content=["']([^"']+)["']/i,
    /<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i
  ];
  patterns.forEach((pattern) => add(html.match(pattern)?.[1]));

  for (const match of html.matchAll(/"image"\s*:\s*("(?:[^"\\]|\\.)+"|\[[\s\S]{0,400}?\])/gi)) {
    try {
      const parsed = JSON.parse(match[1]);
      const value = Array.isArray(parsed) ? parsed[0] : parsed;
      add(typeof value === 'string' ? value : value?.url);
    } catch {}
  }

  for (const match of html.matchAll(/<img[^>]+src=["']([^"']+)["'][^>]*>/gi)) {
    if (/(logo|icon|sprite|pixel|avatar|blank|placeholder|tracking)/i.test(match[1])) continue;
    add(match[1]);
  }
  return found;
}

function faviconUrl(article) {
  try {
    const host = new URL(article.sourceUrl || article.url).hostname;
    return host ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128` : null;
  } catch {
    return null;
  }
}

async function resolvePublisherUrl(article) {
  const id = new URL(article.url).pathname.split('/articles/')[1];
  if (!id) return null;
  const html = await fetchHtml(`https://news.google.com/rss/articles/${id}`, NEWS_COOKIE);
  if (!html) return null;
  const signature = html.match(/data-n-a-sg="([^"]+)"/)?.[1];
  const timestamp = html.match(/data-n-a-ts="([^"]+)"/)?.[1];
  if (!signature || !timestamp) return null;

  const request = `["garturlreq",[["X","X",["X","X"],null,null,1,1,"US:en",null,1,null,null,null,null,null,0,1],"X","X",1,[1,1,1],1,1,null,0,0,null,0],"${id}",${timestamp},"${signature}"]`;
  const body = new URLSearchParams({ 'f.req': JSON.stringify([[['Fbv4je', request, null, 'generic']]]) });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'User-Agent': NEWS_UA,
        Cookie: NEWS_COOKIE,
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
      },
      body
    });
    if (!response.ok) return null;
    const raw = await response.text();
    const line = raw.split('\n\n')[1];
    if (!line) return null;
    const row = JSON.parse(line)[0]?.[2];
    if (!row) return null;
    const url = JSON.parse(row)[1];
    return typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function downloadImage(imageUrl, article, kind) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(imageUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': NEWS_UA, Accept: 'image/avif,image/webp,image/apng,image/*,*/*' }
    });
    if (!response.ok) return null;
    const type = response.headers.get('content-type') || '';
    if (!type.startsWith('image/')) return null;
    const ext = type.includes('jpeg') || type.includes('jpg') ? 'jpg' : type.includes('webp') ? 'webp' : 'png';
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 200 || bytes.length > 3_000_000) return null;
    const filename = `${article.id}${kind === 'logo' ? '-logo' : ''}.${ext}`;
    await writeFile(path.join(DIST_IMG, filename), bytes);
    return `assets/img/${filename}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function enrichImages(articles, ids) {
  const targets = articles.filter((article) => ids.has(article.id)).slice(0, 80);
  const queue = [...targets];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const article = queue.shift();
      let publisherHtml = null;
      const publisherUrl = await resolvePublisherUrl(article);
      if (publisherUrl) {
        article.googleUrl = article.url;
        article.url = publisherUrl;
        publisherHtml = await fetchHtml(publisherUrl);
      }

      if (publisherHtml) {
        for (const candidate of extractImages(publisherHtml, publisherUrl).slice(0, 3)) {
          const local = await downloadImage(candidate.url, article, candidate.kind);
          if (local) {
            article.image = local;
            article.imageKind = candidate.kind;
            break;
          }
        }
      }

      if (!article.image) {
        const fallback = faviconUrl(article);
        const local = fallback && (await downloadImage(fallback, article, 'logo'));
        if (local) {
          article.image = local;
          article.imageKind = 'logo';
        }
      }
      await sleep(200);
    }
  });
  await Promise.all(workers);
  console.log(
    `  Rozwiązano ${targets.filter((a) => a.googleUrl).length} adresów wydawców, pobrano ${targets.filter((a) => a.imageKind === 'photo').length} zdjęć i ${targets.filter((a) => a.imageKind === 'logo').length} miniatur`
  );
}

function isoWeek(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
}

function buildPages(articles, categories) {
  const pages = [];
  const frontIds = articles.slice(0, 6).map((article) => article.id);
  pages.push({ number: 1, kind: 'front', title: 'Strona 1', label: 'Czołówka', articleIds: frontIds });

  categories.forEach((category) => {
    const items = articles.filter((article) => article.category === category.id).slice(0, 10);
    if (!items.length) return;
    pages.push({
      number: pages.length + 1,
      kind: 'section',
      title: category.name,
      label: category.name,
      articleIds: items.map((article) => article.id)
    });
  });

  pages.push({
    number: pages.length + 1,
    kind: 'index',
    title: 'Indeks',
    label: 'Wszystkie nowości',
    articleIds: articles.map((article) => article.id)
  });

  return pages;
}

function cleanArticle(article) {
  delete article.ageHours;
  delete article.categoryPriority;
  article.image = article.image || null;
  return article;
}

async function prepareDist() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(path.join(DIST, 'data'), { recursive: true });
  await mkdir(DIST_IMG, { recursive: true });
  for (const file of ['index.html', 'styles.css', 'app.js']) {
    await copyFile(path.join(ROOT, 'src', file), path.join(DIST, file));
  }
  await writeFile(path.join(DIST, '.nojekyll'), '');
}

async function updateSeed(data) {
  await mkdir(SEED_IMG, { recursive: true });
  for (const file of await readdir(SEED_IMG)) {
    await rm(path.join(SEED_IMG, file), { force: true });
  }
  for (const filename of await readdir(DIST_IMG)) {
    await copyFile(path.join(DIST_IMG, filename), path.join(SEED_IMG, filename));
  }
  await writeFile(SEED_FILE, `${JSON.stringify(data, null, 2)}\n`);
}

async function useSeed() {
  const raw = await readFile(SEED_FILE, 'utf8');
  const data = JSON.parse(raw);
  for (const filename of await readdir(SEED_IMG)) {
    await copyFile(path.join(SEED_IMG, filename), path.join(DIST_IMG, filename));
  }
  await writeFile(OUT_FILE, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`  Użyto zapisanego wydania z ${data.meta.generatedAt}`);
  return data;
}

async function main() {
  console.log('Pobieranie prawdziwych nowości piwnych z ostatnich 7 dni...');
  await prepareDist();

  const fetched = (await Promise.all(FEEDS.map(fetchFeed))).flat();
  let data;

  if (fetched.length < 8) {
    console.warn('Za mało świeżych wiadomości — używam ostatniego zapisanego wydania.');
    data = await useSeed();
  } else {
    const articles = uniqueArticles(fetched);
    articles.forEach((article, index) => {
      article.score = score(article);
      article.position = index;
    });

    articles.sort((a, b) => b.score - a.score || a.position - b.position);

    const quotas = { premiery: 26, 'kraft-polska': 22, 'swiat-piwa': 18, 'ipa-ale': 16, 'lager-klasyki': 12, wydarzenia: 12 };
    const selected = [];
    const usedIds = new Set();
    FEEDS.forEach((feed) => {
      articles
        .filter((article) => article.category === feed.id)
        .slice(0, quotas[feed.id] || 10)
        .forEach((article) => {
          if (selected.length >= 100 || usedIds.has(article.id)) return;
          selected.push(article);
          usedIds.add(article.id);
        });
    });
    for (const article of articles) {
      if (selected.length >= 100) break;
      if (!usedIds.has(article.id)) {
        selected.push(article);
        usedIds.add(article.id);
      }
    }
    selected.sort((a, b) => b.score - a.score || a.position - b.position);
    const pages = buildPages(selected, FEEDS);

    const imageIds = new Set();
    pages.forEach((page) => {
      const limit = page.kind === 'front' ? 3 : page.kind === 'section' ? 7 : 0;
      page.articleIds.slice(0, limit).forEach((id) => imageIds.add(id));
    });
    await enrichImages(selected, imageIds);

    data = {
      meta: {
        title: 'Gazetka Piwna',
        generatedAt: NOW.toISOString(),
        weekStart: new Date(NOW.getTime() - WEEK_MS).toISOString(),
        weekEnd: NOW.toISOString(),
        edition: isoWeek(NOW),
        year: NOW.getUTCFullYear(),
        printDate: new Intl.DateTimeFormat('pl-PL', {
          day: 'numeric',
          month: 'long',
          year: 'numeric'
        }).format(NOW),
        articleCount: selected.length,
        sourceCount: new Set(selected.map((article) => article.source)).size,
        repository: process.env.GITHUB_REPOSITORY || '',
        branch: process.env.GITHUB_REF_NAME || '',
        note: 'Nagłówki, daty i linki pochodzą z kanałów RSS Google News. Gazetka nie generuje treści informacyjnej.',
        sourceLabel: 'Google News / wydawcy oryginalni'
      },
      categories: FEEDS.map(({ id, name }) => ({ id, name })),
      pages,
      articles: selected.map(cleanArticle)
    };

    await updateSeed(data);
    await writeFile(OUT_FILE, `${JSON.stringify(data, null, 2)}\n`);
  }

  console.log(`Gotowe: ${data.meta.articleCount} nowości piwnych, ${data.pages.length} stron.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
