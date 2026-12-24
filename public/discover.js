export function createDiscover({ h, t, api, state, thumb, toast, errText, openReader, relTime, dayDate, locale, refresh }) {
  let timer = null;
  let trendDays = 7;
  let askDays = 0;

  const leave = () => {
    clearTimeout(timer);
    timer = null;
  };
  const shortDay = (ms) => new Date(ms).toLocaleDateString(locale(), { day: 'numeric', month: 'long' });
  const clock = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  const modelName = (m) => String(m ?? '').split('/').pop().replace(/[-.]gguf(:.*)?$/i, '');
  const number = (n) => n.toLocaleString(locale());
  const label = (text) => h('h2', { class: 'section-label' }, text);
  const openLink = (id, text, attrs = {}) => h('a', { href: `#/article/${id}`, ...attrs, onclick: (e) => (e.preventDefault(), openReader(id)) }, text);
  const madeBy = (note) => h('p', { class: 'muted small' }, t('note.madeBy', { model: modelName(note.model), time: relTime(note.created) }));

  function working(button, busyText, run) {
    const idle = button.textContent;
    button.disabled = true;
    button.textContent = busyText;
    return run()
      .catch((err) => toast(errText(err), 'error'))
      .finally(() => {
        button.disabled = false;
        button.textContent = idle;
      });
  }

  const segmented = (options, value, onpick) =>
    h(
      'div',
      { class: 'segmented', role: 'group' },
      options.map(([key, text]) => h('button', { type: 'button', 'aria-pressed': String(key === value), onclick: () => onpick(key) }, text)),
    );

  function searchTopic(topic) {
    state.feed = { sort: 'new', category: '', q: topic };
    location.hash = '#/feed';
  }

  function change(item) {
    if (item.fresh) return h('span', { class: 'delta delta-up' }, t('trends.fresh'));
    if (item.change == null) return h('span', { class: 'delta' }, '');
    if (Math.abs(item.change) < 10) return h('span', { class: 'delta' }, t('trends.same'));
    return h('span', { class: `delta ${item.change > 0 ? 'delta-up' : 'delta-down'}` }, `${item.change > 0 ? '▲' : '▼'} ${t('trends.percent', { n: number(Math.abs(item.change)) })}`);
  }

  function spark(slots) {
    const max = Math.max(1, ...slots);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${slots.length * 8 - 2} 20`);
    svg.setAttribute('class', 'spark');
    svg.setAttribute('aria-hidden', 'true');
    slots.forEach((n, i) => {
      const r = document.createElementNS(ns, 'rect');
      const tall = n ? Math.max(3, (n / max) * 20) : 1;
      for (const [k, v] of Object.entries({ x: i * 8, y: 20 - tall, width: 6, height: tall })) r.setAttribute(k, v);
      svg.append(r);
    });
    return svg;
  }

  async function trends() {
    const d = await api('GET', `trends?days=${trendDays}`);
    const head = h(
      'div',
      { class: 'page-head' },
      h('div', {}, h('h1', { class: 'page-title' }, t('trends.title')), h('p', { class: 'muted' }, t(d.comparable ? 'trends.hint' : 'trends.hintAlone', { n: number(d.events), period: t(d.days === 1 ? 'trends.dayBefore' : 'trends.weekBefore') }))),
      segmented([[1, t('trends.day')], [7, t('trends.week')]], trendDays, (v) => {
        trendDays = v;
        refresh();
      }),
    );
    if (!d.topics.length) return [head, h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, t('trends.empty')), h('p', { class: 'muted' }, t('trends.emptyHint')))];
    const rising = d.rising.length
      ? h(
          'section',
          { class: 'rising' },
          label(t('trends.rising')),
          h('ul', {}, d.rising.map((i) => h('li', {}, h('button', { class: 'rising-topic', type: 'button', onclick: () => searchTopic(i.label) }, i.label), change(i)))),
        )
      : null;
    const topics = h(
      'section',
      {},
      label(t('trends.topics')),
      h(
        'ol',
        { class: 'topics' },
        d.topics.map((i) =>
          h(
            'li',
            {},
            h('button', { class: 'topic', type: 'button', onclick: () => searchTopic(i.label) }, i.label),
            spark(i.slots),
            h('span', { class: 'topic-count' }, t('trends.events', { n: number(i.count) })),
            change(i),
          ),
        ),
      ),
    );
    const wide = d.wide.length
      ? h(
          'section',
          {},
          label(t('trends.wide')),
          h('ul', { class: 'wide' }, d.wide.map((e) => h('li', {}, h('a', { class: 'wide-title', href: `#/event/${e.id}` }, e.title), h('p', { class: 'meta' }, h('span', { class: 'meta-source' }, t('article.sources', { n: e.sources.length })), ` · ${e.sources.slice(0, 4).join(', ')}`)))),
        )
      : null;
    const most = Math.max(1, ...d.categories.map((x) => Math.max(x.count, x.before ?? 0)));
    const categories = h(
      'section',
      { class: 'bars' },
      label(t('trends.categories')),
      h(
        'ul',
        {},
        d.categories.slice(0, 12).map((x) => {
          const fill = h('span', { class: 'bar-fill' });
          fill.style.width = `${(x.count / most) * 100}%`;
          return h('li', {}, h('span', { class: 'bar-label' }, t(`cat.${x.category}`)), h('span', { class: 'bar-track' }, fill), h('span', { class: 'bar-value' }, x.before == null ? number(x.count) : `${number(x.count)} (${number(x.before)})`));
        }),
      ),
      d.comparable ? h('p', { class: 'muted small' }, t('trends.beforeHint')) : null,
    );
    return [head, rising, h('div', { class: 'columns' }, topics, h('div', {}, wide, categories))];
  }

  function storyNote(note) {
    return h('div', { class: 'note' }, label(t('event.story')), note.background ? h('p', {}, note.background) : null, note.latest ? h('p', { class: 'note-latest' }, h('strong', {}, `${t('event.latest')} `), note.latest) : null, madeBy(note));
  }

  function compareNote(note) {
    return h(
      'div',
      { class: 'note' },
      label(t('event.compare')),
      note.common.length ? [h('h3', { class: 'note-title' }, t('event.common')), h('ul', {}, note.common.map((x) => h('li', {}, x)))] : null,
      h(
        'div',
        { class: 'versions' },
        note.sources.map((s) =>
          h(
            'section',
            { class: 'version' },
            h('h3', { class: 'note-title' }, openLink(s.id, s.source)),
            h('p', {}, s.angle),
            s.only.length ? [h('p', { class: 'muted small' }, t('event.only')), h('ul', {}, s.only.map((x) => h('li', {}, x)))] : null,
          ),
        ),
      ),
      note.conflicts.length ? [h('h3', { class: 'note-title' }, t('event.conflicts')), h('ul', { class: 'conflicts' }, note.conflicts.map((x) => h('li', {}, x)))] : null,
      madeBy(note),
    );
  }

  async function event(id) {
    let { event: e } = await api('GET', `events/${id}`);
    const box = h('div', { class: 'event' });
    const write = (kind) => (ev) =>
      working(ev.currentTarget, t('note.writing'), async () => {
        const out = await api('POST', `events/${id}/${kind}`, {});
        e = out.event;
        draw();
      });
    const tool = (kind, first, again) => {
      const note = e.notes[kind];
      if (note && !note.stale) return null;
      return h('button', { class: 'btn', type: 'button', onclick: write(kind) }, note ? again : first);
    };
    function draw() {
      const several = e.entries.length > 1;
      const entry = (x) =>
        h(
          'li',
          { class: x.current ? 'is-current' : '' },
          h('div', { class: 'when' }, h('strong', {}, shortDay(x.first)), h('span', {}, clock(x.first))),
          h(
            'div',
            {},
            h('h3', { class: 'story-title' }, openLink(x.lead.id, x.lead.title)),
            h('p', { class: 'story-summary' }, x.lead.summary),
            h('p', { class: 'meta' }, x.articles.map((a, i) => [i ? ', ' : null, openLink(a.id, a.source, { title: a.title })])),
          ),
        );
      box.replaceChildren(
        ...[
          h('div', { class: 'kicker' }, e.category ? t(`cat.${e.category}`) : ''),
          h('h1', { class: 'page-title' }, e.title),
          h('p', { class: 'muted' }, several ? t('event.meta', { n: e.entries.length, sources: e.sources, from: shortDay(e.entries[0].first), to: shortDay(e.entries.at(-1).last) }) : e.sources > 1 ? t('event.oneDay', { n: e.sources }) : t('event.single')),
          state.settings?.model === '' ? null : h('div', { class: 'event-tools' }, several ? tool('story', t('event.writeStory'), t('event.updateStory')) : null, e.comparable ? tool('compare', t('event.writeCompare'), t('event.updateCompare')) : null),
          e.notes.story ? storyNote(e.notes.story) : null,
          e.notes.compare ? compareNote(e.notes.compare) : null,
          label(t('event.timeline')),
          h('ol', { class: 'timeline' }, e.entries.map(entry)),
          several ? h('p', { class: 'muted small' }, t('event.timelineHint')) : null,
        ].filter(Boolean),
      );
    }
    draw();
    return box;
  }

  function answerView(item, onremove) {
    const cite = (n) => {
      const s = item.sources[n - 1];
      return h('button', { class: 'cite', type: 'button', title: `${s.source}: ${s.title}`, 'aria-label': t('ask.openSource', { n, source: s.source }), onclick: () => openReader(s.id, s) }, String(n));
    };
    return h(
      'article',
      { class: 'answer' },
      h('h2', { class: 'answer-question' }, item.question),
      item.found
        ? [
            item.statements.map((s) => h('p', {}, s.text, ' ', s.cites.map(cite))),
            h('ol', { class: 'answer-sources' }, item.sources.map((s) => h('li', {}, openLink(s.id, s.title), h('span', { class: 'meta' }, ` ${s.source} · ${shortDay(s.published)}`)))),
          ]
        : h('p', {}, t('ask.notFound')),
      h('p', { class: 'muted small answer-foot' }, `${relTime(item.asked)} · ${t(`ask.range${item.days}`)} · ${modelName(item.model)}`, h('button', { class: 'link-btn', type: 'button', onclick: onremove }, t('ask.remove'))),
    );
  }

  async function ask() {
    const [{ items }, seen] = await Promise.all([api('GET', 'questions'), api('GET', 'trends?days=7').catch(() => ({ topics: [], rising: [] }))]);
    const list = h('div', { class: 'answers' });
    const input = h('input', { type: 'text', id: 'question', maxlength: '400', required: true, autocomplete: 'off', placeholder: t('ask.placeholder') });
    const button = h('button', { class: 'btn btn-primary', type: 'submit' }, t('ask.submit'));
    const range = h('select', { 'aria-label': t('ask.range'), onchange: (e) => (askDays = Number(e.target.value)) }, [0, 1, 7, 30].map((d) => h('option', { value: String(d) }, t(`ask.range${d}`))));
    range.value = String(askDays);
    const add = (item, first) => {
      const el = answerView(item, async () => {
        await api('DELETE', `questions/${item.id}`).then(() => el.remove()).catch((err) => toast(errText(err), 'error'));
      });
      first ? list.prepend(el) : list.append(el);
    };
    items.forEach((i) => add(i, false));
    const submit = () => {
      const question = input.value.trim();
      if (question.length < 3 || button.disabled) return;
      const wait = h('p', { class: 'answer answer-wait', role: 'status' }, t('ask.reading', { question }));
      list.prepend(wait);
      return working(button, t('ask.working'), async () => {
        const { item } = await api('POST', 'questions', { question, days: askDays });
        input.value = '';
        add(item, true);
      }).finally(() => wait.remove());
    };
    const names = [...new Set([...(seen.rising ?? []), ...seen.topics].map((x) => x.label))].slice(0, 3);
    return [
      h('div', { class: 'page-head' }, h('div', {}, h('h1', { class: 'page-title' }, t('ask.title')), h('p', { class: 'muted' }, t('ask.hint')))),
      h('form', { class: 'ask', onsubmit: (e) => (e.preventDefault(), submit()) }, h('label', { class: 'visually-hidden', for: 'question' }, t('ask.title')), input, range, button),
      names.length
        ? h(
            'div',
            { class: 'chips' },
            names.map((n) =>
              h('button', { class: 'chip', type: 'button', onclick: () => ((input.value = t('ask.example', { topic: n })), submit()) }, t('ask.example', { topic: n })),
            ),
          )
        : null,
      list,
    ];
  }

  async function week(day) {
    const [{ weekly: w, building }, { items }] = await Promise.all([api('GET', `weeklies/${day ?? 'latest'}`), api('GET', 'weeklies')]);
    leave();
    if (building && !day)
      timer = setTimeout(function poll() {
        api('GET', 'weeklies')
          .then((r) => (r.building ? (timer = setTimeout(poll, 4000)) : refresh()))
          .catch(() => {});
      }, 4000);
    const start = h(
      'button',
      {
        class: 'btn',
        type: 'button',
        disabled: building,
        onclick: () => api('POST', 'weeklies/build', {}).then(refresh).catch((err) => toast(errText(err), 'error')),
      },
      building ? t('week.building') : w ? t('week.rebuild') : t('week.build'),
    );
    const older = items.filter((x) => x.day !== w?.day);
    const archive = older.length ? h('aside', { class: 'previous' }, label(t('week.previous')), h('ul', {}, older.map((x) => h('li', {}, h('a', { href: `#/week/${x.day}` }, spanOf(x.day)))))) : null;
    if (!w) return [h('section', { class: 'empty' }, h('p', { class: 'empty-title' }, t('week.empty')), h('p', { class: 'muted' }, t('week.emptyHint')), start), archive];
    const story = (i) =>
      h(
        'article',
        { class: 'story' },
        h(
          'div',
          { class: 'story-text' },
          h('h3', { class: 'story-title' }, openLink(i.id, i.title)),
          h('p', { class: 'story-summary' }, i.summary),
          i.steps.length ? h('ol', { class: 'steps' }, i.steps.map((s) => h('li', {}, h('span', { class: 'muted' }, `${shortDay(s.published)} `), openLink(s.id, s.title)))) : null,
          h('p', { class: 'meta' }, h('span', { class: 'meta-source' }, i.source), i.sources > 1 || i.steps.length ? [' · ', h('a', { href: `#/event/${i.id}` }, i.steps.length ? t('event.follow') : t('article.sources', { n: i.sources }))] : null),
        ),
      );
    return [
      h('div', { class: 'digest-head' }, h('p', { class: 'digest-day' }, spanOf(w.day)), w.intro ? h('p', { class: 'digest-intro' }, w.intro) : null),
      ...w.sections.map((s) =>
        h(
          'section',
          { class: 'digest-section chapter' },
          label(t(`cat.${s.category}`)),
          h('div', { class: 'chapter-top' }, s.text ? h('p', { class: 'chapter-text' }, s.text) : null, thumb(s.items.find((i) => i.image)?.image, 'story-image')),
          h('div', { class: 'story-grid' }, s.items.map(story)),
        ),
      ),
      h('div', { class: 'digest-tools' }, h('span', { class: 'muted small' }, t('week.made', { n: number(w.events), time: relTime(w.created) })), day ? null : start),
      archive,
    ];
  }

  function spanOf(day) {
    const end = dayDate(day);
    const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 7);
    return `${start.toLocaleDateString(locale(), { day: 'numeric', month: 'long' })} – ${end.toLocaleDateString(locale(), { day: 'numeric', month: 'long', year: 'numeric' })}`;
  }

  return { trends, event, ask, week, leave };
}
