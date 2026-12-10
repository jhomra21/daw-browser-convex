# Desktop release (macOS)

The Mac app ships as a signed, notarized DMG on GitHub Releases of the public repository `jhomra21/daw-browser-convex`. Installed apps update themselves through the free [update.electronjs.org](https://update.electronjs.org) service.

The product name is a placeholder (`Crossplat DAW`). It lives in one place, [`apps/desktop/product.ts`](../apps/desktop/product.ts), together with the bundle id (`dev.jhomra21.browserdaw`) and the release repository. The DMG file name, app name, and executable name all derive from it. The bundle id and the user data folder (`userDataDirectoryName`, `~/Library/Application Support/daw-browser`) are deliberately independent of the name, so a rename does not change the app identity or hide existing local projects.

## Prerequisites

- A **Developer ID Application** certificate in the login keychain. `security find-identity -v -p codesigning` must list it.
- A notarytool keychain profile named `DAW_NOTARY_PROFILE` (or set `APPLE_NOTARY_KEYCHAIN_PROFILE`). Create it once with `xcrun notarytool store-credentials DAW_NOTARY_PROFILE`.
- `VST3_SDK_PATH` pointing at the Steinberg VST3 SDK checkout. The release script rebuilds the native scanner, worker, and audio host from it.
- `GITHUB_TOKEN` with write access to the repository, only for publishing: `GITHUB_TOKEN=$(gh auth token)`.
- A Node.js that Electron Forge's ZIP extractor supports (<24.16 or <26.1). Set `DAW_FORGE_NODE` if the default `node` is newer.
- The DMG maker's native `macos-alias` module built for that same Node. `bun install` can compile it for a different Node ABI, and the DMG step then fails with `NODE_MODULE_VERSION`. Rebuild it with the Forge Node: `cd node_modules/macos-alias && PATH=$(dirname <forge node>):$PATH npx node-gyp rebuild`.

## Make

```sh
cd apps/desktop
VST3_SDK_PATH=/path/to/vst3sdk bun run release:mac:make
```

Output is in `apps/desktop/out/make/`:

- `Crossplat-DAW-arm64.dmg` (ULFO, app plus an Applications link)
- `zip/darwin/arm64/Crossplat DAW-darwin-arm64-<version>.zip` (required by Squirrel.Mac for auto-update)

Packaged builds use the checked-in production Convex URL, like the API base URL, so no `.env` is needed; an environment `VITE_CONVEX_URL` still overrides it.

The release script rebuilds the native artifacts, signs with the Developer ID identity (hardened runtime, per-binary entitlements), notarizes and staples the app, and verifies the packaged native artifact manifest (see [native-vst3.md](native-vst3.md)). After the DMG is made, a `postMake` hook renames it to the versionless name, signs it with `--timestamp`, submits it to `notarytool --wait`, staples it, and runs `xcrun stapler validate` and `spctl` on it. Packaging for local testing without signing is `DAW_LOCAL_UNSIGNED_PACKAGE=1` (via `bun run package`); that path only renames the DMG.

## Verify

```sh
dmg=apps/desktop/out/make/Crossplat-DAW-arm64.dmg
spctl -a -t open --context context:primary-signature -v "$dmg"   # accepted, source=Notarized Developer ID
xcrun stapler validate "$dmg"                                    # The validate action worked!
hdiutil attach -nobrowse -readonly "$dmg"
spctl -a -vv "/Volumes/Crossplat DAW/Crossplat DAW.app"              # accepted, source=Notarized Developer ID
hdiutil detach "/Volumes/Crossplat DAW"
```

Notarization does not run the app, so also launch the packaged binary once. A main-process startup error shows an Electron "A JavaScript error occurred in the main process" dialog and leaves no editor window:

```sh
app="apps/desktop/out/Crossplat DAW-darwin-arm64/Crossplat DAW.app"
"$app/Contents/MacOS/Crossplat-DAW" > /tmp/daw-launch.log 2>&1 & pid=$!
sleep 15
swift -e 'import CoreGraphics; let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]; for w in l where (w["kCGWindowOwnerPID"] as? Int) == '"$pid"' { print(w["kCGWindowName"] ?? "", w["kCGWindowBounds"] ?? "") }'
screencapture -x /tmp/daw-launch.png   # the DAW editor, not an error dialog
kill "$pid"
```

The window list must show a DAW window (not only a small dialog), and `/tmp/daw-launch.log` must not mention `JavaScript error`. The main bundle is also covered by `apps/desktop/main-bundle.test.ts`, which evaluates it in Node.

## Publish

```sh
cd apps/desktop
GITHUB_TOKEN=$(gh auth token) VST3_SDK_PATH=/path/to/vst3sdk bun run release:mac:publish
```

The command fails immediately when `GITHUB_TOKEN` is unset, before any build work. It makes the release, then uploads the DMG and zip to a **draft** release tagged `v<version>`, where `<version>` is `apps/desktop/package.json`'s `version` (the single version source). Bump it before every release; tags are never reused.

Review the draft at <https://github.com/jhomra21/daw-browser-convex/releases>: check both assets are attached, write the notes, and press **Publish release**. Nothing is visible to the update service or the download link until then.

## Download and updates

Stable download link, always the newest published release:

`https://github.com/jhomra21/daw-browser-convex/releases/latest/download/Crossplat-DAW-arm64.dmg`

The packaged, signed Mac app calls `update-electron-app` once the main window exists. It asks `https://update.electronjs.org/jhomra21/daw-browser-convex/darwin-arm64/<current version>`, which looks at published, non-draft, non-prerelease GitHub releases with valid semver tags and a darwin zip. The check runs at startup and then every 10 minutes (the library default). An update downloads in the background, then a dialog titled "Application Update" shows the release name and "A new version has been downloaded. Restart the application to apply the updates." with **Restart** and **Later**.

Restart calls `autoUpdater.quitAndInstall()`, which closes the window first, so the normal close flow (project flush, unsaved-changes and recording prompts) still runs. Choosing **Later** applies the update at the next launch. Auto-update is off in development, in `DAW_LOCAL_UNSIGNED_PACKAGE=1` builds, and on every platform except macOS.

## Current limits

- Apple Silicon (arm64) only. There is no Intel or universal build.
- The app ships on Electron 45, which requires macOS 13 or newer (Electron 44 dropped macOS 12). Per <https://releases.electronjs.org/schedule>, Electron 45 reached stable on Oct 19, 2026 and its end of life is tentatively Apr 26, 2027, so plan the next Electron upgrade before then.
- Windows (Squirrel maker) is configured but not part of this pipeline.
- The first release cannot be update-tested end to end; updating from `0.1.0` needs a published `0.1.1` or later.
