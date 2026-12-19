'use strict';
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const create = require('../_scripts/create.js');

const today = '2026-01-15', name = 'Сверка', none = 'Без связи';
beforeEach(t => t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 15, 12).getTime() }));
const documents = '80 Reference/Documents', reviews = '90 Journal/Reviews';
const project = '30 Projects/Запуск', area = '70 Areas/Поддержка';
const q1 = `${reviews}/2024 Q1`, q2 = `${reviews}/2024 Q2`;
const templateText = name => readFileSync(join(__dirname, '../Templates', `${name}.md`), 'utf8').replaceAll('\r\n', '\n');

// JSON вместо YAML только у вымышленных кандидатов. Результат проверяем как Markdown.
const note = (type, props = {}, body = '') => `---\n${JSON.stringify({ type: [type], ...props })}\n---\n${body}`;
const quarter = (start, due) => note('journal', { start, due }, '## Спринты периода');
const quarters = { [q1]: quarter('2024-01-01', '2024-03-31'), [q2]: quarter('2024-04-01', '2024-06-30') };
async function run(template, answers, notes = {}, optionalChoices = []) {
  const source = templateText(template);
  const files = Object.entries({ ...notes, [`Templates/${template}`]: source }).map(([p, text]) => ({ path: `${p}.md`, text }));
  const find = path => files.find(f => f.path === path);
  const events = [], notices = [], defaults = [], menus = [];
  const vault = {
    getMarkdownFiles: () => files, getFileByPath: find, read: f => f.text,
    getAbstractFileByPath: find, getAbstractFileByPathInsensitive: p => files.find(f => f.path.toLowerCase() === p.toLowerCase()),
    adapter: { exists: p => !!find(p) }, getFolderByPath: p => p === documents ? null : { path: p },
    createFolder: p => events.push(['mkdir', p]),
    create(path, text) { events.push(['create', path]); const file = { path, text }; files.push(file); return file; },
  };
  const workspace = { getLeaf: tab => ({ openFile: (file, options) => events.push(['open', tab, file.path, options]) }) };
  const obsidian = {
    Notice: class { constructor(message) { notices.push(message); } }, parseYaml: JSON.parse,
    getFrontMatterInfo(text) {
      const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
      return { exists: !!m, frontmatter: m?.[1], contentStart: m?.[0].length };
    },
  };
  // Отказ возможен как до выбора источников, так и после него.
  const replies = answers.concat(optionalChoices);
  let step = 0;
  const quickAddApi = {
    inputPrompt(label, placeholder, initial) { defaults.push(initial); return answers[step++]; },
    suggester(labels, items) { menus.push(labels); return items[labels.indexOf(replies[step++])]; },
  };
  await create({ app: { vault, workspace }, obsidian, quickAddApi }, { template });
  assert.ok(step >= answers.length && step <= replies.length, `Число диалогов: ${step}; ${notices}`);
  return { events, notices, defaults, menus, source, find };
}

function created(h, folder, filename, properties, sources = '', title = filename) {
  const path = `${folder}/${filename}.md`;
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.events, [
    ...(folder === documents ? [['mkdir', documents]] : []), ['create', path],
    ['open', 'tab', path, { active: true, state: { mode: 'source' } }],
  ]);
  const text = h.find(path).text;
  const body = h.source.split('\n---\n')[1].replace('{{title}}', title).replace('## Источники', `## Источники${sources}`);
  const header = `---\n${properties}\n---\n`;
  assert.equal(text, header + body);
  assert.doesNotMatch(text, /{{.*?}}/);
  return text.slice(header.length);
}
function unchanged(h, error) {
  assert.deepEqual(h.events, []);
  if (error) assert.match(h.notices.join('\n'), error);
  else assert.deepEqual(h.notices, []);
}
function refused(h) {
  unchanged(h, /\S/);
  assert.doesNotMatch(h.notices.join('\n'), /is not a function|Cannot read|is not defined/i);
}

