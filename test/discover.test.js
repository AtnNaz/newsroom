import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createServer } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { DEFAULT_SETTINGS, validateSettings } from '../src/settings.js';
import { toBlob } from '../src/cluster.js';
import { tagKey, nameKeys, buildTrends, buildEvent, relatedness, commonTags } from '../src/stories.js';
import { findSources, normalizeAnswer, questionTokens, askMessages } from '../src/ask.js';
import { normalizeCompare, comparedArticles } from '../src/notes.js';
import { selectWeek, weeklyDue, buildWeekly, getWeekly } from '../src/weekly.js';
import { createPipeline } from '../src/pipeline.js';
import { createWriter } from '../src/writer.js';
import { loadAffinity } from '../src/rank.js';
import { fakeOllama, tempDir } from './helpers.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 20, 12, 0).getTime();

function fill(db, rows) {
  for (const id of new Set(rows.map((r) => r.source ?? 1))) db.prepare('INSERT OR IGNORE INTO sources (id, url, title, created) VALUES (?, ?, ?, ?)').run(id, `https://ornek.com/${id}`, `Kaynak ${id}`, NOW);
  for (const r of rows) {
    db.prepare(
      `INSERT INTO articles (id, source_id, url, title, title_local, summary, text, category, tags, relevance, published, fetched, status, embedding, cluster_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(r.id, r.source ?? 1, `https://ornek.com/h/${r.id}`, r.title, r.title, r.summary ?? `${r.title} özeti.`, r.text ?? '', r.category ?? 'tech', JSON.stringify(r.tags ?? []), r.relevance ?? 60, r.at, r.at, r.status ?? 'done', r.vector ? toBlob(r.vector) : null, r.cluster ?? r.id);
  }
}
const settingsOf = (patch) => ({ all: () => ({ ...DEFAULT_SETTINGS, ...patch }) });

test('etiketler ek, büyük harf ve şapkadan bağımsız eşleşir', () => {
  assert.equal(tagKey("OpenAI'nin"), tagKey('openai'));
  assert.equal(tagKey('Yapay Zekâ'), tagKey('yapay zeka'));
  assert.equal(tagKey('İSTANBUL'), tagKey('istanbul'));
  assert.equal(tagKey(' - '), '');
});

test('gündem: olay sayar, önceki dönemle karşılaştırır, yükseleni bulur', () => {
  const db = openDb(':memory:');
  const rows = [];
  let id = 1;
  for (let i = 0; i < 12; i++) rows.push({ id: id++, title: `Eski haber ${i}`, tags: i < 6 ? ['Uzay'] : ['Spor'], at: NOW - 9 * DAY });
  for (let i = 0; i < 6; i++) rows.push({ id: id++, title: `Yeni haber ${i}`, tags: ['OpenAI', 'Uzay'], at: NOW - (i + 1) * 12 * HOUR });
  for (let i = 0; i < 6; i++) rows.push({ id: id++, title: `Diğer haber ${i}`, tags: ['Spor'], category: 'sports', at: NOW - 2 * DAY });
  const twin = rows.find((r) => r.title === 'Yeni haber 0');
  rows.push({ id: id++, source: 2, title: 'Yeni haber 0 başka kaynak', tags: ["OpenAI'nin"], at: twin.at + HOUR, cluster: twin.id });
  fill(db, rows);
  const d = buildTrends(db, { days: 7, now: NOW });
  assert.equal(d.events, 12);
  assert.ok(d.comparable);
  const openai = d.topics.find((x) => x.label === 'OpenAI');
  assert.equal(openai.count, 6);
  assert.equal(openai.sources, 2);
  assert.ok(openai.fresh);
  assert.equal(openai.slots.reduce((a, b) => a + b), 6);
  assert.equal(d.topics.find((x) => x.label === 'Uzay').change, 0);
  assert.deepEqual(d.rising.map((x) => x.label), ['OpenAI']);
  assert.deepEqual(d.wide.map((e) => [e.sources.length, e.title.startsWith('Yeni haber 0')]), [[2, true]]);
  const day = buildTrends(db, { days: 1, now: NOW });
  assert.equal(day.comparable, false);
  assert.deepEqual(day.rising, []);
});

test('zaman çizelgesi: günlere yayılan ilgili kümeleri sırayla toplar, ilgisizi almaz', () => {
  const db = openDb(':memory:');
  fill(db, [
    { id: 1, title: 'Fırlatma ertelendi', tags: ['Artemis'], vector: [1, 0.2, 0], at: NOW - 9 * DAY },
    { id: 2, title: 'Roket rampada', tags: ['Artemis'], vector: [1, 0, 0], at: NOW - 5 * DAY },
    { id: 3, source: 2, title: 'Roket rampaya çıktı', tags: ['Artemis'], vector: [1, 0.05, 0], at: NOW - 5 * DAY + HOUR, cluster: 2 },
    { id: 4, title: 'Artemis yola çıktı', tags: ['Artemis'], vector: [0.8, 0.7, 0], at: NOW - DAY },
    { id: 5, title: 'Merkez Bankası kararı', tags: ['Faiz'], vector: [0, 0, 1], at: NOW - 2 * DAY },
  ]);
  const e = buildEvent(db, 3);
  assert.deepEqual(e.entries.map((x) => x.key), [1, 2, 4]);
  assert.equal(e.entries[1].lead.id, 3);
  assert.ok(e.entries[1].current && e.comparable);
  assert.equal(e.sources, 2);
  assert.equal(buildEvent(db, 5).entries.length, 1);
  assert.equal(buildEvent(db, 99), null);
});

test('ilgililik: yaygın ya da genel etiket tek başına haberleri bağlamaz', () => {
  assert.deepEqual(nameKeys({ tags: '["akıllı telefon","iPhone 18","NASA"]' }), [tagKey('iPhone 18'), tagKey('NASA')]);
  const a = { vector: null, tokens: new Set(['roket', 'uzay', 'nasa', 'ay', 'x1']), tags: ['türkiye'] };
  const b = { vector: null, tokens: new Set(['roket', 'faiz', 'banka', 'kredi', 'x2']), tags: ['türkiye'] };
  assert.equal(relatedness(a, b, new Set(['türkiye'])), 0);
  const rows = Array.from({ length: 20 }, (_, i) => ({ tags: JSON.stringify(i < 12 ? ['Türkiye'] : ['Nadir']) }));
  assert.deepEqual([...commonTags(rows)], [tagKey('Türkiye')]);
});

test('soru: anlamca ve sözcükle arar, döneme uyar, olay başına en çok iki kaynak verir', () => {
  const db = openDb(':memory:');
  fill(db, [
    { id: 1, title: 'Avrupa yapay zekâ yasasını kabul etti', vector: [1, 0], at: NOW - 3 * DAY },
    { id: 2, source: 2, title: 'AB yapay zekâ yasası onaylandı', vector: [0.99, 0.1], at: NOW - 3 * DAY, cluster: 1 },
    { id: 5, source: 2, title: 'AB yapay zekâ yasası için oylama', vector: [0.98, 0.1], at: NOW - 3 * DAY, cluster: 1 },
    { id: 3, title: 'Derbi berabere bitti', vector: [0, 1], at: NOW - DAY },
    { id: 4, title: 'Vektörsüz zekâ yasası haberi', at: NOW - 20 * DAY },
  ]);
  const ids = (o) => findSources(db, { question: 'yapay zekâ yasası ne oldu', now: NOW, ...o }).map((a) => a.id);
  const found = ids({ vector: new Float32Array([1, 0]) });
  assert.equal(found[0], 4);
  assert.deepEqual(found.slice(1).sort(), [1, 2]);
  assert.deepEqual(ids({ vector: new Float32Array([1, 0]), days: 7 }).length, 2);
  assert.deepEqual(ids({}).includes(3), false);
  assert.deepEqual(findSources(db, { question: 'kahve tarifi', now: NOW }), []);
  assert.ok(!questionTokens('Bu hafta OpenAI hakkında neler oldu').has('neler'));
  assert.match(askMessages('Soru?', [{ ...findSources(db, { question: 'derbi', now: NOW })[0] }], { now: NOW })[1].content, /Question: Soru\?$/);
});

test('cevap: kaynaksız cümle ve geçersiz numara atılır, kaynaklar yeniden numaralanır', () => {
  const sources = [1, 2, 3].map((id) => ({ id, title: `Haber ${id}`, source_title: 'K', url: 'https://x.y', published: NOW }));
  const a = normalizeAnswer({ found: true, answer: [{ text: 'Üçüncü [3].', sources: [3, 3, 42] }, { text: 'Boş', sources: [] }, { text: 'Birinci ve üçüncü', sources: [1, 3] }] }, sources);
  assert.deepEqual(a.statements, [{ text: 'Üçüncü.', cites: [1] }, { text: 'Birinci ve üçüncü', cites: [2, 1] }]);
  assert.deepEqual(a.sources.map((s) => s.id), [3, 1]);
  assert.equal(normalizeAnswer({ found: false, answer: [{ text: 'x', sources: [1] }] }, sources).found, false);
  assert.equal(normalizeAnswer(null, sources).found, false);
});

test('karşılaştırma: kaynak başına bir haber alınır, bilinmeyen numara atılır', () => {
  const db = openDb(':memory:');
  fill(db, [
    { id: 1, title: 'A', text: 'kısa', at: NOW, cluster: 1 },
    { id: 2, title: 'A2', text: 'daha uzun metin', at: NOW, cluster: 1 },
    { id: 3, source: 2, title: 'B', text: 'metin', at: NOW + 1, cluster: 1 },
  ]);
  const members = db.prepare('SELECT a.*, s.title AS source_title FROM articles a JOIN sources s ON s.id = a.source_id').all();
  const list = comparedArticles(db, members);
  assert.deepEqual(list.map((a) => a.id), [2, 3]);
  assert.throws(() => normalizeCompare({ common: [], sources: [{ number: 1, angle: 'x', only: [] }, { number: 9, angle: 'y', only: [] }], conflicts: [] }, list), { code: 'invalid_model_output' });
});

test('haftalık dosya: aynı olayın gelişmeleri tek haberde toplanır, metinler yazılır', async () => {
  const db = openDb(':memory:');
  fill(db, [
    { id: 1, title: 'Fırlatma ertelendi', category: 'space', tags: ['Artemis'], vector: [1, 0.1], relevance: 90, at: NOW - 6 * DAY },
    { id: 2, title: 'Fırlatma yapıldı', category: 'space', tags: ['Artemis'], vector: [1, 0], relevance: 80, at: NOW - DAY },
    { id: 3, title: 'Faiz kararı', category: 'economy', tags: ['Faiz'], vector: [0, 1], relevance: 70, at: NOW - 2 * DAY },
    { id: 4, title: 'Geçen haftanın haberi', category: 'economy', vector: [0.5, 1], relevance: 95, at: NOW - 8 * DAY },
  ]);
  const rows = db.prepare('SELECT a.*, s.title AS source_title FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.published > ?').all(NOW - 7 * DAY);
  const sections = selectWeek(rows, loadAffinity(db, NOW), { now: NOW });
  assert.deepEqual(sections.map((s) => [s.category, s.items.length]), [['space', 1], ['economy', 1]]);
  assert.deepEqual(sections[0].items[0].steps.map((s) => s.id), [1, 2]);
  const asked = [];
  const w = await buildWeekly({ db, settings: settingsOf({ model: 'm' }), llm: { chatJson: async (o) => (asked.push(o), { text: `Bölüm ${asked.length}` }) }, now: NOW });
  assert.equal(asked.length, 3);
  assert.equal(w.intro, 'Bölüm 3');
  assert.equal(w.sections[0].text, 'Bölüm 1');
  assert.equal(getWeekly(db).day, '2026-12-20');
  const broken = await buildWeekly({ db, settings: settingsOf({ model: 'm' }), llm: { chatJson: async () => Promise.reject(new Error('refused')) }, now: NOW });
  assert.equal(broken.intro, null);
  assert.equal(broken.sections.length, 2);
});

test('haftalık dosya zamanı: gününde ve saatinde, kaçırılırsa üç gün içinde, bir kez', () => {
  const db = openDb(':memory:');
  const s = { ...DEFAULT_SETTINGS, digestTime: '07:00' };
  const at = (d, h) => new Date(2026, 11, d, h).getTime();
  assert.equal(weeklyDue(db, s, at(20, 12)), false);
  fill(db, [{ id: 1, title: 'x', at: NOW }]);
  assert.equal(weeklyDue(db, s, at(20, 6)), false);
  assert.equal(weeklyDue(db, s, at(20, 8)), true);
  assert.equal(weeklyDue(db, s, at(23, 1)), true);
  assert.equal(weeklyDue(db, s, at(24, 8)), false);
  assert.equal(weeklyDue(db, { ...s, weeklyEnabled: false }, at(20, 8)), false);
  db.prepare("INSERT INTO weeklies (day, created, sections) VALUES ('2026-12-20', 1, '[]')").run();
  assert.equal(weeklyDue(db, s, at(21, 8)), false);
  assert.equal(weeklyDue(db, s, at(27, 8)), true);
});

test('yazı modeli: seçiliyse o yazar, bulunamazsa haber modeline döner', async () => {
  const used = [];
  const llm = { chatJson: async ({ model }) => (used.push(model), model === 'yok' ? Promise.reject(Object.assign(new Error('model_missing'))) : { ok: true }) };
  const big = createWriter(settingsOf({ model: 'küçük', writerModel: 'büyük' }), llm);
  await big.write({});
  assert.equal(big.model, 'büyük');
  const gone = createWriter(settingsOf({ model: 'küçük', writerModel: 'yok' }), llm);
  await gone.write({});
  assert.equal(gone.model, 'küçük');
  assert.equal(createWriter(settingsOf({ model: 'küçük' }), llm).model, 'küçük');
  assert.deepEqual(used, ['büyük', 'yok', 'küçük']);
  await assert.rejects(createWriter(settingsOf({ model: 'yok' }), llm).write({}));
});

test('model yazarken haber işleme bekler, bitince sürer', async () => {
  const db = openDb(':memory:');
  fill(db, [{ id: 1, title: 'Bekleyen haber', at: Date.now(), status: 'ready', summary: null }]);
  const order = [];
  const settings = { ...settingsOf({ model: 'm' }), get: (k) => ({ ...DEFAULT_SETTINGS, model: 'm' })[k] };
  const p = createPipeline({ db, settings, llm: { chatJson: async () => (order.push('haber'), { title: 't', summary: 'ö', category: 'tech', tags: [], reason: '', importance: 5 }) } });
  await p.hold(async () => {
    await p.work();
    order.push('yazı');
  });
  for (let i = 0; i < 50 && order.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, ['yazı', 'haber']);
});

test('yeni ayarlar doğrulanır', () => {
  assert.deepEqual(validateSettings({ weeklyDay: 3, weeklyEnabled: false, publicHeadlines: true, retentionDays: 365 }).errors, []);
  assert.deepEqual(validateSettings({ weeklyDay: 7, publicHeadlines: 'evet' }).errors, ['weeklyDay', 'publicHeadlines']);
});

let tmp, app, server, base, ollama;
before(async () => {
  tmp = tempDir();
  ollama = await fakeOllama();
  app = createApp(loadConfig(null, { NEWSROOM_DATA_DIR: tmp.dir, NEWSROOM_PASSWORD: 'deneme-sifre-123', NEWSROOM_OLLAMA_URL: ollama.url }), { log: () => {} });
  app.settings.update({ model: 'test-model:7b', embedModel: 'embed-model' });
  const now = Date.now();
  fill(app.db, [
    { id: 1, title: 'Yapay zekâ yasası', text: 'metin bir', tags: ['Yasa'], vector: [0, 1, 0], at: now - 2 * HOUR },
    { id: 2, source: 2, title: 'Yapay zekâ yasası geçti', text: 'metin iki', tags: ['Yasa'], vector: [0, 1, 0], at: now - HOUR, cluster: 1 },
    { id: 3, title: 'Tek kaynaklı haber', vector: [0, 0, 1], at: now - 3 * HOUR },
  ]);
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await new Promise((r) => setTimeout(r, 50));
  app.stop();
  await ollama.close();
  tmp.cleanup();
});

test('uç noktalar: manşet gizliliği, olay notları, soru geçmişi ve haftalık dosya', async () => {
  let cookie = '';
  const call = async (method, p, body) => {
    const r = await fetch(`${base}/api/${p}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie') };
  };
  assert.equal((await call('GET', 'headlines')).status, 404);
  for (const p of ['trends', 'events/1', 'questions', 'weeklies/latest']) assert.equal((await call('GET', p)).status, 401, p);
  app.settings.update({ publicHeadlines: true });
  const open = await call('GET', 'headlines');
  assert.equal(open.status, 200);
  assert.deepEqual(Object.keys(open.body.items[0]).sort(), ['id', 'published', 'source', 'title']);
  assert.equal((await call('GET', 'articles')).status, 401);

  cookie = (await call('POST', 'login', { password: 'deneme-sifre-123' })).cookie.split(';')[0];
  assert.equal((await call('GET', 'trends?days=7')).body.events, 2);
  assert.equal((await call('GET', 'articles?q=Yasa&sort=new')).body.items.length, 1);

  const story = await call('POST', 'events/1/story', {});
  assert.equal(story.body.event.notes.story.latest, 'Son durum bu.');
  const cmp = (await call('POST', 'events/2/compare', {})).body.event.notes;
  assert.equal(cmp.compare.sources.length, 2);
  assert.equal(cmp.compare.stale, false);
  assert.ok(cmp.story);
  assert.deepEqual((await call('POST', 'events/3/compare', {})).body, { error: 'one_source' });
  assert.equal((await call('GET', 'events/77')).status, 404);
  app.db.prepare("INSERT INTO articles (id, source_id, url, title, fetched, status, cluster_id, tags) VALUES (9, 1, 'https://ornek.com/h/9', 'Ek', ?, 'done', 1, '[]')").run(Date.now());
  assert.equal((await call('GET', 'events/1')).body.event.notes.compare.stale, true);

  const asked = await call('POST', 'questions', { question: 'Yapay zekâ yasasında ne oldu?', days: 7 });
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.body.item.statements, [{ text: 'İlk cümle.', cites: [1] }]);
  assert.match(ollama.calls.last.messages[1].content, /metin (bir|iki)/);
  assert.equal((await call('POST', 'questions', { question: '?' })).status, 422);
  assert.equal((await call('GET', 'questions')).body.items.length, 1);
  assert.equal((await call('DELETE', `questions/${asked.body.item.id}`)).status, 200);
  assert.equal((await call('GET', 'questions')).body.items.length, 0);

  assert.equal((await call('GET', 'weeklies/latest')).body.weekly, null);
  assert.equal((await call('POST', 'weeklies/build', {})).body.building, true);
  for (let i = 0; i < 50 && app.weeklyBusy(); i++) await new Promise((r) => setTimeout(r, 20));
  const w = (await call('GET', 'weeklies/latest')).body.weekly;
  assert.equal(w.intro, 'Haftanın bölümü.');
  assert.equal((await call('GET', 'weeklies')).body.items.length, 1);
});
