// Invite set-password page (/invite/:token, public, V-109; backend V-100).
// It reuses the sign-in page's frame and card; only the card content
// differs. The token is read from the address once, kept in memory only,
// and the address is replaced with /invite, so the link does not stay in the
// address bar, the tab's history or a Referer. A refresh therefore asks the
// panelist to open their link again.
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import { ME_QUERY_KEY, useMe } from "../auth/useAuth";
import { INVITE_RATE_LIMIT_PAUSE_MS, PASSWORD_MIN_LENGTH } from "../config/ui";
import { PANELIST_HOME } from "../config/signalRoutes";
import { formatDateTime } from "../domain/localDate";
import { useRouteFocus } from "../routing/useRouteFocus";
import { PasswordField } from "../shell/ChangePasswordDialog";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { SignalMark, SignalWordmark } from "../ui/SignalMark";
import { useAcceptInvite, useInvitePreview } from "./usePanel";

const COPY = {
  statementEyebrow: "Panelist access",
  statement: "Score the work. The suggestion is only a starting point.",
  statementBody: "You confirm or change every suggested level on your score sheet before you submit it. Nothing is scored for you.",
  eyebrow: "You are invited",
  title: "Set your password",
  intro: "You were invited to score capstone manuscripts as a panelist.",
  checking: "Checking your invite",
  deadTitle: "This invite link cannot be used",
  deadBody: "It may have been used already or it may have expired. Ask the instructor who invited you for a new link.",
  againTitle: "Open your invite link again",
  againBody: "For your safety this page does not keep your invite link. Open it again from the message the instructor sent you.",
  tooMany: "Too many attempts. Wait a few minutes and try again.",
  unavailableTitle: "VERIDICAL is temporarily unavailable.",
  unavailableBody: "Your invite has not been used. Try the connection again in a moment.",
  submit: "Set password and continue",
  saving: "Setting password",
  enterPassword: "Enter a password.",
  tooShort: `Use at least ${PASSWORD_MIN_LENGTH} characters.`,
  mismatch: "The two passwords do not match.",
} as const;

function isDead(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 410 || error.status === 404 || error.code === "invite_invalid");
}

function isRateLimited(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429;
}