for (const [template, folder, choices, projectLink = '', areaLink = ''] of [
  ...['Company', 'Unit', 'Team', 'Documents'].map(section => ['Reference', `80 Reference/${section}`, [section, none]]),
  ['Dev Analysis', '80 Reference/Analysis', ['Выбрать проект', project], project],
  ['TDR', '80 Reference/Decisions', ['Выбрать область', area], '', area],
  ['Guide', '80 Reference/Guides', [none]],
  ['Toolbox', '80 Reference/Toolbox', [none]],
  ['Meeting', '90 Journal/Meetings', ['2024-02-29', 'Выбрать проект', project], project],
]) test(`${template} → ${folder}`, async () => {
  const h = await run(template, [name, ...choices], {
    [project]: note('project', { status: ['paused'] }), [area]: note('area'),
    '30 Projects/Закрыт': note('project', { status: ['active'], completed: today }),
  });
  const meeting = template === 'Meeting', type = meeting ? 'meeting' : 'reference';
  if (meeting) assert.equal(h.defaults[1], today);
  if (projectLink || areaLink) assert.deepEqual(h.menus.at(-1), [projectLink || areaLink]);
  const link = path => path && ` "[[${path}]]"`;
  const body = created(h, folder, meeting ? `${choices[0]} — ${name}` : name,
    `type:\n  - ${type}\ncreated: ${today}\nproject:${link(projectLink)}\narea:${link(areaLink)}\ntags:\n  - gtd\n  - type/${type}`, '', name);
  if (meeting) {
    assert.deepEqual(body.match(/^# .*$/gm), [`# ${name}`]);
    assert.ok(!body.includes(choices[0]), 'Дата встречи должна быть только в имени файла');
  }
  if (template === 'Toolbox') assert.equal(body.trim(), '');
});

const journal = (start, due) => `type:\n  - journal\nstart: ${start}\ndue: ${due}\ntags:\n  - gtd\n  - journal`;
test('Sprint: один день включительно', async () => {
  const day = '2024-02-29';
  created(await run('Sprint', [name, day, day]), '90 Journal/Sprints', name, journal(day, day));
});
test('Quarterly Review: границы и список спринтов через Bases', async () => {
  const h = await run('Quarterly Review', [name, '2024-01-01', '2024-03-31']);
  assert.ok(created(h, reviews, name, journal('2024-01-01', '2024-03-31')).includes('![[_bases/Quarter Sprints.base#Спринты периода]]'));
});
const half = [name, '2024-01-01', '2024-06-30'];
const outside = `${reviews}/2024 Q3`, overlap = `${reviews}/Другой период`;
const q3 = quarter('2024-07-01', '2024-09-30');
test('Half-year Review: ссылки в порядке выбора Q2 → Q1', async () => {
  const h = await run('Half-year Review', [...half, q2, q1], quarters);
  assert.deepEqual(h.menus[1], [q1]);
  created(h, reviews, name, journal('2024-01-01', '2024-06-30'), `\n\n- [[${q2}]]\n- [[${q1}]]`);
});
test('Half-year Review: квартал с разделом «Источники» доступен, полугодовой обзор — нет', async () => {
  const body = template => templateText(template).split('\n---\n')[1];
  const h = await run('Half-year Review', [...half, q2, q1], {
    [q1]: note('journal', { start: '2024-01-01', due: '2024-03-31' }, `${body('Quarterly Review')}\n\n## Источники`),
    [q2]: quarters[q2],
    [`${reviews}/Полугодие`]: note('journal', { start: '2024-01-01', due: '2024-02-29' }, body('Half-year Review')),
  });
  assert.deepEqual(h.menus[0].toSorted(), [q1, q2]);
  assert.deepEqual(h.menus[1], [q1]);
  created(h, reviews, name, journal('2024-01-01', '2024-06-30'), `\n\n- [[${q2}]]\n- [[${q1}]]`);
});
test('Half-year Review: только корректные кварталы внутри H1', async () => {
  const h = await run('Half-year Review', [...half, q2, q1], {
    ...quarters, [outside]: q3,
    [`${reviews}/До начала`]: quarter('2023-12-31', '2024-02-29'),
    [`${reviews}/После конца`]: quarter('2024-05-01', '2024-07-01'),
    [`${reviews}/Без start`]: quarter(undefined, '2024-03-31'),
    [`${reviews}/Без due`]: quarter('2024-04-01', undefined),
    [`${reviews}/Битый start`]: quarter('2024-02-30', '2024-03-31'),
    [`${reviews}/Битый due`]: quarter('2024-04-01', '2024-04-31'),
    [`${reviews}/Наоборот`]: quarter('2024-03-31', '2024-01-01'),
    [`${reviews}/Не квартал`]: note('journal', { start: '2024-01-01', due: '2024-05-31' }, '## Источники'),
  });
  assert.deepEqual(h.menus[0].toSorted(), [q1, q2]);
  assert.deepEqual(h.menus[1], [q1]);
  assert.deepEqual(h.notices, []);
});
test('Half-year Review: после выбора Q1 исключить пересекающийся период из второго меню', async () => {
  const h = await run('Half-year Review', [...half, q1, q2], {
    ...quarters, [overlap]: quarter('2024-02-01', '2024-03-31'),
  });
  assert.ok(h.menus[0].includes(overlap));
  assert.deepEqual(h.menus[1], [q2]);
  created(h, reviews, name, journal('2024-01-01', '2024-06-30'), `\n\n- [[${q1}]]\n- [[${q2}]]`);
});
test('Half-year Review: одного квартала недостаточно', async () => {
  refused(await run('Half-year Review', half, { [q1]: quarters[q1] }, [q1]));
});
test('Half-year Review: Q1 и чужой Q3 не образуют пару для H1', async () => {
  refused(await run('Half-year Review', half, { [q1]: quarters[q1], [outside]: q3 }, [q1, outside]));
});
test('Half-year Review: отказ, если у двух периодов общий граничный день', async () => {
  refused(await run('Half-year Review', half, {
    [q1]: quarters[q1], [overlap]: quarter('2024-03-31', '2024-06-30'),
  }, [q1, overlap]));
});
for (const [template, due, choices] of [
  ['Quarterly Review', '2024-03-31', []], ['Half-year Review', '2024-06-30', [q1, q2]],
]) test(`${template}: journal с теми же датами под другим именем уже есть в Reviews`, async () => {
  const start = '2024-01-01', path = `${reviews}/Старое название`;
  const existing = note('journal', { start, due }, 'Сохранённые итоги');
  const h = await run(template, [name, start, due], { ...(choices.length ? quarters : {}), [path]: existing }, choices);
  refused(h);
  assert.equal(h.find(`${path}.md`).text, existing);
});

for (const [template, dates, error] of [
  ['Sprint', [''], /Заполните поле/],
  ['Quarterly Review', [today, '  '], /Заполните поле/],
  ['Half-year Review', [today, '2026-01-14'], /раньше начала/],
  ['Sprint', ['2025-02-29'], /календарная дата/],
  ['Quarterly Review', [today, '2026-04-31'], /календарная дата/],
  ['Meeting', ['2026-1-01'], /календарная дата/],
]) test(`${template}: отклонить ${JSON.stringify(dates)}`, async () => {
  unchanged(await run(template, [name, ...dates]), error);
});

test('Отмена ввода и выбора не создаёт ни файла, ни папки', async () => {
  unchanged(await run('Meeting', [name, null]));
  unchanged(await run('Reference', [name, 'Documents', null]));
  unchanged(await run('Half-year Review', [...half, q1, null], quarters));
});
test('Коллизия, в том числе без учёта регистра: не перезаписывать и не открывать', async () => {
  for (const title of [name, name.toLowerCase()]) {
    const path = `80 Reference/Guides/${title}`;
    const h = await run('Guide', [name, none], { [path]: 'Исходный текст' });
    unchanged(h, /Имя занято/);
    assert.equal(h.find(`${path}.md`).text, 'Исходный текст');
  }
});
