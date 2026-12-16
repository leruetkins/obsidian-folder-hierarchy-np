import { App, PluginSettingTab, Setting } from 'obsidian';
import type { LinkFormat } from './core';
import { defaultLinkProperty, getStrings } from './i18n';
import type FolderHierarchyPlugin from './main';

export class FolderHierarchySettingTab extends PluginSettingTab {
  plugin: FolderHierarchyPlugin;

  constructor(app: App, plugin: FolderHierarchyPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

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
