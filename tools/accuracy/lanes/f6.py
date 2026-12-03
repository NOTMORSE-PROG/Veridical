"""F6 statistical forensics on planted known-answer cases.

Each planted copy of a host carries at most three plants, five or more pages
apart, and is compared with the unplanted host (its twin). Findings on the
copy that the twin does not have are the effect of the plants. Error plants
should be found; control plants are correct and must stay silent.

GRIM and percentage-sum plants come in two kinds. A declared table carries,
inside the table, the statement the checks require before they run (one
integer rating per respondent; a complete distribution). An undeclared table
is a bare `N | Mean` or `f | %` table: the checks leave it unassessed on
purpose, so the right outcome is that reason and no finding. Undeclared plants
are scored in their own rows and never counted as recall misses.
"""

from __future__ import annotations

import math
import random
from collections import Counter, defaultdict

from scipy import stats as scipy_stats
from tools.accuracy.core import (
    Context,
    MetricRow,
    body_pages,
    load_extraction,
    rate_row,
    real_precision_rows,
    spaced_pages,
    split_for,
)

from app.checks.forensics.grim import grim_check
from app.checks.forensics.service import _compute_forensics_findings
from app.ingest.schemas import TableBlock, TextBlock

LANE = "f6"
SCOPE = (
    "Known-answer cases planted into stored extractions of the permitted theses: "
    "tests the checks, not PDF extraction. Not instructor-labelled."
)
ERROR_TYPES = ("p_nongross", "p_gross", "grim_impossible", "percent_sum_off")
CONTROL_TYPES = ("p_correct", "grim_possible", "percent_sum_ok")
# The table plants that carry their declaration. They are drawn from their own
# seed, after the original queue, so adding them leaves the p-value plants with
# exactly the cases and split they had before.
DECLARED_TYPES = ("grim_impossible", "grim_possible", "percent_sum_off", "percent_sum_ok")
UNDECLARED_SUFFIX = "_undeclared"
# Which check each undeclared table plant belongs to, and the config section
# holding that check's declaration and its expected unassessed reason.
UNDECLARED_CHECKS = {"grim": "GRIM", "percent_sum": "percentage sum"}
PER_TYPE = 20
# Plant types that count as detected only through one particular finding.
REQUIRED_KIND = {"p_gross": "p_value_decision_error"}
LIMITATIONS = (
    "Plants are templated sentences and small tables inserted after the last block of a "
    "body page; real reporting is more varied.",
    "GRIM and percentage-sum recall counts declared tables only. The checks run only "
    "when the source declares one integer rating per respondent or a complete "
    "distribution; a bare table is left unassessed on purpose and is scored in the "
    "'left unassessed as designed' rows, where any finding is a false alarm.",
    "Declared plants are written to carry exactly the declaration the rule tests for, so "
    "declared recall shows the check works when a declaration is present and says nothing "
    "about how often real theses carry one.",
    "For PDF uploads a caption or nearby sentence cannot be linked to a table, so the "
    "integer-scale declaration is only recognised from columns inside the table.",
    "The hosts are PDF extractions without paragraph indices, so caption and nearby-text "
    "declarations are not measured here. Declared plants state it inside the table (unit "
    "and item-count columns for GRIM, a Total row for percentages).",
    "Five hosts: per-host misses are listed with each row.",
    "Dev and holdout are drawn per plant from the same hosts and frames, so a fix aimed at "
    "one host moves both halves. Hosts whose plants were used to find a checker bug (KSA, "
    "BUG-584) are development-only, and the split was re-drawn with a new seed after that.",
)
PLANTS_PER_COPY = 3
PAGE_GAP = 5
FRAMES = (
    "An independent-samples comparison of the two groups showed a difference, {stat}, {p}.",
    "The respondents' ratings differed between the pilot and final versions, {stat}, {p}.",
    "Testing the hypothesis on the survey responses gave {stat}, {p}.",
    "The difference in task completion time was examined, {stat}, {p}.",
)


def _p_text(p: float) -> str:
    return "p < .001" if p < 0.001 else f"p = {p:.3f}".replace("0.", ".", 1)


