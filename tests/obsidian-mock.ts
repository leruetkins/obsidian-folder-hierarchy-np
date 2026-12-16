// Минимальная имитация Obsidian для тестов main.ts.
import { parse } from 'yaml';
export const parseYaml = (source: string): unknown => parse(source);
export class TFile { name: string; extension: string; constructor(public path: string) { this.name = path.split('/').pop()!; this.extension = this.name.split('.').pop()!; } }
export class TFolder { name: string; children: Array<TFile | TFolder> = []; constructor(public path: string) { this.name = path.split('/').pop()!; } isRoot(): boolean { return !this.path; } }
export class Plugin { constructor(public app: any) {} async loadData() { return null; } async saveData() {} addCommand() {} addRibbonIcon() {} addSettingTab() {} registerEvent() {} }
const el: any = { createEl: () => el, createDiv: () => el, setText() {} };
export class Modal { titleEl = el; contentEl = el; modalEl = el; constructor(public app: any) {} open() {} close() {} }
export class PluginSettingTab {} export class Setting {} export class MarkdownView {} export class Menu {} export class TAbstractFile {}
export class Notice { constructor(public message: string) {} hide() {} }
export const setIcon = (element?: any, icon?: string): void => { if (element?.dataset) element.dataset.icon = icon; };
export class App {}
