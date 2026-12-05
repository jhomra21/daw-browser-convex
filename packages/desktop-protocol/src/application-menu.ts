import { z } from "zod"

export const desktopApplicationMenuCommands = [
  "new-project",
  "open-projects-dashboard",
  "open-samples-dashboard",
  "open-export-dashboard",
  "import-audio",
  "import-archive",
  "export-archive",
  "export-mixdown",
  "sign-in",
  "open-account-dashboard",
  "logout",
  "undo",
  "redo",
  "copy",
  "paste",
  "select-all",
  "split",
  "consolidate",
  "loop-selection",
  "insert-midi-clip",
  "duplicate",
  "delete",
  "rename",
  "keyboard-shortcuts",
  "open-assets-browser",
  "open-effects-browser",
  "open-midi-instruments-browser",
  "toggle-midi-map-mode",
  "toggle-metronome",
  "toggle-loop",
  "toggle-grid",
  "toggle-follow",
  "toggle-mixer",
  "zoom-in",
  "zoom-out",
  "zoom-to-fit",
  "set-grid-denominator-2",
  "set-grid-denominator-4",
  "set-grid-denominator-8",
  "set-grid-denominator-12",
  "set-grid-denominator-16",
  "open-general-settings",
  "open-timeline-settings",
  "open-audio-settings",
  "about",
  "toggle-sync-mix",
  "add-audio-track",
  "add-return-track",
  "add-group-track",
  "add-instrument-track",
] as const

export const desktopApplicationMenuExtensionCommandSchema = z.object({
  kind: z.literal("extension"),
  id: z.string().min(1).max(128).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/),
  commandId: z.string().min(1).max(128).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/),
}).strict()

const desktopApplicationMenuCommandSchema = z.enum(desktopApplicationMenuCommands)

export type DesktopApplicationMenuCommand = z.infer<typeof desktopApplicationMenuCommandSchema>

export const desktopApplicationMenuMessageSchema = z.union([
  desktopApplicationMenuCommandSchema,
  desktopApplicationMenuExtensionCommandSchema,
])

export type DesktopApplicationMenuMessage = z.infer<typeof desktopApplicationMenuMessageSchema>

const desktopApplicationMenuExtensionContributionSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/),
  commandId: z.string().min(1).max(128).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/),
  title: z.string().min(1).max(200),
  order: z.number().int().min(-100).max(100),
  enabled: z.boolean(),
  checked: z.boolean().optional(),
}).strict()

const desktopApplicationMenuExtensionContributionsSchema = z.array(
  desktopApplicationMenuExtensionContributionSchema,
).max(16).refine((items) => new Set(items.map((item) => item.id)).size === items.length)

export type DesktopApplicationMenuExtensionContribution = z.infer<typeof desktopApplicationMenuExtensionContributionSchema>

export const desktopApplicationMenuStateSchema = z.object({
  ready: z.boolean(),
  canExportArchive: z.boolean(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
  canCut: z.boolean(),
  canCopy: z.boolean(),
  canPaste: z.boolean(),
  canSelectAll: z.boolean(),
  canDuplicateSelection: z.boolean(),
  canSplitSelection: z.boolean(),
  canConsolidateSelection: z.boolean(),
  canDeleteSelection: z.boolean(),
  editableFocused: z.boolean(),
  signedIn: z.boolean(),
  metronomeEnabled: z.boolean(),
  loopEnabled: z.boolean(),
  gridEnabled: z.boolean(),
  followEnabled: z.boolean(),
  mixerEnabled: z.boolean(),
  syncMix: z.boolean(),
  gridDenominator: z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(12), z.literal(16)]),
  extensionContributions: desktopApplicationMenuExtensionContributionsSchema.optional(),
}).strict()

export type DesktopApplicationMenuState = z.infer<typeof desktopApplicationMenuStateSchema>
