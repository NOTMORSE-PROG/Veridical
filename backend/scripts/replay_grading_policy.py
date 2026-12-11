"""Replays stored grading runs through today's voting and evidence-review
logic, with no model and no network.

Each stored run keeps every grading and evidence-review answer the model gave.
This script feeds those answers back, looked up by what was asked (pass, phase,
criterion, proposed level and quotes) rather than by call order, into the real
`vote_batch`, under two policies, and prints them beside what the stored run
decided:

    stored    the result rows the run saved (older code)
    decide    today's code, GRADING_DECISION_POLICY=decide
    suggest   today's code, GRADING_DECISION_POLICY=suggest_supported

A criterion whose replay needs an answer the run never recorded (for example
a review of a level that was never reviewed before) is counted on its own as
"needs an unrecorded call" and is left out of the kept and no-suggestion
counts, so a missing answer never reads as a grade.

Chapter starts are not stored with a run, so they are inferred from "Chapter N"
headings in the manuscript pages the model was shown; a thesis without such
headings counts as having no known chapters. The parsed section tree used in
production may differ.

Usage (from backend/):

    uv run python -m scripts.replay_grading_policy RUNS_DIR [--out FILE]

RUNS_DIR holds setup.json and repeats/r1, r2, ... with one JSON file per
thesis. Nothing else under it is read.
"""

import argparse
import asyncio
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path
from types import SimpleNamespace
from typing import Any

POLICY_ENV = "GRADING_DECISION_POLICY"
REASK_ENV = "SEMANTIC_SUPPORT_REASK_MAX_CALLS"
# One grading and one review request were kept per stored call; these are the
# only prompt types this script answers.
KEPT_OUTCOMES = ("passed", "failed")
GRADING = "semantic_grading"
SUPPORT = "semantic_support"
CHAPTER_HEADING = re.compile(r"^\s*chapter\s+(?:\d+|[ivx]+)\b", re.I | re.M)
CRITERIA_MARK = "--- CRITERIA ---\n"
TASK_MARK = "--- TASK JSON ---\n"
MANUSCRIPT_OPEN, MANUSCRIPT_CLOSE = "<manuscript_text>\n", "\n</manuscript_text>"


def criteria_lines(prompt: str) -> list[str]:
    """The numbered criterion lines of a grading prompt, without the number."""
    body = prompt.split(CRITERIA_MARK, 1)[1]
    body = re.split(r"\n\n|\n--- ", body, maxsplit=1)[0]
    return [re.sub(r"^\d+\.\s", "", line) for line in body.split("\n")]


def criterion_text(line: str) -> str:
    return re.split(r" \(Evidence needed: | \[Named performance levels", line, maxsplit=1)[0]


def criterion_evidence(line: str) -> str | None:
    found = re.search(r" \(Evidence needed: (.*?)\)(?: \[Named|$)", line)
    return found.group(1) if found else None


def manuscript(prompt: str) -> tuple[str, list[list[dict]], dict | None]:
    """The raw context the model saw, its page scopes, and its coverage."""
    raw = prompt.split(MANUSCRIPT_OPEN, 1)[1].split(MANUSCRIPT_CLOSE, 1)[0]
    data = json.loads(raw)
    if isinstance(data, dict) and "contiguous_source_scopes" in data:
        return raw, data["contiguous_source_scopes"], data.get("source_coverage")
    pages = data if isinstance(data, list) else data.get("pages", [])
    return raw, [pages], data.get("source_coverage") if isinstance(data, dict) else None


def chapter_starts(pages: list[dict]) -> tuple[int, ...]:
    """Pages that open with a "Chapter N" heading, skipping a contents page
    (one that lists several)."""
    starts = []
    for page in pages:
        text = page.get("text") or ""
        headings = CHAPTER_HEADING.findall(text)
        if (
            headings
            and len(headings) < 3
            and CHAPTER_HEADING.match("\n".join(text.split("\n")[:3]))
        ):
            starts.append(int(page["page"]))
    return tuple(sorted(set(starts)))


