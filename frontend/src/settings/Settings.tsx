// Screen 4u — Settings (V-042): instructor profile, password change, the
// quota meter's full detail, and a plain-facts transparency block (scoring
// thresholds, escalation threshold, which prompt/model versions actually
// ran). The transparency section deliberately reads as raw, independently
// checkable facts, never a trust-building narrative -- same overreliance
// lens DESIGN.md §1.7 already applies to withholding polish from any
// unresolved-AI-judgment surface, extended here since this section's whole
// purpose is "check this yourself."
import {
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useQuota } from "../api/useQuota";
import { ApiError } from "../api/client";
import type { ModelQuotaStatus } from "../api/types";
import { modelLabel, promptLabel } from "../domain/promptLabels";
import { MeterBar } from "../ui/MeterBar";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { SectionNav } from "../ui/SectionNav";
import { StatusChip } from "../ui/StatusChip";
import { useChangePassword, useMe } from "../auth/useAuth";
import { useAuthOwner } from "../auth/queryOwner";
import { quotaRemaining } from "../domain/quotaTone";
import { useRouteFocus } from "../routing/useRouteFocus";
import { PASSWORD_MIN_LENGTH } from "../config/ui";
import { useDeleteApiKey, useSetApiKey, useSettings } from "./useSettings";
import { formatDateTime } from "../domain/localDate";

function SectionCard({
  headingId,
  title,
  children,
}: {
  headingId: string;
  title: string;
  children: ReactNode;
}) {
  // Every section is one panel of the same width; the heading is the target
  // of the section list and of links from elsewhere (the budget meter).
  return (
    <Panel title={title} headingId={headingId} headingFocusable flow="none" className="signal-settings-section">
      {children}
    </Panel>
  );
}

// Section ids are the anchors other screens link to, so they stay as they are.
const SETTINGS_SECTIONS = [
  { id: "profile-heading", label: "Profile" },
  { id: "password-heading", label: "Password" },
  { id: "api-key-heading", label: "Personal Gemini key" },
  { id: "quota-heading", label: "Local AI budget" },
  { id: "transparency-heading", label: "Review rules and technical record" },
] as const;

function focusSettingsSection(event: ReactMouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  const targetId = event.currentTarget.hash.slice(1);
  const target = document.getElementById(targetId);
  if (!target) return;

  window.history.pushState(null, "", `#${targetId}`);
  target.scrollIntoView?.({ block: "start" });
  target.focus({ preventScroll: true });
}

function ProfileSection() {
  const { data: me } = useMe();
  if (!me) return null;
  return (
    <SectionCard headingId="profile-heading" title="Profile">
      <dl className="signal-settings-profile-facts signal-text-body">
        <div>
          <dt className="signal-text-help">Display name</dt>
          <dd className="signal-text-body">{me.display_name}</dd>
        </div>
        <div>
          <dt className="signal-text-help">Email</dt>
          <dd className="signal-text-body">{me.email}</dd>
        </div>
      </dl>
      <p className="signal-text-help signal-gap-before">
        Neither is editable yet. Contact your administrator if either needs to change.
      </p>
    </SectionCard>
  );
}