def _test(rng: random.Random, low: float, high: float) -> tuple[str, float]:
    """A test statistic whose two-tailed p lies in [low, high], in APA form."""
    while True:
        kind, df = rng.choice(("t", "F", "r")), rng.randint(20, 180)
        if kind == "t":
            value = round(rng.uniform(0.3, 4.0), 2)
            p, text = 2 * scipy_stats.t.sf(value, df), f"t({df}) = {value:.2f}"
        elif kind == "F":
            value = round(rng.uniform(0.1, 16.0), 2)
            p, text = scipy_stats.f.sf(value, 1, df), f"F(1, {df}) = {value:.2f}"
        else:
            value = round(rng.uniform(0.02, 0.6), 2)
            t = value * math.sqrt(df / (1 - value**2))
            p, text = 2 * scipy_stats.t.sf(t, df), f"r({df}) = {str(value)[1:]}"
        if low <= p <= high:
            return text, p


def _inferential(rng, plant_type):
    if plant_type == "p_correct":
        text, p = _test(rng, 0.002, 0.6)
        reported = _p_text(p)
    elif plant_type == "p_nongross":
        if rng.random() < 0.5:
            text, p = _test(rng, 0.012, 0.045)
            reported = _p_text(max(0.002, p / 3))
        else:
            text, p = _test(rng, 0.12, 0.5)
            reported = _p_text(min(0.95, p * 1.6))
    else:  # p_gross: the reported p lands on the other side of .05
        if rng.random() < 0.5:
            text, p = _test(rng, 0.07, 0.35)
            reported = "p = .030"
        else:
            text, p = _test(rng, 0.004, 0.03)
            reported = "p = .090"
    return rng.choice(FRAMES).format(stat=text, p=reported), text


def _base_type(plant_type: str) -> str:
    return plant_type.removesuffix(UNDECLARED_SUFFIX)


def _check_of(plant_type: str) -> str | None:
    base = _base_type(plant_type)
    if base.startswith("grim"):
        return "grim"
    if base.startswith("percent"):
        return "percent_sum"
    return None


def _grim_table(rng, plant_type, declaration=None):
    while True:
        n = rng.randint(11, 60)
        if plant_type == "grim_possible":
            mean = round(rng.randint(n * 2, n * 4) / n, 2)
        else:
            mean = round(rng.uniform(2.0, 4.6), 2)
        if grim_check(n, mean) == (plant_type == "grim_possible"):
            break
    filler_n = rng.randint(11, 60)
    filler = round(rng.randint(filler_n * 2, filler_n * 4) / filler_n, 2)
    label = rng.choice(("Students", "Faculty", "Staff", "Customers", "Users"))
    rows = [
        ["Respondents", "N", "Mean"],
        [label, str(n), f"{mean:.2f}"],
        ["Others", str(filler_n), f"{filler:.2f}"],
    ]
    if declaration:
        # The same cells every row: one integer item response per respondent.
        rows[0] += [header for header, _ in declaration["extra_columns"]]
        for row in rows[1:]:
            row += [cell for _, cell in declaration["extra_columns"]]
    return rows, f"M={mean:.2f}"


def _percent_table(rng, plant_type, declaration=None):
    total = rng.randint(40, 120)
    cuts = sorted(rng.sample(range(1, total), 3))
    counts = [b - a for a, b in zip([0, *cuts], [*cuts, total], strict=True)]
    percents = [round(100 * c / total) for c in counts]
    percents[-1] += 100 - sum(percents)
    if plant_type == "percent_sum_off":
        percents[0] += 4
    labels = ["Strongly agree", "Agree", "Disagree", "Strongly disagree"]
    rows = [
        ["Response", "f", "%"],
        *[[lab, str(c), f"{p}%"] for lab, c, p in zip(labels, counts, percents, strict=True)],
    ]
    if declaration:
        # The stated whole. On an error plant it still says 100% while the
        # shares above it do not add up, which is the inconsistency to find.
        rows.append([cell.format(total=total) for cell in declaration["total_row"]])
    return rows, labels[0]


def _undeclared(plant_type: str) -> str:
    """The original queue's table plants are bare tables: they keep their draw
    and only change name, so the shuffle and every case seed stay the same."""
    return plant_type + UNDECLARED_SUFFIX if _check_of(plant_type) else plant_type


