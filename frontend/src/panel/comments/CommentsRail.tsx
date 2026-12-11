// The Comments tab (V-109, screen 4w rail): the composer and every comment
// this account may see, each with its place, author, the quoted text and the
// body. Bodies are plain text, rendered as text and never as markup. A quote
// the server could not find in the manuscript is shown as the commenter's
// marking, not as manuscript text.
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import type { CommentOut } from "../../api/types";
import { COMMENT_BODY_MAX_CHARS, COMMENT_FILTER_MIN_COUNT } from "../../config/ui";
import { formatDate } from "../../domain/localDate";
import { Alert } from "../../ui/Alert";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { Panel } from "../../ui/Panel";
import { Skeleton } from "../../ui/Skeleton";
import { CountBadge } from "../../ui/StatusChip";
import { SignalIcon } from "../../ui/icons";
import { anchorLocation, authorInitials, byNewest, isWholePage } from "./commentGeometry";
import { useCreateComment, useDeleteComment, useUpdateComment } from "./useComments";
import type { CommentWorkspace } from "./useCommentWorkspace";

type Order = "place" | "newest";

/** What the comment is about, under its place line. The place itself
 * ("Paragraph 6", "Page 3") is already said above, so this never repeats it. */
function draftLabel(workspace: CommentWorkspace): string | null {
  const anchor = workspace.draft?.anchor;
  if (!anchor) return null;
  if (anchor.quote) return null;
  if (anchor.kind === "docx_paragraph") return "About the whole paragraph.";
  return isWholePage(anchor) ? "About the whole page." : "About the marked area.";
}

function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : "Nothing was saved. Try again.";
}

function Composer({ workspace }: { workspace: CommentWorkspace }) {
  const create = useCreateComment(workspace.audience, workspace.checkRunId);
  const [body, setBody] = useState("");
  const [discarding, setDiscarding] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const fieldId = useId();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const anchor = workspace.draft?.anchor;

  useEffect(() => { fieldRef.current?.focus(); }, [anchor]);
  if (!anchor) return null;

  function cancel() {
    if (body.trim() && !discarding) {
      setDiscarding(true);
      return;
    }
    workspace.cancelDraft();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setAttempted(true);
    if (!body.trim() || !anchor) return fieldRef.current?.focus();
    create.mutate({ anchor, body }, { onSuccess: (comment) => { setBody(""); workspace.saved(comment); } });
  }

  const label = draftLabel(workspace);
  const empty = attempted && !body.trim();
  return (
    <Panel title="New comment" headingLevel={3} headingId={`${fieldId}-title`} className="signal-comment-composer">
      <p className="signal-comment-composer__place">{anchorLocation(anchor)}</p>
      {anchor.quote ? <blockquote className="signal-comment-quote">{anchor.quote}</blockquote> : <p>{label}</p>}
      <form noValidate onSubmit={submit} className="signal-copy-flow"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } }}>
        {create.isError && <Alert title={errorText(create.error)} tone="error" role="alert" />}
        <div className="signal-field">
          <label htmlFor={fieldId}>Comment</label>
          <textarea ref={fieldRef} id={fieldId} className="signal-input signal-comment-composer__field" value={body}
            maxLength={COMMENT_BODY_MAX_CHARS} rows={4}
            onChange={(event) => { setBody(event.target.value); setDiscarding(false); }}
            aria-invalid={empty ? true : undefined} aria-describedby={`${fieldId}-count${empty ? ` ${fieldId}-error` : ""}`} />
          <p id={`${fieldId}-count`} className="signal-field-hint">{body.length.toLocaleString()} of {COMMENT_BODY_MAX_CHARS.toLocaleString()} characters</p>
          {empty && <p id={`${fieldId}-error`} className="signal-field__error" role="alert">Write the comment before saving it.</p>}
        </div>
        {discarding ? (
          <div className="signal-comment-confirm" role="group" aria-label="Discard this comment?">
            <p>Discard this comment?</p>
            <Button variant="secondary" onClick={() => { setDiscarding(false); fieldRef.current?.focus(); }}>Keep writing</Button>
            <Button variant="danger-outline" onClick={() => workspace.cancelDraft()}>Discard</Button>
          </div>
        ) : (
          <div className="signal-control-cluster">
            <Button variant="secondary" onClick={cancel} disabled={create.isPending}>Cancel</Button>
            <Button variant="primary" type="submit" busy={create.isPending}>Save comment</Button>
          </div>
        )}
      </form>
    </Panel>
  );
}

