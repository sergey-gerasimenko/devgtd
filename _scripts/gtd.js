const LOCK = Symbol.for("devgtd.quickadd.busy");
const CANCEL = Symbol("отмена");
const ACTIONS = "20 Next Actions", PROJECTS = "30 Projects", WAITING = "40 Waiting";
const ARCHIVE = "100 Completed/Actions", CLOSED = "100 Completed/Projects";
const DOCUMENTS = "80 Reference/Documents";
const folders = {
  inbox: "10 Inbox", action: ACTIONS, recurring: ACTIONS, project: PROJECTS,
  waiting: WAITING, someday: "50 Someday Maybe", area: "70 Areas",
};
const initial = { inbox: "inbox", action: "next", recurring: "next", project: "active", waiting: "waiting", someday: "someday" };
const fields = {
  inbox: "", action: "project area context energy due completed",
  waiting: "project area waiting_on due completed", project: "area start due completed",
  recurring: "project area context energy every next completed", weekly: "context energy every next completed",
  someday: "area", reference: "project area",
};
const specific = new Set(Object.values(fields).join(" ").split(" ").filter(Boolean));
const standard = new Set(["type", "status", "created", "tags", ...specific]);
const service = new Set(["gtd", ...Object.keys(folders).concat("agenda", "reference").map(t => `type/${t}`)]);
const menu = {
  inbox: { action: "Сделать действием", project: "Сделать проектом", waiting: "Сделать ожиданием",
    someday: "Сделать отложенной идеей", reference: "Сделать справочным материалом" },
  someday: { action: "Сделать действием", project: "Сделать проектом" },
  action: { waiting: "Жду ответа", project: "Работа выросла в проект", done: "Завершить" },
  waiting: { action: "Снова мой шаг", control: "Изменить дату контроля", done: "Завершить" },
  active: { paused: "Приостановить", done: "Завершить", cancelled: "Отменить проект" },
  paused: { active: "Возобновить", cancelled: "Отменить проект" },
  recurring: { rearm: "Выполнить повтор (Recurring → Re-arm)", stop: "Остановить серию" },
  done: { reference: "Сохранить как материал" },
};
const sections = {
  Company: "Company", Unit: "Unit", Team: "Team", Documents: "Documents",
  Analysis: "Dev Analysis → Analysis", Decisions: "TDR → Decisions", Guides: "Guide → Guides", Toolbox: "Toolbox",
};

function check(ok, message) {
  if (!ok) throw new Error(message);
}
const parent = path => path.slice(0, path.lastIndexOf("/"));
const stem = path => path.slice(path.lastIndexOf("/") + 1, -3);
const pages = new Set([
  "10 Inbox/_Inbox.md", "20 Next Actions/_Next Actions.md", "30 Projects/_Projects.md",
  "40 Waiting/_Waiting.md", "50 Someday Maybe/_Someday Maybe.md", "70 Areas/_Areas.md",
  "80 Reference/_Reference.md", "100 Completed/_Completed.md",
]);
const notePath = path => path.endsWith(".md") && !!stem(path) && !stem(path).startsWith(".") && !pages.has(path);
const filled = value => value != null && value !== "";

function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
}

function calendar(value, key) {
  const error = `Неверная дата (${key}). Нужна календарная дата ГГГГ-ММ-ДД.`;
  check(typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value), error);
  const date = new Date(`${value}T00:00:00Z`);
  check(date.getUTCFullYear() > 0 && date.toISOString().slice(0, 10) === value, error);
  return date;
}

function recurrenceInterval(every) {
  const aliases = { daily: "1d", weekly: "1w", monthly: "1m", yearly: "1y", annually: "1y" };
  const raw = typeof every === "string" ? every.trim().toLowerCase() : "";
  const interval = /^(\d*\.?\d+)\s*([dwmy])$/.exec(aliases[raw] || raw);
  check(interval, "Проверьте every: нужен интервал, например 7d, 2w, 1m или yearly.");
  const [, amount, unit] = interval;
  // Как в прежнем Moment.add: округляем после перевода недель в дни, лет в месяцы.
  const count = Math.round(Number(amount) * (unit === "w" ? 7 : unit === "y" ? 12 : 1));
  check(Number.isFinite(count) && count > 0, "Интервал every должен быть положительным после округления.");
  return { count, unit };
}

