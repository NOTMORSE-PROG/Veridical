import { useEffect, useRef, useState } from "react";
import { Navigate } from "react-router";
import { useMe } from "../auth/useAuth";
import { accountRole, SIGNAL_NAVIGATION_HOME } from "../config/signalRoutes";
import { UI_TIMING } from "../config/ui";
import { useRouteFocus } from "../routing/useRouteFocus";
import { ActionLink } from "../ui/ActionLink";
import { Button } from "../ui/Button";
import { SignalIcon } from "../ui/icons";
import { Panel } from "../ui/Panel";
import { PublicPageLayout } from "../ui/PublicPage";
import { SignalMark, SignalWordmark } from "../ui/SignalMark";

// The six steps every manuscript goes through, named as in the product's
// process stepper. Explanation only: nothing here is a link or a status.
const STEPS = [
  {
    name: "Rubrics",
    description: "Upload your rubric or required format, then confirm the criteria VERIDICAL read from it.",
  },
  {
    name: "Manuscript",
    description: "Add the group's manuscript and confirm which group it belongs to.",
  },
  {
    name: "Check",
    description:
      "VERIDICAL checks structure with fixed rules, grades the other criteria with AI, and checks citations, statistics, internal agreement and reused wording.",
  },
  {
    name: "Review",
    description: "You read the system's suggestions and each possible issue beside its quoted evidence. Nothing here is judged by the system alone.",
  },
  {
    name: "Panel",
    description:
      "You assign the panel. Its members score the manuscript, seeing AI suggestions and confirming or changing each level.",
  },
  {
    name: "Result",
    description: "The panel chair records the result. The report is the record, and you can export it or share it read-only.",
  },
] as const;

function LandingPending() {
  const [stage, setStage] = useState<"hidden" | "checking" | "delayed">("hidden");

  useEffect(() => {
    const revealChecking = window.setTimeout(
      () => setStage("checking"),
      UI_TIMING.authPendingRevealMs,
    );
    const revealDelayed = window.setTimeout(
      () => setStage("delayed"),
      UI_TIMING.serviceUnavailableRevealMs,
    );
    return () => {
      window.clearTimeout(revealChecking);
      window.clearTimeout(revealDelayed);
    };
  }, []);

  const message =
    stage === "delayed"
      ? "The free server is still starting. Your work has not changed."
      : "Checking your sign-in status.";

  return (
    <div className="signal-theme signal-pending">
      <div className="signal-pending__content">
        <SignalMark inverse />
        <SignalWordmark inverse />
        {stage !== "hidden" && (
          <>
            <div aria-hidden="true" className="signal-pending__rail" />
            <p role="status" aria-live="polite" aria-busy="true">
              {message}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function ServiceUnavailable({ retry }: { retry: () => void }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Service unavailable - VERIDICAL", headingRef);

  return (
    <div className="signal-theme signal-service-error">
      <main className="signal-service-error__panel">
        <SignalMark />
        <h1 ref={headingRef} tabIndex={-1}>
          VERIDICAL is temporarily unavailable.
        </h1>
        <p>Your work has not changed. Try the connection again in a moment.</p>
        <div>
          <Button type="button" variant="secondary" onClick={retry}>
            Try again
          </Button>
        </div>
      </main>
    </div>
  );
}

export function LandingRoute() {
  const { data: me, isPending, isError, refetch } = useMe();

  if (isError) return <ServiceUnavailable retry={() => void refetch()} />;
  if (isPending) return <LandingPending />;
  if (me) return <Navigate to={SIGNAL_NAVIGATION_HOME[accountRole(me)].to} replace />;
  return <LandingPage />;
}

function LandingPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("VERIDICAL", headingRef);

  return (
    <PublicPageLayout mainClassName="signal-page-flow">
      <section className="signal-public-intro" aria-labelledby="landing-heading">
        <div className="signal-public-intro__copy signal-copy-flow">
          <h1 id="landing-heading" ref={headingRef} tabIndex={-1} className="signal-public-title">
            Check the manuscript. Keep the decision human.
          </h1>
          <p className="signal-public-lead">
            VERIDICAL checks CS and IT capstone manuscripts against your rubric and shows the
            evidence behind each finding. It never approves or blocks a defense: the panel
            scores, and its chair records the result.
          </p>
          <div className="signal-control-cluster">
            <ActionLink to="/signin" variant="brand">
              Sign in
            </ActionLink>
          </div>
          <p className="signal-public-note">
            There is no public sign-up. Accounts come from your program administrator or, for
            panel members, an invite from your instructor.
          </p>
        </div>

        <Panel title="Who signs in" headingId="roles-heading" flow="none">
          <ul className="signal-public-roles">
            <li>
              <SignalIcon name="manuscripts" />
              <div>
                <h3>Instructor</h3>
                <p>
                  Sets up rubrics, runs checks, assigns the panel and reads the result.
                  Your program administrator issues your account.
                </p>
              </div>
            </li>
            <li>
              <SignalIcon name="panel" />
              <div>
                <h3>Panel member</h3>
                <p>
                  Scores the manuscripts your instructor assigns to you. You join by invitation:
                  your instructor sends you a link to set your password, then you sign in.
                </p>
              </div>
            </li>
          </ul>
        </Panel>
      </section>

      <Panel title="The review path in six steps" headingId="process-heading" flow="none">
        <ol className="signal-public-steps">
          {STEPS.map((step, index) => (
            <li key={step.name}>
              <span aria-hidden="true" className="signal-public-steps__marker">
                {index + 1}
              </span>
              <div>
                <h3>
                  <span className="signal-visually-hidden">Step {index + 1}: </span>
                  {step.name}
                </h3>
                <p>{step.description}</p>
              </div>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel title="What stays with people" headingId="principles-heading" variant="muted" flow="none">
        <ul className="signal-public-principles">
          <li>
            <SignalIcon name="check-circle" />
            <span>The panel scores and its chair records every result. VERIDICAL suggests; it does not decide.</span>
          </li>
          <li>
            <SignalIcon name="check-circle" />
            <span>
              AI results are marked as suggestions. A person confirms or changes each one, and
              unclear results are left for the panel instead of being decided.
            </span>
          </li>
          <li>
            <SignalIcon name="check-circle" />
            <span>
              A possible issue comes with the quoted passage and where it is, so you can check it
              yourself. It describes a possible inconsistency, not an accusation.
            </span>
          </li>
        </ul>
      </Panel>
    </PublicPageLayout>
  );
}