def _copies(rng, host_names, queue, rename=lambda t: t):
    rng.shuffle(queue)
    copies = []
    while queue:
        host = host_names[len(copies) % len(host_names)]
        types = [rename(queue.pop()) for _ in range(min(PLANTS_PER_COPY, len(queue)))]
        copies.append({"host": host, "types": types, "seed": rng.randrange(1 << 30)})
    return copies


def build_cases(ctx: Context):
    config = _config(ctx)
    host_names = list(ctx.hosts())
    queue = [t for t in (*ERROR_TYPES, *CONTROL_TYPES) for _ in range(PER_TYPE)]
    copies = _copies(random.Random(config["seed"]), host_names, queue, _undeclared)
    declared = config["declared_plants"]
    queue = [t for t in DECLARED_TYPES for _ in range(declared["per_type"])]
    return copies + _copies(random.Random(declared["seed"]), host_names, queue)


def _config(ctx: Context) -> dict:
    """The lane's own seed and the hosts kept out of the holdout, from
    `<golden>/f6/config.json`. Plants on a host used to find and fix a checker
    bug are development cases from then on."""
    config = {"seed": ctx.seed, "dev_only_hosts": [], **ctx.lane_config(LANE)}
    config["dev_only_hosts"] = set(config["dev_only_hosts"])
    return config


def _plant(extraction, case, *, dev_only=False, declarations=None):
    """Insert the copy's plants. `declarations` is the config's declared_plants
    section; a table plant without the undeclared suffix carries its check's
    declaration from there."""
    rng = random.Random(case["seed"])
    pages = spaced_pages(rng, body_pages(extraction), len(case["types"]), PAGE_GAP)
    plants = []
    for page, plant_type in zip(pages, case["types"], strict=True):
        split = split_for(rng)
        if dev_only:
            split = "dev"
        if plant_type.startswith("p_"):
            sentence, token = _inferential(rng, plant_type)
            index = max(
                i for i, b in enumerate(extraction.blocks) if b.page == page and not b.is_furniture
            )
            host = extraction.blocks[index]
            extraction.blocks.insert(
                index + 1,
                TextBlock(
                    page=page,
                    bbox=host.bbox,
                    text=sentence,
                    max_font_size=host.max_font_size,
                    bold_ratio=0.0,
                ),
            )
        else:
            check = _check_of(plant_type)
            declaration = None
            if not plant_type.endswith(UNDECLARED_SUFFIX):
                declaration = (declarations or {})[check]
            build = _grim_table if check == "grim" else _percent_table
            rows, token = build(rng, _base_type(plant_type), declaration)
            extraction.tables.append(TableBlock(page=page, rows=rows))
            plants.append(
                {
                    "type": plant_type,
                    "page": page,
                    "token": token,
                    "split": split,
                    "table_index": len(extraction.tables) - 1,
                }
            )
            continue
        plants.append({"type": plant_type, "page": page, "token": token, "split": split})
    return plants


def _kind(flag):
    return (flag.detail or {}).get("kind")


def _key(flag):
    return (_kind(flag), flag.page_anchor, flag.evidence_excerpt)


def _page(anchor):
    try:
        return int(str(anchor).split()[-1])
    except (ValueError, IndexError):
        return None


def unassessed_reason(plant: dict, coverage: dict) -> str | None:
    """Why the checks left a planted table unassessed, read from the run's own
    coverage record for that table, or None when they assessed it."""
    index = plant.get("table_index")
    if _check_of(plant["type"]) == "grim":
        receipt = coverage.get("table_mean_applicability", {}).get(index) or {}
        return receipt.get("reason") if receipt.get("state") == "unassessed" else None
    records = [
        r for r in coverage.get("percentage_assessments", []) if r.get("table_index") == index
    ]
    return next((r["reason"] for r in records if r.get("state") == "unassessed"), None)