class Replay:
    """Answers grading and review calls from what a run stored."""

    def __init__(self, events: list[dict]):
        self.grading: dict[tuple, list[Any]] = defaultdict(list)
        self.support: dict[tuple, dict] = {}
        self.unrecorded: list[tuple[str, str]] = []
        for event in events:
            if event["event_type"] != "llm_call":
                continue
            payload = event["payload"]
            context = payload.get("context") or {}
            if payload["prompt_type"] == GRADING:
                phase = context.get("recovery_phase")
                label = (
                    None
                    if phase == "batch"
                    else criterion_text(criteria_lines(payload["prompt"])[0])
                )
                key = (context.get("consistency_pass"), phase, label)
                self.grading[key].append(payload["response"])
            elif payload["prompt_type"] == SUPPORT:
                task = json.loads(payload["prompt"].split(TASK_MARK, 1)[1])
                answers = {item["index"]: item for item in payload["response"].get("items", [])}
                for item in task["items"]:
                    if item["index"] in answers:
                        self.support[self._support_key(item)] = answers[item["index"]]

    @staticmethod
    def _support_key(item: dict) -> tuple:
        return (
            item["criterion"],
            item["proposed_verdict"],
            frozenset(" ".join(q.split()).casefold() for q in item["candidate_quotes"]),
        )

    async def complete(self, prompt_type, prompt, *, prompt_version="unversioned", **context):
        if prompt_type == GRADING:
            phase = context.get("recovery_phase")
            label = None if phase == "batch" else criterion_text(criteria_lines(prompt)[0])
            queue = self.grading.get((context.get("consistency_pass"), phase, label))
            if queue:
                return queue.pop(0)
            self.unrecorded.append((f"{context.get('consistency_pass')}:{phase}", label or ""))
            return {"verdicts": []}
        task = json.loads(prompt.split(TASK_MARK, 1)[1])
        items = []
        for item in task["items"]:
            found = self.support.get(self._support_key(item))
            if found is None:
                self.unrecorded.append(("review", item["criterion"]))
                continue
            items.append({**found, "index": item["index"]})
        return {"items": items}


def build(setup: dict, events: list[dict]):
    from app.checks.semantic import SemanticBatch
    from app.ingest.schemas import TextBlock

    first = next(
        e["payload"]["prompt"]
        for e in events
        if e["event_type"] == "llm_call"
        and e["payload"]["prompt_type"] == GRADING
        and (e["payload"].get("context") or {}).get("recovery_phase") == "batch"
    )
    by_text = {c["text"]: c for c in setup["criteria"]}
    criteria = []
    for line in criteria_lines(first):
        stored = by_text[criterion_text(line)]
        criteria.append(
            SimpleNamespace(
                id=stored["id"],
                text=stored["text"],
                evidence=criterion_evidence(line),
                levels=[
                    {k: v for k, v in level.items() if k != "source"} for level in stored["levels"]
                ],
                weight=1.0,
            )
        )
    raw, scopes, coverage = manuscript(first)
    block_scopes = tuple(
        tuple(
            TextBlock(page=int(p["page"]), text=p["text"], max_font_size=11, bold_ratio=0.0)
            for p in scope
        )
        for scope in scopes
    )
    blocks = [b for scope in block_scopes for b in scope]
    from app.config import get_settings

    batch = SemanticBatch(
        "whole document",
        blocks,
        None,
        None,
        get_settings().semantic_evidence_scope_patterns_file,
        source_scopes=block_scopes,
        source_context=raw,
        source_coverage=coverage,
        chapter_starts=chapter_starts([p for scope in scopes for p in scope]),
    )
    return criteria, batch


def reason_of(outcome: str, detail: dict, wording: dict) -> str | None:
    """Why a row has no suggestion, or None when it has one."""
    if outcome in KEPT_OUTCOMES:
        return None
    codes = detail.get("reason_codes") or []
    reason = detail.get("reason") or ""
    if "evidence_already_used" in codes:
        return "evidence already used"
    if "evidence_not_located" in codes:
        return "quote not located"
    if detail.get("support_gate"):
        return "structure sub-claim not shown"
    if detail.get("support_withheld"):
        if reason.startswith(wording["evidence_rejected"][:30]):
            return "evidence rejected (no suggestion)"
        if reason.startswith(wording["shared_quote_rejected"][:40]):
            return "shared quote rejected (no suggestion)"
        if reason.startswith(wording["too_few_chapters"][:40]):
            return "too few chapters"
        if reason.startswith(wording["chapters_unknown"][:40]):
            return "chapters unknown"
        return "evidence not confirmed"
    if reason.startswith(wording["reading_unsure"][:30]):
        return "a reading was unsure"
    if detail.get("basis") == "llm" and not detail.get("votes"):
        return "other"
    return "no majority or no verified pass"


