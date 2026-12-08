import { describe, expect, test } from "bun:test"
import {
  applicationMenuItemIds,
  createApplicationMenuController,
  createApplicationMenuTemplate,
  type ApplicationMenuTemplate,
} from "./application-menu"
import type { IpcMain } from "electron"
import { productName } from "./product"
import { registerApplicationMenuIpc } from "./ipc/application-menu-ipc"
import { applicationMenuStateChannel } from "@daw-browser/desktop-protocol/ipc-channels"
import {
  desktopApplicationMenuCommands,
  type DesktopApplicationMenuState,
} from "@daw-browser/desktop-protocol/application-menu"

const flatten = (items: ApplicationMenuTemplate[]): ApplicationMenuTemplate[] => (
  items.flatMap((item) => [item, ...(item.submenu ? flatten(item.submenu) : [])])
)

type FakeMenuItem = {
  enabled: boolean
  visible: boolean
  checked: boolean
  click?: (menuItem: FakeMenuItem, focusedWindow: { webContents?: FakeWebContents } | undefined) => void
}

type FakeWebContents = { cut: () => void; copy: () => void; paste: () => void; selectAll: () => void }

const createFakeMenu = (template: ApplicationMenuTemplate[]) => {
  const items = new Map<string, FakeMenuItem>()

  for (const item of flatten(template)) {
    if (!item.id) continue
    items.set(item.id, {
      enabled: item.enabled ?? true,
      visible: item.visible ?? true,
      checked: item.checked ?? false,
    })
  }

  return {
    items,
    menu: {
      getMenuItemById: (id: string) => items.get(id) ?? null,
    },
  }
}

