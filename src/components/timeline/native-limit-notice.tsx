import { Show, type Component } from "solid-js";

// A neutral title-bar marker for a routing the native engine does not support yet (E6). It sits on the element the
// routing belongs to and is no failure: playback continues unchanged.
const NativeLimitNotice: Component<{ reason: string | undefined }> = (props) => (
  <Show when={props.reason}>
    {(reason) => (
      <span
        role="status"
        class="shrink-0 text-[10px] text-muted-foreground"
        title={`${reason()} Playback continues unchanged.`}
      >
        Not supported yet
      </span>
    )}
  </Show>
);

// A track that uses a VST3, or plays into a group that does, is silent in the browser; the desktop app plays it.
export const BrowserVst3Notice: Component<{ reason: "uses-vst3" | "routes-into-vst3" | undefined }> = (props) => (
  <Show when={props.reason}>
    {(reason) => (
      <span
        role="status"
        class="basis-full whitespace-nowrap pl-5 text-[10px] leading-none text-foreground"
        title={reason() === "uses-vst3"
          ? "This track uses VST3 plug-ins, which run only in the desktop app. It is silent in the browser."
          : "This track plays into a group that uses VST3 plug-ins, which run only in the desktop app. It is silent in the browser."}
      >
        Desktop only
      </span>
    )}
  </Show>
);

export default NativeLimitNotice;