def table_assessed(plant: dict, coverage: dict) -> bool:
    """Whether the check actually ran on a planted table: eligible for GRIM, or
    assessed as a distribution. Excluded or unassessed tables were not checked."""
    index = plant.get("table_index")
    if _check_of(plant["type"]) == "grim":
        receipt = coverage.get("table_mean_applicability", {}).get(index) or {}
        return receipt.get("state") == "eligible"
    return any(
        r.get("state") == "assessed"
        for r in coverage.get("percentage_assessments", [])
        if r.get("table_index") == index
    )


def declared_control_passed(record: dict) -> bool:
    """A declared control proves something only when the check ran on it and
    stayed silent; a silent but unassessed table was never tested."""
    return bool(record.get("assessed")) and not record["kinds"]


def left_unassessed_as_designed(record: dict, expected_reason: str) -> bool:
    """An undeclared table is handled as designed when the check names the
    expected reason for not assessing it and raises nothing on it."""
    return record.get("unassessed_reason") == expected_reason and not record["kinds"]


def match_findings(plants: list[dict], fresh: list) -> tuple[list[dict], set[int]]:
    """Which plants were detected, and which new findings name an error plant.

    A finding counts as matched only when an error plant claims it: a finding
    on a control is a false alarm even when the same copy also holds an
    error plant. An undeclared table is neither: the checks are meant to leave
    it alone, so any finding on it is a false alarm too."""
    records, matched = [], set()
    for plant in plants:
        near = [
            i
            for i, f in enumerate(fresh)
            if _page(f.page_anchor) is not None
            and abs(_page(f.page_anchor) - plant["page"]) <= 1
            and plant["token"].replace(" ", "") in (f.evidence_excerpt or "").replace(" ", "")
        ]
        # A gross error is the one that flips significance; only the finding
        # that says so counts as detecting it.
        required = REQUIRED_KIND.get(plant["type"])
        hits = [i for i in near if not required or _kind(fresh[i]) == required]
        if plant["type"] in ERROR_TYPES:
            # A weaker finding on a real error still names a real error, so it is
            # not a false alarm; only recall asks for the specific kind.
            matched.update(near)
        records.append(
            {
                **plant,
                "detected": bool(hits),
                "kinds": sorted({_kind(fresh[i]) for i in near}),
                "severities": sorted({str(fresh[i].severity) for i in near}),
            }
        )
    return records, matched


