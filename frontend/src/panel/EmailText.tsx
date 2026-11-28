// An email address that may wrap only after "@" or a dot, never in the
// middle of a word. The full address stays in the title.
import { Fragment } from "react";

export function EmailText({ email }: { email: string }) {
  const parts = email.split(/(?<=[@.])/);
  return (
    <span className="signal-email-text" title={email}>
      {parts.map((part, index) => <Fragment key={index}>{part}{index < parts.length - 1 && <wbr />}</Fragment>)}
    </span>
  );
}