function PasswordSection() {
  const change = useChangePassword();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [success, setSuccess] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (change.isError) errorRef.current?.focus();
  }, [change.isError]);

  const currentMissing = attempted && !current;
  const nextTooShort = attempted && next.length < PASSWORD_MIN_LENGTH;
  const confirmMismatch = attempted && !nextTooShort && confirm !== next;

  function resetOnEdit() {
    if (attempted) setAttempted(false);
    if (success) setSuccess(false);
    if (change.isError) change.reset();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    setSuccess(false);
    // UX review finding (P1): only the current-password branch used to
    // move focus on an invalid submit -- the other two set `aria-invalid`/
    // `aria-describedby` via re-render but never moved focus there, so a
    // screen-reader user whose focus stayed on the Submit button never
    // heard the failure at all (the description is only announced once
    // focus actually lands on the field it describes). All three branches
    // now match `ReopenModal`'s own established focus-the-invalid-field
    // convention.
    if (!current) {
      currentRef.current?.focus();
      return;
    }
    if (next.length < PASSWORD_MIN_LENGTH) {
      nextRef.current?.focus();
      return;
    }
    if (confirm !== next) {
      confirmRef.current?.focus();
      return;
    }
    change.mutate(
      { current_password: current, new_password: next },
      {
        onSuccess: () => {
          setCurrent("");
          setNext("");
          setConfirm("");
          setAttempted(false);
          setSuccess(true);
        },
      },
    );
  }

  const serverError =
    change.error instanceof ApiError
      ? change.error.message
      : change.error
        ? "Could not change your password. Try again."
        : null;

  return (
    <SectionCard headingId="password-heading" title="Change password">
      <p role="status" aria-live="polite" className="signal-visually-hidden">
        {success ? "Password changed." : ""}
      </p>
      <form onSubmit={handleSubmit} className="signal-copy-flow">
        <label className="signal-attached-flow">
          <span className="signal-text-label">Current password</span>
          <input
            ref={currentRef}
            type="password"
            autoComplete="current-password"
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
              resetOnEdit();
            }}
            aria-invalid={currentMissing ? "true" : undefined}
            aria-describedby={currentMissing ? "current-password-err" : undefined}
            className="signal-input"
          />
        </label>
        {currentMissing && (
          <p id="current-password-err" className="signal-text-warning">
            Enter your current password.
          </p>
        )}

        <label className="signal-attached-flow">
          <span className="signal-text-label">New password</span>
          <input
            ref={nextRef}
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              resetOnEdit();
            }}
            aria-invalid={nextTooShort ? "true" : undefined}
            aria-describedby={nextTooShort ? "new-password-err" : undefined}
            className="signal-input"
          />
        </label>
        {nextTooShort && (
          <p id="new-password-err" className="signal-text-warning">
            Use at least {PASSWORD_MIN_LENGTH} characters.
          </p>
        )}

        <label className="signal-attached-flow">
          <span className="signal-text-label">Confirm new password</span>
          <input
            ref={confirmRef}
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => {
              setConfirm(e.target.value);
              resetOnEdit();
            }}
            aria-invalid={confirmMismatch ? "true" : undefined}
            aria-describedby={confirmMismatch ? "confirm-password-err" : undefined}
            className="signal-input"
          />
        </label>
        {confirmMismatch && (
          <p id="confirm-password-err" className="signal-text-warning">
            This doesn't match the new password above.
          </p>
        )}

        {serverError && (
          <p ref={errorRef} role="alert" tabIndex={-1} className="signal-text-error">
            <span className="signal-visually-hidden">Error: </span>
            {serverError}
          </p>
        )}
        {success && (
          <p className="signal-text-success">Password changed.</p>
        )}

        <button
          type="submit"
          disabled={change.isPending}
          aria-busy={change.isPending ? "true" : undefined}
          className="signal-button signal-button--primary signal-self-start"
        >
          {change.isPending ? "Changing password." : "Change password"}
        </button>
      </form>
    </SectionCard>
  );
}

