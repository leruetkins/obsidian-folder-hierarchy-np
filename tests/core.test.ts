import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  addLinkToFrontmatter,
  cleanupEmptyLinksProperty,
  extractTargetPath,
  makeLink,
  removeLinkFromFrontmatter,
  replaceLinkInFrontmatter,
} from '../src/core';

const testParseYaml = (source: string): unknown => parse(source);

describe('folder hierarchy link formatting', () => {
  it('creates default Markdown links and URL-encodes spaces and Cyrillic safely', () => {
    const link = makeLink('Проекты/Июнь 2025/Сервер.md', 'Сервер', 'markdown');
    expect(link).toBe('[Сервер](%D0%9F%D1%80%D0%BE%D0%B5%D0%BA%D1%82%D1%8B/%D0%98%D1%8E%D0%BD%D1%8C%202025/%D0%A1%D0%B5%D1%80%D0%B2%D0%B5%D1%80.md)');
    expect(extractTargetPath(link)).toBe('Проекты/Июнь 2025/Сервер.md');
  });

  it('adds a link to the default Links property when frontmatter is created', () => {
    const result = addLinkToFrontmatter('# Note\nBody', '[Parent](Parent.md)', testParseYaml);
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.content).toBe('---\nLinks:\n  - "[Parent](Parent.md)"\n---\n# Note\nBody');
  });

  it('adds a link to an existing block property without changing the body', () => {
    const input = '---\ntitle: Test\nСсылки:\n  - "[Old](Old.md)"\n---\nBody\n';
    const link = '[New](New.md)';
    const result = addLinkToFrontmatter(input, link, testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.content).toContain('  - "[New](New.md)"');
    expect(result.content.endsWith('Body\n')).toBe(true);
  });

  it('does not duplicate a link to the same full path', () => {
    const input = '---\nСсылки:\n  - "[Folder](A/Folder.md)"\n---\n';
    const result = addLinkToFrontmatter(input, '[Other label](A/Folder.md)', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(false);
    expect(result.content).toBe(input);
  });

  it('supports inline lists and preserves CRLF', () => {
    const input = '---\r\ntitle: Test\r\nСсылки: ["[One](One.md)"]\r\n---\r\nText\r\n';
    const result = addLinkToFrontmatter(input, '[Two](Two.md)', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.content).toContain('["[One](One.md)", "[Two](Two.md)"]');
    expect(result.content).toContain('\r\n');
    expect(result.content.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('creates frontmatter when it does not exist and preserves a UTF-8 BOM', () => {
    const input = '\uFEFF# Note\nBody';
    const result = addLinkToFrontmatter(input, '[Parent](Parent.md)', testParseYaml, 'Ссылки');
    expect(result.content.startsWith('\uFEFF---\n')).toBe(true);
    expect(result.content).toContain('  - "[Parent](Parent.md)"');
    expect(result.content.endsWith('# Note\nBody')).toBe(true);
  });

  it('refuses to modify a non-list property', () => {
    const input = '---\nСсылки: plain text\n---\n';
    const result = addLinkToFrontmatter(input, '[Parent](Parent.md)', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(false);
    expect(result.content).toBe(input);
  });

  it('switches a journal-owned link between Markdown and wikilink formats', () => {
    const input = '---\nСсылки:\n  - "[Old](Old%20Folder/Old.md)"\n  - "[User](User.md)"\n---\n';
    const result = replaceLinkInFrontmatter(input, 'Old Folder/Old.md', '[[Old Folder/Old|Old]]', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.content).toContain('"[[Old Folder/Old|Old]]"');
    expect(result.content).toContain('"[User](User.md)"');
  });

  it('removes only the journaled link and leaves other links and body intact', () => {
    const input = '---\nСсылки:\n  - "[Mine](Mine.md)"\n  - "[User](User.md)"\n---\nUser body\n';
    const result = removeLinkFromFrontmatter(input, 'Mine.md', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.content).not.toContain('Mine.md');
    expect(result.content).toContain('User.md');
    expect(result.content.endsWith('User body\n')).toBe(true);
  });

  it('removes plugin-created empty frontmatter but preserves the note body', () => {
    const input = '---\nСсылки:\n---\n# User content\n';
    const result = cleanupEmptyLinksProperty(input, true, true, testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.content).toBe('# User content\n');
  });

  it('removes only a plugin-created empty property from existing frontmatter', () => {
    const input = '---\ntitle: Keep\nСсылки:\n---\nBody\n';
    const result = cleanupEmptyLinksProperty(input, true, false, testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.content).toContain('title: Keep');
    expect(result.content).not.toContain('Ссылки:');
    expect(result.content.endsWith('Body\n')).toBe(true);
  });

  it('preserves a user comment attached to a journaled list item when removing it', () => {
    const input = '---\nСсылки:\n  - "[Mine](Mine.md)" # keep this note\n  - "[User](User.md)"\n---\n';
    const result = removeLinkFromFrontmatter(input, 'Mine.md', testParseYaml, 'Ссылки');
    expect(result.ok).toBe(true);
    expect(result.content).toContain('  # keep this note');
    expect(result.content).toContain('"[User](User.md)"');
  });
});
