import type { TFile } from 'obsidian';
import type { LinkFormat } from './core';

export interface FolderHierarchySettings {
  linkProperty: string;
  linkFormat: LinkFormat;
  excludeFolders: string[];
}

export interface Journal {
  version: 1;
  links: Record<string, string[]>;
  generatedNotes: string[];
  createdFrontmatter?: string[];
  createdLinksProperty?: string[];
  /** Raw link strings written by the plugin: source -> target -> raw string. */
  values?: Record<string, Record<string, string>>;
  /** Targets chosen manually via drag-to-link instead of the immediate parent: source -> target. */
  manual?: Record<string, string>;
}

export interface FolderNode {
  path: string;
  name: string;
  notePath: string;
  files: TFile[];
  children: FolderNode[];
  selected: boolean;
  expanded: boolean;
  parent: FolderNode | null;
  totalNotes: number;
  /** Folder was auto-selected due to a selected child file rather than explicitly by the user. */
  implicit?: boolean;
}

export interface PlannedWrite {
  path: string;
  before: string;
  after: string;
  targets: string[];
  removedTargets: string[];
  createdFrontmatter?: boolean;
  createdLinksProperty?: boolean;
  created?: boolean;
  trash?: boolean;
  /** Manually chosen target for this file if different from the immediate parent. */
  manual?: string;
  /** Plugin-owned link targets remaining in this file after the change. */
  owned: string[];
  values: Record<string, string>;
}

export interface Plan {
  writes: PlannedWrite[];
  conflicts: Array<{ path: string; reason: string }>;
  selectedCount: number;
}
