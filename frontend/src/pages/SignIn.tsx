import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { ApiError } from "../api/client";
import { useLogin, useMe } from "../auth/useAuth";
import { accountRole, isPanelistPath, PANELIST_HOME, SIGNED_IN_HOME } from "../config/signalRoutes";
import type { Instructor } from "../api/types";
import { useRouteFocus } from "../routing/useRouteFocus";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Disclosure } from "../ui/Disclosure";
import { PublicAuthLayout } from "../ui/PublicPage";

interface IntendedLocation {
  pathname: string;
  search?: string;
  hash?: string;
}

interface LocationState {
  from?: IntendedLocation;
}

interface FieldErrors {
  email?: string;
  password?: string;
}

// A panelist can open their own score sheets only, so an instructor address
// remembered from before sign-in sends them to their home instead.
function destinationFor(account: Instructor, destination: string): string {
  if (accountRole(account) !== "panelist") return destination;
  return isPanelistPath(destination.split(/[?#]/)[0]) ? destination : PANELIST_HOME;
}

// A refused sign-in. Too many attempts is a wait, not a mistake, so it is a
// warning with its own title rather than the error summary.
interface FormError {
  message: string;
  rateLimited: boolean;
}

function intendedDestination(state: unknown): string {
  const from = (state as LocationState | null)?.from;
  if (!from?.pathname.startsWith("/") || from.pathname.startsWith("//")) return SIGNED_IN_HOME;
  return `${from.pathname}${from.search ?? ""}${from.hash ?? ""}`;
}

export function SignInPage() {
  const { data: me, isPending: mePending } = useMe();
  const location = useLocation();
  const navigate = useNavigate();
  const login = useLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<FormError | null>(null);
  const [liveMessage, setLiveMessage] = useState("");
  const [errorAttempt, setErrorAttempt] = useState(0);

  const emailId = useId();
  const passwordId = useId();
  const emailErrorId = `${emailId}-error`;
  const passwordErrorId = `${passwordId}-error`;
  const summaryRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const destination = intendedDestination(location.state);
  const hasIntendedDestination = destination !== SIGNED_IN_HOME;

  useRouteFocus("Sign in - VERIDICAL", headingRef);

  const hasErrors = Boolean(formError || fieldErrors.email || fieldErrors.password);

  useEffect(() => {
    if (errorAttempt > 0) summaryRef.current?.focus();
  }, [errorAttempt]);

  if (!mePending && me) return <Navigate to={destinationFor(me, destination)} replace />;

  function focusField(field: "email" | "password") {
    (field === "email" ? emailRef : passwordRef).current?.focus();
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const errors: FieldErrors = {};
    if (!email.trim()) errors.email = "Enter your email address.";
    if (!password) errors.password = "Enter your password.";
    setFieldErrors(errors);
    setFormError(null);

    if (errors.email || errors.password) {
      setErrorAttempt((attempt) => attempt + 1);
      return;
    }

    setLiveMessage("Signing in. Please wait.");
    login.mutate(
      { email: email.trim(), password },
      {
        onSuccess: (account) => {
          setLiveMessage("");
          navigate(destinationFor(account, destination), { replace: true });
        },
        onError: (error) => {
          setLiveMessage("");
          if (error instanceof ApiError && error.status === 401) {
            setFormError({
              message:
                "We could not sign you in with those details. Check your email and password and try again.",
              rateLimited: false,
            });
            setFieldErrors({ email: " ", password: " " });
          } else if (error instanceof ApiError && error.status === 429) {
            setFormError({
              message: "Wait a few minutes, then try again.",
              rateLimited: true,
            });
          } else {
            setFormError({
              message:
                "VERIDICAL could not sign you in. Your details were not accepted. Try again in a moment.",
              rateLimited: false,
            });
          }
          setErrorAttempt((attempt) => attempt + 1);
        },
      },
    );
  }

  const emailInvalid = Boolean(fieldErrors.email);
  const passwordInvalid = Boolean(fieldErrors.password);

  return (
    <PublicAuthLayout
      skipTarget="signin-form"
      skipLabel="Skip to sign-in form"
      lead="Check the evidence. Keep the decision human."
      body="Instructors set up the checks and assign the panel. Panel members score the manuscripts, and the chair records the result."
    >
      <h1 id="signin-heading" ref={headingRef} tabIndex={-1}>
        Sign in to VERIDICAL
      </h1>
      <div className="signal-public-access">
        <p>
          <strong>Instructors:</strong> accounts are issued by your program administrator.
        </p>
        <p>
          <strong>Panel members:</strong> use the invite link your instructor sent you, then
          sign in here.
        </p>
        {hasIntendedDestination && (
          <p>After you sign in, you will return to the page you requested.</p>
        )}
      </div>

      {formError?.rateLimited && (
        <Alert
          ref={summaryRef}
          title="Too many sign-in attempts"
          tone="warning"
          role="alert"
          tabIndex={-1}
        >
          <p>{formError.message}</p>
        </Alert>
      )}

      {hasErrors && !formError?.rateLimited && (
        <Alert
          ref={summaryRef}
          title="There is a problem"
          tone="error"
          role="alert"
          tabIndex={-1}
          className="signal-error-summary"
        >
          <ul>
            {formError && <li>{formError.message}</li>}
            {fieldErrors.email?.trim() && (
              <li>
                <a
                  href={`#${emailId}`}
                  onClick={(event) => {
                    event.preventDefault();
                    focusField("email");
                  }}
                >
                  {fieldErrors.email}
                </a>
              </li>
            )}
            {fieldErrors.password?.trim() && (
              <li>
                <a
                  href={`#${passwordId}`}
                  onClick={(event) => {
                    event.preventDefault();
                    focusField("password");
                  }}
                >
                  {fieldErrors.password}
                </a>
              </li>
            )}
          </ul>
        </Alert>
      )}

      <form id="signin-form" tabIndex={-1} noValidate onSubmit={handleSubmit} className="signal-form">
        <div className="signal-field">
          <label htmlFor={emailId}>Email address</label>
          <input
            ref={emailRef}
            id={emailId}
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@tip.edu.ph"
            aria-invalid={emailInvalid}
            aria-describedby={fieldErrors.email?.trim() ? emailErrorId : undefined}
          />
          {fieldErrors.email?.trim() && (
            <p id={emailErrorId} className="signal-field__error">
              <span className="signal-visually-hidden">Error: </span>
              {fieldErrors.email}
            </p>
          )}
        </div>

        <div className="signal-field">
          <label htmlFor={passwordId}>Password</label>
          <div className="signal-password">
            <input
              ref={passwordRef}
              id={passwordId}
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={passwordInvalid}
              aria-describedby={fieldErrors.password?.trim() ? passwordErrorId : undefined}
            />
            <button
              type="button"
              aria-controls={passwordId}
              aria-label={showPassword ? "Hide password" : "Show password"}
              onClick={() => setShowPassword((visible) => !visible)}
              className="signal-password__toggle"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          {fieldErrors.password?.trim() && (
            <p id={passwordErrorId} className="signal-field__error">
              <span className="signal-visually-hidden">Error: </span>
              {fieldErrors.password}
            </p>
          )}
        </div>

        <div className="signal-form__actions">
          <Button type="submit" variant="brand" busy={login.isPending}>
            {login.isPending ? "Signing in" : "Sign in"}
          </Button>
        </div>
        <p role="status" aria-live="polite" className="signal-visually-hidden">
          {liveMessage}
        </p>
      </form>

      <Disclosure summary="Help with signing in" className="signal-public-auth__help">
        <p>
          This capstone prototype has no self-service sign-up or password recovery.
          Instructors: ask the administrator who issued your account. Panel members: if your
          invite link no longer works, ask your instructor for a new one.
        </p>
      </Disclosure>
    </PublicAuthLayout>
  );
}
