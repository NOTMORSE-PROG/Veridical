import type { AssessmentNotice } from "../domain/reportAssessmentContext";

// A reason shared by every criterion in the list below joins the same notice
// as its last line, so one section carries one warning and not two.
export function ReportAssessmentContext({ notices, sharedReason }: { notices: AssessmentNotice[]; sharedReason?: { id: string; text: string } }) {
  if (notices.length === 0) return null;
  return <aside className="signal-assessment-context" aria-label="Assessment context">
    <span aria-hidden="true">&#9888;</span><div>
      {notices.map(notice => <p key={notice.id} id={notice.id}><strong>{notice.title}</strong>{". "}<span>{notice.text}</span></p>)}
      {sharedReason && <p id={sharedReason.id}><strong>Shared review reason</strong>{". "}<span>{sharedReason.text}</span></p>}
    </div>
  </aside>;
}


export function ActionAssessmentContext({ notices, id, about }: { notices: AssessmentNotice[]; id: string; about?: string }) {
  if (notices.length === 0) return null;
  return <p id={id} className="signal-field-hint signal-action-assessment-context">{about && <>{about} </>}<strong>{notices.map(notice => notice.actionText).join(" ")}</strong></p>;
}
