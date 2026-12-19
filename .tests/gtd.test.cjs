'use strict';
const { test: check, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const gtd = require('../_scripts/gtd.js');
process.env.TZ = 'UTC';
const today = '2024-01-31', created = '2023-10-12';
beforeEach(t => t.mock.timers.enable({ apis: ['Date'], now: Date.parse(today + 'T12:00Z') }));

const inbox = '10 Inbox', actions = '20 Next Actions', projects = '30 Projects', waiting = '40 Waiting';
const someday = '50 Someday Maybe', toolbox = '80 Reference/Toolbox';
const closed = '100 Completed/Actions', archive = '100 Completed/Projects';
const project = 'Правила конвертации', full = `[[${projects}/${project}]]`, short = `[[${project}]]`;
const source = 'Конфликт источников: [чат](https://example.org/msg/3)';
const sql = '```sql\n# SQL\nSELECT \'# не заголовок\', 42;  \n---\n\n-- [[Лид]]\n```';
const weekly = 'Провести еженедельный обзор';
const schemas = {
  inbox: {}, someday: { area: null }, reference: { project: null, area: null },
  action: { project: null, area: null, context: [], energy: [], due: null, completed: null },
  waiting: { project: null, area: null, waiting_on: 'Аналитик', due: null, completed: null },
  project: { area: null, start: null, due: null, completed: null },
  recurring: { project: null, area: null, context: [], energy: [], every: '1w', next: today, completed: null },
};
function props(type, status, extra = {}) {
  return { type: [type], ...(status && { status: [status] }), created, ...schemas[type],
    tags: ['gtd', `type/${type}`, 'моя/метка'], custom: { id: 17 }, ...extra };
}

// Только память. Вместо YAML — JSON внутри разделителей; не тестируем сериализатор Obsidian.
const pack = (fm, body) => `---\n${JSON.stringify(fm)}\n---\n${body}`;
function info(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return { exists: !!match, frontmatter: match?.[1] ?? '', contentStart: match?.[0].length ?? 0 };
}
class TFolder { constructor(path) { this.path = path; this.name = path.split('/').pop(); } }
class TFile {
  extension = 'md'; stat = { mtime: 1, ctime: 1 };
  get name() { return this.path.split('/').pop(); }
  get basename() { return this.name.slice(0, -3); }
  get fm() { return JSON.parse(info(this.text).frontmatter); }
  get body() { return this.text.slice(info(this.text).contentStart); }
}
function setup(folder, title, fm, body = `# ${title}\n\n${source}\n`) {
  const files = [], paths = [inbox, actions, projects, waiting, someday, toolbox, closed, archive,
    '80 Reference', '100 Completed', '70 Areas', 'Templates', '90 Journal', folder];
  const folders = new Map(paths.map(p => [p, new TFolder(p)]));
  const find = path => files.find(f => f.path === path) ?? null;
  function add(dir, name, data, text = source) {
    const f = Object.assign(new TFile(), { path: `${dir}/${name}.md`, parent: folders.get(dir), text: pack(data, text) });
    files.push(f);
    return f;
  }
  const file = add(folder, title, fm, body), notices = [], writes = [], prompts = [];
  const h = { file, add, files, notices, writes, prompts, inputs: [], menus: [],
    snapshot: () => files.map(f => [f.path, f.text]) };
  function write(f, kind) {
    writes.push(kind);
    if (writes.length === h.failAt) throw new Error('Сбой диска');
    f.stat.mtime++;
  }
  const vault = {
    adapter: { exists: async p => !!find(p) || folders.has(p), read: async p => find(p).text },
    getMarkdownFiles: () => files.slice(), getFileByPath: find, getFolderByPath: p => folders.get(p) ?? null,
    getAbstractFileByPath: p => find(p) ?? folders.get(p) ?? null,
    getAbstractFileByPathInsensitive: p => files.find(f => f.path.toLowerCase() === p.toLowerCase()) ?? null,
    read: async f => f.text,
    async createFolder(p) {
      if (folders.has(p) || find(p)) throw new Error('Путь занят');
      writes.push('mkdir'); folders.set(p, new TFolder(p)); return folders.get(p);
    },
    async process(f, fn) { const text = fn(f.text); write(f, 'process'); f.text = text; return text; },
  };
  const fileManager = {
    async renameFile(f, path) {
      if (find(path) && find(path) !== f) throw new Error('Файл существует');
      write(f, 'rename'); f.path = path; f.parent = folders.get(path.slice(0, path.lastIndexOf('/')));
    },
  };
  const metadataCache = {
    getFirstLinkpathDest: link => files.find(f => [f.basename, f.path.slice(0, -3)].includes(link.replace(/\.md$/, ''))) ?? null,
  };
  const workspace = { getActiveFile: () => file, getLeavesOfType: () => h.editorText == null ? [] :
    [{ view: { file: h.editorFile ?? file, getMode: () => 'source', editor: { getValue: () => h.editorText } } }] };
  const app = { vault, fileManager, metadataCache, workspace };
  const obsidian = { TFile, TFolder, parseYaml: JSON.parse, stringifyYaml: JSON.stringify,
    getFrontMatterInfo: info, normalizePath: p => p, Notice: class { constructor(s) { notices.push(String(s)); } } };

  // Ответы по видимым подписям, не по индексам или внутренним кодам операций.
  h.run = async (operation, opt = {}) => {
    const mode = operation === 'rearm' ? 'rearm' : 'process';
    let first = true, unexpected, escaped = false;
    const input = async (label, ...args) => {
      h.inputs.push([label, ...args]); prompts.push(label);
      if (opt.escape?.test(label)) { escaped = true; return undefined; }
      if (/^Новое название/.test(label)) return opt.title ?? '';
      if (/^Начало проекта/.test(label)) return opt.start ?? '';
      if (/^(Срок|Когда проверить|Новая дата контроля due)/.test(label)) return opt.date ?? '';
      if (/^От кого/.test(label)) return opt.who ?? 'Аналитик';
      if (/^Контекст/.test(label)) return opt.context ?? '';
      if (/^Энергия/.test(label)) return opt.energy ?? '';
      if (/^Ожидаемый результат/.test(label)) return 'Перенести лиды';
      if (/^Причина паузы/.test(label)) return 'Заморозка';
      if (/^Условие возврата/.test(label)) return 'Бюджет одобрен';
      if (/^Причина отмены/.test(label)) return 'Нет бюджета';
      if (/^Результат проекта/.test(label)) return 'Перенос проверен';
      if (/^(Что осталось|Полезные наработки)/.test(label)) return 'Выгрузка';
      unexpected = label; return undefined;
    };
    const quickAddApi = {
      inputPrompt: input, wideInputPrompt: input,
      async yesNoPrompt(...args) { prompts.push(args.join(' ')); opt.confirm?.(); return opt.yes ?? true; },
      async suggester(labels, items, ...args) {
        h.menus.push(args);
        const names = items.map((item, i) => typeof labels === 'function' ? labels(item) : labels[i]);
        prompts.push(names.join(' | '));
        const menu = first; first = false;
        if (menu && operation === null) { escaped = true; return undefined; }
        const patterns = menu ? [operation] : [opt.section, /^Сохранить связь:/,
          opt.project && /^Выбрать проект$/, opt.project && /Правила конвертации$/, /^Без связи(?: — убрать \[\[.+\]\])?$/];
        for (const re of patterns.filter(Boolean)) {
          const i = names.findIndex(n => re.test(n));
          if (i !== -1) return items[i];
        }
        unexpected = names; return undefined;
      },
    };
    const count = notices.length;
    await gtd({ app, obsidian, quickAddApi }, { mode });
    assert.doesNotMatch(notices.slice(count).join(' '), /is not a function|Cannot read|is not defined|не подтверждён/i);
    assert.equal(unexpected, undefined, `Неожиданный диалог: ${unexpected}`);
    if (operation === null || opt.escape) assert.ok(escaped, `Не дошли до Esc: ${prompts}`);
  };
  h.unchanged = async (...args) => {
    const before = h.snapshot(); await h.run(...args);
    assert.deepEqual(h.snapshot(), before); assert.deepEqual(writes, []);
  };
  return h;
}
function expectFile(h, dir, title, expected) {
  const { file } = h;
  assert.equal(file.path, `${dir}/${title}.md`, h.notices.join('\n'));
  const fm = file.fm;
  assert.deepEqual(Object.keys(fm), Object.keys(expected), 'Порядок ключей frontmatter');
  assert.deepEqual({ ...fm, tags: fm.tags.slice().sort() }, { ...expected, tags: expected.tags.slice().sort() });
  assert.ok(file.body.includes(source));
  assert.doesNotMatch(file.body, /^\s*---\n\{/);
  assert.deepEqual(h.files.filter(f => f.path === file.path), [file]);
}
const start = () => setup(inbox, 'Лид', props('inbox', 'inbox'));
function weeklyProps(status, extra) {
  const fm = props('recurring', status, { context: ['@Planning'], ...extra });
  delete fm.project; delete fm.area;
  return fm;
}
const review = extra => setup(actions, weekly, weeklyProps('next', extra), `${source}\n\n## Памятка\n`);
const plan = () => setup(projects, project, props('project', 'active'), `${source}\n\n## Контекст\n[[Анализ]]\n`);
const toAction = /действи/i, toWaiting = /жду ответа/i, finish = /завершить/i, cancel = /отменить проект/i;
const repeat = /выполнить повтор/i, stop = /остановить серию/i, material = /материал/i;

check('§9.5: один файл от Inbox до завершения, проект не меняется', async () => {
  const h = start(), p = h.add(projects, project, props('project', 'active'), 'Контекст проекта');
  const original = p.text;
  const ask = 'Запросить у аналитика два примера', reply = 'Примеры конфликтующих источников';
  const verify = 'Проверить приоритет на примерах';
  function step(dir, title, expected) {
    expectFile(h, dir, title, expected);
    assert.equal(h.file.body.split('\n').filter(l => l.startsWith('# ')).join(), `# ${title}`);
    assert.deepEqual(h.files.map(f => f.path).sort(), [`${dir}/${title}.md`, `${projects}/${project}.md`].sort());
    assert.equal(p.text, original);
  }
  await h.run(toAction, { title: ask, project: true, context: '@Communication', energy: 'high', date: '2024-02-20' });
  step(actions, ask, props('action', 'next', { project: full, context: ['@Communication'], energy: ['high'], due: '2024-02-20' }));
  await h.run(toWaiting, { title: reply, date: '2024-02-01' });
  step(waiting, reply, props('waiting', 'waiting', { project: full, due: '2024-02-01' }));
  h.prompts.length = 0;
  await h.run(/изменить дату/i, { date: '2024-02-08' });
  assert.doesNotMatch(h.prompts.slice(1).join(' '), /проект|от кого|адресат/i);
  step(waiting, reply, props('waiting', 'waiting', { project: full, due: '2024-02-08' }));
  await h.run(/снова мой шаг/i, { title: verify, context: '@Analysis' });
  const data = { project: full, context: ['@Analysis'] };
  step(actions, verify, props('action', 'next', data));
  await h.run(finish);
  step(closed, verify, props('action', 'done', { ...data, completed: today }));
});
check('QuickAdd 2.22.0: suggester(labels, items, placeholder, false)', async () => {
  const h = start(); await h.run(toAction);
  assert.ok(h.menus.length >= 2);
  for (const [placeholder, fuzzy] of h.menus) { assert.match(placeholder, /\S/); assert.equal(fuzzy, false); }
});
check('QuickAdd 2.22.0: inputPrompt изолирует черновики разных записей', async () => {
  async function scopes(h) {
    await h.run(toAction);
    assert.ok(h.inputs.some(([label]) => /^Контекст/.test(label)));
    return new Set(h.inputs.map(([label, placeholder, value, options]) => {
      assert.deepEqual([placeholder, value], [undefined, undefined], label);
      assert.match(options?.draftScopeId, /\S/, label);
      return options.draftScopeId;
    }));
  }
  const a = await scopes(start()), b = await scopes(setup(inbox, 'Второй лид', props('inbox', 'inbox')));
  assert.ok(a.isDisjointFrom(b), 'Общие черновики у двух записей');
});
check('Inbox → Waiting → снять дату контроля', async () => {
  const h = start(); await h.run(/Сделать ожиданием/, { date: today });
  expectFile(h, waiting, 'Лид', props('waiting', 'waiting', { due: today }));
  await h.run(/изменить дату/i); expectFile(h, waiting, 'Лид', props('waiting', 'waiting'));
});
check('Срок действия не становится датой контроля; закрытие Waiting напрямую', async () => {
  const h = setup(actions, 'Запрос', props('action', 'next', { due: '2024-02-14', energy: ['high'] }));
  await h.run(toWaiting, { title: 'Ответ' });
  expectFile(h, waiting, 'Ответ', props('waiting', 'waiting'));
  await h.run(finish);
  expectFile(h, closed, 'Ответ', props('waiting', 'done', { completed: today }));
});
check('Inbox → Someday → Action без необязательных полей', async () => {
  const h = start(); await h.run(/отлож|иде[ею]|someday/i);
  expectFile(h, someday, 'Лид', props('someday', 'someday'));
  await h.run(toAction, { title: 'Сверить' });
  expectFile(h, actions, 'Сверить', props('action', 'next'));
});
for (const done of [false, true]) check(`Toolbox: SQL без изменений из ${done ? 'закрытой серии' : 'Inbox'}`, async () => {
  const fm = done ? props('recurring', 'done', { completed: today, context: ['@Code'] }) : props('inbox', 'inbox');
  const h = setup(done ? closed : inbox, 'SQL', fm, `${source}\n\n${sql}\n`);
  await h.run(material, { section: /Toolbox/i, title: 'Выборка' });
  expectFile(h, toolbox, 'Выборка', props('reference'));
  assert.equal(h.file.body, `${source}\n\n${sql}\n`);
  if (done) assert.equal(h.prompts[0], 'Сохранить как материал');
});
for (const [type, completed] of [['action', '2024-02-30'], ['waiting', `[[${today}]]`], ['recurring', `[[${today}]]`]]) {
  check(`Архив → Toolbox: ${type} с completed=${completed} не переносится`, async () => {
    const h = setup(closed, 'Запись', props(type, 'done', { completed }));
    await h.unchanged(material, { section: /Toolbox/i });
  });
}
check('Documents создаётся только после подтверждения', async () => {
  const h = start(), section = /^Documents$/;
  await h.unchanged(material, { section, yes: false });
  await h.run(material, { section });
  expectFile(h, '80 Reference/Documents', 'Лид', props('reference'));
  assert.equal(h.file.parent.path, '80 Reference/Documents');
  assert.deepEqual(h.writes, ['mkdir', 'process', 'rename']);
});
check('Action → Waiting: строковый context блокирует запись', async () => {
  const h = setup(actions, 'Запрос', props('action', 'next', { context: '@Code' }));
  await h.unchanged(toWaiting); assert.match(h.notices.join(' '), /context|контекст/i);
});
check('Action с заполненным next вне схемы: отказ, а не потеря даты', async () => {
  const h = setup(actions, 'Запрос', props('action', 'next', { next: '2024-02-01' }));
  await h.unchanged(finish); assert.match(h.notices.join(' '), /next/);
});
check('Inbox → Project: конфликт разделов Контекст и Результат — отказ до записи', async () => {
  const h = setup(inbox, 'Лид', props('inbox', 'inbox'), `${source}\n## Контекст\nФакты\n## Результат\nВыводы\n`);
  await h.unchanged(/Сделать проектом/, { title: project });
  assert.match(h.notices.join(' '), /раздел|заголов|Контекст|Результат/i);
});
check('Action → Project: прежний проект остаётся ссылкой в тексте', async () => {
  const h = setup(actions, 'Перенос', props('action', 'next', { project: full }));
  h.add(projects, project, props('project', 'active'));
  await h.run(/выросла в проект/i);
  expectFile(h, projects, 'Перенос', props('project', 'active'));
  assert.ok(h.file.body.includes(short) || h.file.body.includes(full), 'Прежняя ссылка потеряна');
});
const hint = '> [!question]- Что изменилось на практике и для кого? Какие решения повлияли на результат? Какие ограничения остались?';
const result = `Результат (${today}): Перенос проверен\n\nЗа рамками: Выгрузка`;
const cancellation = `Причина отмены (${today}): Нет бюджета\n\nПолезные наработки: Выгрузка`;
check('Action → Project без унаследованного project → paused → active → done', async () => {
  const h = setup(actions, 'Проверка', props('action', 'next', { project: short }));
  h.add(projects, project, props('project', 'active'));
  const title = 'Пробный перенос';
  await h.run(/выросла в проект/i, { title });
  expectFile(h, projects, title, props('project', 'active'));
  assert.match(h.file.body, /## Ожидаемый результат[\s\S]*Перенести лиды/);
  await h.run(/приостановить/i); expectFile(h, projects, title, props('project', 'paused'));
  assert.match(h.file.body, /## Контекст[\s\S]*Заморозка[\s\S]*Бюджет одобрен/);
  await h.run(/возобновить/i); expectFile(h, projects, title, props('project', 'active'));
  await h.run(finish); expectFile(h, archive, title, props('project', 'done', { completed: today }));
  assert.ok(h.file.body.endsWith(`## Результат\n\n${hint}\n\n${result}\n`));
});
check('Someday → Project: область сохраняется, обе даты необязательны', async () => {
  const area = '[[70 Areas/Продажи]]';
  const h = setup(someday, 'Идея', props('someday', 'someday', { area }));
  h.add('70 Areas', 'Продажи', props('area'));
  await h.run(/Сделать проектом/, { title: project });
  expectFile(h, projects, project, props('project', 'active', { area }));
});
check('Срок проекта раньше начала — отказ до записи', async () => {
  const h = start();
  await h.unchanged(/Сделать проектом/, { start: '2024-02-01', date: today });
  assert.match(h.notices.join(' '), /раньше начала/i);
});
for (const [status, op, outcome, entry] of [['active', finish, 'done', result],
  ['paused', cancel, 'cancelled', cancellation]]) {
  check(`${status} → ${outcome}: запись после всего callout, перед прежним текстом и следующей секцией`, async () => {
    const prefix = `${source}\n\n## Результат\n\n${hint}\n> Уточнение\n>\n> Конец подсказки`;
    const rest = '\n\nПрежний результат\n\n## Архив\n[[Анализ]]\n';
    const crlf = text => text.replaceAll('\n', '\r\n');
    const h = setup(projects, project, props('project', status), prefix + rest);
    h.file.text = crlf(h.file.text);
    await h.run(op); expectFile(h, archive, project, props('project', outcome, { completed: today }));
    assert.equal(h.file.body, crlf(`${prefix}\n\n${entry}${rest}`));
  });
}
check('Отмена paused: подсказка в конце файла без перевода строки', async () => {
  const body = `${source}\n\n## Результат\n\n${hint}`;
  const h = setup(projects, project, props('project', 'paused'), body);
  await h.run(cancel);
  assert.equal(h.file.body.replace(/\n$/, ''), `${body}\n\n${cancellation}`);
});
check('Закрытие проекта: заголовок внутри %% не подменяет настоящий раздел', async () => {
  const comment = '%%\nЧерновик\n## Результат\nНе менять\n%%';
  const h = setup(projects, project, props('project', 'active'), `${source}\n\n${comment}\n\n## Результат\n\n## Архив\n`);
  await h.run(finish); expectFile(h, archive, project, props('project', 'done', { completed: today }));
  assert.ok(h.file.body.includes(comment));
  const visible = h.file.body.replace(comment, '').split(/^## Результат$/m);
  assert.equal(visible.length, 2);
  assert.match(visible[1].split(/^## Архив$/m)[0], /Перенос проверен/);
});
check('Отмена приостановленного проекта не равна выполнению', async () => {
  const h = plan(); await h.run(/приостановить/i); await h.run(cancel);
  expectFile(h, archive, project, props('project', 'cancelled', { completed: today }));
  assert.ok(h.file.body.includes('[[Анализ]]'));
  assert.match(h.file.body, /## Результат[\s\S]*Нет бюджета[\s\S]*Выгрузка/);
});
for (const [dir, type, status, link] of [[actions, 'action', 'next', short], [waiting, 'waiting', 'waiting', full],
  [actions, 'recurring', 'next', full]]) {
  check(`${type}: блокирует оба исхода, виден при паузе, не закрывается каскадно`, async () => {
    const h = plan(), name = 'Обязательство';
    const child = h.add(dir, name, props(type, status, { project: link, ...(type === 'recurring' && { next: '2030-01-01' }) }));
    const original = h.snapshot()[1];
    for (const op of [finish, cancel]) {
      await h.unchanged(op);
      assert.match([...h.notices, ...h.prompts].join(' '), /Обязательство|открыт|связан/i);
      h.prompts.length = h.notices.length = 0;
    }
    await h.run(/приостановить/i);
    assert.match([...h.notices, ...h.prompts].join(' '), /Обязательство/);
    expectFile(h, projects, project, props('project', 'paused'));
    assert.deepEqual([child.path, child.text], original);
  });
}
for (const [dir, type, status, link, op, outcome] of [[actions, 'action', 'next', short, finish, 'done'],
  [waiting, 'waiting', 'waiting', full, cancel, 'cancelled']]) {
  function withEditor() {
    const h = plan(); h.editorFile = h.add(dir, 'Шаг', props(type, status));
    h.editorText = h.editorFile.text;
    return h;
  }
  for (const late of [false, true]) check(`${outcome}: несохранённый project у ${type} ${late ? 'при подтверждении' : 'до запуска'}`, async () => {
    const h = withEditor(), child = h.editorFile;
    const draft = pack({ ...child.fm, project: link }, child.body);
    if (!late) h.editorText = draft;
    await h.unchanged(op, { confirm() { h.editorText = draft; } });
    assert.equal(h.editorText, draft);
  });
  check(`${outcome}: совпадающий с диском редактор ${type} не мешает закрытию`, async () => {
    const h = withEditor();
    await h.run(op); expectFile(h, archive, project, props('project', outcome, { completed: today }));
  });
}
check('_Запрос.md — обычное обязательство, блокирует завершение и отмену', async () => {
  const h = plan(); h.add(actions, '_Запрос', props('action', 'next', { project: short }));
  for (const op of [finish, cancel]) {
    h.notices.length = 0; await h.unchanged(op); assert.match(h.notices.join(' '), /_Запрос/);
  }
});
check('Страница раздела, чужой шаг и своё закрытое ожидание не блокируют проект', async () => {
  const h = plan();
  h.add(actions, '_Next Actions', props('action', 'next', { project: short }));
  h.add(projects, 'Другой проект', props('project', 'active'));
  h.add(actions, 'Чужой', props('action', 'next', { project: '[[Другой проект]]' }));
  h.add(closed, 'Ответ', props('waiting', 'done', { project: full, completed: today }));
  const others = h.snapshot().slice(1);
  await h.run(finish);
  expectFile(h, archive, project, props('project', 'done', { completed: today }));
  assert.deepEqual(h.snapshot().slice(1), others);
});
for (const [op, every, next, expected] of [[repeat, '1w', today, '2024-02-07'], ['rearm', '1w', today, '2024-02-07'],
  // Как в исходной команде Re-arm: одно выполнение — один интервал от next, не от сегодня.
  ['rearm', '7d', '2024-01-08', '2024-01-15'], ['rearm', '1m', today, '2024-02-29'],
  ['rearm', '1.5w', today, '2024-02-11']]) {
  check(`Повтор ${op}: ${next} + ${every} → ${expected}`, async () => {
    const h = review({ every, next }), body = h.file.body; await h.run(op);
    expectFile(h, actions, weekly, weeklyProps('next', { every, next: expected }));
    assert.equal(h.file.body, body); assert.equal(h.files.length, 1);
  });
}
check('Остановка всей серии — одна запись в архиве', async () => {
  const h = review(); await h.run(repeat); await h.run(stop);
  expectFile(h, closed, weekly, weeklyProps('done', { next: '2024-02-07', completed: today }));
  assert.equal(h.files.length, 1);
});
for (const bad of [{ every: '0d' }, { every: '1..5w' }, { next: '2024-02-30' }, { next: `[[${today}]]` }]) {
  check(`Некорректный повтор ${JSON.stringify(bad)}`, async () => {
    const h = review(bad); await h.unchanged('rearm'); assert.ok(h.notices.length);
  });
  check(`Остановка серии: отказ при ${JSON.stringify(bad)}`, async () => {
    await review(bad).unchanged(stop);
  });
  check(`Закрытая серия → Toolbox: отказ при ${JSON.stringify(bad)}`, async () => {
    const h = setup(closed, weekly, props('recurring', 'done', { completed: today, ...bad }));
    await h.unchanged(material, { section: /Toolbox/i });
  });
}
for (const [dir, name, fm, op] of [ ['Templates', 'Weekly Review', props('recurring', 'next'), 'rearm'],
  ['90 Journal', 'Чужая', props('inbox', 'inbox'), toAction], [archive, project, props('project', 'done'), cancel],
  [actions, '_Next Actions', props('action', 'next'), finish], [actions, 'Несовместимо', props('action', 'waiting'), finish],
  [closed, weekly, props('recurring', 'done'), 'rearm'], [actions, 'Шаг', props('action', 'next'), 'rearm'] ]) {
  check(`Вне области команды: ${dir}/${name}`, async () => {
    const h = setup(dir, name, fm); await h.unchanged(op); assert.ok(h.notices.length);
  });
}
check('Esc в меню и при запросе необязательной даты не равен пустой дате', async () => {
  await start().unchanged(null);
  await start().unchanged(toAction, { escape: /дат|срок|когда/i });
});
check('Esc при подтверждении: отклонённый Promise с MacroAbortError без записи', async () => {
  const h = plan(); let asked = false;
  await h.unchanged(cancel, { confirm() {
    asked = true; throw Object.assign(new Error('Esc'), { name: 'MacroAbortError' });
  } });
  assert.ok(asked); assert.deepEqual(h.notices, []);
});
check('Пустой адресат не создаёт Waiting', async () => {
  const h = start(); await h.unchanged(/ожидани/i, { who: '   ' });
  assert.match(h.prompts.join(' '), /от кого|кого жд|адресат/i);
});
check('Несуществующий день не становится сроком действия', async () => {
  const h = start(); await h.unchanged(toAction, { date: '2024-02-30' });
  assert.match(h.prompts.join(' '), /дат|срок|когда/i);
});
check('«Нет» при отмене проекта и остановке серии', async () => {
  for (const [h, op] of [[plan(), cancel], [review(), stop]]) {
    let asked = false; await h.unchanged(op, { yes: false, confirm: () => { asked = true; } }); assert.ok(asked);
  }
});
check('Коллизия пути до записи: оба файла нетронуты', async () => {
  const h = start(); h.add(actions, 'Проверить', props('action', 'next'));
  await h.unchanged(toAction, { title: 'Проверить' }); assert.ok(h.notices.length);
});
check('Пока шёл диалог, путь заняли: чужой файл не заменяется', async () => {
  const h = start(), before = h.snapshot();
  await h.run(toAction, { title: 'Шаг', confirm() {
    const other = h.add(actions, 'Шаг', props('action', 'next'), 'Чужой текст');
    before.push([other.path, other.text]);
  } });
  assert.equal(before.length, 2); assert.deepEqual(h.snapshot(), before); assert.deepEqual(h.writes, []);
  assert.match(h.notices.join(' '), /занято/i);
});
check('Несохранённый текст в редакторе блокирует запись', async () => {
  const h = plan(); h.editorText = h.file.text + 'Черновик';
  await h.unchanged(cancel); assert.match(h.notices.join(' '), /несохран/i);
});
check('Изменение источника во время подтверждения не затирается', async () => {
  const h = plan(), before = h.snapshot(); before[0][1] += 'Правка';
  await h.run(cancel, { confirm() { h.file.text += 'Правка'; h.file.stat.mtime++; } });
  assert.deepEqual(h.snapshot(), before); assert.deepEqual(h.writes, []); assert.ok(h.notices.length);
});
check('Сбой второй операции: данные сохранены, сообщено фактическое состояние', async () => {
  const h = start(); h.failAt = 2;
  await h.run(toAction, { title: 'Проверить' });
  assert.deepEqual(h.writes, ['process', 'rename']); assert.equal(h.files.length, 1);
  expectFile(h, inbox, 'Лид', props('action', 'next'));
  const message = h.notices.join(' ');
  assert.match(message, /Сбой диска/);
  assert.ok(message.includes(`${inbox}/Лид.md: новый текст`));
  assert.ok(message.includes(`${actions}/Проверить.md: нет файла`));
  assert.match(message, /проверьте/i);
});
