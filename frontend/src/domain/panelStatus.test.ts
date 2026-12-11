import { describe, expect, it } from "vitest";
import { panelNextStep } from "./panelStatus";

const chair = { display_name: "Dr. Reyes", deactivated: false };
const base = { assigned: 3, submitted: 3, chair, recorded: false, checkRunId: 9 };

describe("panelNextStep", () => {
  it("asks for a panel first, then a chair, then the sheets, then the chair's record", () => {
    expect(panelNextStep({ ...base, assigned: 0, submitted: 0 })).toMatchObject({ id: "assign_panel", to: "/panel" });
    expect(panelNextStep({ ...base, chair: null })).toMatchObject({ id: "name_chair", to: "/panel" });
    expect(panelNextStep({ ...base, submitted: 1 })).toMatchObject({ id: "waiting_sheets", label: "Waiting for 2 sheets", to: "/panel/checks/9" });
    expect(panelNextStep({ ...base, submitted: 2 }).label).toBe("Waiting for 1 sheet");
    const waiting = panelNextStep(base);
    expect(waiting).toMatchObject({ id: "waiting_chair" });
    expect(waiting.to).toBeUndefined();
    expect(waiting.detail).toContain("Dr. Reyes");
  });

  it("treats a switched-off chair as no chair", () => {
    expect(panelNextStep({ ...base, chair: { ...chair, deactivated: true } })).toMatchObject({ id: "name_chair" });
  });

  it("makes no claim about the chair until the panel has been read", () => {
    expect(panelNextStep({ ...base, chair: undefined, submitted: 1 }).id).toBe("waiting_sheets");
    expect(panelNextStep({ ...base, chair: undefined }).id).toBe("waiting_chair");
  });

  it("is finished, with no link, once a result is recorded", () => {
    const step = panelNextStep({ ...base, recorded: true, assigned: 0 });
    expect(step.id).toBe("result_recorded");
    expect(step.to).toBeUndefined();
  });
});
