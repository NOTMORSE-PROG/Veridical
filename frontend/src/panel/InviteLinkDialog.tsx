// The one-time invite link, shown once (V-109, screen 4.11). The link lives
// in the parent's state only while this dialog is open: never in the URL,
// never in browser storage, never in the query cache. Closing it drops the
// link; a lost link is replaced by issuing a new one.
import { useEffect, useRef, useState } from "react";
import { formatDateTime } from "../domain/localDate";
import { Alert } from "../ui/Alert";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export interface IssuedLink {
  name: string;
  url: string;
  expiresAt: string;
  // A replacement link: the earlier one stopped working.
  reissued: boolean;
}

export function InviteLinkDialog({ link, onClose }: { link: IssuedLink; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [confirmingClose, setConfirmingClose] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const closeAnywayRef = useRef<HTMLButtonElement>(null);

  // When the warning replaces Done, focus moves to its first choice instead
  // of being lost with the button that disappeared.
  useEffect(() => {
    if (confirmingClose && !copied) closeAnywayRef.current?.focus();
  }, [confirmingClose, copied]);

  function copyFromField(): boolean {
    const field = fieldRef.current;
    if (!field) return false;
    field.focus();
    field.select();
    try {
      // Older copy command: works where the clipboard API is refused, for
      // example in a page that is not a secure context.
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }

  async function copy() {
    setCopyFailed(false);
    try {
      if (!navigator.clipboard) throw new Error("No clipboard");
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setConfirmingClose(false);
    } catch {
      if (copyFromField()) {
        setCopied(true);
        setConfirmingClose(false);
        return;
      }
      // The field stays selected for Ctrl+C.
      setCopyFailed(true);
    }
  }

  function requestClose() {
    if (copied || confirmingClose) {
      onClose();
      return;
    }
    setConfirmingClose(true);
  }

  return (
    <Dialog
      title={`Invite link for ${link.name}`}
      onClose={requestClose}
      initialFocus="first-field"
      actions={confirmingClose && !copied ? <>
        <Button ref={closeAnywayRef} variant="secondary" onClick={onClose}>Close without copying</Button>
        <Button variant="primary" onClick={() => { void copy(); }}>Copy link</Button>
      </> : <Button variant="secondary" onClick={requestClose}>Done</Button>}
    >
      {link.reissued && <p>The earlier link for {link.name} no longer works.</p>}
      <p>Copy this link now and send it yourself. VERIDICAL does not send email and will not show this link again.</p>
      <div className="signal-copy-field">
        <input
          ref={fieldRef}
          type="text"
          readOnly
          value={link.url}
          aria-label="One-time invite link"
          className="signal-input"
          onFocus={(event) => event.currentTarget.select()}
          // Selecting the link and pressing Ctrl+C counts as copying it too.
          onCopy={() => { setCopied(true); setConfirmingClose(false); }}
          data-dialog-initial-focus=""
        />
        <Button variant="primary" onClick={() => { void copy(); }}>Copy link</Button>
      </div>
      <p role="status" aria-live="polite" className={copied ? "signal-copy-field__status" : "signal-visually-hidden"}>
        {copied ? "Link copied." : ""}
      </p>
      {copyFailed && <p className="signal-field-hint" role="alert">The link could not be copied automatically. It is selected: press Ctrl+C to copy it.</p>}
      <p className="signal-field-hint">Works once. Expires {formatDateTime(link.expiresAt)}.</p>
      {confirmingClose && !copied && (
        <Alert title="You have not copied the link" tone="warning" role="alert">
          <p>After closing it cannot be shown again; you would need to issue a new one.</p>
        </Alert>
      )}
    </Dialog>
  );
}