describe("native application menu", () => {
  test("contains exactly the renderer menu commands", () => {
    for (const platform of ["darwin", "win32"] as const) {
      const commands: unknown[] = []
      const template = createApplicationMenuTemplate(platform, (command) => commands.push(command))

      for (const item of flatten(template)) item.click?.()
      expect(new Set(commands)).toEqual(new Set(desktopApplicationMenuCommands))
      expect(commands).toHaveLength(desktopApplicationMenuCommands.length)
    }
  })

  test("names the product in the macOS app menu and About items instead of the data directory name", () => {
    const macTemplate = createApplicationMenuTemplate("darwin", () => {})
    const windowsTemplate = createApplicationMenuTemplate("win32", () => {})
    const macApplicationMenu = macTemplate[0]

    expect(macApplicationMenu?.submenu?.[0]).toMatchObject({ id: applicationMenuItemIds.about, label: `About ${productName}` })
    expect(macApplicationMenu?.submenu?.find((item) => item.role === "hide")).toMatchObject({ label: `Hide ${productName}` })
    expect(macApplicationMenu?.submenu?.find((item) => item.role === "quit")).toMatchObject({ label: `Quit ${productName}` })
    expect(flatten(windowsTemplate).find((item) => item.id === applicationMenuItemIds.about)).toMatchObject({ label: `About ${productName}` })
    expect(JSON.stringify([macTemplate, windowsTemplate])).not.toContain("daw-browser")
  })
  test("uses native platform templates and control types", () => {
    const macTemplate = createApplicationMenuTemplate("darwin", () => {})
    const windowsTemplate = createApplicationMenuTemplate("win32", () => {})
    const macApplicationMenu = macTemplate[0]
    const macFileMenu = macTemplate.find((item) => item.label === "File")
    const windowsFileMenu = windowsTemplate.find((item) => item.label === "File")
    expect(macApplicationMenu?.label).toBe(productName)
    expect(macApplicationMenu?.submenu?.[1]).toMatchObject({
      id: applicationMenuItemIds.generalSettings,
      label: "Settings…",
      accelerator: "Command+,",
    })
    expect(macApplicationMenu?.submenu?.[2]).toMatchObject({
      id: applicationMenuItemIds.timelineSettings,
      label: "Timeline / DAW Settings",
    })
    expect(macApplicationMenu?.submenu?.[3]).toMatchObject({
      id: applicationMenuItemIds.audioSettings,
      label: "Audio Settings",
    })
    expect(macApplicationMenu?.submenu?.some((item) => item.label === "Settings" && item.submenu !== undefined)).toBe(false)
    expect(flatten(macTemplate).filter((item) => item.accelerator)).toEqual([
      expect.objectContaining({ id: applicationMenuItemIds.generalSettings, accelerator: "Command+," }),
      expect.objectContaining({ id: applicationMenuItemIds.undo, accelerator: "CmdOrCtrl+Z" }),
      expect.objectContaining({ id: applicationMenuItemIds.redo, accelerator: "CmdOrCtrl+Shift+Z" }),
      expect.objectContaining({ id: applicationMenuItemIds.cut, accelerator: "CmdOrCtrl+X" }),
      expect.objectContaining({ id: applicationMenuItemIds.copy, accelerator: "CmdOrCtrl+C" }),
      expect.objectContaining({ id: applicationMenuItemIds.paste, accelerator: "CmdOrCtrl+V" }),
      expect.objectContaining({ id: applicationMenuItemIds.selectAll, accelerator: "CmdOrCtrl+A" }),
      expect.objectContaining({ id: applicationMenuItemIds.loopSelection, accelerator: "CmdOrCtrl+L" }),
      expect.objectContaining({ id: applicationMenuItemIds.split, accelerator: "CmdOrCtrl+E" }),
      expect.objectContaining({ id: applicationMenuItemIds.consolidate, accelerator: "CmdOrCtrl+J" }),
      expect.objectContaining({ id: applicationMenuItemIds.duplicate, accelerator: "CmdOrCtrl+D" }),
      expect.objectContaining({ id: applicationMenuItemIds.rename, accelerator: "CmdOrCtrl+R" }),
      expect.objectContaining({ id: applicationMenuItemIds.midiMapMode, accelerator: "Command+M" }),
      expect.objectContaining({ id: applicationMenuItemIds.follow, accelerator: "Alt+Shift+F" }),
      expect.objectContaining({ id: applicationMenuItemIds.insertMidiClip, accelerator: "CmdOrCtrl+Shift+M" }),
      expect.objectContaining({ role: "minimize", accelerator: "Alt+Cmd+M" }),
    ])
    expect(macFileMenu?.submenu?.at(-1)).toEqual(expect.objectContaining({ role: "close" }))
    expect(macFileMenu?.submenu?.at(-2)?.type).toBe("separator")
    expect(windowsFileMenu?.submenu?.at(-1)).toEqual(expect.objectContaining({ role: "quit" }))
    expect(windowsFileMenu?.submenu?.at(-2)?.type).toBe("separator")
    expect(windowsTemplate).toContainEqual(expect.objectContaining({ label: "Settings" }))
    expect(windowsTemplate).toContainEqual(expect.objectContaining({ label: "Help", role: "help" }))
    const windowsEditMenu = windowsTemplate.find((item) => item.label === "Edit")
    expect(windowsEditMenu?.submenu?.[0]).toMatchObject({ id: applicationMenuItemIds.undo, accelerator: "CmdOrCtrl+Z", registerAccelerator: false })
    expect(windowsEditMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.split)).toMatchObject({ accelerator: "CmdOrCtrl+E", registerAccelerator: false })
    expect(windowsEditMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.delete)).toMatchObject({ accelerator: "Delete", registerAccelerator: false })
    expect(windowsEditMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.rename)).toMatchObject({ label: "Rename", accelerator: "CmdOrCtrl+R", registerAccelerator: false })
    expect(windowsEditMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.copy)).toMatchObject({ accelerator: "CmdOrCtrl+C", registerAccelerator: false })
    const windowsViewMenu = windowsTemplate.find((item) => item.label === "View")
    expect(windowsViewMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.loop)).not.toHaveProperty("accelerator")
    expect(windowsViewMenu?.submenu?.find((item) => item.id === applicationMenuItemIds.midiMapMode)).toMatchObject({ accelerator: "Control+M" })

    const allItems = flatten(macTemplate)
    expect(allItems.find((item) => item.id === applicationMenuItemIds.metronome)?.type).toBe("checkbox")
    expect(allItems.find((item) => item.id === applicationMenuItemIds.follow)?.type).toBe("checkbox")
    expect(allItems.find((item) => item.id === applicationMenuItemIds.mixer)).toMatchObject({ label: "Mixer", type: "checkbox" })
    expect(allItems.find((item) => item.id === applicationMenuItemIds.syncMix)?.type).toBe("checkbox")
    expect(allItems.filter((item) => item.type === "radio")).toHaveLength(5)
    expect(allItems.find((item) => item.role === "togglefullscreen")).toBeDefined()
    expect(allItems.find((item) => item.role === "window")).toBeDefined()
    expect(allItems.find((item) => item.role === "minimize")).toMatchObject({ accelerator: "Alt+Cmd+M" })
  })

  test("places Loop Selection in the Edit menu", () => {
    const template = createApplicationMenuTemplate("darwin", () => {})
    const editMenu = template.find((item) => item.label === "Edit")

    expect(editMenu?.submenu?.find((item) => item.label === "Loop Selection")).toMatchObject({
      accelerator: "CmdOrCtrl+L",
    })
  })

  test("places Insert MIDI Clip(s) in the Tracks menu", () => {
    const template = createApplicationMenuTemplate("darwin", () => {})
    const tracksMenu = template.find((item) => item.label === "Tracks")

    expect(tracksMenu?.submenu?.find((item) => item.label === "Insert MIDI Clip(s)")).toMatchObject({
      accelerator: "CmdOrCtrl+Shift+M",
    })
  })

  test("mutates one installed menu for live state", () => {
    const sent: unknown[] = []

    const controller = createApplicationMenuController({
      platform: "darwin",
      sendCommand: (command) => sent.push(command),
    })

    const template = createApplicationMenuTemplate("darwin", () => {})
    const fake = createFakeMenu(template)
    let installedTemplate: ApplicationMenuTemplate[] = []
    controller.install({
      buildFromTemplate: (next) => {
        installedTemplate = next

        return fake.menu
      },
      setApplicationMenu: () => {},
    })
    expect(fake.items.get(applicationMenuItemIds.newProject)?.enabled).toBe(false)

    controller.setState({
      ready: true,
      canExportArchive: true,
      canUndo: true,
      canRedo: false,
      canCut: false,
      canCopy: true,
      canPaste: false,
      canSelectAll: true,
      canDuplicateSelection: true,
      canSplitSelection: true,
      canConsolidateSelection: true,
      canDeleteSelection: false,
      editableFocused: false,
      signedIn: true,
      metronomeEnabled: true,
      loopEnabled: false,
      gridEnabled: true,
      followEnabled: true,
      mixerEnabled: true,
      syncMix: true,
      gridDenominator: 8,
    })
    expect(fake.items.get(applicationMenuItemIds.newProject)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.exportArchive)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.undo)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.redo)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.duplicate)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.split)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.consolidate)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.delete)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.cut)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.copy)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.paste)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.selectAll)?.enabled).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.signIn)?.visible).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.logout)?.visible).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.metronome)?.checked).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.mixer)?.checked).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.grid8)?.checked).toBe(true)
    expect([...fake.items.entries()].filter(([id, item]) => id.startsWith("daw-menu-grid-") && item.checked)).toHaveLength(1)

    const grid = fake.items.get(applicationMenuItemIds.grid)

    if (!grid) throw new Error("Grid menu item was not installed.")
    grid.checked = false
    flatten(installedTemplate).find((item) => item.id === applicationMenuItemIds.grid)?.click?.()
    expect(sent).toEqual(["toggle-grid"])
    expect(grid.checked).toBe(true)
  })

  test("sends Edit cut, copy, paste and select all to the focused field, else to the timeline", () => {
    const sent: unknown[] = []
    const nativeCalls: string[] = []

    const controller = createApplicationMenuController({
      platform: "darwin",
      sendCommand: (command) => sent.push(command),
    })

    const fake = createFakeMenu(createApplicationMenuTemplate("darwin", () => {}))
    controller.install({
      buildFromTemplate: () => fake.menu,
      setApplicationMenu: () => {},
    })

    const webContents = {
      cut: () => nativeCalls.push("cut"),
      copy: () => nativeCalls.push("copy"),
      paste: () => nativeCalls.push("paste"),
      selectAll: () => nativeCalls.push("selectAll"),
    }

    const focusedWindow = { webContents }

    const invoke = (id: string) => {
      const item = fake.items.get(id)

      if (!item?.click) throw new Error(`${id} has no click`)
      item.click(item, focusedWindow)
    }

    const state: DesktopApplicationMenuState = {
      ready: true,
      canExportArchive: false,
      canUndo: false,
      canRedo: false,
      canCut: true,
      canCopy: true,
      canPaste: true,
      canSelectAll: true,
      canDuplicateSelection: false, canSplitSelection: false, canConsolidateSelection: false,
      canDeleteSelection: false,
      editableFocused: true,
      signedIn: false,
      metronomeEnabled: false,
      loopEnabled: false,
      gridEnabled: false,
      followEnabled: false,
      mixerEnabled: false,
      syncMix: false,
      gridDenominator: 4,
    }

    controller.setState(state)
    invoke(applicationMenuItemIds.cut)
    invoke(applicationMenuItemIds.copy)
    invoke(applicationMenuItemIds.paste)
    invoke(applicationMenuItemIds.selectAll)
    expect(nativeCalls).toEqual(["cut", "copy", "paste", "selectAll"])
    expect(sent).toEqual([])

    controller.setState({ ...state, canCut: false, editableFocused: false })
    expect(fake.items.get(applicationMenuItemIds.cut)?.enabled).toBe(false)
    invoke(applicationMenuItemIds.copy)
    invoke(applicationMenuItemIds.paste)
    invoke(applicationMenuItemIds.selectAll)
    expect(nativeCalls).toHaveLength(4)
    expect(sent).toEqual(["copy", "paste", "select-all"])
  })

  test("resets state after renderer loss", () => {
    const controller = createApplicationMenuController({
      platform: "linux",
      sendCommand: () => {},
    })

    const fake = createFakeMenu(createApplicationMenuTemplate("linux", () => {}))
    controller.install({
      buildFromTemplate: () => fake.menu,
      setApplicationMenu: () => {},
    })
    controller.setState({
      ready: true,
      canExportArchive: true,
      canUndo: true,
      canRedo: false,
      canCut: false,
      canCopy: true,
      canPaste: false,
      canSelectAll: true,
      canDuplicateSelection: true, canSplitSelection: true, canConsolidateSelection: true,
      canDeleteSelection: false,
      editableFocused: false,
      signedIn: true,
      metronomeEnabled: true,
      loopEnabled: true,
      gridEnabled: true,
      followEnabled: true,
      mixerEnabled: false,
      syncMix: true,
      gridDenominator: 16,
    })
    controller.reset()
    expect(fake.items.get(applicationMenuItemIds.newProject)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.exportArchive)?.enabled).toBe(false)
    expect(fake.items.get(applicationMenuItemIds.signIn)?.visible).toBe(true)
    expect(fake.items.get(applicationMenuItemIds.logout)?.visible).toBe(false)
  })

  test("applies a renderer menu state only from an allowed sender and only when it parses", () => {
    const handlers = new Map<string, Parameters<IpcMain["on"]>[1]>()
    const applied: DesktopApplicationMenuState[] = []
    let allowed = true
    const event: Electron.IpcMainEvent = Object.create(null)
    registerApplicationMenuIpc({
      ipcMain: {
        on: (channel, listener) => { handlers.set(channel, listener) },
      },
      applicationMenuStateAllowed: () => allowed,
      applicationMenuController: { setState: (state) => { applied.push(state) } },
    })

    const state: DesktopApplicationMenuState = {
      ready: true, canExportArchive: false, canUndo: false, canRedo: false, canCut: false, canCopy: false,
      canPaste: false, canSelectAll: false, canDuplicateSelection: false, canSplitSelection: false, canConsolidateSelection: false, canDeleteSelection: false,
      editableFocused: false, signedIn: false, metronomeEnabled: false, loopEnabled: false, gridEnabled: false,
      followEnabled: false, mixerEnabled: false, syncMix: false, gridDenominator: 4,
    }

    const send = handlers.get(applicationMenuStateChannel)

    if (!send) throw new Error("the menu state channel has no handler")
    send(event, { ...state, ready: "yes" })
    send(event, {})
    expect(applied).toEqual([])
    send(event, state)
    expect(applied).toEqual([state])
    allowed = false
    send(event, state)
    expect(applied).toHaveLength(1)
  })
})