function CommentItem({ comment, number, workspace }: { comment: CommentOut; number: number; workspace: CommentWorkspace }) {
  const update = useUpdateComment(workspace.audience, workspace.checkRunId);
  const remove = useDeleteComment(workspace.audience, workspace.checkRunId);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(comment.body);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const itemRef = useRef<HTMLLIElement>(null);
  const editId = useId();
  const selected = workspace.selectedId === comment.id;
  // The author edits their own comment; the instructor may remove anyone's.
  const canDelete = comment.is_mine || workspace.audience === "instructor";
  const author = comment.is_mine ? "You" : comment.author.display_name;
  const role = comment.author.role === "panelist" ? "panelist" : comment.author.role === "instructor" ? "instructor" : null;
  // A panelist's own comments are private to them; the instructor can read them.
  const privateToMe = comment.is_mine && workspace.audience === "panelist";

  useEffect(() => {
    if (workspace.focusRequest !== comment.id) return;
    itemRef.current?.focus();
    itemRef.current?.scrollIntoView({ block: "nearest" });
    workspace.clearFocusRequest();
  }, [workspace, comment.id]);

  return (
    <li ref={itemRef} tabIndex={-1} id={`comment-item-${comment.id}`}
      // Clicking the card itself picks it; its own controls keep their own jobs.
      onClick={(event) => { if (!selected && !(event.target as HTMLElement).closest("button, a, textarea, input, select")) workspace.select(comment.id); }}
      className={selected ? "signal-comment-item is-selected" : "signal-comment-item"} aria-current={selected ? "true" : undefined}
      aria-label={`Comment ${number}, ${anchorLocation(comment.anchor)}, by ${author}`}>
      <div className="signal-comment-item__head">
        <span className="signal-comment-item__number" aria-hidden="true">{authorInitials(comment.author.display_name)}</span>
        <button type="button" className="signal-comment-item__place" aria-pressed={selected}
          onClick={() => workspace.goToPlace(comment.id)}
          aria-label={`Show comment ${number} on the paper, ${anchorLocation(comment.anchor)}`}>{anchorLocation(comment.anchor)}</button>
      </div>
      {comment.anchor.quote && (comment.quote_verified ? (
        <figure className="signal-comment-item__quote">
          <figcaption className="signal-field-hint">Selected text</figcaption>
          <blockquote className="signal-comment-quote">{comment.anchor.quote}</blockquote>
        </figure>
      ) : (
        <figure className="signal-comment-item__quote signal-comment-item__quote--marked">
          <figcaption className="signal-field-hint">Text the commenter marked (not found in the manuscript text)</figcaption>
          <p className="signal-comment-marked">{comment.anchor.quote}</p>
        </figure>
      ))}
      {editing ? (
        <form className="signal-copy-flow" onSubmit={(event) => {
          event.preventDefault();
          if (!draft.trim()) return;
          update.mutate({ id: comment.id, body: { body: draft } }, { onSuccess: () => setEditing(false) });
        }}>
          {update.isError && <Alert title={errorText(update.error)} tone="error" role="alert" />}
          <div className="signal-field">
            <label htmlFor={editId}>Edit comment</label>
            <textarea id={editId} className="signal-input" value={draft} maxLength={COMMENT_BODY_MAX_CHARS} rows={4}
              onChange={(event) => setDraft(event.target.value)} autoFocus />
          </div>
          <div className="signal-control-cluster">
            <Button variant="secondary" onClick={() => { setEditing(false); setDraft(comment.body); update.reset(); }}>Cancel</Button>
            <Button variant="primary" type="submit" busy={update.isPending} disabled={!draft.trim()}>Save changes</Button>
          </div>
        </form>
      ) : (
        // Plain text: React writes it as text, and line breaks are kept by CSS.
        <p className="signal-comment-body">{comment.body}</p>
      )}
      <p className="signal-comment-item__byline">
        {privateToMe && <><SignalIcon name="lock" size={14} /> </>}
        {privateToMe ? "My comment, private" : <>{author}{role && !comment.is_mine ? ` (${role})` : ""}</>}
        {" · "}{formatDate(comment.created_at)}{comment.edited ? ", edited" : ""}
      </p>
      {remove.isError && <Alert title={errorText(remove.error)} tone="error" role="alert" />}
      {confirmingDelete ? (
        <div className="signal-comment-confirm" role="group" aria-label="Delete this comment?">
          <p>{comment.is_mine ? "Delete this comment?" : `Delete this comment by ${comment.author.display_name}?`}</p>
          <Button variant="secondary" onClick={() => setConfirmingDelete(false)} autoFocus>Keep</Button>
          <Button variant="danger" busy={remove.isPending} onClick={() => remove.mutate(comment.id)}>Delete</Button>
        </div>
      ) : !editing && selected && (
        <div className="signal-control-cluster">
          {comment.is_mine && <Button variant="quiet" onClick={() => { setDraft(comment.body); setEditing(true); }}
            aria-label={`Edit comment ${number}`}>Edit</Button>}
          {canDelete && <Button variant="quiet" onClick={() => setConfirmingDelete(true)}
            aria-label={`Delete comment ${number}`}>Delete</Button>}
        </div>
      )}
    </li>
  );
}

