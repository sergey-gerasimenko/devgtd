const LOCK = Symbol.for("devgtd.quickadd.busy");
const CANCEL = Symbol("отмена");
const REVIEWS = "90 Journal/Reviews", DOCUMENTS = "80 Reference/Documents";
const folders = {
  Reference: "80 Reference", "Dev Analysis": "80 Reference/Analysis", TDR: "80 Reference/Decisions",
  Guide: "80 Reference/Guides", Toolbox: "80 Reference/Toolbox", Meeting: "90 Journal/Meetings",
  Sprint: "90 Journal/Sprints", "Quarterly Review": REVIEWS, "Half-year Review": REVIEWS,
};
const sources = { project: "30 Projects", area: "70 Areas", journal: REVIEWS };

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

function calendar(value) {
  if (value instanceof Date && Number.isFinite(+value)) value = value.toISOString().slice(0, 10);
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return parsed.getUTCFullYear() > 0 && parsed.toISOString().slice(0, 10) === value ? value : null;
}

const samePeriod = (a, b) => a.start === b.start && a.due === b.due;
const disjoint = (a, b) => a.due < b.start || b.due < a.start;
const link = note => `[[${note.path.slice(0, -3)}]]`;

function isQuarter(body) {
  if (body.includes("![[_bases/Quarter Sprints.base#Спринты периода]]")) return true;
  return !/^## Источники[ \t]*$/m.test(body) &&
    /^## (Спринты периода|Результаты и влияние)[ \t]*$/m.test(body);
}

function render(text, replacements) {
  // Один проход: введённое название и пути внутри ссылок не являются шаблоном.
  const missing = new Set(Object.keys(replacements));
  const result = text.replace(/{{title}}|{{DATE:YYYY-MM-DD}}|^(?:project:|area:|start:|due:|## Источники)[ \t]*$/gm, token => {
    const key = token.trimEnd();
    missing.delete(key);
    return replacements[key] ?? token;
  });
  check(!missing.size, `В шаблоне не найдены: ${[...missing].join(", ")}.`);
  return result;
}

