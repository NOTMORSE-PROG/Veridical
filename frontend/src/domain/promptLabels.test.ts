import { describe, expect, it } from "vitest";
import { hasPromptLabel, modelLabel, promptLabel } from "./promptLabels";

describe("plain names for recorded AI steps and models", () => {
  it("names a known step in words", () => {
    expect(promptLabel("semantic_grading")).toBe("Semantic criterion review");
    expect(promptLabel("rubric_decomposition")).toBe("Rubric preparation");
    expect(hasPromptLabel("semantic_grading")).toBe(true);
  });

  it("turns an unknown step id into readable words instead of showing the id", () => {
    expect(promptLabel("semantic_support")).toBe("Semantic support");
    expect(hasPromptLabel("semantic_support")).toBe(false);
  });

  it("names the test stand-in as one and leaves a real model's name alone", () => {
    expect(modelLabel("fake")).toBe("Test fixtures (no AI model)");
    expect(modelLabel("gemini-3.5-flash-lite")).toBe("gemini-3.5-flash-lite");
  });
});
