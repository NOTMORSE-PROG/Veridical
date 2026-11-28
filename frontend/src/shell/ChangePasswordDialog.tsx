// Panelist account panel: change password. Instructors do this in Settings;
// a panelist has no Settings, so the same rule sits in a dialog.
import { type FormEvent, useId, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { useChangePassword } from "../auth/useAuth";
import { PASSWORD_MIN_LENGTH } from "../config/ui";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const change = useChangePassword();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [done, setDone] = useState(false);
  const ids = useId();
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const currentError = attempted && !current ? "Enter your current password." : null;
  const nextError = attempted && next.length < PASSWORD_MIN_LENGTH ? `Use at least ${PASSWORD_MIN_LENGTH} characters.` : null;
  const confirmError = attempted && !nextError && confirm !== next ? "The two passwords do not match." : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!current) return currentRef.current?.focus();
    if (next.length < PASSWORD_MIN_LENGTH) return nextRef.current?.focus();
    if (confirm !== next) return confirmRef.current?.focus();
    change.mutate({ current_password: current, new_password: next }, { onSuccess: () => setDone(true) });
  }

  const serverError = change.error instanceof ApiError ? change.error.message
    : change.error ? "Your password was not changed. Try again." : null;

  if (done) {
    return (
      <Dialog title="Change password" onClose={onClose} initialFocus="safe-action"
        actions={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <p role="status">Password changed. Other browsers signed in to your account were signed out.</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Change password"
      onClose={change.isPending ? undefined : onClose}
      initialFocus="first-field"
      actions={<>
        <Button variant="secondary" onClick={onClose} disabled={change.isPending}>Cancel</Button>
        <Button variant="primary" type="submit" form={`${ids}-form`} busy={change.isPending}>
          {change.isPending ? "Changing password" : "Change password"}
        </Button>
      </>}
    >
      {serverError && <Alert title={serverError} tone="error" role="alert" />}
      <form id={`${ids}-form`} noValidate onSubmit={submit} className="signal-form">
        <PasswordField id={`${ids}-current`} label="Current password" autoComplete="current-password" value={current}
          onChange={setCurrent} error={currentError} inputRef={currentRef} />
        <PasswordField id={`${ids}-next`} label="New password" autoComplete="new-password" value={next}
          onChange={setNext} error={nextError} inputRef={nextRef} help={`At least ${PASSWORD_MIN_LENGTH} characters.`} />
        <PasswordField id={`${ids}-confirm`} label="Confirm new password" autoComplete="new-password" value={confirm}
          onChange={setConfirm} error={confirmError} inputRef={confirmRef} />
      </form>
    </Dialog>
  );
}

/** One password input with its help line and error, linked for assistive
 * technology. Paste and password managers are never blocked. */
export function PasswordField({ id, label, autoComplete, value, onChange, error, help, inputRef }: {
  id: string;
  label: string;
  autoComplete: "current-password" | "new-password";
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  help?: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const [shown, setShown] = useState(false);
  const describedBy = [help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="signal-field">
      <label htmlFor={id}>{label}</label>
      <div className="signal-password">
        <input
          ref={inputRef}
          id={id}
          type={shown ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          aria-pressed={shown}
          aria-label={shown ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onClick={() => setShown((visible) => !visible)}
          className="signal-password__toggle"
        >
          {shown ? "Hide" : "Show"}
        </button>
      </div>
      {help && <p id={`${id}-help`} className="signal-field-hint">{help}</p>}
      {error && <p id={`${id}-error`} className="signal-field__error" role="alert">{error}</p>}
    </div>
  );
}
