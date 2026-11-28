// Screen: Overview (/overview), the signed-in landing. The state of all work
// at a glance, and a way to the work that needs a person. Every block reads
// an endpoint that exists today; a block the API cannot feed yet says so
// instead of drawing invented figures.
import { useMemo, useRef, useState } from "react";
import { NewCheckModal } from "../check/NewCheck";
import { UploadManuscriptModal } from "../check/UploadManuscriptModal";
import { useManuscriptsPage } from "../dashboard/useDashboard";
import { buildProcessSteps } from "../domain/processSteps";
import { useRouteFocus } from "../routing/useRouteFocus";
import { UploadRubricModal } from "../rubric/UploadRubricModal";
import { useRubricFamilies } from "../rubric/useRubric";
import { Button } from "../ui/Button";
import { PageHeader } from "../ui/PageHeader";
import { Panel } from "../ui/Panel";
import { ProcessStepper } from "../ui/ProcessStepper";
import { Skeleton } from "../ui/Skeleton";
import { OriginalitySection } from "./OriginalitySection";
import { NotAvailableCard, QueueTiles, QuotaCard, ReadinessCard } from "./OverviewCards";
import { OVERVIEW_COPY } from "./overviewData";

type SetupState = "loading" | "no_rubric" | "no_manuscript" | "working";

function FirstUse({ state, onUploadRubric, onAddManuscript }: {
  state: "no_rubric" | "no_manuscript";
  onUploadRubric: () => void;
  onAddManuscript: () => void;
}) {
  const rubricReady = state === "no_manuscript";
  const steps = buildProcessSteps({
    rubric: { confirmed: rubricReady, href: "/rubric" },
    manuscript: { state: "none" },
    check: { status: null },
    review: {},
    panel: { assigned: 0, submitted: 0 },
    result: { decision: null },
  });
  return (
    <Panel className="signal-overview__first-use" flow="none">
      <div className="signal-overview__first-use-grid">
        <div className="signal-copy-flow">
          <h2 className="signal-overview__first-use-title">
            {rubricReady ? OVERVIEW_COPY.firstUseManuscriptTitle : OVERVIEW_COPY.firstUseRubricTitle}
          </h2>
          <p>{rubricReady ? OVERVIEW_COPY.firstUseManuscriptBody : OVERVIEW_COPY.firstUseRubricBody}</p>
          <div>
            {rubricReady ? (
              <Button variant="brand" onClick={onAddManuscript}>{OVERVIEW_COPY.addManuscript}</Button>
            ) : (
              <Button variant="brand" data-tour="upload-format-cta" onClick={onUploadRubric}>{OVERVIEW_COPY.firstUseRubricAction}</Button>
            )}
          </div>
        </div>
        <ProcessStepper steps={steps} density="full" vertical />
      </div>
    </Panel>
  );
}

export function OverviewPage() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useRouteFocus("Overview - VERIDICAL", headingRef);
  const families = useRubricFamilies();
  // Whether any manuscript exists; one row is enough to know.
  const presence = useManuscriptsPage(1, 1);
  const [uploadRubricOpen, setUploadRubricOpen] = useState(false);
  const [uploadManuscriptOpen, setUploadManuscriptOpen] = useState(false);
  const [newCheckOpen, setNewCheckOpen] = useState(false);
  const [preselectManuscriptId, setPreselectManuscriptId] = useState<number>();

  const setup: SetupState = useMemo(() => {
    if (families.isPending || presence.isPending) return "loading";
    // When either check fails the normal blocks show; each states its own problem.
    if (!families.isSuccess || !presence.isSuccess || presence.data.total > 0) return "working";
    return families.data.some((family) => family.is_active) ? "no_manuscript" : "no_rubric";
  }, [families.isPending, families.isSuccess, families.data, presence.isPending, presence.isSuccess, presence.data]);
  const firstUse = setup === "no_rubric" || setup === "no_manuscript";

  return (
    <div className="signal-route signal-page-flow signal-overview">
      <PageHeader
        title={OVERVIEW_COPY.title}
        headingRef={headingRef}
        // On a first visit the panel below holds the one forward action.
        actions={firstUse || setup === "loading" ? undefined : <>
          <Button variant="primary" onClick={() => setUploadManuscriptOpen(true)}>{OVERVIEW_COPY.addManuscript}</Button>
          <Button variant="secondary" data-tour="new-check-cta" onClick={() => setNewCheckOpen(true)}>{OVERVIEW_COPY.startCheck}</Button>
        </>}
      />

      {setup === "loading" && <Skeleton label="Loading overview" lines={4} />}
      {firstUse && (
        <FirstUse
          state={setup}
          onUploadRubric={() => setUploadRubricOpen(true)}
          onAddManuscript={() => setUploadManuscriptOpen(true)}
        />
      )}
      {setup === "working" && <>
        <QueueTiles />
        <div className="signal-overview__grid signal-overview__grid--main">
          <ReadinessCard />
          <NotAvailableCard title={OVERVIEW_COPY.rubricTitle} body={OVERVIEW_COPY.rubricUnavailable} />
        </div>
        <OriginalitySection />
        <div className="signal-overview__grid signal-overview__grid--pairs">
          <NotAvailableCard title={OVERVIEW_COPY.panelTitle} body={OVERVIEW_COPY.panelUnavailable} />
          <QuotaCard />
        </div>
      </>}

      {newCheckOpen && (
        <NewCheckModal
          initialManuscriptId={preselectManuscriptId}
          onUploadManuscript={() => {
            setNewCheckOpen(false);
            setUploadManuscriptOpen(true);
          }}
          onClose={() => {
            setNewCheckOpen(false);
            setPreselectManuscriptId(undefined);
          }}
        />
      )}
      {uploadRubricOpen && <UploadRubricModal onClose={() => setUploadRubricOpen(false)} />}
      {uploadManuscriptOpen && (
        <UploadManuscriptModal
          onClose={() => setUploadManuscriptOpen(false)}
          onUploadSuccess={(id) => {
            setUploadManuscriptOpen(false);
            setPreselectManuscriptId(id);
            setNewCheckOpen(true);
          }}
        />
      )}
    </div>
  );
}
