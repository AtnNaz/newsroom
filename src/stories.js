import { cosine, fromBlob, jaccard, titleTokens } from './cluster.js';

const DAY = 24 * 3600_000;
export const RELATED_STRONG = 0.72;
export const RELATED_TAGGED = 0.66;
const TOKEN_STRONG = 0.3;
const TOKEN_TAGGED = 0.15;
const MAX_ENTRIES = 30;

export const parseList = (s) => {
  try {
    const v = JSON.parse(s ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

export const timeOf = (a) => a.published ?? a.fetched;
export const clusterOf = (a) => a.cluster_id ?? a.id;

export const tagKey = (tag) =>
  String(tag ?? '')
    .toLocaleLowerCase('tr')
    .replace(/ı/g, 'i')
    .replace(/â/g, 'a')
    .replace(/î/g, 'i')
    .replace(/û/g, 'u')
    .replace(/['’`´].*$/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export const tagKeys = (a) => [...new Set(parseList(a.tags).map(tagKey).filter(Boolean))];

export const nameKeys = (a) => [...new Set(parseList(a.tags).filter((t) => /[\p{Lu}\p{N}]/u.test(t)).map(tagKey).filter(Boolean))];

export const STORY_COLS = `a.id, a.source_id, a.url, a.title, a.title_local, a.summary, a.feed_summary, a.category, a.tags, a.relevance, a.reason,
  a.image, a.published, a.fetched, a.cluster_id, a.status, a.feedback, a.saved, a.read_at, s.title AS source_title`;

export function commonTags(rows) {
  const count = new Map();
  for (const r of rows) for (const k of tagKeys(r)) count.set(k, (count.get(k) ?? 0) + 1);
  const limit = Math.max(8, rows.length * 0.03);
  return new Set([...count].filter(([, n]) => n > limit).map(([k]) => k));
}

function profile(a) {
  let tokens = null;
  return {
    vector: fromBlob(a.embedding),
    tags: nameKeys(a),
    get tokens() {
      return (tokens ??= titleTokens(a.title_local || a.title, parseList(a.tags)));
    },
  };
}

export function relatedness(a, b, common = new Set()) {
  const shared = a.tags.some((k) => !common.has(k) && b.tags.includes(k));
  if (a.vector && b.vector && a.vector.length === b.vector.length) {
    const s = cosine(a.vector, b.vector);
    return s >= RELATED_STRONG || (shared && s >= RELATED_TAGGED) ? s : 0;
  }
  const s = jaccard(a.tokens, b.tokens);
  return s >= TOKEN_STRONG || (shared && s >= TOKEN_TAGGED) ? s : 0;
}

export function threadGroups(groups, common = new Set()) {
  const threads = [];
  for (const g of groups) {
    const p = profile(g.lead);
    const home = threads.find((t) => relatedness(p, t.profile, common) > 0);
    if (home) home.groups.push(g);
    else threads.push({ profile: p, groups: [g] });
  }
  return threads.map((t) => t.groups);
}

const capital = (s) => (/^\p{Ll}+(\s|$)/u.test(s) ? s[0].toLocaleUpperCase('tr') + s.slice(1) : s);

const brief = (a) => ({ id: a.id, title: a.title_local || a.title, summary: a.summary || a.feed_summary || '', url: a.url, image: a.image, source: a.source_title, published: timeOf(a) });

export function eventRows(db, articleId) {
  const seed = db.prepare(`SELECT ${STORY_COLS}, a.embedding FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ?`).get(articleId);
  if (!seed) return null;
  const rows = db.prepare(`SELECT ${STORY_COLS}, a.embedding FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.status = 'done' OR a.id = ?`).all(articleId);
  const key = clusterOf(seed);
  const members = rows.filter((r) => clusterOf(r) === key);
  const common = commonTags(rows);
  const anchors = members.map(profile);
  const best = new Map([[key, Infinity]]);
  for (const r of rows) {
    const k = clusterOf(r);
    if (k === key) continue;
    const p = profile(r);
    const score = Math.max(...anchors.map((a) => relatedness(a, p, common)));
    if (score > 0) best.set(k, Math.max(best.get(k) ?? 0, score));
  }
  const kept = new Set([...best].sort((a, b) => b[1] - a[1]).slice(0, MAX_ENTRIES).map(([k]) => k));
  const groups = new Map();
  for (const r of rows) {
    const k = clusterOf(r);
    if (!kept.has(k)) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return { key, seed, members, groups };
}

export function buildEvent(db, articleId, found = eventRows(db, articleId)) {
  if (!found) return null;
  const { key, seed, members, groups } = found;
  const entries = [...groups]
    .map(([k, list]) => {
      const byTime = [...list].sort((a, b) => timeOf(a) - timeOf(b));
      const lead = k === key ? seed : ([...list].sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0) || (b.summary?.length ?? 0) - (a.summary?.length ?? 0))[0]);
      return {
        key: k,
        current: k === key,
        first: timeOf(byTime[0]),
        last: timeOf(byTime.at(-1)),
        lead: brief(lead),
        sources: [...new Set(byTime.map((a) => a.source_title))],
        articles: byTime.map(brief),
      };
    })
    .sort((a, b) => a.first - b.first);
  return {
    key,
    title: seed.title_local || seed.title,
    category: seed.category,
    entries,
    sources: new Set(entries.flatMap((e) => e.sources)).size,
    comparable: new Set(members.map((a) => a.source_id)).size > 1,
  };
}

export function buildTrends(db, { days = 7, now = Date.now(), limit = 24 } = {}) {
  const period = days * DAY;
  const slots = days === 1 ? 8 : 7;
  const rows = db
    .prepare(`SELECT ${STORY_COLS} FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.status = 'done' AND COALESCE(a.published, a.fetched) > ? AND COALESCE(a.published, a.fetched) <= ?`)
    .all(now - 2 * period, now);
  const start = now - period;
  const topics = new Map();
  const categories = new Map();
  const events = new Map();
  const total = { now: new Set(), before: new Set() };
  for (const r of rows) {
    const when = timeOf(r);
    const current = when > start;
    const cluster = clusterOf(r);
    total[current ? 'now' : 'before'].add(cluster);
    const cat = r.category ?? 'other';
    if (!categories.has(cat)) categories.set(cat, { now: new Set(), before: new Set() });
    categories.get(cat)[current ? 'now' : 'before'].add(cluster);
    const labels = parseList(r.tags);
    for (const k of tagKeys(r)) {
      if (!topics.has(k)) topics.set(k, { labels: new Map(), now: new Set(), before: new Set(), sources: new Set(), slots: Array.from({ length: slots }, () => new Set()) });
      const topic = topics.get(k);
      const label = labels.find((l) => tagKey(l) === k).replace(/['’`´].*$/, '');
      topic.labels.set(label, (topic.labels.get(label) ?? 0) + 1);
      topic[current ? 'now' : 'before'].add(cluster);
      if (current) {
        topic.sources.add(r.source_id);
        topic.slots[Math.min(slots - 1, Math.floor(((when - start) / period) * slots))].add(cluster);
      }
    }
    if (current) {
      if (!events.has(cluster)) events.set(cluster, { sources: new Set(), first: when, last: when, lead: r });
      const e = events.get(cluster);
      e.sources.add(r.source_title);
      e.first = Math.min(e.first, when);
      e.last = Math.max(e.last, when);
      if ((r.relevance ?? 0) > (e.lead.relevance ?? 0)) e.lead = r;
    }
  }
  const comparable = total.before.size >= Math.max(10, total.now.size * 0.25);
  const scale = comparable ? total.now.size / total.before.size : 1;
  const items = [...topics]
    .filter(([, v]) => v.now.size >= 2)
    .map(([key, v]) => ({
      key,
      label: capital([...v.labels].sort((a, b) => b[1] - a[1])[0][0]),
      count: v.now.size,
      before: v.before.size,
      change: comparable && v.before.size ? Math.round((v.now.size / (v.before.size * scale) - 1) * 100) : null,
      fresh: comparable && v.before.size === 0,
      sources: v.sources.size,
      slots: v.slots.map((s) => s.size),
    }));
  const lift = (i) => (i.count + 1) / (i.before * scale + 1);
  return {
    days,
    comparable,
    events: total.now.size,
    topics: [...items].sort((a, b) => b.count - a.count || b.sources - a.sources).slice(0, limit),
    rising: comparable ? items.filter((i) => i.count >= 3 && lift(i) >= 1.5).sort((a, b) => lift(b) - lift(a)).slice(0, 8) : [],
    categories: [...categories].map(([category, v]) => ({ category, count: v.now.size, before: comparable ? Math.round(v.before.size * scale) : null })).filter((v) => v.count).sort((a, b) => b.count - a.count),
    wide: [...events.values()]
      .filter((e) => e.sources.size > 1)
      .sort((a, b) => b.sources.size - a.sources.size || b.last - a.last)
      .slice(0, 8)
      .map((e) => ({ id: e.lead.id, title: e.lead.title_local || e.lead.title, category: e.lead.category, sources: [...e.sources], first: e.first, last: e.last })),
  };
}