export function CommentsRail({ workspace, headingLevel = 2, initialAuthorId }: {
  workspace: CommentWorkspace;
  headingLevel?: 2 | 3;
  /** Opens filtered to this author's comments (a link from the panel comparison). */
  initialAuthorId?: number;
}) {
  const [order, setOrder] = useState<Order>("place");
  // Null until the reader picks a filter; until then the requested author
  // applies, once their comments have loaded.
  const [picked, setAuthor] = useState<string | null>(null);
  const ids = useId();
  const { query, comments, numbers } = workspace;
  const requested = initialAuthorId === undefined || workspace.audience !== "instructor" ? undefined
    : comments.find((comment) => !comment.is_mine && comment.author.id === initialAuthorId)?.author.display_name;
  const author = picked ?? requested ?? "everyone";
  // Only the instructor sees other people's comments, so only they filter.
  const authors = workspace.audience === "instructor"
    ? [...new Map(comments.filter((comment) => !comment.is_mine).map((comment) => [comment.author.display_name, comment.author.display_name])).values()]
    : [];
  const shown = comments
    .filter((comment) => author === "everyone" || (author === "mine" ? comment.is_mine : !comment.is_mine && comment.author.display_name === author))
    .sort(order === "newest" ? byNewest : () => 0);

  return (
    <section className="signal-comments-rail signal-group-flow" data-comment-rail="" aria-keyshortcuts="] [" aria-labelledby={`${ids}-title`}>
      <div className="signal-comments-rail__head">
        {headingLevel === 2
          ? <h2 id={`${ids}-title`} className="signal-panel__title">Comments on the paper</h2>
          : <h3 id={`${ids}-title`} className="signal-panel__title">Comments on the paper</h3>}
        {query.isSuccess && <CountBadge value={comments.length} label={`, ${comments.length} ${comments.length === 1 ? "comment" : "comments"}`} />}
      </div>
      {workspace.addMode && <p className="signal-field-hint" role="status">Select text on the paper, mark an area, or use Comment on this page in the manuscript toolbar.</p>}
      <Composer workspace={workspace} />
      {comments.length > 1 && <p className="signal-field-hint">Press ] or [ to move between comments.</p>}
      {query.isPending ? <Skeleton label="Loading comments" lines={3} />
        : query.isError ? (
          <Alert title="Comments could not be loaded" tone="error" role="alert">
            <p>Your work has not changed.</p>
            <Button variant="secondary" onClick={() => { void query.refetch(); }}>Try again</Button>
          </Alert>
        ) : comments.length === 0 ? (
          !workspace.draft && <EmptyState title="No comments yet"><p>Choose Add comment in the manuscript toolbar (on the Manuscript tab in a narrow window), then select text or mark an area. Comments are private to the panelist who wrote them; the instructor can read them.</p></EmptyState>
        ) : <>
          {(comments.length >= COMMENT_FILTER_MIN_COUNT || author !== "everyone") && <div className="signal-comments-rail__filters">
            {authors.length > 0 && (
              <div className="signal-field">
                <label htmlFor={`${ids}-show`}>Show</label>
                <select id={`${ids}-show`} className="signal-input signal-input--auto" value={author} onChange={(event) => setAuthor(event.target.value)}>
                  <option value="everyone">Everyone</option>
                  <option value="mine">Mine</option>
                  {authors.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
              </div>
            )}
            <div className="signal-field">
              <label htmlFor={`${ids}-order`}>Order</label>
              <select id={`${ids}-order`} className="signal-input signal-input--auto" value={order} onChange={(event) => setOrder(event.target.value as Order)}>
                <option value="place">Page order</option>
                <option value="newest">Newest first</option>
              </select>
            </div>
          </div>}
          {shown.length === 0 ? <p>No comment matches this filter. <button type="button" className="signal-link-button" onClick={() => setAuthor("everyone")}>Show everyone</button></p>
            : <ol className="signal-comments-rail__list">
              {shown.map((comment) => <CommentItem key={comment.id} comment={comment} number={numbers.get(comment.id) ?? 0} workspace={workspace} />)}
            </ol>}
        </>}
    </section>
  );
}