function rearm({ next, every }) {
  const date = calendar(next, "next");
  const { count, unit } = recurrenceInterval(every);
  if (unit === "d" || unit === "w") date.setUTCDate(date.getUTCDate() + count);
  else {
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + count + 1, 0);
    date.setUTCDate(Math.min(day, date.getUTCDate()));
  }
  check(date.getUTCFullYear() <= 9999, "Интервал every не даёт допустимой следующей даты.");
  return date.toISOString().slice(0, 10);
}

function one(value, key) {
  check(Array.isArray(value) && value.length === 1 && typeof value[0] === "string",
    `Проверьте ${key}: нужен список с одним значением.`);
  return value[0];
}

function sourceState(path, fm) {
  const type = one(fm.type, "type"), status = one(fm.status, "status");
  const archived = parent(path) === ARCHIVE && ["action", "waiting", "recurring"].includes(type) && status === "done";
  check(archived || (Object.hasOwn(initial, type) && parent(path) === folders[type] &&
    (status === initial[type] || (type === "project" && status === "paused"))),
    `Несовместимые папка, type или status: ${path} (${type}, ${status}).`);
  const allowed = fields[type].split(" ");
  for (const key of specific) {
    const value = fm[key];
    if (!filled(value) || (Array.isArray(value) && !value.length)) continue;
    check(allowed.includes(key), `Поле ${key} заполнено, но не входит в схему ${type}. Сохраните его значение вручную.`);
  }
  check(archived || !filled(fm.completed), "У открытой записи заполнено completed.");
  check(!filled(fm.project) || !filled(fm.area), "Проверьте project и area: допустима одна связь.");
  for (const key of ["created", "due", "start", "completed"]) if (filled(fm[key])) calendar(fm[key], key);
  if (type === "recurring") {
    if (filled(fm.next)) calendar(fm.next, "next");
    if (filled(fm.every)) recurrenceInterval(fm.every);
  }
  for (const key of ["context", "energy"]) {
    if (!(key in fm)) continue;
    check(Array.isArray(fm[key]) && fm[key].every(item => typeof item === "string" && item.trim()),
      `Проверьте ${key}: нужен список непустых строк или [].`);
  }
  if (filled(fm.waiting_on)) check(typeof fm.waiting_on === "string" && fm.waiting_on.trim(),
    "Проверьте waiting_on: адресат должен быть строкой.");
  return { type, status, choices: menu[archived ? "done" : type === "project" ? status : type] };
}

function properties(fm, type, status, values, date) {
  // У Weekly Review нет отличительного тега, но отсутствуют оба ключа связи.
  const weekly = type === "recurring" && !("project" in fm) && !("area" in fm);
  const out = { type: [type] };
  if (status) out.status = [status];
  out.created = fm.created || date;
  for (const key of fields[weekly ? "weekly" : type].split(" ").filter(Boolean)) {
    const value = values[key];
    if (key === "energy" || key === "context") out[key] = value ?? [];
    else out[key] = filled(value) ? value : null;
  }
  if (type === "waiting" && status === "waiting")
    check(typeof out.waiting_on === "string" && out.waiting_on.trim(), "У ожидания не указан адресат waiting_on.");
  for (const key of ["start", "due"]) if (filled(out[key])) calendar(out[key], key);
  const tags = typeof fm.tags === "string" ? [fm.tags] : fm.tags ?? [];
  check(Array.isArray(tags) && tags.every(t => typeof t === "string"), "Проверьте список тегов tags.");
  out.tags = ["gtd", `type/${type}`, ...tags.filter(t => !service.has(t))];
  const custom = Object.entries(fm).filter(([key]) => !standard.has(key));
  return { ...out, ...Object.fromEntries(custom) };
}

function parse(obsidian, text, path, optional = false) {
  const info = obsidian.getFrontMatterInfo(text);
  if (!info.exists && optional) return {};
  check(info.exists, `Не найдены свойства YAML: ${path}.`);
  let fm;
  try { fm = obsidian.parseYaml(info.frontmatter); }
  catch { throw new Error(`Не удалось разобрать YAML: ${path}.`); }
  check(fm && typeof fm === "object" && !Array.isArray(fm), `Проверьте свойства: ${path}.`);
  return fm;
}

