export type LinkFormat = 'markdown' | 'markdown-plain' | 'wikilink';
export type ParseYaml = (yaml: string) => unknown;

export interface EditResult {
  ok: boolean;
  changed: boolean;
  content: string;
  reason?: string;
}

export interface FrontmatterInfo {
  start: number;
  end: number;
  text: string;
  newline: '\n' | '\r\n';
}

export function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').replace(/^\//, '');
}

export function encodeMarkdownPath(path: string): string {
  return normalizePath(path).split('/').map((part) => encodeURIComponent(part)).join('/');
}

export function makeLink(targetPath: string, label: string, format: LinkFormat): string {
  const path = normalizePath(targetPath).replace(/\.md$/i, '');
  const safeLabel = label.replace(/[\[\]\\|]/g, '');
  if (format === 'wikilink') return `[[${path}|${safeLabel}]]`;
  if (format === 'markdown-plain') return `[${safeLabel}](${normalizePath(targetPath)})`;
  return `[${safeLabel}](${encodeMarkdownPath(normalizePath(targetPath))})`;
}

export function extractTargetPath(value: string): string | null {
  const markdown = value.match(/^\[[^\]]*\]\((.+)\)$/);
  if (markdown) {
    const raw = markdown[1].replace(/^<|>$/g, '');
    try { return normalizePath(decodeURIComponent(raw)); } catch { return normalizePath(raw); }
  }
  const wiki = value.match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/);
  if (wiki) {
    const path = normalizePath(wiki[1]);
    return /\.md$/i.test(path) ? path : `${path}.md`;
  }
  return null;
}

export function getFrontmatter(content: string): FrontmatterInfo | null {
  const bom = content.startsWith('\uFEFF') ? 1 : 0;
  const opening = content.slice(bom).match(/^---(\r?\n)/);
  if (!opening) return null;
  const newline: '\n' | '\r\n' = opening[1] === '\r\n' ? '\r\n' : '\n';
  const start = bom + opening[0].length;
  let offset = start;
  while (offset <= content.length) {
    const lineEnd = content.indexOf('\n', offset);
    const endOfLine = lineEnd < 0 ? content.length : lineEnd;
    const line = content.slice(offset, endOfLine).replace(/\r$/, '');
    if (line === '---' || line === '...') {
      const text = content.slice(start, offset).replace(/\r?\n$/, '');
      return { start, end: offset, text, newline };
    }
    if (lineEnd < 0) break;
    offset = lineEnd + 1;
  }
  return null;
}

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

