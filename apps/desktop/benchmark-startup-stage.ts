export const benchmarkStartupStage = (
  enabled: string | undefined,
  stage: "before-native-helper" | "after-native-helper" | "before-socket" | "after-socket" | "window-created" | "window-loaded" | "unexpected-window-loaded" | "session-committed",
  log: (line: string) => void,
  // Wall-clock stamp for stages the harness lines up with renderer marks (performance.timeOrigin + mark time).
  epochMs?: number,
) => {
  if (enabled === "1") log(epochMs === undefined ? `[benchmark-startup] ${stage}` : `[benchmark-startup] ${stage} epochMs=${epochMs}`)
}

export const benchmarkLoadFailure = (
  enabled: string | undefined, code: number, _url: string, log: (line: string) => void,
) => {
  if (enabled === "1") log(`[benchmark-startup] load-failed code=${code}`)
}