// V-052 (BYOK): a free-standing section, not folded into PasswordSection --
// this is optional/reversible AI-capacity configuration, not a credential
// gate on the account itself. Four states in priority order: loading,
// load-error, unavailable-on-this-deployment (disabled, never hidden --
// charter rule 9), and configured-vs-not (form vs. status+remove).
function ApiKeySection() {
  const owner = useAuthOwner();
  const { data, isPending, isError, refetch } = useSettings();
  const setKey = useSetApiKey();
  const deleteKey = useDeleteApiKey();
  const [value, setValue] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);
  const configuredRef = useRef<HTMLParagraphElement>(null);
  const prevHasOwnKey = useRef<boolean | null>(null);

  const { reset: resetSave } = setKey;
  const { reset: resetDelete } = deleteKey;
  // Private drafts and acknowledgments belong to one authentication lifetime.
  useLayoutEffect(() => {
    setValue("");
    setAttempted(false);
    setAnnouncement("");
    prevHasOwnKey.current = null;
    resetSave();
    resetDelete();
  }, [owner.authQuery, owner.actorId, resetSave, resetDelete]);

  const saving = setKey.isPending && setKey.variables?.owner.isCurrent();
  const removing = deleteKey.isPending && deleteKey.variables?.owner.isCurrent();
  const activeError = (setKey.variables?.owner.isCurrent() ? setKey.error : null)
    ?? (deleteKey.variables?.owner.isCurrent() ? deleteKey.error : null);
  useEffect(() => {
    if (activeError) errorRef.current?.focus();
  }, [activeError]);

  // Same in-place-content-swap focus-move convention as ShareModal.tsx's
  // `prevLinkToken` -- Modal.tsx's own focus-trap only runs on mount, and
  // this section isn't a modal at all, but the underlying bug class
  // (content swaps in place, nothing claims focus) applies identically.
  useEffect(() => {
    const has = data?.api_key.has_own_api_key ?? null;
    if (has !== null && prevHasOwnKey.current !== null && has !== prevHasOwnKey.current) {
      if (has) configuredRef.current?.focus();
      else keyInputRef.current?.focus();
    }
    prevHasOwnKey.current = has;
  }, [data?.api_key.has_own_api_key]);

  if (isPending) {
    return (
      <SectionCard headingId="api-key-heading" title="Personal Gemini key">
        <div role="status" aria-live="polite" aria-busy="true" className="signal-text-help">
          Loading your API key settings…
        </div>
      </SectionCard>
    );
  }
  if (isError || !data) {
    return (
      <SectionCard headingId="api-key-heading" title="Personal Gemini key">
        <div
          role="alert"
          className="signal-note signal-note--warning"
        >
          Could not load your API key settings.{" "}
          <button type="button" onClick={() => refetch()} className="signal-link-button">
            Try again
          </button>
          .
        </div>
      </SectionCard>
    );
  }

  const { byok_available, has_own_api_key } = data.api_key;

  if (!byok_available) {
    return (
      <SectionCard headingId="api-key-heading" title="Personal Gemini key">
        <p className="signal-text-help">
          A personal Gemini key can be used for future AI requests when this deployment supports it. Adding a key does not guarantee additional capacity. Available capacity depends on the provider's project limits.
        </p>
        <p className="signal-note signal-note--warning signal-gap-before">
          Personal API keys are not available on this deployment. You can still review available results and record your own judgments. Ask the deployment administrator if AI configuration is needed.
        </p>
      </SectionCard>
    );
  }

  const serverError =
    activeError instanceof ApiError
      ? activeError.message
      : activeError
        ? has_own_api_key
          ? "Could not remove your API key. Try again."
          : "Could not save your API key. Try again."
        : null;

  function resetOnEdit() {
    if (attempted) setAttempted(false);
    if (setKey.isError) setKey.reset();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!value.trim()) {
      keyInputRef.current?.focus();
      return;
    }
    setKey.mutate(
      { api_key: value },
      {
        onSuccess: (_settings, request) => {
          if (!request.owner.isCurrent()) return;
          setValue("");
          setAnnouncement("Your personal key was saved. Existing checks have not been run again.");
        },
      },
    );
  }

  function handleDelete() {
    deleteKey.mutate(undefined, {
      onSuccess: (_settings, request) => {
        if (!request.owner.isCurrent()) return;
        setAnnouncement("Your personal key was removed. Shared AI configuration can be used if it is available. Existing checks have not been run again.");
      },
    });
  }

  const emptyOnSubmit = attempted && !value.trim();

  if (has_own_api_key) {
    return (
      <SectionCard headingId="api-key-heading" title="Personal Gemini key">
        <p ref={configuredRef} tabIndex={-1} className="signal-text-body">
          A personal Gemini key is saved for this account. Future AI requests can use it when it can be read and is accepted by the service. Available capacity depends on the provider's project limits.
        </p>
        <p role="status" aria-live="polite" className="signal-visually-hidden">
          {announcement}
        </p>

        {serverError && (
          <p
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="signal-text-error signal-gap-before"
          >
            <span className="signal-visually-hidden">Error: </span>
            {serverError}
          </p>
        )}

        <button
          type="button"
          onClick={handleDelete}
          disabled={removing}
          aria-busy={removing ? "true" : undefined}
          className="signal-button signal-button--secondary signal-self-start signal-gap-before"
        >
          {removing ? "Removing." : "Remove key"}
        </button>
        <p className="signal-text-help signal-gap-before">
          Removing your key removes its saved configuration from your account. It does not cancel checks that are already running or re-run existing checks. Shared AI configuration can be used if it is available. You can add a personal key again later.
        </p>
      </SectionCard>
    );
  }

  return (
    <SectionCard headingId="api-key-heading" title="Personal Gemini key">
      <p className="signal-text-help">
        You can save a personal Gemini key for future AI requests. Adding a key does not guarantee additional capacity. Available capacity depends on the provider's project limits.
      </p>
      <p className="signal-text-help signal-gap-before">
        Adding a key is optional. Shared AI configuration can be used if it is available. You can review available results and record your own judgments without adding a key. Saving or removing a key does not re-run existing checks.
      </p>
      <a
        href="https://aistudio.google.com/app/apikey"
        target="_blank"
        rel="noopener noreferrer"
        className="signal-link-button signal-inline-row signal-gap-before"
      >
        Open Google AI Studio
        <span className="signal-visually-hidden"> (opens in a new tab)</span>
      </a>

      <p role="status" aria-live="polite" className="signal-visually-hidden">
        {announcement}
      </p>

      <form onSubmit={handleSubmit} className="signal-copy-flow signal-gap-before">
        <label className="signal-attached-flow">
          <span className="signal-text-label">Gemini API key</span>
          <input
            ref={keyInputRef}
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              resetOnEdit();
            }}
            aria-invalid={emptyOnSubmit ? "true" : undefined}
            aria-describedby={emptyOnSubmit ? "api-key-err" : undefined}
            className="signal-input"
          />
        </label>
        {emptyOnSubmit && (
          <p id="api-key-err" className="signal-text-warning">
            Paste your Gemini API key.
          </p>
        )}

        {serverError && (
          <p ref={errorRef} role="alert" tabIndex={-1} className="signal-text-error">
            <span className="signal-visually-hidden">Error: </span>
            {serverError}
          </p>
        )}

        <button
          type="submit"
          disabled={saving}
          aria-busy={saving ? "true" : undefined}
          className="signal-button signal-button--primary signal-self-start"
        >
          {saving ? "Validating key." : "Save key"}
        </button>
      </form>
    </SectionCard>
  );
}

