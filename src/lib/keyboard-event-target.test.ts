import { expect, test } from "bun:test";
import { keyboardTargetOwner } from "./keyboard-event-target";

// The pointer-control selector keyboardTargetOwner uses: a range slider whose typed-value draft is closed.
const RANGE_SLIDER = 'input[type="range"]:not([data-typed-value-draft])';

class TestElement extends EventTarget {
  readonly isContentEditable = false;

  constructor(readonly tagName: string, private readonly isRangeSlider = false) {
    super();
  }

  closest(): null {
    return null;
  }

  matches(selector: string): boolean {
    return this.isRangeSlider && selector === RANGE_SLIDER;
  }
}

test("a range slider is a pointer control, not a text field, so it does not own timeline keys", () => {
  const previousElement = globalThis.Element;
  const previousHTMLElement = globalThis.HTMLElement;
  Reflect.set(globalThis, "Element", TestElement);
  Reflect.set(globalThis, "HTMLElement", TestElement);

  try {
    expect(keyboardTargetOwner([new TestElement("INPUT", true)])).toBeNull();
    expect(keyboardTargetOwner([new TestElement("INPUT")])).toBe("editable");
    expect(keyboardTargetOwner([new TestElement("DIV"), new TestElement("TEXTAREA")])).toBe("editable");
  } finally {
    Reflect.set(globalThis, "Element", previousElement);
    Reflect.set(globalThis, "HTMLElement", previousHTMLElement);
  }
});
