import type { ParameterGestureHandle } from "~/components/timeline/parameter-gesture-owner";

type MixerKnobGestureOptions = {
  value: () => number;
  onPreview: (value: number) => void;
  onCommit: (value: number, previousValue: number) => void;
  onCancel: (previousValue: number) => void;
};

// The knob reports a gesture through the owner contract every device control uses; this owner turns one gesture into
// previews while it lasts and a single commit when it ends, and a one-off value (double-click, typed) into a single commit.
export const createMixerKnobGesture = (options: MixerKnobGestureOptions) => {
  let gesture: { startValue: number; latest: number } | undefined;
  let oneOff = false;

  const owner: ParameterGestureHandle = {
    open: () => {
      gesture ??= { startValue: options.value(), latest: options.value() };
    },
    tick: (_holder, emit) => {
      if (!gesture) return false;
      emit();

      return true;
    },
    end: () => {
      const closed = gesture;

      gesture = undefined;

      if (closed && closed.latest !== closed.startValue) options.onCommit(closed.latest, closed.startValue);
    },
    cancel: () => {
      const closed = gesture;

      gesture = undefined;

      if (closed) options.onCancel(closed.startValue);
    },
    once: (emit) => {
      oneOff = true;
      emit();
      oneOff = false;
    },
    isOpen: () => gesture !== undefined,
    closed: () => 0,
  };

  const change = (value: number) => {
    if (oneOff) {
      options.onCommit(value, options.value());

      return;
    }

    if (gesture) gesture.latest = value;
    options.onPreview(value);
  };

  return { owner, change };
};