export function InvitePage() {
  const params = useParams<{ token?: string }>();
  const navigate = useNavigate();
  const { data: me, isPending: mePending } = useMe();
  const [token] = useState<string | null>(() => params.token ?? null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useRouteFocus("Set your password - VERIDICAL", headingRef);

  // Take the token out of the address as soon as it has been read.
  useEffect(() => {
    if (params.token) navigate("/invite", { replace: true });
  }, [params.token, navigate]);

  return (
    <div className="signal-theme signal-auth-frame" data-design="signal">
      <a href="#invite-card" className="signal-skip-link">Skip to the invite</a>
      <header className="signal-public-header">
        <Link to="/" className="signal-brand-link signal-on-dark" aria-label="VERIDICAL home">
          <SignalMark inverse />
          <SignalWordmark inverse />
        </Link>
        <p className="signal-project-label">Student capstone at T.I.P. Manila. Not an official service.</p>
      </header>
      <main className="signal-auth-main">
        <section className="signal-auth-statement" aria-labelledby="invite-statement">
          <p className="signal-eyebrow">{COPY.statementEyebrow}</p>
          <p id="invite-statement" className="signal-auth-statement__lead">{COPY.statement}</p>
          <p>{COPY.statementBody}</p>
        </section>
        <section id="invite-card" tabIndex={-1} className="signal-auth-card" aria-labelledby="invite-heading">
          {mePending ? <p role="status" className="signal-auth-intro">{COPY.checking}</p>
            : me ? <SignedInElsewhere name={me.display_name} headingRef={headingRef} />
              : !token ? <OpenAgain headingRef={headingRef} />
                : <InviteForm token={token} headingRef={headingRef} onAccepted={() => navigate(PANELIST_HOME, { replace: true })} />}
        </section>
      </main>
    </div>
  );
}

function DeadLink({ headingRef }: { headingRef: React.Ref<HTMLHeadingElement> }) {
  return <>
    <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>{COPY.deadTitle}</h1>
    <p className="signal-auth-intro">{COPY.deadBody}</p>
    <p><Link to="/signin">Go to sign in</Link></p>
  </>;
}

function OpenAgain({ headingRef }: { headingRef: React.Ref<HTMLHeadingElement> }) {
  return <>
    <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>{COPY.againTitle}</h1>
    <p className="signal-auth-intro">{COPY.againBody}</p>
    <p><Link to="/signin">Go to sign in</Link></p>
  </>;
}

function isSessionQuery(key: readonly unknown[]): boolean {
  return key[0] === ME_QUERY_KEY[0] && key[1] === ME_QUERY_KEY[1];
}

function SignedInElsewhere({ name, headingRef }: { name: string; headingRef: React.Ref<HTMLHeadingElement> }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      await api.post("/auth/logout");
      // The other account's data must not stay in this tab. The session query
      // itself is kept and read again rather than removed: removing it would
      // leave this page watching the old copy, still showing the old account.
      // The invite token lives in this page's memory and is not touched.
      queryClient.removeQueries({ predicate: (query) => !isSessionQuery(query.queryKey) });
      await queryClient.refetchQueries({ queryKey: ME_QUERY_KEY });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <p className="signal-eyebrow">{COPY.eyebrow}</p>
    <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>You are signed in as {name}</h1>
    <p className="signal-auth-intro">Sign out to use this invite.</p>
    {failed && <Alert title="You could not be signed out. Try again." tone="error" role="alert" />}
    <div className="signal-form__actions">
      <Button variant="primary" busy={busy} onClick={() => { void signOut(); }}>Sign out and continue</Button>
    </div>
  </>;
}

function InviteForm({ token, headingRef, onAccepted }: { token: string; headingRef: React.Ref<HTMLHeadingElement>; onAccepted: () => void }) {
  const queryClient = useQueryClient();
  // Once the link is spent its preview must not be read again.
  const [accepted, setAccepted] = useState(false);
  const preview = useInvitePreview(token, !accepted);
  const accept = useAcceptInvite();
  // Kept apart from the mutation, which is reset so it holds no password.
  const [acceptError, setAcceptError] = useState<unknown>(null);
  const ids = useId();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [paused, setPaused] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!paused) return;
    const timer = window.setTimeout(() => setPaused(false), INVITE_RATE_LIMIT_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [paused]);

  if (preview.isPending) return <p role="status" aria-busy="true" className="signal-auth-intro">{COPY.checking}</p>;
  if (isDead(preview.error) || isDead(acceptError)) return <DeadLink headingRef={headingRef} />;
  if (isRateLimited(preview.error)) {
    return <>
      <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>{COPY.title}</h1>
      <Alert title={COPY.tooMany} tone="warning" role="alert" />
      <Button variant="secondary" onClick={() => { void preview.refetch(); }}>Try again</Button>
    </>;
  }
  if (preview.isError || !preview.data) {
    return <>
      <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>{COPY.unavailableTitle}</h1>
      <p className="signal-auth-intro">{COPY.unavailableBody}</p>
      <Button variant="secondary" onClick={() => { void preview.refetch(); }}>Try again</Button>
    </>;
  }

  const passwordError = !attempted ? null : !password ? COPY.enterPassword : password.length < PASSWORD_MIN_LENGTH ? COPY.tooShort : null;
  const confirmError = attempted && !passwordError && confirm !== password ? COPY.mismatch : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!password || password.length < PASSWORD_MIN_LENGTH) return passwordRef.current?.focus();
    if (confirm !== password) return confirmRef.current?.focus();
    setAcceptError(null);
    accept.mutate({ token, body: { password } }, {
      onSuccess: (account) => {
        setAccepted(true);
        accept.reset();
        // Signed in as the panelist first, so the home page opens; then the
        // data of whoever used this browser before is dropped.
        queryClient.setQueryData(ME_QUERY_KEY, account);
        onAccepted();
        queryClient.removeQueries({ predicate: (query) => !isSessionQuery(query.queryKey) });
      },
      onError: (error) => {
        setAcceptError(error);
        accept.reset();
        if (isRateLimited(error)) setPaused(true);
      },
    });
  }

  const serverError = acceptError && !isRateLimited(acceptError)
    ? acceptError instanceof ApiError && acceptError.status !== 0 && acceptError.status < 500
      ? acceptError.message
      : "Your password was not set. The invite has not been used. Try again in a moment."
    : null;

  return <>
    <p className="signal-eyebrow">{COPY.eyebrow}</p>
    <h1 id="invite-heading" ref={headingRef} tabIndex={-1}>{COPY.title}</h1>
    <p className="signal-auth-intro">{COPY.intro}</p>
    <dl className="signal-invite-facts">
      <div><dt>Name</dt><dd>{preview.data.display_name}</dd></div>
      <div><dt>Email</dt><dd>{preview.data.email}</dd></div>
      <div><dt>Link works until</dt><dd>{formatDateTime(preview.data.expires_at)}</dd></div>
    </dl>
    {isRateLimited(acceptError) && <Alert title={COPY.tooMany} tone="warning" role="alert" />}
    {serverError && <Alert title={serverError} tone="error" role="alert" />}
    <form noValidate onSubmit={submit} className="signal-form">
      {/* The address is the sign-in name; a password manager saves it with the new password. */}
      <input type="email" autoComplete="username" value={preview.data.email} readOnly hidden />
      <PasswordField id={`${ids}-password`} label="New password" autoComplete="new-password" value={password}
        onChange={setPassword} error={passwordError} inputRef={passwordRef} help={`At least ${PASSWORD_MIN_LENGTH} characters.`} />
      <PasswordField id={`${ids}-confirm`} label="Confirm password" autoComplete="new-password" value={confirm}
        onChange={setConfirm} error={confirmError} inputRef={confirmRef} />
      <div className="signal-form__actions">
        <Button type="submit" variant="primary" busy={accept.isPending} disabled={paused} className="signal-invite-submit">
          {accept.isPending ? COPY.saving : COPY.submit}
        </Button>
      </div>
      {paused && <p className="signal-field-hint">You can try again in a minute.</p>}
    </form>
  </>;
}