def row(outcome: str, detail: dict, wording: dict) -> dict:
    support = detail.get("support_check") or {}
    kept = outcome in KEPT_OUTCOMES
    level = (detail.get("level") or {}).get("name") if kept else None
    return {
        "kept": kept,
        "level": level,
        "caution": kept and bool(detail.get("support_caution")),
        "after_rejection": kept
        and support.get("status") in ("unsupported", "uncertain")
        and not support.get("scope_guard"),
        "scope_forced": kept and support.get("scope_guard") == "independent_assessment_required",
        "reason": reason_of(outcome, detail, wording),
        "single_pass": kept and detail.get("decision_basis") == "single_verified_pass",
        "quotes": len(detail.get("evidence") or []),
        "vote": detail.get("verdict") or detail.get("proposed_verdict"),
    }


async def replay_run(setup, events, policy, wording):
    from app.checks.consistency import vote_batch
    from app.config import get_settings

    os.environ[POLICY_ENV] = policy
    get_settings.cache_clear()
    settings = get_settings()
    criteria, batch = build(setup, events)
    llm = Replay(events)
    voted = await vote_batch(batch, criteria, llm, settings, "page")
    needs = {text for _, text in llm.unrecorded}
    rows = {}
    for item in voted:
        outcome = item.outcome.value
        mark = row(outcome, item.detail, wording)
        if item.criterion.text in needs or any(
            kind == "review" and text == item.criterion.text for kind, text in llm.unrecorded
        ):
            mark = {**mark, "unrecorded": True}
        rows[item.criterion.id] = (item.criterion.text, mark)
    return rows, llm.unrecorded


def stored_rows(result_rows, graded_ids, wording):
    out = {}
    for result in result_rows:
        if result["criterion_id"] in graded_ids and result["kind"] == "semantic":
            out[result["criterion_id"]] = row(result["outcome"], result["detail"], wording)
    return out


def summarize(title: str, rows: list[dict]) -> list[str]:
    counted = [r for r in rows if not r.get("unrecorded")]
    unrecorded = len(rows) - len(counted)
    kept = [r for r in counted if r["kept"]]
    reasons = Counter(r["reason"] for r in counted if not r["kept"])
    levels = Counter(r["level"] for r in kept)
    return [
        f"  {title}: rows {len(rows)}, with a suggestion {len(kept)}, "
        f"kept with caution {sum(r['caution'] for r in kept)}, "
        f"no suggestion {len(counted) - len(kept)}, needs an unrecorded call {unrecorded}",
        f"      kept after a genuine rejection {sum(r['after_rejection'] for r in kept)}, "
        f"kept by scope rule {sum(r['scope_forced'] for r in kept)}, "
        f"resting on one pass {sum(r['single_pass'] for r in kept)}, "
        f"resting on one quote {sum(r['quotes'] == 1 for r in kept)}",
        f"      levels {dict(sorted(levels.items(), key=lambda kv: str(kv[0])))}",
        f"      no-suggestion reasons {dict(sorted(reasons.items(), key=lambda kv: str(kv[0])))}",
    ]


