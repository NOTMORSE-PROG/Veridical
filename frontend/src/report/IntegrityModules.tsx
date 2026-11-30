// F4–F7/4h: selection is independent of saved execution state and finding counts.
import type { IntegrityModuleOut } from "../api/types";
import { checkKindMeta } from "../domain/checkKind";
import { Button } from "../ui/Button";
import { SignalIcon, type SignalIconName } from "../ui/icons";
import { ReportIcon, type ReportIconName } from "./ReportVisuals";

export const INTEGRITY_MODULES = [
  { kind: "internal_agreement", label: "Internal agreement", icon: "agreement" },
  { kind: "citation_integrity", label: "Citation integrity", icon: "citation" },
  { kind: "statistical_forensics", label: "Statistical checks", icon: "statistics" },
  { kind: "originality_reuse", label: "Originality and reuse", icon: "originality" },
] as const satisfies readonly { kind: string; label: string; icon: ReportIconName }[];
export type IntegrityKind = typeof INTEGRITY_MODULES[number]["kind"];
export function selectedIntegrityModule(value: string | null): IntegrityKind {
  return INTEGRITY_MODULES.find(module => module.kind === value)?.kind ?? INTEGRITY_MODULES[0].kind;
}
const STATE_LABEL: Record<IntegrityModuleOut["state"], string> = {
  completed: "Completed", partial: "Ran only in part", incomplete: "Not fully run",
  not_applicable: "Not applicable", not_recorded: "Status not recorded",
};

// How a check ran, as a shape beside the word: a tick only for a full run.
const STATE_ICON: Record<IntegrityModuleOut["state"], SignalIconName> = {
  completed: "check", partial: "warning", incomplete: "warning", not_applicable: "minus", not_recorded: "neutral-circle",
};

export function IntegrityModuleNavigation({ selected, onSelect, modules, counts, controls, stateLabels, countLabels, hint = null }: {
  selected: IntegrityKind; onSelect: (kind: IntegrityKind) => void;
  modules?: IntegrityModuleOut[]; counts: ReadonlyMap<string, number>; controls: string;
  // A more exact label for a check's state, e.g. originality's "Some text not compared".
  stateLabels?: Partial<Record<IntegrityKind, string>>;
  /** The count line in the page's own units, e.g. findings and comparison leads. */
  countLabels?: Partial<Record<IntegrityKind, string>>;
  /** One line above the checks, for a page that does not say how to use them. */
  hint?: string | null;
}) {
  const savedRecords = (n: number) => `${n} saved ${n === 1 ? "record" : "records"}`;
  return <nav className="signal-integrity-modules" aria-label="Manuscript check modules">{hint && <p className="signal-field-hint">{hint}</p>}<div role="group" aria-label="Integrity check modules">
    {INTEGRITY_MODULES.map(module => <Button key={module.kind} variant="secondary"
      aria-pressed={selected === module.kind} aria-controls={controls} onClick={() => onSelect(module.kind)}>
      <span className="signal-rv-module-name"><ReportIcon name={module.icon} size={20} />{module.label}</span>
      <small className="signal-rv-module-state"><SignalIcon name={STATE_ICON[modules?.find(saved => saved.check_kind === module.kind)?.state ?? "not_recorded"]} size={16} />{stateLabels?.[module.kind] ?? STATE_LABEL[modules?.find(saved => saved.check_kind === module.kind)?.state ?? "not_recorded"]}</small>
      <small>{countLabels?.[module.kind] ?? savedRecords(counts.get(module.kind) ?? 0)}</small>
    </Button>)}
  </div></nav>;
}

export function IntegrityModuleSummary({ kind }: { kind: IntegrityKind }) {
  return <header className="signal-integrity-module-summary"><p className="signal-section-kicker">Selected check</p><h3>{INTEGRITY_MODULES.find(module => module.kind === kind)?.label}</h3><p>{checkKindMeta(kind).verificationPrompt}</p></header>;
}
