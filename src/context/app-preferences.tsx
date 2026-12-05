import { createContext, createEffect, createSignal, type ParentComponent, useContext } from "solid-js"
import { useColorMode } from "@kobalte/core/color-mode"
import { assertDefined } from "@daw-browser/shared"
import {
  createPersistedAppPreferencesWithInitial,
  normalizeRecordingManualOffsetFrames,
  parseHexColor,
  TIMELINE_DEFAULT_GROUP_COLOR,
  TIMELINE_DEFAULT_TRACK_COLOR,
  timelineDefaultCreateColor,
  updateRecordingCalibrations,
  updateRecordingInputPreferences,
  type AppPreferences,
  type AppTheme,
  type AudioLatencyMode,
  type AudioPreferences,
  type AudioSampleRatePreference,
  type ResolvedAppTheme
} from "~/lib/preferences/app-preferences"
import { themeColorInputValue } from "~/lib/preferences/theme-color-input"
import { applyDawTheme, resolveDawThemeById, type ResolvedThemeTokens } from "~/lib/theme/theme-resolver"
import { DEFAULT_DAW_THEME_ID, themeOptions, type DawThemeId, type DawThemeOption } from "~/lib/theme/theme-registry"
import { resolveAudioRuntimeConfiguration } from "~/lib/audio-settings-core"
import { configureAudioEngine, configureDesiredAudioOutputDevice } from "~/lib/audio-engine-singleton"
import type { RecordingCalibration, RecordingInputPreferences } from "~/lib/recording/recording-preferences"

type AppPreferencesContextValue = {
  appearance: {
    theme: () => AppTheme
    themeId: () => DawThemeId
    themeOptions: () => readonly DawThemeOption[]
    resolvedTheme: () => ResolvedAppTheme
    themeTokens: () => ResolvedThemeTokens
    activeThemeSelection: () => AppTheme | DawThemeId
    setTheme: (theme: AppTheme) => void
    setThemeId: (id: DawThemeId) => void
    previewThemeSelection: (selection: AppTheme | DawThemeId) => void
    commitThemeSelection: (selection: AppTheme | DawThemeId) => void
    cancelThemePreview: () => void
  }
  sidebar: {
    open: () => boolean
    setOpen: (open: boolean) => void
  }
  timeline: {
    defaultTrackColor: () => string
    defaultGroupColor: () => string
    defaultTrackColorInput: () => string
    defaultGroupColorInput: () => string
    defaultTrackCreateColor: () => string | undefined
    defaultGroupCreateColor: () => string | undefined
    setDefaultTrackColor: (color: string) => void
    setDefaultGroupColor: (color: string) => void
    resetDefaultTrackColor: () => void
    resetDefaultGroupColor: () => void
    follow: () => boolean
    setFollow: (enabled: boolean) => void
    mixer: () => boolean
    setMixer: (enabled: boolean) => void
  }
  audio: {
    preferences: () => AudioPreferences
    setInputDeviceId: (deviceId: string) => void
    setOutputDeviceId: (deviceId: string) => void
    setNativeInputDeviceId: (deviceId: string) => void
    setNativeOutputDeviceId: (deviceId: string) => void
    setSampleRate: (sampleRate: AudioSampleRatePreference) => void
    setLatencyMode: (latencyMode: AudioLatencyMode) => void
    setEchoCancellation: (enabled: boolean) => void
    setNoiseSuppression: (enabled: boolean) => void
    setAutoGainControl: (enabled: boolean) => void
    setNativePlaybackEnabled: (enabled: boolean) => void
  }
  recording: {
    preferences: () => AppPreferences["recording"]
    setPortableEnabled: (enabled: boolean) => void
    setInputConfiguration: (configuration: RecordingInputPreferences) => void
    setManualOffsetFrames: (frames: number) => void
    setCalibrations: (calibrations: RecordingCalibration[]) => void
  }
  cpuMeter: {
    preferences: () => AppPreferences["cpuMeter"]
    setAverage: (enabled: boolean) => void
    setCurrent: (enabled: boolean) => void
    setText: (text: AppPreferences["cpuMeter"]["text"]) => void
  }
  midi: {
    selectedInputIds: () => readonly string[]
    setSelectedInputIds: (ids: string[]) => void
  }
  browser: {
    preview: () => boolean
    setPreview: (enabled: boolean) => void
  }
}

const AppPreferencesContext = createContext<AppPreferencesContextValue | null>(null)

type AppPreferencesProviderProps = {
  initialPreferences: AppPreferences
}

