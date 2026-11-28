// The frame every page outside the signed-in area shares: landing, sign-in
// and the invite page. A carbon bar with the mark and the project notice, a
// canvas page and a footer, so these pages read as the same product as the
// signed-in workspace. `PublicAuthLayout` is the statement-and-card split
// that sign-in and the invite page both use; only the card content differs.
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "./cx";
import { Panel } from "./Panel";
import { SignalMark, SignalWordmark } from "./SignalMark";

export const PUBLIC_PROJECT_NOTE = "Student capstone at T.I.P. Manila. Not an official service.";

export function PublicHeader() {
  return (
    <header className="signal-public-header">
      <Link to="/" className="signal-brand-link signal-on-dark" aria-label="VERIDICAL home">
        <SignalMark inverse />
        <SignalWordmark inverse />
      </Link>
      <p className="signal-public-header__note">{PUBLIC_PROJECT_NOTE}</p>
    </header>
  );
}

export function PublicFooter() {
  return (
    <footer className="signal-public-footer">
      <p>
        VERIDICAL is an independent capstone project by BSIT students at Technological
        Institute of the Philippines, Manila. It is not an official T.I.P. service.
      </p>
    </footer>
  );
}

interface PublicPageLayoutProps {
  // The element the skip link lands on. Defaults to the main region.
  skipTarget?: string;
  skipLabel?: string;
  mainClassName?: string;
  children: ReactNode;
}

const MAIN_ID = "main-content";

export function PublicPageLayout({
  skipTarget = MAIN_ID,
  skipLabel = "Skip to main content",
  mainClassName,
  children,
}: PublicPageLayoutProps) {
  return (
    <div className="signal-theme signal-public" data-design="signal">
      <a href={`#${skipTarget}`} className="signal-skip-link">
        {skipLabel}
      </a>
      <PublicHeader />
      <main id={MAIN_ID} tabIndex={-1} className={cx("signal-public__main", mainClassName)}>
        {children}
      </main>
      <PublicFooter />
    </div>
  );
}

interface PublicAuthLayoutProps {
  // One short sentence that sets the page's purpose. It is not a heading:
  // the card's H1 names the page.
  lead: ReactNode;
  body?: ReactNode;
  skipTarget?: string;
  skipLabel?: string;
  // The card: its H1, the form and any help.
  children: ReactNode;
}

export function PublicAuthLayout({ lead, body, skipTarget, skipLabel, children }: PublicAuthLayoutProps) {
  return (
    <PublicPageLayout skipTarget={skipTarget} skipLabel={skipLabel} mainClassName="signal-public-auth">
      <div className="signal-public-auth__statement signal-copy-flow">
        <p className="signal-public-title">{lead}</p>
        {body && <p className="signal-public-lead">{body}</p>}
      </div>
      <Panel as="div" className="signal-public-auth__card" bodyClassName="signal-group-flow" flow="none">
        {children}
      </Panel>
    </PublicPageLayout>
  );
}
