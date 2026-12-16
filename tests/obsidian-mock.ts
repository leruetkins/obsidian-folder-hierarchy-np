// Minimal Obsidian API mock for unit tests.
import { parse } from 'yaml';

let currentLanguage = 'en';
export const setMockLanguage = (lang: string): void => {
  currentLanguage = lang;
};
export const getLanguage = (): string => currentLanguage;
export const moment = { locale: (): string => currentLanguage };

export const parseYaml = (source: string): unknown => parse(source);

export class TFile {
  name: string;
  extension: string;
  constructor(public path: string) {
    this.name = path.split('/').pop()!;
    this.extension = this.name.split('.').pop()!;
  }
}

export class TFolder {
  name: string;
  children: Array<TFile | TFolder> = [];
  constructor(public path: string) {
    this.name = path.split('/').pop()!;
  }
  isRoot(): boolean {
    return !this.path;
  }
}

export class Plugin {
  constructor(public app: unknown) {}
  async loadData(): Promise<unknown> { return null; }
  async saveData(_data: unknown): Promise<void> {}
  addCommand(_command: unknown): void {}
  addRibbonIcon(_icon: string, _title: string, _cb: () => void): void {}
  addSettingTab(_tab: unknown): void {}
  registerEvent(_ref: unknown): void {}
}

const el: Record<string, unknown> = {
  createEl: () => el,
  createDiv: () => el,
  setText() {},
};

export class Modal {
  titleEl = el;
  contentEl = el;
  modalEl = el;
  constructor(public app: unknown) {}
  open(): void {}
  close(): void {}
}

export class PluginSettingTab {
  constructor(public app: unknown, public plugin: unknown) {}
}
export class Setting {}
export class MarkdownView {}
export class Menu {}
export class TAbstractFile {}
export class Notice {
  constructor(public message: string) {}
  hide(): void {}
}
export const setIcon = (element?: { dataset?: Record<string, string> }, icon?: string): void => {
  if (element?.dataset && icon) element.dataset.icon = icon;
};
export class App {}
