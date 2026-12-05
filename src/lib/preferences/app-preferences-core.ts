import type { ConfigColorMode } from "@kobalte/core/color-mode"
import { parseHexColor } from "~/lib/color"
import { APP_PREFERENCES_VERSION_ROWS } from "~/lib/preferences/app-preferences-versions"
import { normalizeMidiSelectedInputIds } from "~/lib/midi/midi-input"
import type { RecordingCalibration, RecordingInputPreferences } from "~/lib/recording/recording-preferences"
import { DEFAULT_DAW_THEME_ID, parseThemeId, type DawThemeId } from "~/lib/theme/theme-registry"
import {
  isJsonBoolean,
  isJsonNumber,
  isJsonObject,
  isJsonString,
  type JsonValue,
} from "@daw-browser/shared"

export { parseHexColor } from "~/lib/color"

export const APP_PREFERENCES_STORAGE_KEY = "daw-browser.app-preferences.v1"
export const APP_PREFERENCES_VERSION = 10
export const TIMELINE_DEFAULT_TRACK_COLOR = "timeline-surface"
export const TIMELINE_DEFAULT_GROUP_COLOR = "timeline-surface"
const LEGACY_DARK_TIMELINE_SURFACE_COLOR = "#181824"
const LEGACY_BRANCH_TRACK_ROW_COLOR = "#64748b"
const LEGACY_BRANCH_GROUP_ROW_COLOR = "#475569"

export type AppTheme = ConfigColorMode

export type ResolvedAppTheme = "light" | "dark"

export type AudioSampleRatePreference = "default" | 44100 | 48000 | 96000

export type AudioLatencyMode = "interactive" | "balanced" | "playback"

export type AudioPreferences = {
  inputDeviceId: string
  outputDeviceId: string
  /** `coreaudio:<uid>` of the desktop native engine's device; empty is the system default. Never a MediaDevices id. */
  nativeInputDeviceId: string
  nativeOutputDeviceId: string
  sampleRate: AudioSampleRatePreference
  latencyMode: AudioLatencyMode
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  nativePlaybackEnabled: boolean
}

export type RecordingPreferences = RecordingInputPreferences & {
  portableEnabled: boolean
  manualOffsetFrames: number
  calibrations: RecordingCalibration[]
}

export type AppPreferences = {
  version: typeof APP_PREFERENCES_VERSION
  appearance: {
    theme: AppTheme
    themeId: DawThemeId
  }
  sidebar: {
    open: boolean
  }
  timeline: {
    defaultTrackColor: string
    defaultGroupColor: string
    follow: boolean
    /** View > Mixer: the mixer section of the track headers. */
    mixer: boolean
  }
  audio: AudioPreferences
  recording: RecordingPreferences
  /** Ableton's CPU meter: which readings the bar draws (both off hides it) and which one the text prints. */
  cpuMeter: {
    average: boolean
    current: boolean
    text: "average" | "current"
  }
  midi: {
    selectedInputIds: string[]
  }
  /** The browser's Preview toggle: selecting a sample auditions it. */
  browser: {
    preview: boolean
  }
}


export const defaultAppPreferences: AppPreferences = {
  version: APP_PREFERENCES_VERSION,
  appearance: {
    theme: "system",
    themeId: DEFAULT_DAW_THEME_ID
  },
  sidebar: {
    open: true
  },
  timeline: {
    defaultTrackColor: TIMELINE_DEFAULT_TRACK_COLOR,
    defaultGroupColor: TIMELINE_DEFAULT_GROUP_COLOR,
    follow: true,
    mixer: false,
  },
  audio: {
    inputDeviceId: "",
    outputDeviceId: "",
    nativeInputDeviceId: "",
    nativeOutputDeviceId: "",
    sampleRate: "default",
    latencyMode: "interactive",
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    nativePlaybackEnabled: true
  },
  recording: {
    portableEnabled: false,
    layout: "mono",
    inputChannel: 0,
    monitor: "off",
    gainDb: 0,
    invertPolarity: false,
    manualOffsetFrames: 0,
    calibrations: []
  },
  cpuMeter: {
    average: true,
    current: false,
    text: "average",
  },
  midi: {
    selectedInputIds: []
  },
  browser: {
    preview: true
  }
}

const isAppTheme = (value: JsonValue): value is AppTheme =>
  value === "system" || value === "light" || value === "dark"

export const parseAppTheme = (value: JsonValue): AppTheme =>
  isAppTheme(value) ? value : defaultAppPreferences.appearance.theme

const parseBoolean = (value: JsonValue, fallback: boolean): boolean =>
  isJsonBoolean(value) ? value : fallback

const parseDeviceId = (value: JsonValue): string => isJsonString(value) ? value : ""

const parseNativeDeviceId = (value: JsonValue): string =>
  isJsonString(value) && value.startsWith("coreaudio:") && value.length > "coreaudio:".length ? value : ""

const parseFiniteInteger = (value: JsonValue, minimum: number, maximum: number, fallback: number): number =>
  isJsonNumber(value) && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, Math.round(value)))
    : fallback

