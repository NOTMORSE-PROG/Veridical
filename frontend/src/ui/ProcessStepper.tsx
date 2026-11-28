// The one stepper. It answers one question about one manuscript: where it is
// in the process and what it waits for. Four marker shapes (check, bold
// number, plain number, minus) and four words carry the state; colour is
// never the only cue. Steps never lock: a step is a link whenever its
// destination exists, whatever its state.
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import {
  PROCESS_COPY,
  PROCESS_STATE_WORDS,
  processPosition,
  type ProcessStep,
} from "../domain/processSteps";
import { cx } from "./cx";
import { SignalIcon } from "./icons";
import { useMediaQuery } from "./useMediaQuery";

export type ProcessStepperDensity = "full" | "inline" | "labels" | "compact";

function stateWord(step: ProcessStep): string {
  return step.state === "current" ? PROCESS_COPY.current : PROCESS_STATE_WORDS[step.state];
}

// "Step 3 of 6, Check, Running": position, label, then the status line where
// one is drawn and the state word otherwise.
function stepName(step: ProcessStep, index: number, total: number, showStatus: boolean): string {
  const tail = showStatus && step.status ? step.status : stateWord(step);
  return `${PROCESS_COPY.stepName(index + 1, total)}, ${step.label}, ${tail}`;
}

function Marker({ step, index }: { step: ProcessStep; index: number }) {
  return (
    <span className="signal-process-stepper__marker" aria-hidden="true">
      {step.state === "done" ? <SignalIcon name="check" size={16} />
        : step.state === "not_needed" ? <SignalIcon name="minus" size={16} />
          : index + 1}
    </span>
  );
}

function StepList({ steps, showStatus, vertical = false }: { steps: readonly ProcessStep[]; showStatus: boolean; vertical?: boolean }) {
  return (
    <ol className={cx("signal-process-stepper__list", vertical && "signal-process-stepper__list--vertical")}>
      {steps.map((step, index) => {
        const body = <>
          <Marker step={step} index={index} />
          <span className="signal-process-stepper__text">
            <span className="signal-process-stepper__label">
              <span className="signal-visually-hidden">{PROCESS_COPY.stepName(index + 1, steps.length)}, </span>
              {step.label}
              {!showStatus && step.brief && <span className="signal-process-stepper__brief"> ({step.brief})</span>}
              {/* The state is spoken even where no status line is drawn. */}
              {(!showStatus || !step.status) && <span className="signal-visually-hidden">, {stateWord(step)}</span>}
            </span>
            {showStatus && step.status && (
              <span className="signal-process-stepper__status">
                <span className="signal-visually-hidden">, </span>
                {step.problem && <SignalIcon name="warning" size={16} />}
                {step.status}
              </span>
            )}
          </span>
        </>;
        return (
          <li
            key={step.id}
            className="signal-process-stepper__step"
            data-state={step.state}
            data-problem={step.problem ? "true" : undefined}
            aria-current={step.state === "current" ? "step" : undefined}
          >
            {step.href
              ? <Link to={step.href} className="signal-process-stepper__target" aria-label={stepName(step, index, steps.length, showStatus)}>{body}</Link>
              : <span className="signal-process-stepper__target">{body}</span>}
          </li>
        );
      })}
    </ol>
  );
}

function CompactStepper({ steps }: { steps: readonly ProcessStep[] }) {
  const { index, step } = processPosition(steps);
  return (
    <div className="signal-process-stepper signal-process-stepper--compact">
      <span className="signal-process-stepper__position">{PROCESS_COPY.position(index, steps.length, step.label)}</span>
      <span className="signal-process-stepper__track" aria-hidden="true">
        {steps.map((item) => <i key={item.id} data-state={item.state} />)}
      </span>
    </div>
  );
}

// The compact page header has room for the whole row only on a wide window;
// below that one button names the position and opens the full list.
function InlineStepper({ steps }: { steps: readonly ProcessStep[] }) {
  const collapsed = useMediaQuery("(max-width: 1199px)", false);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const { index, step } = processPosition(steps);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  function onBlur(event: FocusEvent<HTMLElement>) {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setOpen(false);
  }

  if (!collapsed) {
    return (
      <nav aria-label={PROCESS_COPY.landmark} className="signal-process-stepper signal-process-stepper--inline">
        <StepList steps={steps} showStatus={false} />
        {step.state === "current" && step.status && (
          <p className="signal-process-stepper__summary">
            {step.problem && <SignalIcon name="warning" size={16} />}
            {PROCESS_COPY.position(index, steps.length, step.status)}
          </p>
        )}
      </nav>
    );
  }
  return (
    <nav aria-label={PROCESS_COPY.landmark} className="signal-process-stepper signal-process-stepper--collapsed" onBlur={onBlur}>
      <button
        ref={triggerRef}
        type="button"
        className="signal-button signal-button--secondary signal-process-stepper__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        {PROCESS_COPY.position(index, steps.length, step.label)}
        <SignalIcon name={open ? "chevron-up" : "chevron-down"} size={16} />
      </button>
      {open && (
        <div id={panelId} className="signal-process-stepper__popover">
          <StepList steps={steps} showStatus vertical />
        </div>
      )}
    </nav>
  );
}

export function ProcessStepper({ steps, density = "full", vertical = false, className }: {
  steps: readonly ProcessStep[];
  density?: ProcessStepperDensity;
  // Full or labels density as one step per line, for a narrow column.
  vertical?: boolean;
  className?: string;
}) {
  if (density === "compact") return <CompactStepper steps={steps} />;
  if (density === "inline") return <InlineStepper steps={steps} />;
  return (
    <nav
      aria-label={PROCESS_COPY.landmark}
      className={cx("signal-process-stepper", `signal-process-stepper--${density}`, className)}
    >
      <StepList steps={steps} showStatus={density === "full"} vertical={vertical} />
    </nav>
  );
}
