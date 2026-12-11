import { describe, expect, it } from "vitest";
import type { DashboardStats } from "../dashboard/useDashboard";
import { readinessFigures } from "./overviewData";

function stats(counts: Partial<DashboardStats>): DashboardStats {
  return { ready_count: 0, conditionally_ready_count: 0, not_ready_count: 0, needs_review_count: 0, manuscripts_checked: 0, ...counts } as DashboardStats;
}

describe("readiness takeaway in plain words", () => {
  it("speaks of one manuscript as it", () => {
    expect(readinessFigures(stats({ needs_review_count: 1, manuscripts_checked: 1 })).takeaway).toBe("1 manuscript checked; it is in the Needs Review band.");
    expect(readinessFigures(stats({ ready_count: 1, manuscripts_checked: 1 })).takeaway).toBe("1 manuscript checked; it is ready.");
  });

  it("says all or most for several", () => {
    expect(readinessFigures(stats({ needs_review_count: 2, manuscripts_checked: 2 })).takeaway).toBe("2 manuscripts checked; all are in the Needs Review band.");
    expect(readinessFigures(stats({ not_ready_count: 2, ready_count: 1, manuscripts_checked: 3 })).takeaway).toBe("3 manuscripts checked; most are not ready.");
  });
});
