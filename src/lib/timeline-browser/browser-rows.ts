import type { BrowserItem, BrowserItemSource, BrowserSection, BrowserTreeRow } from "./browser-types";
import type { SampleDragReference } from "~/lib/sample-drag-data";
import { countBrowserTreeLeaves, createBrowserLeafRow } from "./browser-tree";

export const visibleBrowserSections = (sections: BrowserSection[]): BrowserSection[] => {
  const visibleSections: BrowserSection[] = [];

  for (const section of sections) {
    if (section.leafCount > 0) visibleSections.push(section);
  }

  return visibleSections;
};

export const visibleAssetSections = (sections: BrowserSection[]): BrowserSection[] => (
  sections.filter((section) => section.id === "project-samples" || section.leafCount > 0)
);

export const createBrowserSection = (id: string, label: string, rows: BrowserTreeRow[]): BrowserSection => ({
  id,
  label,
  rows,
  leafCount: countBrowserTreeLeaves(rows),
});

export const createPresetFolderRows = (
  items: BrowserItem[],
  folderNameForItem: (itemId: string) => string | undefined,
  folderRowIdPrefix: string,
  folderSearchLabel: string,
): BrowserTreeRow[] => {
  const folders = new Map<string, { name: string; items: BrowserItem[] }>();
  const unfiled: BrowserItem[] = [];

  for (const item of items) {
    const folderName = folderNameForItem(item.id);

    if (!item.folderId || !folderName) {
      unfiled.push(item);
      continue;
    }

    const folder = folders.get(item.folderId);

    if (folder) {
      folder.name = folderName;
      folder.items.push(item);
    } else {
      folders.set(item.folderId, { name: folderName, items: [item] });
    }
  }

  const rows: BrowserTreeRow[] = [];

  for (const [folderId, folder] of folders) {
    rows.push({
      kind: "folder",
      id: `${folderRowIdPrefix}:${folderId}`,
      source: "builtin",
      label: folder.name,
      searchText: `${folder.name} ${folderSearchLabel} builtin`.toLowerCase(),
      folderId,
      leafCount: folder.items.length,
      children: folder.items.map(createBrowserLeafRow),
    });
  }

  return [...rows, ...unfiled.map(createBrowserLeafRow)];
};

export const buildBrowserSampleRow = (
  sample: {
    key: string;
    url: string;
    name: string;
    duration?: number;
    assetKey: string;
    sourceKind: SampleDragReference["sourceKind"];
    source?: SampleDragReference["source"];
    mimeType?: string;
    folderId?: string;
  },
  options: {
    idPrefix: string;
    source: BrowserItemSource;
    subtitle: string;
  },
) => {
  const label = sample.name;

  return {
    item: {
      id: `${options.idPrefix}:${sample.key}`,
      source: options.source,
      category: "sample",
      label,
      subtitle: options.subtitle,
      searchText: `${label} ${options.subtitle}`.toLowerCase(),
      assetKey: sample.assetKey,
      folderId: sample.folderId,
    },
    sample: {
      url: sample.url,
      name: label,
      duration: sample.duration,
      assetKey: sample.assetKey,
      sourceKind: sample.sourceKind,
      source: sample.source,
      mimeType: sample.mimeType,
    },
  } satisfies { item: BrowserItem; sample: SampleDragReference };
};