const parseFiniteNumber = (value: JsonValue, minimum: number, maximum: number, fallback: number): number =>
  isJsonNumber(value) && Number.isFinite(value)
    ? Math.min(maximum, Math.max(minimum, value))
    : fallback

export const parseAudioSampleRate = (value: JsonValue): AudioSampleRatePreference =>
  value === 44100 || value === 48000 || value === 96000 ? value : "default"

export const parseAudioLatencyMode = (value: JsonValue): AudioLatencyMode =>
  value === "balanced" || value === "playback" ? value : "interactive"

const isTimelineDefaultColorToken = (value: JsonValue): value is typeof TIMELINE_DEFAULT_TRACK_COLOR | typeof TIMELINE_DEFAULT_GROUP_COLOR =>
  value === TIMELINE_DEFAULT_TRACK_COLOR || value === TIMELINE_DEFAULT_GROUP_COLOR

export const timelineDefaultCreateColor = (color: string): string | undefined =>
  isTimelineDefaultColorToken(color) ? undefined : color

const normalizeTimelineDefaultColor = (value: JsonValue, fallback: string, legacyBranchDefault: string): string => {
  if (isTimelineDefaultColorToken(value)) return value
  const color = parseHexColor(isJsonString(value) ? value : undefined, fallback)
  const normalized = color.toLowerCase()

  return normalized === legacyBranchDefault || normalized === LEGACY_DARK_TIMELINE_SURFACE_COLOR ? fallback : color
}

export const normalizeRecordingCalibration = (value: JsonValue): RecordingCalibration | null => {
  if (!isJsonObject(value)) return null
  const unstableDeviceIds = new Set(["default", "communications"])

  if (
    !isJsonString(value.inputDeviceId) || value.inputDeviceId.length === 0 ||
    !isJsonString(value.outputDeviceId) || value.outputDeviceId.length === 0 ||
    !isJsonString(value.platformIdentity) || value.platformIdentity.length === 0 ||
    value.platformIdentity === "unknown" ||
    unstableDeviceIds.has(value.inputDeviceId) || unstableDeviceIds.has(value.outputDeviceId)
  ) return null

  if (
    !isJsonNumber(value.sampleRate) || !Number.isInteger(value.sampleRate) ||
    value.sampleRate < 8000 || value.sampleRate > 384000 ||
    !isJsonNumber(value.measuredRoundTripFrames) || !Number.isInteger(value.measuredRoundTripFrames) ||
    value.measuredRoundTripFrames < 0 || value.measuredRoundTripFrames > 1_920_000 ||
    !isJsonNumber(value.recordingOffsetFrames) || !Number.isInteger(value.recordingOffsetFrames) ||
    value.recordingOffsetFrames < -1_920_000 || value.recordingOffsetFrames > 1_920_000 ||
    !isJsonNumber(value.confidence) || !Number.isFinite(value.confidence) ||
    value.confidence < 0 || value.confidence > 1 ||
    !isJsonNumber(value.createdAtMs) || !Number.isSafeInteger(value.createdAtMs) || value.createdAtMs < 0
  ) return null

  return {
    inputDeviceId: value.inputDeviceId,
    outputDeviceId: value.outputDeviceId,
    sampleRate: value.sampleRate,
    measuredRoundTripFrames: value.measuredRoundTripFrames,
    recordingOffsetFrames: value.recordingOffsetFrames,
    confidence: value.confidence,
    platformIdentity: value.platformIdentity,
    createdAtMs: value.createdAtMs
  }
}

export const normalizeRecordingCalibrations = (value: JsonValue): RecordingCalibration[] => {
  if (!Array.isArray(value)) return []

  return value
    .map(normalizeRecordingCalibration)
    .filter((calibration) => calibration !== null)
    .sort((left, right) => right.createdAtMs - left.createdAtMs)
    .slice(0, 32)
}

export const normalizeRecordingInputPreferences = (
  value: RecordingInputPreferences,
): RecordingInputPreferences => ({
  layout: value.layout === "stereo" ? "stereo" : "mono",
  inputChannel: parseFiniteInteger(value.inputChannel, 0, 31, defaultAppPreferences.recording.inputChannel),
  monitor: value.monitor === "auto" || value.monitor === "on" ? value.monitor : "off",
  gainDb: parseFiniteNumber(value.gainDb, -60, 24, defaultAppPreferences.recording.gainDb),
  invertPolarity: parseBoolean(value.invertPolarity, defaultAppPreferences.recording.invertPolarity)
})

export const normalizeRecordingManualOffsetFrames = (value: number): number =>
  parseFiniteInteger(value, -1_920_000, 1_920_000, defaultAppPreferences.recording.manualOffsetFrames)

export const updateRecordingInputPreferences = (
  current: RecordingPreferences,
  input: RecordingInputPreferences,
): RecordingPreferences => ({
  ...current,
  ...normalizeRecordingInputPreferences(input)
})

