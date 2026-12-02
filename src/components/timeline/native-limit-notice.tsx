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

// A track that uses a VST3 is silent in the browser; the desktop app plays it.
export const BrowserVst3Notice: Component<{ disabled: boolean }> = (props) => (
  <Show when={props.disabled}>
    <span
      role="status"
      class="basis-full pl-5 text-[10px] leading-none text-foreground"
      title="This track uses VST3 plug-ins, which run only in the desktop app. It is silent in the browser."
    >
      Desktop only
    </span>
  </Show>
);

export default NativeLimitNotice;