async def main(runs: Path, out: Path | None) -> None:
    os.environ[REASK_ENV] = "0"
    os.environ.setdefault("DATABASE_URL", "postgresql://u:p@localhost:5432/unused")
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app.checks.support import grading_policy_wording

    wording = grading_policy_wording()
    setup = json.loads((runs / "setup.json").read_text(encoding="utf-8"))
    lines = [
        "Replay of stored grading runs (no model calls). Columns: stored / decide / suggest.",
        "Rows are the criteria that were actually graded (the section-missing rows were "
        "escalated before grading in every column and are not counted).",
    ]
    per_thesis: dict[str, dict[str, list[dict]]] = defaultdict(lambda: defaultdict(list))
    purpose: list[tuple[str, str, dict, dict, dict]] = []
    fidelity: list[tuple[str, int, int]] = []
    for repeat in sorted((runs / "repeats").glob("r[0-9]*")):
        for path in sorted(repeat.glob("*.json")):
            data = json.loads(path.read_text(encoding="utf-8"))
            if not any(e["event_type"] == "llm_call" for e in data["llm_events"]):
                continue
            name = f"{repeat.name}/{path.stem}"
            graded = {}
            for policy in ("decide", "suggest_supported"):
                graded[policy], unrecorded = await replay_run(
                    setup, data["llm_events"], policy, wording
                )
            ids = set(graded["decide"])
            old = stored_rows(data["results"], ids, wording)
            same = sum(
                1
                for cid in ids
                if old[cid]["kept"] == graded["decide"][cid][1]["kept"]
                and old[cid]["level"] == graded["decide"][cid][1]["level"]
                and not graded["decide"][cid][1].get("unrecorded")
            )
            fidelity.append((name, same, len(ids)))
            for cid in sorted(ids):
                per_thesis[path.stem]["stored"].append(old[cid])
                per_thesis[path.stem]["decide"].append(graded["decide"][cid][1])
                per_thesis[path.stem]["suggest"].append(graded["suggest_supported"][cid][1])
                if graded["decide"][cid][0].startswith("Purpose"):
                    purpose.append(
                        (
                            name,
                            path.stem,
                            old[cid],
                            graded["decide"][cid][1],
                            graded["suggest_supported"][cid][1],
                        )
                    )
    total: dict[str, list[dict]] = defaultdict(list)
    for thesis, columns in sorted(per_thesis.items()):
        lines.append(f"\n== {thesis} (3 repeats) ==")
        for column in ("stored", "decide", "suggest"):
            total[column] += columns[column]
            lines += summarize(column, columns[column])
    lines.append("\n== ALL THESES ==")
    for column in ("stored", "decide", "suggest"):
        lines += summarize(column, total[column])
    lines.append("\n== Purpose rows (stored -> decide -> suggest) ==")
    for name, _thesis, old, dec, sug in purpose:

        def word(item):
            if item.get("unrecorded"):
                return f"{item['vote']} at the vote, review unrecorded"
            return item["level"] or item["reason"]

        lines.append(f"  {name}: {word(old)} -> {word(dec)} -> {word(sug)}")
    lines.append("\n== What changes under decide (the setting production uses) ==")
    before, after = total["stored"], total["decide"]
    known = [r for r in after if not r.get("unrecorded")]
    lines.append(
        f"  with a suggestion: stored {sum(r['kept'] for r in before)} of {len(before)}; "
        f"today {sum(r['kept'] for r in known)} of the {len(known)} rows whose answers are "
        f"stored, plus {len(after) - len(known)} rows that need an answer the run never "
        "recorded (their level at the vote is known, their review is not)."
    )
    lines.append(
        f"  kept after a genuine rejection: stored {sum(r['after_rejection'] for r in before)}, "
        f"today {sum(r['after_rejection'] for r in known)}; "
        f"no suggestion: stored {sum(not r['kept'] for r in before)}, "
        f"today {sum(not r['kept'] for r in known)}"
    )
    used = [(o, d) for _n, _t, o, d, _s in purpose if o["reason"] == "evidence already used"]
    voted = sum(1 for _o, d in used if d["vote"] is not None)
    lines.append(
        f"  Purpose rows stored as 'evidence already used': {len(used)}; "
        f"today's votes reach a level for {voted} of them (the review answer is not stored)"
    )
    lines.append("\n== Fidelity: rows where today's decide replay matches the stored level ==")
    for name, same, count in fidelity:
        lines.append(f"  {name}: {same} of {count}")
    text = "\n".join(lines) + "\n"
    print(text)
    if out is not None:
        out.write_text(text, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("runs", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    asyncio.run(main(args.runs, args.out))