export const updateRecordingCalibrations = (
  current: RecordingPreferences,
  calibrations: RecordingCalibration[],
): RecordingPreferences => ({
  ...current,
  calibrations: normalizeRecordingCalibrations(calibrations)
})

export const normalizeAppPreferences = (value: JsonValue): AppPreferences => {
  if (!isJsonObject(value)) return defaultAppPreferences

  const version = isJsonNumber(value.version) ? APP_PREFERENCES_VERSION_ROWS.get(value.version) : undefined

  if (!version) return defaultAppPreferences

  const appearance = isJsonObject(value.appearance) ? value.appearance : {}
  const sidebar = isJsonObject(value.sidebar) ? value.sidebar : {}
  const timeline = isJsonObject(value.timeline) ? value.timeline : {}
  const audio = version.audio && isJsonObject(value.audio) ? value.audio : {}
  const recording = version.recording && isJsonObject(value.recording) ? value.recording : {}
  const midi = version.midi && isJsonObject(value.midi) ? value.midi : {}
  const cpuMeter = isJsonObject(value.cpuMeter) ? value.cpuMeter : {}
  const browser = isJsonObject(value.browser) ? value.browser : {}

  return {
    version: APP_PREFERENCES_VERSION,
    appearance: {
      theme: parseAppTheme(appearance.theme),
      themeId: parseThemeId(appearance.themeId)
    },
    sidebar: {
      open: parseBoolean(sidebar.open, defaultAppPreferences.sidebar.open)
    },
    timeline: {
      defaultTrackColor: normalizeTimelineDefaultColor(
        timeline.defaultTrackColor,
        defaultAppPreferences.timeline.defaultTrackColor,
        LEGACY_BRANCH_TRACK_ROW_COLOR,
      ),
      defaultGroupColor: normalizeTimelineDefaultColor(
        timeline.defaultGroupColor,
        defaultAppPreferences.timeline.defaultGroupColor,
        LEGACY_BRANCH_GROUP_ROW_COLOR,
      ),
      follow: parseBoolean(timeline.follow, defaultAppPreferences.timeline.follow),
      mixer: parseBoolean(timeline.mixer, defaultAppPreferences.timeline.mixer),
    },
    audio: {
      inputDeviceId: parseDeviceId(audio.inputDeviceId),
      outputDeviceId: parseDeviceId(audio.outputDeviceId),
      nativeInputDeviceId: parseNativeDeviceId(audio.nativeInputDeviceId),
      nativeOutputDeviceId: parseNativeDeviceId(audio.nativeOutputDeviceId),
      sampleRate: parseAudioSampleRate(audio.sampleRate),
      latencyMode: parseAudioLatencyMode(audio.latencyMode),
      echoCancellation: parseBoolean(audio.echoCancellation, defaultAppPreferences.audio.echoCancellation),
      noiseSuppression: parseBoolean(audio.noiseSuppression, defaultAppPreferences.audio.noiseSuppression),
      autoGainControl: parseBoolean(audio.autoGainControl, defaultAppPreferences.audio.autoGainControl),
      nativePlaybackEnabled: version.nativePlayback === "ignored"
        ? defaultAppPreferences.audio.nativePlaybackEnabled
        : parseBoolean(audio.nativePlaybackEnabled, version.nativePlayback === "stored"
          ? defaultAppPreferences.audio.nativePlaybackEnabled
          : false),
    },
    recording: {
      portableEnabled: version.portableRecording
        ? parseBoolean(recording.portableEnabled, defaultAppPreferences.recording.portableEnabled)
        : defaultAppPreferences.recording.portableEnabled,
      layout: recording.layout === "stereo" ? "stereo" : "mono",
      inputChannel: parseFiniteInteger(recording.inputChannel, 0, 31, defaultAppPreferences.recording.inputChannel),
      monitor: recording.monitor === "auto" || recording.monitor === "on" ? recording.monitor : "off",
      gainDb: parseFiniteNumber(recording.gainDb, -60, 24, defaultAppPreferences.recording.gainDb),
      invertPolarity: parseBoolean(recording.invertPolarity, defaultAppPreferences.recording.invertPolarity),
      manualOffsetFrames: normalizeRecordingManualOffsetFrames(
        isJsonNumber(recording.manualOffsetFrames)
          ? recording.manualOffsetFrames
          : defaultAppPreferences.recording.manualOffsetFrames,
      ),
      calibrations: normalizeRecordingCalibrations(recording.calibrations)
    },
    cpuMeter: {
      average: parseBoolean(cpuMeter.average, defaultAppPreferences.cpuMeter.average),
      current: parseBoolean(cpuMeter.current, defaultAppPreferences.cpuMeter.current),
      text: cpuMeter.text === "current" ? "current" : "average",
    },
    midi: {
      selectedInputIds: normalizeMidiSelectedInputIds(midi.selectedInputIds)
    },
    browser: {
      preview: parseBoolean(browser.preview, defaultAppPreferences.browser.preview)
    }
  }
}