function sameYaml(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && +a === +b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameYaml(a[k], b[k]));
}

function protectComments(obsidian, yaml, fm) {
  // В комментарии добавленный символ невидим для YAML; в строке или ссылке меняет значение.
  for (const { index } of yaml.matchAll(/#/g)) {
    const marked = yaml.slice(0, index + 1) + "x" + yaml.slice(index + 1);
    check(!sameYaml(obsidian.parseYaml(marked), fm),
      "В свойствах есть комментарий YAML. Перенесите его в текст заметки, иначе он потеряется при записи.");
  }
}

function render(obsidian, before, properties, body, eol) {
  // У последнего многострочного значения могут быть значимые пробелы и переводы строк.
  const yaml = obsidian.stringifyYaml(properties).replace(/\r?\n$/, "")
    .replace(/^(\w+): (?:null)?$/gm, (line, key) => standard.has(key) ? `${key}:` : line);
  const header = before.slice(0, obsidian.getFrontMatterInfo(before).contentStart);
  const separator = header.slice(header.lastIndexOf("---") + 3);
  const text = `---${eol}${yaml.replace(/\r?\n/g, eol)}${eol}---${separator || (body ? eol : "")}${body}`;
  check(sameYaml(obsidian.parseYaml(obsidian.getFrontMatterInfo(text).frontmatter), properties),
    "Не удалось сохранить значения YAML без изменений. Проверьте свойства.");
  return text;
}

function projectBody(name, outcome, context, eol) {
  const parts = [`# ${name}`, "## Ожидаемый результат", "> [!question]- По каким признакам пойму, что работа завершена?",
    outcome, "## Контекст", context, "## Открытые вопросы"];
  for (const title of ["Следующие действия", "Ожидания", "Материалы", "История встреч"])
    parts.push(`## ${title}`, `![[_bases/Project Actions.base#${title}]]`);
  parts.push("## Результат", "> [!question]- Что изменилось на практике и для кого? Какие решения повлияли на результат? Какие ограничения остались?");
  const body = eol + parts.filter(Boolean).join(eol + eol) + eol;
  const positions = projectSections(body);
  for (const title of ["Контекст", "Результат"])
    check(positions[title] != null, `Не удалось выделить раздел «${title}». Проверьте блоки кода в исходнике.`);
  return body;
}

function projectSections(body) {
  const positions = {};
  let fence, commentEnd;
  for (const line of body.matchAll(/^[^\n]*/gm)) {
    const text = line[0].trimEnd();
    if (fence) {
      if (text.trimStart().startsWith(fence) && /^ {0,3}(`+|~+)$/.test(text)) fence = null;
      continue;
    }
    if (!commentEnd) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
      if (fence || /^(?: {4}| {0,3}\t)/.test(text)) continue;
    }
    // Вне ограждений пропускаем строчный код; вложенные и смешанные комментарии неоднозначны.
    for (const [marker] of text.matchAll(/(`+).*?\1|%%|<!--|-->/g)) {
      if (marker.startsWith("`")) continue;
      if (marker === commentEnd) commentEnd = null;
      else {
        check(!commentEnd && marker !== "-->", "Неоднозначные границы комментария в проекте.");
        commentEnd = marker === "%%" ? "%%" : "-->";
      }
    }
    if (commentEnd) continue;
    const title = /^ {0,3}##[ \t]+(Контекст|Результат)(?:[ \t]+#+)?$/.exec(text)?.[1];
    if (!title) continue;
    check(positions[title] == null, `Несколько разделов «${title}». Переименуйте дублирующий заголовок в исходнике.`);
    positions[title] = line.index + text.length;
  }
  check(!fence, "В проекте не закрыт блок кода.");
  check(!commentEnd, `В проекте не закрыт комментарий. Ожидается ${commentEnd}.`);
  return positions;
}

function insert(body, title, entry, eol) {
  let position = projectSections(body)[title];
  const gap = eol + eol;
  if (position == null) return body + gap + `## ${title}` + gap + entry + eol;
  if (title === "Результат") {
    const hint = /^(?:[ \t]*\r?\n)+ {0,3}>[ \t]*\[!question\]-(?=[ \t]|\r?\n|$)[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/.exec(body.slice(position));
    if (hint) {
      position += hint[0].length;
      if (/^\r?\n[ \t]*[^ \t\r\n]/.test(body.slice(position))) entry += eol;
    }
  }
  return body.slice(0, position) + gap + entry + body.slice(position);
}

function resolve(app, value, path) {
  const match = typeof value === "string" && /^\[\[([^|#\[\]\r\n]+)((?:[#|][^\[\]\r\n]*)?)\]\]$/.exec(value);
  check(match, `Проверьте ссылку в свойствах ${path}: нужна одна ссылка [[…]].`);
  const [, link, suffix] = match;
  const dest = app.metadataCache.getFirstLinkpathDest(link, path);
  const exact = app.vault.getFileByPath(link.endsWith(".md") ? link : `${link}.md`);
  check(!exact || !dest || exact === dest, `Неоднозначная ссылка ${value} в ${path}.`);
  return { file: dest || exact, suffix };
}

function checkEditors(workspace, file, ...saved) {
  for (const { view } of workspace.getLeavesOfType?.("markdown") ?? []) {
    if (view.file !== file || view.getMode() !== "source") continue;
    const editor = view.editor.getValue().replace(/\r\n/g, "\n");
    check(saved.some(text => editor === text.replace(/\r\n/g, "\n")),
      `В редакторе есть несохранённые изменения: ${file.path}.`);
  }
}

async function obligations(app, obsidian, project) {
  const open = [];
  for (const note of app.vault.getMarkdownFiles()) {
    const path = note.path;
    if (!notePath(path) || ![ACTIONS, WAITING].includes(parent(path))) continue;
    const text = await app.vault.read(note);
    checkEditors(app.workspace, note, text);
    const fm = parse(obsidian, text, path, true);
    if (!filled(fm.project)) continue;
    const { file } = resolve(app, fm.project, path);
    check(file && notePath(file.path) && parent(file.path) === PROJECTS && app.vault.getFileByPath(file.path) === file,
      `Не удалось проверить связь project в ${path}. Проверьте открытые обязательства.`);
    if (file !== project) continue;
    const type = one(fm.type, "type"), status = one(fm.status, "status");
    if (status === "done") continue;
    check(["action", "waiting", "recurring"].includes(type) && status === initial[type],
      `Проверьте состояние связанной записи: ${path}.`);
    open.push(`${path}${type === "recurring" ? ` (повтор: ${fm.next || "без даты"})` : ""}`);
  }
  return open.sort().join("\n");
}

module.exports = async ({ app, obsidian, quickAddApi: api }, settings) => {
  const mode = settings?.mode;
  const tell = message => new obsidian.Notice(`GTD: ${message}`, 15000);
  if (mode !== "process" && mode !== "rearm") return void tell("Неизвестный режим команды.");
  if (app[LOCK]) return void tell("Другая операция GTD ещё выполняется.");
  const { workspace, vault, fileManager } = app;
  const file = workspace.getActiveFile(), source = file?.path;
  let before, after, target, op, attempted = false, createFolder = false, verifiedForMove = false;

  async function choose(label, options) {
    const keys = Object.keys(options);
    const answer = await api.suggester(Object.values(options), keys, label, false);
    if (answer == null) throw CANCEL;
    check(keys.includes(answer), "Неизвестный вариант выбора.");
    return answer;
  }
  async function input(label, required = false) {
    const answer = await api.inputPrompt(label, undefined, undefined, {
      draftScopeId: `gtd:${source}:${op}`, optional: !required,
    });
    if (answer == null) throw CANCEL;
    const value = answer.trim();
    check(!required || value, `Заполните поле «${label}».`);
    return value;
  }
  async function dateInput(label) {
    const value = await input(`${label} (ГГГГ-ММ-ДД или пусто)`);
    if (value) calendar(value, label);
    return value || null;
  }
  async function listInput(label) {
    return (await input(`${label} (необязательно, через запятую)`)).split(",").map(s => s.trim()).filter(Boolean);
  }

  function current(path) {
    return file.path === path && vault.getFileByPath(path) === file;
  }
  function unchanged(text, expected = before) {
    check(current(source) && workspace.getActiveFile() === file && text === expected,
      "Исходник изменился или сменился активный файл.");
    checkEditors(workspace, file, before, expected);
  }
  const occupied = async path => !!vault.getAbstractFileByPath(path) || await vault.adapter.exists(path);
  async function destination(allowCreate) {
    if (target === source) return;
    check(notePath(target), `Недопустимый путь или имя служебной страницы: ${target}.`);
    const folder = parent(target);
    const missing = !vault.getFolderByPath(folder);
    if (missing) check(allowCreate && folder === DOCUMENTS && vault.getFolderByPath(parent(folder)) && !await occupied(folder),
      `Нет доступной папки: ${folder}.`);
    check(!await occupied(target) && !vault.getAbstractFileByPathInsensitive?.(target), `Имя занято: ${target}.`);
    return missing;
  }
  async function state(path) {
    try {
      if (!await vault.adapter.exists(path)) return "нет файла";
      const text = await vault.adapter.read(path);
      return text === before ? "исходный текст" : text === after ? "новый текст" : "другое содержимое";
    } catch { return "состояние неизвестно"; }
  }

  async function relation(kind, note, suffix = "") {
    const path = note?.path;
    const archived = kind === "project" && parent(source) === ARCHIVE && path && parent(path) === CLOSED;
    check(path && notePath(path) && !/[#|\[\]\r\n]/.test(path) && vault.getFileByPath(path) === note &&
      (archived || parent(path) === folders[kind]), `Не найдена подходящая запись ${kind}. Проверьте связь.`);
    const fm = parse(obsidian, await vault.read(note), path);
    const status = kind === "project" ? one(fm.status, "status") : fm.status;
    const valid = kind === "area" ? !filled(status) : archived ? ["done", "cancelled"].includes(status)
      : ["active", "paused"].includes(status) && !filled(fm.completed);
    check(one(fm.type, "type") === kind && valid, `Неверный тип или статус связи: ${path}.`);
    return { kind, note, path, status, suffix, value: `[[${path.slice(0, -3)}${suffix}]]` };
  }
  async function selectRelation(old, areaOnly) {
    const options = {};
    if (old && (!areaOnly || old.kind === "area")) options.keep = `Сохранить связь: ${old.value}`;
    options.none = options.keep ? `Без связи — убрать ${old.value}` : "Без связи";
    if (!areaOnly) options.project = "Выбрать проект";
    options.area = "Выбрать область";
    const kind = await choose(`Связь${old ? ` (сейчас ${old.value})` : ""}`, options);
    if (kind === "none") return null;
    if (kind === "keep") return old;
    const paths = vault.getMarkdownFiles().map(n => n.path).filter(p => parent(p) === folders[kind] && notePath(p)).sort();
    check(paths.length, `Нет записей в ${folders[kind]}.`);
    const path = await choose("Выберите запись", Object.fromEntries(paths.map(p => [p, p.slice(0, -3)])));
    return relation(kind, vault.getFileByPath(path));
  }

  app[LOCK] = true;
  try {
    check(file && notePath(source) && [...Object.values(folders), ARCHIVE].includes(parent(source)) &&
      parent(source) !== folders.area && current(source), "Откройте рабочую запись GTD или закрытое напоминание, не страницу раздела.");
    before = await vault.read(file);
    unchanged(before);
    const fm = parse(obsidian, before, source);
    const { type, status, choices } = sourceState(source, fm);
    const { frontmatter, contentStart } = obsidian.getFrontMatterInfo(before);
    protectComments(obsidian, frontmatter, fm);
    check(mode !== "rearm" || (type === "recurring" && status === "next"), "Повтор доступен только для recurring со статусом next.");
    op = mode === "rearm" ? "rearm" : await choose("Обработать запись", choices);
    const date = today(), eol = before.startsWith("---\r\n") ? "\r\n" : "\n";
    const oldName = stem(source), details = [];
    let body = before.slice(contentStart);
    let name = oldName, folder = parent(source), nextType = type, nextStatus = status;
    const changing = Object.hasOwn(fields, op);
    const values = changing ? {} : { ...fm };
    const key = filled(fm.project) ? "project" : filled(fm.area) ? "area" : null;
    const existing = key && resolve(app, fm[key], source);
    const old = key && await relation(key, existing.file, existing.suffix);
    let link = old;

    const inspect = type === "project" && op !== "active";
    const blockers = inspect && await obligations(app, obsidian, file);
    if (inspect) {
      check(!blockers || op === "paused", `Сначала разберите открытые обязательства проекта:\n${blockers}`);
      details.push(`Открытые обязательства (не изменятся):\n${blockers || "нет"}`);
    }
    if (changing) {
      nextType = op;
      nextStatus = initial[op];
      folder = op === "reference" ? `80 Reference/${await choose("Раздел справочника", sections)}` : folders[op];
      name = await input(`Новое название (пусто — оставить «${oldName}»)`) || oldName;
      check(!/^\.|[. ]$|[\\/:*?"<>|#^\[\]\x00-\x1f]/.test(name) && !/\.md$/i.test(name),
        "Недопустимое название. Введите имя заметки без пути и расширения.");
      if (op === "project") values.outcome = await input("Ожидаемый результат проекта", true);
      if (op === "waiting") values.waiting_on = await input("От кого жду (waiting_on)", true);
      link = await selectRelation(old, op === "project" || op === "someday");
      if (op === "action") {
        values.context = await listInput("Контекст (context)");
        values.energy = await listInput("Энергия (energy)");
      }
      if (op === "project") values.start = await dateInput("Начало проекта (start)");
      if (op === "action" || op === "project") values.due = await dateInput("Срок (due)");
      if (op === "waiting") values.due = await dateInput("Когда проверить (дата контроля due)");
      if (op === "project" && values.start && values.due) check(values.start <= values.due, "Срок раньше начала проекта.");
      if (op !== "reference" && (name !== oldName || op === "project")) {
        body = body.replace(/^((?:[ \t]*\r?\n)*)# ([^\r\n]*)(?=\r?\n|$)/, (line, space, title) =>
          title !== oldName ? line : op === "project" ? space : `${space}# ${name}`);
      }
      details.push(`Связь: ${old?.value || "нет"} → ${link?.value || "нет"}`);
      if (op === "project") {
        if (old?.kind === "project") {
          body = `Прежний проект: ${old.value}${eol}${eol}${body}`;
          details.push("Ссылка на прежний проект останется в разделе «Контекст».");
        }
        body = projectBody(name, values.outcome, body, eol);
      }
      if (filled(fm.due)) details.push(`Старая дата ${fm.due} не переносится. Сохраните её в тексте, если она ещё нужна.`);
      if (status === "done") details.push("Свойства закрытия и расписание будут убраны. Текст сохранится.");
    } else if (op === "control") {
      values.due = await dateInput("Новая дата контроля due (когда проверить)");
      details.push(`Дата контроля: ${fm.due || "нет"} → ${values.due || "нет"}.`);
    } else if (op === "rearm") {
      values.next = rearm(fm);
      details.push(`${fm.next > date ? "Выполнить будущий повтор досрочно? " : ""}${fm.next} → ${values.next} (${fm.every})`);
    } else if (op === "paused") {
      const reason = await input("Причина паузы", true), condition = await input("Условие возврата", true);
      const entry = `Пауза ${date}: ${reason}${eol}${eol}Условие возврата: ${condition}`;
      body = insert(body, "Контекст", entry, eol);
      details.push(entry);
      nextStatus = op;
    } else if (op === "active") {
      nextStatus = op;
      details.push("Проверьте, какой шаг или ожидание теперь актуальны.");
    } else {
      nextStatus = op === "cancelled" ? op : "done";
      folder = type === "project" ? CLOSED : ARCHIVE;
      values.completed = date;
      if (type === "project") {
        const cancelled = op === "cancelled";
        const result = await input(cancelled ? "Причина отмены проекта" : "Результат проекта: что получилось", true);
        const extra = await input(cancelled ? "Полезные наработки и выводы (необязательно)" : "Что осталось за рамками (необязательно)");
        const entry = `${cancelled ? "Причина отмены" : "Результат"} (${date}): ${result}` +
          (extra ? `${eol}${eol}${cancelled ? "Полезные наработки" : "За рамками"}: ${extra}` : "");
        body = insert(body, "Результат", entry, eol);
        details.push(entry);
      }
      if (op === "stop") details.push("Остановить всю серию: будущих повторов не будет.");
      details.push(`Закрытие ${date}: ${op === "cancelled" ? "отменено" : "завершено"}.`);
    }
    if (link) values[link.kind] = link.value;
    if (changing) {
      const labels = { outcome: "Ожидаемый результат", waiting_on: "От кого жду", context: "Контекст",
        energy: "Энергия", start: "Начало", due: op === "waiting" ? "Когда проверить" : "Срок" };
      for (const [field, label] of Object.entries(labels))
        if (field in values) details.push(`${label}: ${String(values[field] ?? "") || "—"}`);
    }
    target = `${folder}/${name}.md`;
    after = render(obsidian, before, properties(fm, nextType, nextStatus, values, date), body, eol);
    createFolder = await destination(true);
    if (createFolder) details.push(`Будет создана папка ${DOCUMENTS}.`);
    const action = type === "project" && op === "done" ? "Завершить проект" : choices[op];
    if (await api.yesNoPrompt(`${action}?`, [source, `→ ${target}`, ...details].join("\n")) !== true) return;

    async function verify() {
      if (key) check(resolve(app, fm[key], source).file === old.note, "Изменилась исходная связь.");
      for (const ref of new Set([old, link])) if (ref) {
        check(ref.note.path === ref.path, "Изменился путь связанной записи.");
        const checked = await relation(ref.kind, ref.note, ref.suffix);
        check(checked.status === ref.status, `Изменился статус связанной записи: ${ref.path}.`);
      }
      if (inspect) check(await obligations(app, obsidian, file) === blockers, "Изменились открытые обязательства проекта. Проверьте их заново.");
      check(today() === date, "Сменилась дата. Повторите команду.");
    }
    await verify();
    createFolder = await destination(createFolder);
    unchanged(await vault.read(file));
    if (createFolder) {
      attempted = true;
      await vault.createFolder(DOCUMENTS);
      await destination(false);
      await verify();
      unchanged(await vault.read(file));
    }
    attempted = true;
    await vault.process(file, text => {
      unchanged(text);
      if (target !== source) check(vault.getFolderByPath(folder) && !vault.getAbstractFileByPath(target),
        `Изменился путь назначения: ${target}.`);
      return after;
    });
    // Текст и перемещение не атомарны. Никогда не откатываем поверх чужих изменений.
    if (target !== source) {
      await verify();
      verifiedForMove = true;
      await destination(false);
      unchanged(await vault.read(file), after);
      await fileManager.renameFile(file, target);
    }
    check(current(target) && (target === source || !await occupied(source)) && await vault.read(file) === after &&
      await vault.adapter.exists(target) && await vault.adapter.read(target) === after, "Результат записи или переноса не подтверждён.");
    tell(`${choices[op]}: готово. ${target}${op === "rearm" ? `\n${fm.next} → ${values.next}` : ""}`);
  } catch (error) {
    if (!attempted && (error === CANCEL || error?.name === "MacroAbortError")) return;
    let report = "";
    if (attempted) {
      const original = await state(source);
      report = `\nИсходный путь ${source}: ${original}\nЦелевой путь ${target}: ${await state(target)}`;
      if (file.path !== source && file.path !== target) report += `\nТекущий путь заметки: ${file.path}`;
      if (createFolder) report += `\nПапка ${DOCUMENTS}: ${vault.getFolderByPath(DOCUMENTS) ? "есть" : "не найдена"}.`;
      report += "\nВручную проверьте оба пути, свойства, текст и ссылки. Автоотката и повтора нет.";
      if (target !== source && original === "новый текст") {
        report += "\nНовый текст остался по исходному пути. Запись вне очереди.";
        report += verifiedForMove
          ? ` После сверки путей, связей и отсутствия коллизий завершите перенос через Obsidian в ${target}.`
          : " Не переносите файл. Проверьте связи и открытые обязательства. Восстановите исходные свойства и статус из истории, сохранив полезный текст.";
      }
    }
    tell(`Операция прервана. ${error?.message || "Проверьте данные и доступ к файлу."}${report}`);
  } finally { delete app[LOCK]; }
};