export const AppPreferencesProvider: ParentComponent<AppPreferencesProviderProps> = (props) => {
  const { colorMode, setColorMode } = useColorMode()
  const [preferences, setPreferences] = createPersistedAppPreferencesWithInitial(props.initialPreferences)
  const [previewThemeId, setPreviewThemeId] = createSignal<DawThemeId | null>(null)
  const [previewTheme, setPreviewTheme] = createSignal<AppTheme | null>(null)

  const [themeTokens, setThemeTokens] = createSignal<ResolvedThemeTokens>(
    resolveDawThemeById(preferences.appearance.themeId, colorMode())
  )

  const activeThemeId = () => previewThemeId() ?? preferences.appearance.themeId
  const activeTheme = () => previewTheme() ?? preferences.appearance.theme

  const activeThemeSelection = () => {
    const themeId = activeThemeId()

    return themeId === DEFAULT_DAW_THEME_ID ? activeTheme() : themeId
  }

  createEffect(
    () => activeTheme(),
    (theme) => {
      setColorMode(theme)
    },
  )

  createEffect(
    () => ({ themeId: activeThemeId(), mode: colorMode() }),
    ({ themeId, mode }) => {
      const result = applyDawTheme(themeId, mode)

      if (!result.changed) return
      setThemeTokens(result.tokens)
    },
  )

  createEffect(
    () => resolveAudioRuntimeConfiguration(preferences.audio),
    (configuration) => {
      configureAudioEngine(configuration)
    },
  )

  createEffect(
    () => preferences.audio.outputDeviceId,
    (outputDeviceId) => {
      configureDesiredAudioOutputDevice(outputDeviceId)
    },
  )

  const setTheme = (theme: AppTheme) => {
    if (preferences.appearance.theme === theme) return
    setPreferences((draft) => { draft.appearance.theme = theme })
  }

  const setThemeId = (id: DawThemeId) => {
    if (preferences.appearance.themeId === id) return
    setPreferences((draft) => { draft.appearance.themeId = id })
  }

  const previewThemeSelection = (selection: AppTheme | DawThemeId) => {
    if (selection === "system" || selection === "light" || selection === "dark") {
      setPreviewThemeId(DEFAULT_DAW_THEME_ID)
      setPreviewTheme(selection)

      return
    }

    setPreviewThemeId(selection)
    setPreviewTheme(null)
  }

  const commitThemeSelection = (selection: AppTheme | DawThemeId) => {
    if (selection === "system" || selection === "light" || selection === "dark") {
      setThemeId(DEFAULT_DAW_THEME_ID)
      setTheme(selection)
    } else {
      setThemeId(selection)
    }

    setPreviewThemeId(null)
    setPreviewTheme(null)
  }

  const cancelThemePreview = () => {
    setPreviewThemeId(null)
    setPreviewTheme(null)
  }

  const setSidebarOpen = (open: boolean) => {
    if (preferences.sidebar.open === open) return
    setPreferences((draft) => { draft.sidebar.open = open })
  }

  const setDefaultTrackColor = (color: string) => {
    const nextColor = parseHexColor(color, preferences.timeline.defaultTrackColor)

    if (preferences.timeline.defaultTrackColor === nextColor) return
    setPreferences((draft) => { draft.timeline.defaultTrackColor = nextColor })
  }

  const setDefaultGroupColor = (color: string) => {
    const nextColor = parseHexColor(color, preferences.timeline.defaultGroupColor)

    if (preferences.timeline.defaultGroupColor === nextColor) return
    setPreferences((draft) => { draft.timeline.defaultGroupColor = nextColor })
  }

  const resetDefaultTrackColor = () => {
    if (preferences.timeline.defaultTrackColor === TIMELINE_DEFAULT_TRACK_COLOR) return
    setPreferences((draft) => { draft.timeline.defaultTrackColor = TIMELINE_DEFAULT_TRACK_COLOR })
  }

  const resetDefaultGroupColor = () => {
    if (preferences.timeline.defaultGroupColor === TIMELINE_DEFAULT_GROUP_COLOR) return
    setPreferences((draft) => { draft.timeline.defaultGroupColor = TIMELINE_DEFAULT_GROUP_COLOR })
  }

  const setFollow = (enabled: boolean) => {
    if (preferences.timeline.follow === enabled) return
    setPreferences((draft) => { draft.timeline.follow = enabled })
  }

  const setMixer = (enabled: boolean) => {
    if (preferences.timeline.mixer === enabled) return
    setPreferences((draft) => { draft.timeline.mixer = enabled })
  }

  const resolveDefaultTimelineColor = (color: string) => {
    if (color === TIMELINE_DEFAULT_TRACK_COLOR) return `var(--${TIMELINE_DEFAULT_TRACK_COLOR})`

    if (color === TIMELINE_DEFAULT_GROUP_COLOR) return `var(--${TIMELINE_DEFAULT_GROUP_COLOR})`

    return color
  }

  const resolveDefaultTimelineColorInput = (color: string) => {
    return themeColorInputValue(color, themeTokens(), activeThemeId(), colorMode())
  }

  return (
    <AppPreferencesContext
      value={{
        appearance: {
          theme: () => preferences.appearance.theme,
          themeId: () => activeThemeId(),
          themeOptions: () => themeOptions,
          resolvedTheme: colorMode,
          themeTokens,
          activeThemeSelection,
          setTheme,
          setThemeId,
          previewThemeSelection,
          commitThemeSelection,
          cancelThemePreview
        },
        sidebar: {
          open: () => preferences.sidebar.open,
          setOpen: setSidebarOpen
        },
        timeline: {
          defaultTrackColor: () => resolveDefaultTimelineColor(preferences.timeline.defaultTrackColor),
          defaultGroupColor: () => resolveDefaultTimelineColor(preferences.timeline.defaultGroupColor),
          defaultTrackColorInput: () => resolveDefaultTimelineColorInput(preferences.timeline.defaultTrackColor),
          defaultGroupColorInput: () => resolveDefaultTimelineColorInput(preferences.timeline.defaultGroupColor),
          defaultTrackCreateColor: () => timelineDefaultCreateColor(preferences.timeline.defaultTrackColor),
          defaultGroupCreateColor: () => timelineDefaultCreateColor(preferences.timeline.defaultGroupColor),
          setDefaultTrackColor,
          setDefaultGroupColor,
          resetDefaultTrackColor,
          resetDefaultGroupColor,
          follow: () => preferences.timeline.follow,
          setFollow,
          mixer: () => preferences.timeline.mixer,
          setMixer,
        },
        audio: {
          preferences: () => preferences.audio,
          setInputDeviceId: (deviceId) => setPreferences((draft) => { draft.audio.inputDeviceId = deviceId }),
          setOutputDeviceId: (deviceId) => setPreferences((draft) => { draft.audio.outputDeviceId = deviceId }),
          setNativeInputDeviceId: (deviceId) => setPreferences((draft) => { draft.audio.nativeInputDeviceId = deviceId }),
          setNativeOutputDeviceId: (deviceId) => setPreferences((draft) => { draft.audio.nativeOutputDeviceId = deviceId }),
          setSampleRate: (sampleRate) => setPreferences((draft) => { draft.audio.sampleRate = sampleRate }),
          setLatencyMode: (latencyMode) => setPreferences((draft) => { draft.audio.latencyMode = latencyMode }),
          setEchoCancellation: (enabled) => setPreferences((draft) => { draft.audio.echoCancellation = enabled }),
          setNoiseSuppression: (enabled) => setPreferences((draft) => { draft.audio.noiseSuppression = enabled }),
          setAutoGainControl: (enabled) => setPreferences((draft) => { draft.audio.autoGainControl = enabled }),
          setNativePlaybackEnabled: (enabled) => setPreferences((draft) => { draft.audio.nativePlaybackEnabled = enabled }),
        },
        recording: {
          preferences: () => preferences.recording,
          setPortableEnabled: (enabled) => setPreferences((draft) => { draft.recording.portableEnabled = enabled }),
          setInputConfiguration: (configuration) =>
            setPreferences((draft) => { Object.assign(draft.recording, updateRecordingInputPreferences(draft.recording, configuration)) }),
          setManualOffsetFrames: (frames) =>
            setPreferences((draft) => { draft.recording.manualOffsetFrames = normalizeRecordingManualOffsetFrames(frames) }),
          setCalibrations: (calibrations) =>
            setPreferences((draft) => { Object.assign(draft.recording, updateRecordingCalibrations(draft.recording, calibrations)) })
        },
        cpuMeter: {
          preferences: () => preferences.cpuMeter,
          setAverage: (enabled) => setPreferences((draft) => { draft.cpuMeter.average = enabled }),
          setCurrent: (enabled) => setPreferences((draft) => { draft.cpuMeter.current = enabled }),
          setText: (text) => setPreferences((draft) => { draft.cpuMeter.text = text }),
        },
        midi: {
          selectedInputIds: () => preferences.midi.selectedInputIds,
          setSelectedInputIds: (ids) =>
            setPreferences((draft) => { draft.midi.selectedInputIds = ids })
        },
        browser: {
          preview: () => preferences.browser.preview,
          setPreview: (enabled) => setPreferences((draft) => { draft.browser.preview = enabled })
        }
      }}
    >
      {props.children}
    </AppPreferencesContext>
  )
}

export const useAppPreferences = () => {
  const context = useContext(AppPreferencesContext)

  return assertDefined(context, "useAppPreferences must be used within AppPreferencesProvider.")
}