type AISetup = "configured" | "unavailable" | "unknown" | "test";

function ModelLocalBudgetPill({ model }: { model: ModelQuotaStatus }) {
  return <span className="signal-model-local-status"><StatusChip tone={model.exhausted ? "warning" : "neutral"}>{model.exhausted ? "Limit reached" : "Below limit"}</StatusChip></span>;
}

function ModelRow({ model }: { model: ModelQuotaStatus }) {
  return (
    <tr>
      <th scope="row">{modelLabel(model.model)}</th>
      <td><ModelLocalBudgetPill model={model} /></td>
      <td className="signal-model-capacity-number">{model.recorded_budget_debits ?? model.calls_used} / {model.daily_limit}</td>
      <td className="signal-model-capacity-number">{model.calls_remaining}</td>
      <td className="signal-model-capacity-number">{model.cache_hits_today}</td>
      <td>{model.vision ? "Yes" : "No"}</td>
    </tr>
  );
}

function ModelCapacityTable({ models }: { models: ModelQuotaStatus[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const helpId = useId();

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const measure = () => setOverflows(container.scrollWidth > container.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    if (container.firstElementChild) observer.observe(container.firstElementChild);
    return () => observer.disconnect();
  }, [models]);

  return (
    <div>
      <div
        ref={scrollRef}
        role="region"
        aria-label="Configured models and local budget"
        aria-describedby={overflows ? helpId : undefined}
        tabIndex={overflows ? 0 : undefined}
        className="signal-model-capacity-scroll"
      >
        <table className="signal-model-capacity-table">
          <caption>Configured models and local budget</caption>
          <thead><tr>
            <th scope="col">Requested model</th>
            <th scope="col">Local budget status</th>
            <th scope="col" className="signal-model-capacity-number">Recorded budget / Configured limit</th>
            <th scope="col" className="signal-model-capacity-number">Local budget remaining</th>
            <th scope="col" className="signal-model-capacity-number">Cached responses reused</th>
            <th scope="col">Image requests enabled</th>
          </tr></thead>
          <tbody>{models.map((model) => <ModelRow key={model.model} model={model} />)}</tbody>
        </table>
      </div>
      {overflows && <p id={helpId} className="signal-text-help signal-gap-before">Scroll across to see all model details.</p>}
    </div>
  );
}

function QuotaSection() {
  const { data: quota, isPending, isError, refetch } = useQuota();

  if (isPending) {
    return (
      <SectionCard headingId="quota-heading" title="Local AI budget">
        <div role="status" aria-live="polite" aria-busy="true" className="signal-text-help">
          Loading local AI budget...
        </div>
      </SectionCard>
    );
  }
  if (isError || !quota) {
    return (
      <SectionCard headingId="quota-heading" title="Local AI budget">
        <div
          role="alert"
          className="signal-note signal-note--warning"
        >
          Could not load the local AI budget right now.{" "}
          <button type="button" onClick={() => refetch()} className="signal-link-button">
            Try again
          </button>
          .
        </div>
      </SectionCard>
    );
  }

  const { remainingPct } = quotaRemaining(quota.calls_used, quota.daily_limit);
  const setup: AISetup = quota.mode === "fake" ? "test" : quota.key_state === "configured"
    ? "configured" : quota.key_state === "unavailable" ? "unavailable" : "unknown";

  return (
    <SectionCard headingId="quota-heading" title="Local AI budget">
      <div className="signal-settings-budget-copy signal-attached-flow">
        {quota.mode === "live" && (
          <StatusChip tone={quota.key_source === "own" ? "success" : "neutral"}>
            {quota.key_source === "own" ? "Quota record: personal key" : "Quota record: shared key"}
          </StatusChip>
        )}
        {quota.mode === "fake" && (
          <p className="signal-text-warning">
            Test mode is active. These budget figures do not represent live provider usage.
          </p>
        )}
        {setup === "unavailable" && <div role="status" aria-live="polite">
          <p>No usable AI configuration was available for this status check. Saved shared-key budget records are shown below.</p>
          <p>Review the Personal key section, or ask the deployment administrator to check shared AI configuration. You can still review available results and record your own judgments.</p>
        </div>}
        {setup === "configured" && <p role="status">AI configuration found. Provider access has not been verified.</p>}
        {setup === "unknown" && <p role="status">AI setup status is unknown. These local budget records do not establish whether AI requests can run.</p>}
        {(setup === "configured" || setup === "test") && <MeterBar value={remainingPct} max={100} className="signal-settings-meter" />}
        <p className="signal-text-body">
          {setup === "unavailable" || setup === "unknown" ? "Remaining budget in this local record" : "Remaining local request budget"}: {quota.calls_remaining}
        </p>
        <p>Configured daily limit: {quota.daily_limit}</p>
        <p>Recorded local budget: {quota.recorded_budget_debits ?? quota.calls_used}</p>
        <p>These are configured limits and local budget records. Provider allowance and current availability are not verified here.</p>
        <p>Recorded local budget can include a closed limit after a provider limit response. It is not an exact count of API requests.</p>
        <p className="signal-text-help">
          Local budget resets {formatDateTime(quota.reset_at)}
        </p>
        <p className="signal-text-help">
          Cached responses reused today: {quota.cache_hits_today}
        </p>
      </div>

      {quota.models && quota.models.length > 0 && (
        <div className="signal-gap-before">

          <ModelCapacityTable models={quota.models} />
          {quota.models.filter((model) => (model.historical_budget_debits ?? 0) > 0).map((model) => <p key={model.model} className="signal-settings-budget-copy signal-text-help signal-wrap signal-gap-before">
            Requested model {modelLabel(model.model)} includes {model.historical_budget_debits} recorded budget debits from earlier identifiers: {model.budget_aliases?.join(", ")}. The remaining local budget includes a conservative reservation for earlier model records. A reservation is a local safety measure, not a count of additional API requests.
          </p>)}
        </div>
      )}
      {quota.models?.length === 0 && <p>No models are currently configured for new requests.</p>}
      {!!quota.legacy_models?.length && <section className="signal-gap-before" aria-label="Earlier model records for this budget day">
        <h3 className="signal-text-strong">Earlier model records for this budget day</h3>
        <p>These requested model identifiers are no longer used for new requests. Their saved budget and cache records remain available.</p>
        <ul className="signal-attached-flow signal-gap-before">{quota.legacy_models.map((record) => <li key={record.model} className="signal-note signal-note--surface">
          <h4 className="signal-text-label signal-wrap">{record.model}</h4><p>No longer configured</p>
          <p>Recorded local budget: {record.recorded_budget_debits} · Cached responses reused: {record.cache_hits_today}</p>
          {record.budget_model && <p>Included in the local budget for requested model {record.budget_model}.</p>}
        </li>)}</ul>
      </section>}
    </SectionCard>
  );
}

function TransparencySection() {
  const { data, isLoading, isError, refetch } = useSettings();

  if (isLoading) {
    return (
      <SectionCard headingId="transparency-heading" title="Review rules and technical record">
        <div role="status" aria-live="polite" aria-busy="true" className="signal-text-help">
          Loading scoring configuration…
        </div>
      </SectionCard>
    );
  }
  if (isError || !data) {
    return (
      <SectionCard headingId="transparency-heading" title="Review rules and technical record">
        <div
          role="alert"
          className="signal-note signal-note--warning"
        >
          Could not load scoring configuration.{" "}
          <button type="button" onClick={() => refetch()} className="signal-link-button">
            Try again
          </button>
          .
        </div>
      </SectionCard>
    );
  }

  const { thresholds, prompt_versions } = data;
  return (
    <SectionCard headingId="transparency-heading" title="Review rules and technical record">
      <div className="signal-text-body signal-copy-flow">
        <div>
          <h3 className="signal-text-strong">Readiness bands</h3>
          <ul className="signal-text-help signal-bullets signal-gap-before">
            <li>Ready: the recorded evidence supports proceeding to instructor decision.</li>
            <li>Conditionally Ready: material revisions or instructor review remain.</li>
            <li>Not Ready: the recorded criteria show substantial unresolved gaps.</li>
            <li>Needs Review: VERIDICAL could not settle one or more criteria.</li>
          </ul>
          {!thresholds.editable && (
            <p className="signal-text-help signal-gap-before">
              These thresholds are fixed for every instructor right now. Instructor-specific
              thresholds are a planned feature, held back until they can be reviewed. Letting
              readiness cutoffs vary silently between sections is exactly the kind of
              inconsistency a defense panel would ask about.
            </p>
          )}
        </div>

        <div>
          <h3 className="signal-text-strong">Instructor escalation</h3>
          <p className="signal-text-help signal-gap-before">
            A criterion comes to you when VERIDICAL cannot record a sufficiently reliable outcome.
            Unavailable grading is not treated as passed.
          </p>
        </div>

        <details className="signal-settings-technical">
          <summary>Technical calculation record</summary>
          <p>These values are retained for reproducibility. They are calculation records, not the readiness wording shown as the instructor's judgment.</p>
          <dl>
            <div><dt>Ready composite cutoff</dt><dd>{thresholds.ready_min_score}</dd></div>
            <div><dt>Not Ready composite cutoff</dt><dd>{thresholds.not_ready_max_score}</dd></div>
            <div><dt>Escalation agreement cutoff</dt><dd>{thresholds.escalation_agreement_threshold.toFixed(2)}</dd></div>
          </dl>
        </details>

        <div>
          <h3 className="signal-text-strong">Models and prompts recorded for your manuscripts</h3>
          <p className="signal-text-help signal-gap-before">
            Latest recorded use for each check type, from manuscripts owned by your account.
            Activity without a manuscript ownership link, including format-upload calls, is not included.
          </p>
          {prompt_versions.length === 0 ? (
            <p className="signal-text-help signal-gap-before">
              No attributable model activity is available for your manuscripts yet.
              This does not mean no AI calls have occurred.
            </p>
          ) : (
            <ul className="signal-attached-flow signal-gap-before">
              {prompt_versions.map((p) => (
                <li key={p.prompt_type} className="signal-note signal-note--surface">
                  <span className="signal-text-label">{promptLabel(p.prompt_type)}</span>
                  <span className="signal-text-help">
                    {" "}
                    · Requested model: {modelLabel(p.requested_model ?? p.model)} · prompt v{p.prompt_version.replace(/^v/, "")} · Last recorded{" "}
                    {formatDateTime(p.observed_at)}
                  </span>
                  <p>{p.response_source === "cache" ? "Provider-reported model version of cached response" : "Provider-reported model version"}: {p.response_source === "test" ? "Not applicable: test-mode response" : p.model_version ?? "Not recorded"}</p>
                  {p.response_source === "cache" && <p>This entry reused a stored response. No new generation is recorded by this event.</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

export function SettingsPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Settings - VERIDICAL", headingRef);

  return (
    <div className="signal-route signal-page-flow signal-settings">
      <PageHeader title="Settings" headingRef={headingRef} />
      <div className="signal-settings__layout">
        <SectionNav items={SETTINGS_SECTIONS} onNavigate={focusSettingsSection} />
        <div className="signal-settings__sections signal-section-flow">
          <ProfileSection />
          <PasswordSection />
          <ApiKeySection />
          <QuotaSection />
          <TransparencySection />
        </div>
      </div>
    </div>
  );
}