function findTopLevelKey(lines: string[], key: string): number {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^(?:${escaped}|\"${escaped}\"|'${escaped}')\\s*:`);
  return lines.findIndex((line) => pattern.test(line));
}

function propertyEnd(lines: string[], start: number): number {
  for (let i = start + 1; i < lines.length; i++) {
    if (/^(?![-\s#])[^:]+:/.test(lines[i])) return i;
  }
  return lines.length;
}

function parseFrontmatterObject(text: string, parseYaml: ParseYaml): Record<string, unknown> | null {
  try {
    const parsed = parseYaml(text);
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function replaceFrontmatter(content: string, fm: FrontmatterInfo, lines: string[]): string {
  return content.slice(0, fm.start) + lines.join(fm.newline) + fm.newline + content.slice(fm.end);
}

export function addLinkToFrontmatter(content: string, link: string, parseYaml: ParseYaml): EditResult {
  const fm = getFrontmatter(content);
  if (!fm) {
    const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
    const rest = bom ? content.slice(1) : content;
    const newline: '\n' | '\r\n' = rest.includes('\r\n') ? '\r\n' : '\n';
    const created = `${bom}---${newline}Ссылки:${newline}  - ${yamlQuote(link)}${newline}---${newline}${rest}`;
    return { ok: true, changed: true, content: created };
  }

  const object = parseFrontmatterObject(fm.text, parseYaml);
  if (!object) return { ok: false, changed: false, content, reason: 'Некорректный YAML frontmatter' };
  const existing = object['Ссылки'];
  if (existing !== undefined && existing !== null && !Array.isArray(existing)) {
    return { ok: false, changed: false, content, reason: 'Свойство «Ссылки» существует, но не является списком' };
  }
  if (Array.isArray(existing) && existing.some((item) => typeof item === 'string' && extractTargetPath(item) === extractTargetPath(link))) {
    return { ok: true, changed: false, content };
  }

  const lines = fm.text.split(/\r?\n/);
  const keyIndex = findTopLevelKey(lines, 'Ссылки');
  if (keyIndex < 0) {
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('Ссылки:', `  - ${yamlQuote(link)}`);
    return { ok: true, changed: true, content: replaceFrontmatter(content, fm, lines) };
  }

  const keyLine = lines[keyIndex];
  if (existing === null) {
    // «Ссылки: null» и «Ссылки: ~» превращаем в обычный пустой ключ, сохраняя комментарий.
    lines[keyIndex] = keyLine.replace(/:\s*(?:null|Null|NULL|~)(?=\s|$)/, ':');
  }
  const normalizedLine = lines[keyIndex];
  const colon = keyLine.indexOf(':');
  const rawValue = normalizedLine.slice(colon + 1).trim();
  if (rawValue.startsWith('[')) {
    const inline = rawValue.match(/^(\[.*\])(\s*(?:#.*)?)$/);
    if (!inline) return { ok: false, changed: false, content, reason: 'Неподдерживаемый многострочный inline-список «Ссылки»' };
    const listText = inline[1];
    const inner = listText.slice(1, -1).trim();
    const appended = `${inner ? `${inner}, ` : ''}${yamlQuote(link)}`;
    lines[keyIndex] = `${keyLine.slice(0, colon + 1)} ${`[${appended}]`}${inline[2]}`;
  } else if (rawValue === '' || rawValue.startsWith('#')) {
    const end = propertyEnd(lines, keyIndex);
    const existingItem = lines.slice(keyIndex + 1, end).find((line) => /^\s*-\s+/.test(line));
    const indent = existingItem?.match(/^(\s*)-/)?.[1] ?? '  ';
    lines.splice(end, 0, `${indent}- ${yamlQuote(link)}`);
  } else {
    return { ok: false, changed: false, content, reason: 'Свойство «Ссылки» не является списком' };
  }

  return { ok: true, changed: true, content: replaceFrontmatter(content, fm, lines) };
}

export function replaceLinkInFrontmatter(content: string, targetPath: string, newLink: string, parseYaml: ParseYaml): EditResult {
  const fm = getFrontmatter(content);
  if (!fm) return { ok: false, changed: false, content, reason: 'Frontmatter отсутствует' };
  const object = parseFrontmatterObject(fm.text, parseYaml);
  if (!object || !Array.isArray(object['Ссылки'])) return { ok: false, changed: false, content, reason: 'Не удалось безопасно разобрать свойство «Ссылки»' };
  const values = object['Ссылки'] as unknown[];
  const normalizedTarget = normalizePath(targetPath);
  const indices = values.map((value, index) => typeof value === 'string' && extractTargetPath(value) === normalizedTarget ? index : -1).filter((index) => index >= 0);
  if (indices.length !== 1) return { ok: false, changed: false, content, reason: indices.length > 1 ? 'Найдено несколько совпадающих ссылок' : 'Ссылка из журнала не найдена в свойстве «Ссылки»' };
  if (values[indices[0]] === newLink) return { ok: true, changed: false, content };

  const lines = fm.text.split(/\r?\n/);
  const keyIndex = findTopLevelKey(lines, 'Ссылки');
  if (keyIndex < 0) return { ok: false, changed: false, content, reason: 'Свойство «Ссылки» не найдено' };
  const colon = lines[keyIndex].indexOf(':');
  const rawValue = lines[keyIndex].slice(colon + 1).trim();
  if (rawValue.startsWith('[')) {
    const inline = rawValue.match(/^(\[.*\])(\s*(?:#.*)?)$/);
    if (!inline) return { ok: false, changed: false, content, reason: 'Неподдерживаемый inline-список «Ссылки»' };
    const updated = values.map((value, index) => index === indices[0] ? newLink : value);
    lines[keyIndex] = `${lines[keyIndex].slice(0, colon + 1)} [${updated.map((v) => JSON.stringify(v)).join(', ')}]${inline[2]}`;
  } else {
    const end = propertyEnd(lines, keyIndex);
    const matchingLines: number[] = [];
    for (let i = keyIndex + 1; i < end; i++) {
      if (!/^\s*-\s+/.test(lines[i])) continue;
      const scalarAndComment = lines[i].replace(/^\s*-\s+/, '').trim();
      try {
        const parsed = parseYaml(`value: ${scalarAndComment}`) as Record<string, unknown>;
        if (parsed?.value === values[indices[0]]) matchingLines.push(i);
      } catch { /* Leave unparseable lines untouched. */ }
    }
    if (matchingLines.length !== 1) return { ok: false, changed: false, content, reason: 'Не удалось однозначно найти строку ссылки для замены' };
    const lineIndex = matchingLines[0];
    const prefix = lines[lineIndex].match(/^(\s*-\s+)/)?.[1] ?? '  - ';
    const oldScalar = lines[lineIndex].slice(prefix.length);
    const commentAt = findYamlComment(oldScalar);
    const comment = commentAt >= 0 ? ` ${oldScalar.slice(commentAt).trimStart()}` : '';
    lines[lineIndex] = `${prefix}${yamlQuote(newLink)}${comment}`;
  }
  return { ok: true, changed: true, content: replaceFrontmatter(content, fm, lines) };
}

function findYamlComment(value: string): number {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (escaped) { escaped = false; continue; }
    if (char === '\\' && quote === '"') { escaped = true; continue; }
    if (quote) { if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === '#' && (i === 0 || /\s/.test(value[i - 1]))) return i;
  }
  return -1;
}

export function removeLinkFromFrontmatter(content: string, targetPath: string, parseYaml: ParseYaml): EditResult {
  const fm = getFrontmatter(content);
  if (!fm) return { ok: true, changed: false, content };
  const object = parseFrontmatterObject(fm.text, parseYaml);
  if (!object || !Array.isArray(object['Ссылки'])) return { ok: false, changed: false, content, reason: 'Не удалось безопасно разобрать свойство «Ссылки»' };
  const values = object['Ссылки'] as unknown[];
  const normalizedTarget = normalizePath(targetPath);
  const matching = values.filter((v) => typeof v === 'string' && extractTargetPath(v) === normalizedTarget);
  if (matching.length !== 1) return { ok: false, changed: false, content, reason: matching.length > 1 ? 'Найдено несколько совпадающих ссылок; требуется ручная проверка' : 'Запись из журнала не найдена в свойстве «Ссылки»' };

  const lines = fm.text.split(/\r?\n/);
  const keyIndex = findTopLevelKey(lines, 'Ссылки');
  if (keyIndex < 0) return { ok: false, changed: false, content, reason: 'Свойство «Ссылки» не найдено' };
  const colon = lines[keyIndex].indexOf(':');
  const rawValue = lines[keyIndex].slice(colon + 1).trim();
  if (rawValue.startsWith('[')) {
    const inline = rawValue.match(/^(\[.*\])(\s*(?:#.*)?)$/);
    if (!inline) return { ok: false, changed: false, content, reason: 'Неподдерживаемый inline-список «Ссылки»' };
    const remaining = values.filter((v) => !(typeof v === 'string' && extractTargetPath(v) === normalizedTarget));
    const newValue = remaining.length ? `[${remaining.map((v) => JSON.stringify(v)).join(', ')}]` : '[]';
    lines[keyIndex] = `${lines[keyIndex].slice(0, colon + 1)} ${newValue}${inline[2]}`;
  } else {
    const end = propertyEnd(lines, keyIndex);
    const matchingLines: number[] = [];
    for (let i = keyIndex + 1; i < end; i++) {
      if (!/^\s*-\s+/.test(lines[i])) continue;
      const scalar = lines[i].replace(/^\s*-\s+/, '').trim();
      try {
        const parsed = parseYaml(`value: ${scalar}`) as Record<string, unknown>;
        if (parsed?.value === matching[0]) matchingLines.push(i);
      } catch { /* Leave unparseable lines untouched. */ }
    }
    if (matchingLines.length !== 1) return { ok: false, changed: false, content, reason: 'Не удалось однозначно найти строку ссылки' };
    const lineIndex = matchingLines[0];
    const prefix = lines[lineIndex].match(/^(\s*-\s+)/)?.[1] ?? '  - ';
    const scalar = lines[lineIndex].slice(prefix.length);
    const commentAt = findYamlComment(scalar);
    if (commentAt >= 0) lines[lineIndex] = `${prefix.match(/^\s*/)?.[0] ?? '  '}${scalar.slice(commentAt).trimStart()}`;
    else lines.splice(lineIndex, 1);
  }
  return { ok: true, changed: true, content: replaceFrontmatter(content, fm, lines) };
}

export function isUnsafeObsidianPath(path: string): boolean {
  return /[#|^:]|%%|\[\[|\]\]/.test(path);
}

export function hasFrontmatterProperty(content: string, key: string, parseYaml: ParseYaml): boolean {
  const fm = getFrontmatter(content);
  if (!fm) return false;
  const object = parseFrontmatterObject(fm.text, parseYaml);
  return !!object && Object.prototype.hasOwnProperty.call(object, key);
}

export function cleanupEmptyLinksProperty(
  content: string,
  propertyWasCreated: boolean,
  frontmatterWasCreated: boolean,
  parseYaml: ParseYaml
): EditResult {
  if (!propertyWasCreated && !frontmatterWasCreated) return { ok: true, changed: false, content };
  const fm = getFrontmatter(content);
  if (!fm) return { ok: true, changed: false, content };
  const object = parseFrontmatterObject(fm.text, parseYaml);
  if (!object) return { ok: false, changed: false, content, reason: 'Не удалось разобрать frontmatter при очистке' };
  const links = object['Ссылки'];
  if (Array.isArray(links) && links.length > 0) return { ok: true, changed: false, content };
  if (links !== undefined && links !== null && !Array.isArray(links)) return { ok: true, changed: false, content };

  const lines = fm.text.split(/\r?\n/);
  const keyIndex = findTopLevelKey(lines, 'Ссылки');
  if (keyIndex >= 0 && propertyWasCreated) {
    const end = propertyEnd(lines, keyIndex);
    const childLines = lines.slice(keyIndex + 1, end);
    if (childLines.some((line) => line.trim().startsWith('#'))) {
      return { ok: true, changed: false, content };
    }
    lines.splice(keyIndex, end - keyIndex);
  }

  if (frontmatterWasCreated && lines.every((line) => line.trim() === '')) {
    const bom = content.startsWith('\uFEFF') ? '\uFEFF' : '';
    const closeLineEnd = content.indexOf('\n', fm.end);
    const suffix = closeLineEnd >= 0 ? content.slice(closeLineEnd + 1) : '';
    return { ok: true, changed: true, content: bom + suffix };
  }
  if (lines.join(fm.newline) !== fm.text) {
    return { ok: true, changed: true, content: replaceFrontmatter(content, fm, lines) };
  }
  return { ok: true, changed: false, content };
}

export type ResolveLink = (link: string, source: string) => string | null;

export function listLinks(content: string, parseYaml: ParseYaml): string[] {
  const fm = getFrontmatter(content);
  const value = fm ? parseFrontmatterObject(fm.text, parseYaml)?.['Ссылки'] : null;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/**
 * Приводит запись плагина к его собственному виду (с полным путём до target), если текст ссылки
 * изменился: например, приложение сократило путь или папку переименовали.
 * written — строка, которую плагин записал в прошлый раз.
 */
export function ownedTargetPath(
  content: string, source: string, target: string, written: string | undefined,
  parseYaml: ParseYaml, resolve: ResolveLink,
): string | null {
  const links = listLinks(content, parseYaml);
  const wanted = normalizePath(target);
  if (links.some((link) => extractTargetPath(link) === wanted)) return wanted;
  if (written && links.includes(written)) return extractTargetPath(written);
  for (const link of links) {
    const path = extractTargetPath(link);
    if (path && resolve(path, source) === wanted) return path;
  }
  return null;
}

/** Есть ли в тексте заметки (в теле или свойствах) ссылка на target. При сомнении отвечает «да». */
export function referencesNote(content: string, source: string, target: string, resolve: ResolveLink): boolean {
  const found: string[] = [];
  for (const m of content.matchAll(/\[\[([^\]|#^\n]+)/g)) found.push(m[1]);
  for (const m of content.matchAll(/\]\(<?([^\n"]*?\.md)(?:#[^)\n"]*)?>?\)/gi)) found.push(m[1]);
  const name = (path: string): string => path.split('/').pop()!.replace(/\.md$/i, '').toLowerCase();
  return found.some((raw) => {
    let link = raw.trim().replace(/\\$/, '');
    try { link = decodeURIComponent(link); } catch { /* Оставляем как есть. */ }
    const full = normalizePath(/\.md$/i.test(link) ? link : `${link}.md`);
    if (full.toLowerCase() === target.toLowerCase()) return true;
    const resolved = resolve(link, source);
    return resolved ? resolved === target : name(full) === name(target);
  });
}

/**
 * Является ли target заметкой папки, в которой лежит source (на любом уровне выше).
 * isFolderNote — source сам заметка папки, поэтому его собственная папка не подходит.
 */
export function isAncestorNote(source: string, target: string, vaultName: string, isFolderNote: boolean): boolean {
  const folderOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0));
  const own = folderOf(source);
  const folder = folderOf(target);
  if (folder && own !== folder && !own.startsWith(`${folder}/`)) return false;
  if (isFolderNote && folder === own) return false;
  const name = folder ? folder.slice(folder.lastIndexOf('/') + 1) : vaultName;
  return target === (folder ? `${folder}/${name}.md` : `${name}.md`);
}
