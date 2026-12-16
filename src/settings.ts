import { App, PluginSettingTab, Setting } from 'obsidian';
import type { SettingDefinitionItem } from 'obsidian';
import type { LinkFormat } from './core';
import { defaultLinkProperty, getStrings } from './i18n';
import type FolderHierarchyPlugin from './main';

export class FolderHierarchySettingTab extends PluginSettingTab {
  plugin: FolderHierarchyPlugin;

  constructor(app: App, plugin: FolderHierarchyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    const s = getStrings();
    return [
      {
        name: s.settingsLinkPropertyName,
        desc: s.settingsLinkPropertyDesc,
        control: {
          type: 'text',
          key: 'linkProperty',
          placeholder: s.settingsLinkPropertyPlaceholder,
          defaultValue: defaultLinkProperty(),
        },
      },
      {
        name: s.settingsLinkFormatName,
        desc: s.settingsLinkFormatDesc,
        control: {
          type: 'dropdown',
          key: 'linkFormat',
          defaultValue: 'markdown',
          options: {
            markdown: s.settingsFormatMarkdown,
            'markdown-plain': s.settingsFormatMarkdownPlain,
            wikilink: s.settingsFormatWikilink,
          },
        },
      },
      {
        name: s.settingsExcludedName,
        desc: s.settingsExcludedDesc,
        control: {
          type: 'textarea',
          key: 'excludeFolders',
          defaultValue: '',
        },
      },
      {
        name: '',
        desc: s.settingsVerifyHint,
        searchable: false,
      },
    ];
  }

  getControlValue(key: string): unknown {
    if (key === 'linkProperty') return this.plugin.settings.linkProperty;
    if (key === 'linkFormat') return this.plugin.settings.linkFormat;
    if (key === 'excludeFolders') return this.plugin.settings.excludeFolders.join(', ');
    return undefined;
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    if (key === 'linkProperty') {
      this.plugin.settings.linkProperty = typeof value === 'string' && value.trim()
        ? value.trim()
        : defaultLinkProperty();
    } else if (key === 'linkFormat') {
      this.plugin.settings.linkFormat = value as LinkFormat;
    } else if (key === 'excludeFolders') {
      const raw = typeof value === 'string' ? value : '';
      this.plugin.settings.excludeFolders = raw
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    }
    await this.plugin.savePluginData();
  }

  // Fallback for Obsidian versions older than 1.13.0.
  display(): void {
    const { containerEl } = this;
    const s = getStrings();
    containerEl.empty();

    new Setting(containerEl)
      .setName(s.settingsLinkPropertyName)
      .setDesc(s.settingsLinkPropertyDesc)
      .addText((text) => text
        .setPlaceholder(s.settingsLinkPropertyPlaceholder)
        .setValue(this.plugin.settings.linkProperty)
        .onChange(async (value: string) => {
          this.plugin.settings.linkProperty = value.trim() || defaultLinkProperty();
          await this.plugin.savePluginData();
        }));

    new Setting(containerEl)
      .setName(s.settingsLinkFormatName)
      .setDesc(s.settingsLinkFormatDesc)
      .addDropdown((dropdown) => dropdown
        .addOption('markdown', s.settingsFormatMarkdown)
        .addOption('markdown-plain', s.settingsFormatMarkdownPlain)
        .addOption('wikilink', s.settingsFormatWikilink)
        .setValue(this.plugin.settings.linkFormat)
        .onChange(async (value: string) => {
          this.plugin.settings.linkFormat = value as LinkFormat;
          await this.plugin.savePluginData();
        }));

    new Setting(containerEl)
      .setName(s.settingsExcludedName)
      .setDesc(s.settingsExcludedDesc)
      .addTextArea((text) => text
        .setValue(this.plugin.settings.excludeFolders.join(', '))
        .onChange(async (value: string) => {
          this.plugin.settings.excludeFolders = value
            .split(',')
            .map((part: string) => part.trim())
            .filter(Boolean);
          await this.plugin.savePluginData();
        }));

    containerEl.createEl('p', { text: s.settingsVerifyHint, cls: 'setting-item-description' });
  }
}