def run(ctx: Context) -> tuple[list[MetricRow], dict]:
    hosts = ctx.hosts()
    twins = {
        name: {_key(f) for f in _compute_forensics_findings(load_extraction(path)).flag_drafts}
        for name, path in hosts.items()
    }
    tally = defaultdict(lambda: [0, 0])  # (split, type) -> [detected, planted]
    new_flags, matched_flags, unmatched, records = 0, 0, Counter(), []
    config = _config(ctx)
    dev_only_hosts, declarations = config["dev_only_hosts"], config["declared_plants"]
    for case in build_cases(ctx):
        extraction = load_extraction(hosts[case["host"]])
        plants = _plant(
            extraction,
            case,
            dev_only=case["host"] in dev_only_hosts,
            declarations=declarations,
        )
        computation = _compute_forensics_findings(extraction)
        fresh = [f for f in computation.flag_drafts if _key(f) not in twins[case["host"]]]
        new_flags += len(fresh)
        plant_records, matched = match_findings(plants, fresh)
        for record in plant_records:
            if "table_index" in record:
                record["unassessed_reason"] = unassessed_reason(record, computation.image_coverage)
                record["assessed"] = table_assessed(record, computation.image_coverage)
            tally[(record["split"], record["type"])][1] += 1
            tally[(record["split"], record["type"])][0] += record["detected"]
            records.append({**record, "host": case["host"]})
        matched_flags += len(matched)
        for i, flag in enumerate(fresh):
            if i not in matched:
                unmatched[_kind(flag)] += 1
    rows = []
    for split in ("dev", "holdout"):
        for plant_type in ERROR_TYPES:
            found, planted = tally[(split, plant_type)]
            missed = Counter(
                r["host"]
                for r in records
                if r["split"] == split and r["type"] == plant_type and not r["detected"]
            )
            rows.append(
                rate_row(
                    LANE,
                    f"recall {plant_type}",
                    "plant",
                    found,
                    planted,
                    split=split,
                    note=(
                        "Counted only when the decision-error finding fired."
                        if plant_type in REQUIRED_KIND
                        else ""
                    ),
                    extra={"misses_by_host": dict(missed)} if missed else None,
                )
            )
        errors = [tally[(split, t)] for t in ERROR_TYPES]
        undeclared_errors = sum(
            tally[(split, t + UNDECLARED_SUFFIX)][1] for t in ERROR_TYPES if _check_of(t)
        )
        missed = Counter(
            r["host"]
            for r in records
            if r["split"] == split and r["type"] in ERROR_TYPES and not r["detected"]
        )
        rows.append(
            rate_row(
                LANE,
                "recall (p-value and declared table plants)",
                "plant",
                sum(e[0] for e in errors),
                sum(e[1] for e in errors),
                split=split,
                note=(
                    f"{undeclared_errors} undeclared error plants (bare tables) are scored in "
                    "the 'left unassessed as designed' rows instead."
                ),
                extra={"misses_by_host": dict(missed)} if missed else None,
            )
        )
        controls = [tally[(split, t)] for t in CONTROL_TYPES]
        alarms, planted = sum(c[0] for c in controls), sum(c[1] for c in controls)
        rows.append(
            rate_row(
                LANE,
                "controls kept silent",
                "control plant",
                planted - alarms,
                planted,
                split=split,
                note=(
                    "A control is a correct statistic; any finding on it is a false alarm. "
                    "GRIM and percentage controls are declared tables."
                ),
                extra={
                    "by_type": {
                        t: {
                            "silent": tally[(split, t)][1] - tally[(split, t)][0],
                            "planted": tally[(split, t)][1],
                        }
                        for t in CONTROL_TYPES
                    }
                },
            )
        )
        declared_controls = [
            r
            for r in records
            if r["split"] == split and r["type"] in CONTROL_TYPES and "table_index" in r
        ]
        rows.append(
            rate_row(
                LANE,
                "declared controls assessed",
                "control plant",
                sum(declared_control_passed(r) for r in declared_controls),
                len(declared_controls),
                split=split,
                note=(
                    "Declared GRIM and percentage controls the check ran on and kept silent; "
                    "an unassessed declared control counts as a failure."
                ),
            )
        )
        rows += _designed_rows(records, split, declarations)
    rows.append(
        rate_row(
            LANE,
            "precision of plant-induced findings",
            "new finding",
            matched_flags,
            new_flags,
            note="New findings that name an error plant, over all findings the plants caused.",
        )
    )
    rows += real_precision_rows(ctx.golden, LANE)
    return rows, {
        "seed": config["seed"],
        "declared_seed": declarations["seed"],
        # The run-level seed is not used by this lane; these are what it draws from.
        "seeds_drawn": {"plants": config["seed"], "declared plants": declarations["seed"]},
        "dev_only_hosts": sorted(config["dev_only_hosts"]),
        "plants": records,
        "unmatched_new_findings_by_kind": dict(unmatched),
        "twin_natural_findings": {k: len(v) for k, v in twins.items()},
    }


def _designed_rows(records: list[dict], split: str, declarations: dict) -> list:
    """One row per check for the undeclared tables: left unassessed for the
    expected reason and with no finding is the correct product behaviour."""
    rows = []
    for check, label in UNDECLARED_CHECKS.items():
        expected = declarations[check]["unassessed_reason"]
        mine = [
            r
            for r in records
            if r["split"] == split
            and r["type"].endswith(UNDECLARED_SUFFIX)
            and _check_of(r["type"]) == check
        ]
        handled = [r for r in mine if left_unassessed_as_designed(r, expected)]
        other = Counter(
            "false alarm" if r["kinds"] else str(r.get("unassessed_reason") or "not unassessed")
            for r in mine
            if r not in handled
        )
        rows.append(
            rate_row(
                LANE,
                f"left unassessed as designed: {label}, undeclared tables",
                "undeclared plant",
                len(handled),
                len(mine),
                split=split,
                note=(
                    f"Expected: unassessed as {expected}, no finding. Error and correct "
                    "tables pooled; a finding on either is a false alarm, not a catch."
                ),
                extra={"other_outcomes": dict(other)} if other else None,
            )
        )
    return rows