module.exports = async ({ app, obsidian, quickAddApi: api }, settings) => {
  const template = settings?.template;
  const tell = message => new obsidian.Notice(`GTD: ${message}`, 15000);
  if (typeof template !== "string" || !Object.hasOwn(folders, template)) return void tell("Неизвестный шаблон создания.");
  if (app[LOCK]) return void tell("Другая операция GTD ещё выполняется.");
  const { vault, workspace } = app;
  const occupied = async path => !!vault.getAbstractFileByPath(path) || !!vault.getAbstractFileByPathInsensitive?.(path) ||
    await vault.adapter.exists(path);

  async function input(label, initial) {
    const answer = await api.inputPrompt(label, undefined, initial, {
      draftScopeId: `gtd:create:${template}`, optional: false,
    });
    if (answer == null) throw CANCEL;
    check(answer.trim(), `Заполните поле «${label}».`);
    return answer.trim();
  }
  async function date(label, initial) {
    const value = await input(`${label} (ГГГГ-ММ-ДД)`, initial);
    check(calendar(value), `Неверная календарная дата: ${label}.`);
    return value;
  }
  async function choose(label, options) {
    const keys = Object.keys(options);
    const answer = await api.suggester(Object.values(options), keys, label, false);
    if (answer == null) throw CANCEL;
    check(keys.includes(answer), "Неизвестный вариант выбора.");
    return answer;
  }
  async function readSource(kind, path) {
    const file = vault.getFileByPath(path);
    if (!file) return null;
    const text = await vault.read(file);
    const info = obsidian.getFrontMatterInfo(text);
    if (!info.exists || file.path !== path) return null;
    let fm;
    try { fm = obsidian.parseYaml(info.frontmatter); }
    catch { return null; }
    const single = value => Array.isArray(value) && value.length === 1 ? value[0] : null;
    if (single(fm?.type) !== kind) return null;
    if (kind === "journal") {
      const start = calendar(fm.start), due = calendar(fm.due);
      if (!start || !due || start > due) return null;
      return { path, start, due, quarter: isQuarter(text.slice(info.contentStart)) };
    }
    const valid = kind === "area" ? (fm.status ?? "") === "" :
      ["active", "paused"].includes(single(fm.status)) && (fm.completed ?? "") === "";
    return valid ? { path } : null;
  }
  async function candidates(kind, period) {
    const notes = [];
    const paths = vault.getMarkdownFiles().map(file => file.path)
      .filter(path => path.slice(0, path.lastIndexOf("/")) === sources[kind]).sort();
    for (const path of paths) {
      const note = await readSource(kind, path);
      if (!note) continue;
      if (period) {
        check(!samePeriod(note, period), `Обзор за этот период уже существует: ${path}.`);
        if (!note.quarter || note.start < period.start || note.due > period.due || path === period.target) continue;
      }
      if (!/[#|\[\]\r\n]|\/\.|\/_(Projects|Areas)\.md$/.test(path)) notes.push(note);
    }
    return notes;
  }
  async function chooseNote(label, notes) {
    const path = await choose(label, Object.fromEntries(notes.map(n => [n.path, n.path.slice(0, -3)])));
    return notes.find(n => n.path === path);
  }

  app[LOCK] = true;
  let created;
  try {
    const path = `Templates/${template}.md`;
    const file = vault.getFileByPath(path);
    check(file, `Не найден шаблон: ${path}.`);
    const text = await vault.read(file);
    const meeting = template === "Meeting";
    const name = await input(meeting ? "Тема встречи" : "Название");
    check(!/^\.|[. ]$|[\\/:*?"<>|#^\[\]\x00-\x1f]|\.md$/i.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name),
      "Недопустимое название. Введите имя заметки без пути и расширения.");
    const title = meeting ? `${await date("Дата встречи", today())} — ${name}` : name;
    let folder = folders[template];
    if (template === "Reference") folder += "/" + await choose("Раздел справочника", {
      Company: "Company", Unit: "Unit", Team: "Team", Documents: "Documents",
    });
    const target = `${folder}/${title}.md`;
    const values = template === "Toolbox" ? {} : { "{{title}}": name };
    let review, selected = [];
    if (template === "Sprint" || folder === REVIEWS) {
      const start = await date("Начало периода"), due = await date("Конец периода включительно");
      check(due >= start, "Конец периода не может быть раньше начала.");
      values["start:"] = `start: ${start}`;
      values["due:"] = `due: ${due}`;
      if (folder === REVIEWS) review = { start, due, target };
      if (template === "Half-year Review") {
        const quarters = await candidates("journal", review);
        const options = quarters.filter(a => quarters.some(b => disjoint(a, b)));
        check(options.length, `В ${REVIEWS} нужны два квартальных обзора с непересекающимися периодами целиком внутри ${start} — ${due}.`);
        const first = await chooseNote("Первый квартальный обзор", options);
        const second = await chooseNote("Второй квартальный обзор", options.filter(n => disjoint(first, n)));
        selected = [first, second];
        const eol = text.includes("\r\n") ? "\r\n" : "\n";
        values["## Источники"] = ["## Источники", "", ...selected.map(n => `- ${link(n)}`)].join(eol);
      }
    } else {
      const kind = await choose("Связь", { none: "Без связи", project: "Выбрать проект", area: "Выбрать область" });
      values["project:"] = "project:";
      values["area:"] = "area:";
      if (kind !== "none") {
        const options = await candidates(kind);
        check(options.length, `Нет подходящих записей в ${sources[kind]}.`);
        const note = await chooseNote("Выберите запись", options);
        check(await readSource(kind, note.path), `Выбранная запись изменилась или недоступна: ${note.path}.`);
        values[`${kind}:`] = `${kind}: ${JSON.stringify(link(note))}`;
      }
      values["{{DATE:YYYY-MM-DD}}"] = today();
    }
    const content = render(text, values);
    check(!await occupied(target), `Имя занято: ${target}.`);
    if (!vault.getFolderByPath(folder)) {
      check(folder === DOCUMENTS && vault.getFolderByPath("80 Reference") && !await occupied(folder), `Нет доступной папки: ${folder}.`);
      await vault.createFolder(folder);
      check(!await occupied(target), `Имя занято: ${target}.`);
    }
    if (review) {
      const current = await candidates("journal", review);
      for (const note of selected) check(current.some(n => n.path === note.path && samePeriod(n, note)),
        `Квартальный обзор изменился или недоступен: ${note.path}.`);
    }
    created = await vault.create(target, content);
    await workspace.getLeaf("tab").openFile(created, { active: true, state: { mode: "source" } });
  } catch (error) {
    if (error === CANCEL || error?.name === "MacroAbortError") return;
    const message = created ? `Запись создана, но не открыта: ${created.path}.` : "Создание прервано.";
    tell(`${message} ${error?.message || "Проверьте данные и доступ к файлу."}`);
  } finally { delete app[LOCK]; }
};
