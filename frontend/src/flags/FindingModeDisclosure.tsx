// The disclosure beside a finding that came from a test-mode or unverified
// run: it says so before anyone reads the finding as a real result.
import type { FlagOut } from "../api/types";
import { TEST_AI_DISCLOSURE, UNKNOWN_AI_DISCLOSURE } from "../domain/aiModeDisclosure";

export function FindingModeDisclosure({ mode, registry = false, id }: { mode: FlagOut["llm_mode"]; registry?: boolean; id?: string }) {
  if (mode === "real") return null;
  return <div id={id} className="signal-flag-mode">
    <strong>{registry && mode === "fake" ? "Check recorded in a test-mode run"
      : mode === "fake" ? TEST_AI_DISCLOSURE.title : UNKNOWN_AI_DISCLOSURE.title}</strong>
    <p>{registry && mode === "fake"
      ? "This record belongs to a test-mode run. Do not treat its saved provider values as evidence of a fresh external lookup."
      : mode === "fake" ? TEST_AI_DISCLOSURE.body
        : registry ? UNKNOWN_AI_DISCLOSURE.registry : UNKNOWN_AI_DISCLOSURE.finding}</p>
  </div>;
}
