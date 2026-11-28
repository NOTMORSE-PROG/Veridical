import { describe, expect, it } from "vitest";
import type { BackgroundUpload } from "./BackgroundUploads";
import { needsGroup } from "./needsGroup";

const DONE: BackgroundUpload = { id: "a", fileName: "m.docx", size: 1, phase: "done", percent: null, serverOwned: true, manuscriptId: 4 };

describe("group step after a background upload", () => {
  it("asks for the group when the prepared manuscript was filed under no group", () => {
    expect(needsGroup({ ...DONE, groupLabel: "Ungrouped" })).toBe(true);
    expect(needsGroup({ ...DONE })).toBe(true);
  });

  it("does not ask once a group is set or confirmed, or before the file is ready", () => {
    expect(needsGroup({ ...DONE, groupLabel: "Group Alpha" })).toBe(false);
    expect(needsGroup({ ...DONE, groupLabel: "Ungrouped", groupConfirmed: true })).toBe(false);
    expect(needsGroup({ ...DONE, phase: "preparing", groupLabel: "Ungrouped" })).toBe(false);
  });
});
