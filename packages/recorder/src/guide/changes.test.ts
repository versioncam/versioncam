import { describe, expect, it } from "vitest";
import type { Guide, GuideStep } from "./model.js";
import { compareGuides } from "./changes.js";

function step(
  n: number,
  call: string,
  sentence: string,
  extra: Partial<GuideStep> = {},
): GuideStep {
  return { n, step: n * 2, call, sentence, t: n, ...extra };
}

function guide(steps: GuideStep[]): Guide {
  return {
    version: 1,
    clipId: "01-create-a-shipment",
    title: "Create a shipment",
    recorder: "0.8.1",
    appCommit: "7e216bb",
    duration: 7,
    fps: 60,
    steps,
    beats: [],
  };
}

const before = guide([
  step(1, "typeInto", 'Type "Mira Halloran" into **Recipient**.', {
    control: { role: "textbox", name: "Recipient", label: "Recipient" },
    text: "Mira Halloran",
    look: "a",
  }),
  step(2, "typeInto", 'Type "Reykjavík" into **Destination**.', {
    control: { role: "textbox", name: "Destination", label: "Destination" },
    text: "Reykjavík",
    look: "a",
  }),
  step(3, "click", "Click **Create shipment**.", {
    control: {
      role: "button",
      name: "Create shipment",
      label: "Create shipment",
    },
    look: "b",
  }),
]);

describe("compareGuides", () => {
  it("names the steps whose control was renamed, and only those", () => {
    const after = guide([
      {
        ...before.steps[0],
        sentence: 'Type "Mira Halloran" into **Send to**.',
        control: { role: "textbox", name: "Send to", label: "Send to" },
        look: "a",
      },
      before.steps[1],
      {
        ...before.steps[2],
        sentence: "Click **New shipment**.",
        control: {
          role: "button",
          name: "New shipment",
          label: "New shipment",
        },
        look: "c",
      },
    ]);
    expect(compareGuides(before, after).text).toBe(
      [
        "Create a shipment: 2 of 3 steps changed.",
        "  Step 1: **Recipient** is now **Send to**.",
        "  Step 3: **Create shipment** is now **New shipment**.",
        "",
      ].join("\n"),
    );
  });

  it("tells a change a screen reader hears from one on the screen", () => {
    const labelled = guide([
      before.steps[0],
      before.steps[1],
      {
        ...before.steps[2],
        control: {
          role: "button",
          name: "Create shipment",
          label: "Create shipment",
        },
      },
    ]);
    const after = guide([
      before.steps[0],
      before.steps[1],
      {
        ...before.steps[2],
        control: {
          role: "button",
          name: "Create a shipment",
          label: "Create shipment",
        },
      },
    ]);
    expect(compareGuides(labelled, after).text).toContain(
      '  Step 3: **Create shipment** looks the same, but a screen reader now hears "Create a shipment" where it heard "Create shipment".',
    );
  });

  it("says when nothing changed", () => {
    expect(compareGuides(before, before).text).toBe(
      "Create a shipment: no step changed.\n",
    );
  });

  it("reports typed text that changed", () => {
    const after = guide([
      {
        ...before.steps[0],
        sentence: 'Type "Ada Whitfield" into **Recipient**.',
        text: "Ada Whitfield",
      },
      before.steps[1],
      before.steps[2],
    ]);
    expect(compareGuides(before, after).text).toContain(
      '  Step 1: it types "Ada Whitfield" now, where it typed "Mira Halloran".',
    );
  });

  it("reports a control that looks different under the same name", () => {
    const after = guide([
      before.steps[0],
      before.steps[1],
      { ...before.steps[2], look: "z" },
    ]);
    expect(compareGuides(before, after).text).toContain(
      "  Step 3: **Create shipment** looks different. Its name has not changed.",
    );
  });

  it("reports a step added and a step removed, without shifting the rest", () => {
    const added = guide([
      before.steps[0],
      before.steps[1],
      step(3, "click", "Select **Express**.", {
        control: { role: "checkbox", name: "Express" },
      }),
      { ...before.steps[2], n: 4 },
    ]);
    const changes = compareGuides(before, added);
    expect(changes.text).toBe(
      "Create a shipment: 1 of 4 steps changed.\n  Step 3 is new: Select **Express**.\n",
    );
    const removed = guide([before.steps[0], { ...before.steps[2], n: 2 }]);
    expect(compareGuides(before, removed).text).toBe(
      "Create a shipment: 0 of 2 steps changed, and 1 step was removed.\n" +
        '  Step 2 of the old guide is gone. It read: Type "Reykjavík" into **Destination**.\n',
    );
  });
});
