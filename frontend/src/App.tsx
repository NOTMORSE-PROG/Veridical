// Route shell (V-014): auth-gated app routes render inside the shared
// SideNavShell. The dev-only /gallery component-review page (V-002) was
// removed in V-056 — it was the last consumer of the LEGACY token block
// and the four legacy-only components (Button/KpiCard/Panel/Pill); every
// real screen has been on the current token system since V-055.
//
// BUG-037: a data router (createBrowserRouter/RouterProvider), not plain
// <BrowserRouter>, so ReviewCriteria.tsx can use react-router's native
// useBlocker to warn before an unsaved-edits navigation — no
// non-data-router equivalent exists as of react-router v6+ (the old v5
// `history.block`/`<Prompt>` were removed). `createRoutesFromElements`
// keeps this file's JSX shape unchanged; every route's own rendered
// behavior is identical to before.
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "./api/queryClient";
import { createBrowserRouter, createRoutesFromElements, Outlet, Route, RouterProvider } from "react-router";
import { AuditLogPage } from "./audit/AuditLog";
import { RequireAuth } from "./auth/RequireAuth";
import { CheckProgressPage } from "./check/Progress";
import { SignalDocumentViewerPage } from "./document/SignalDocumentViewer";
import { FlagWorkspaceRoute } from "./flags/FlagWorkspaceRoute";
import { SignalLibraryComparePage } from "./library/SignalLibraryCompare";
import { SignalLibraryDetailPage } from "./library/SignalLibraryDetail";
import { SignalLibraryPage } from "./library/SignalLibrary";
import { SignalLibraryAddPage } from "./library/SignalLibraryAdd";
import { LandingRoute } from "./pages/Landing";
import { DashboardPage } from "./pages/Dashboard";
import { NotFoundPage } from "./pages/NotFound";
import { OverviewPage } from "./overview/Overview";
import { SignInPage } from "./pages/SignIn";
import { AdviserViewPage } from "./report/AdviserView";
import { SignalReportPage } from "./report/SignalReport";
import { CriterionReviewLayout } from "./report/CriterionReviewScope";
import { RouteFrame } from "./routing/RouteFrame";
import { ManageRubricPage } from "./rubric/Manage";
import { StudentOutcomesPage } from "./outcomes/StudentOutcomes";
import { SignalReviewCriteriaPage } from "./rubric/SignalReviewCriteria";
import { SettingsPage } from "./settings/Settings";
import { StoredFilesPage } from "./storedFiles/StoredFiles";
import { SideNavShell } from "./shell/SideNavShell";
import { RequireRole } from "./panel/RoleGate";
import { InvitePage } from "./panel/InvitePage";
import { PanelPage } from "./panel/PanelPage";
import { PanelComparisonPage } from "./panel/PanelComparisonPage";
import { PanelistHomePage } from "./panel/PanelistHome";
import { ScoreSheetPage } from "./panel/ScoreSheetPage";

const queryClient = createAppQueryClient();

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RouteFrame />}>
        <Route path="/" element={<LandingRoute />} />
        <Route path="/signin" element={<SignInPage />} />
        {/* V-040 (screen 4l): deliberately outside RequireAuth/SideNavShell --
            a public, unauthenticated read reached by a token in the URL,
            not a session. */}
        <Route path="/shared/:token" element={<AdviserViewPage />} />
        {/* V-109: the panelist's one-time invite link. Public like /signin;
            the token in the address is the proof, not a session. */}
        <Route path="/invite/:token?" element={<InvitePage />} />
        <Route
          element={
            <RequireAuth>
              <SideNavShell />
            </RequireAuth>
          }
        >
          {/* A single persistent shell keeps destination navigation stable
              while instructors move between authenticated routes. */}
          <Route element={<RequireRole role="panelist"><Outlet /></RequireRole>}>
            <Route path="/my-sheets" element={<PanelistHomePage />} />
            <Route path="/my-sheets/:checkRunId" element={<ScoreSheetPage />} />
          </Route>
          <Route element={<RequireRole role="instructor"><Outlet /></RequireRole>}>
          <Route path="/overview" element={<OverviewPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/rubric" element={<ManageRubricPage />} />
          <Route path="/outcomes" element={<StudentOutcomesPage />} />
          <Route path="/library" element={<SignalLibraryPage />} />
          <Route path="/library/compare" element={<SignalLibraryComparePage />} />
          {/* V-077: static paths stay ahead of the record route. */}
          <Route path="/library/add" element={<SignalLibraryAddPage />} />
          <Route path="/library/:manuscriptId" element={<SignalLibraryDetailPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/stored-files" element={<StoredFilesPage />} />
          <Route path="/rubric/:rubricId/review" element={<SignalReviewCriteriaPage />} />
          <Route path="/checks/:checkRunId" element={<CheckProgressPage />} />
          <Route path="/report/:checkRunId" element={<CriterionReviewLayout />}>
            <Route index element={<SignalReportPage />} />
            <Route path="document" element={<SignalDocumentViewerPage />} />
          </Route>
          <Route path="/flags/:flagId" element={<FlagWorkspaceRoute />} />
          <Route path="/audit" element={<AuditLogPage />} />
          <Route path="/panel" element={<PanelPage />} />
          <Route path="/panel/checks/:checkRunId" element={<PanelComparisonPage />} />
          </Route>
        </Route>
        {/* BUG-222: catch-all -- must be the last route so every named path
            above still wins; renders the app's own not-found screen instead
            of React Router's developer-addressed default ErrorBoundary. */}
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    ,
  ),
);

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}
