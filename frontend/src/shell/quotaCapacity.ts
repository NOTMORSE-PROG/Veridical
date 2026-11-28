// What the local AI request budget says in words. The side navigation and the
// Overview both show it, so they read it the same way from one place.
import type { QuotaStatus } from "../api/types";

export const QUOTA_COPY = {
  label: "AI requests today",
  reached: "No AI requests left today",
} as const;

export interface Capacity {
  // What a person reads.
  text: string;
  // The full sentence for assistive technology, where the short text alone
  // would overstate what is known.
  sentence?: string;
  // Present only when a real proportion can be drawn.
  meter?: { value: number; max: number };
  reached?: boolean;
  tooltip?: string;
  // Present only when the numbers are real: the remaining and daily limit.
  remaining?: number;
  limit?: number;
}

// The local budget is a record of requests this workspace made. It never
// claims that the provider will accept the next one.
export function quotaCapacity(quota: QuotaStatus | undefined, isPending: boolean, isError: boolean): Capacity {
  if (isPending) return { text: "Loading local AI budget..." };
  if (isError || !quota) return { text: "Local AI budget unavailable" };
  if (quota.key_state === "unavailable") {
    return { text: "AI setup unavailable", sentence: "AI setup unavailable. Saved local budget records are available in Settings." };
  }
  if (quota.key_state !== "configured") {
    return { text: "AI setup status unknown", sentence: "AI setup status unknown. Local budget records do not establish whether AI requests can run." };
  }
  if (!Number.isFinite(quota.calls_remaining)) return { text: "Local AI budget unavailable" };
  const remaining = Math.max(0, quota.calls_remaining);
  const limit = Number.isFinite(quota.daily_limit) && quota.daily_limit > 0 ? quota.daily_limit : undefined;
  const sentence = `Local AI request budget: ${remaining} remaining. AI configuration was found. Provider access and allowance have not been verified here.`;
  if (remaining === 0) {
    return { text: QUOTA_COPY.reached, sentence, reached: true, meter: limit ? { value: 0, max: limit } : undefined, remaining, limit };
  }
  return {
    text: limit ? `${remaining.toLocaleString()} of ${limit.toLocaleString()} left` : `${remaining.toLocaleString()} left`,
    sentence,
    meter: limit ? { value: remaining, max: limit } : undefined,
    tooltip: limit
      ? `${remaining.toLocaleString()} of ${limit.toLocaleString()} AI requests left today`
      : `${remaining.toLocaleString()} AI requests left today`,
    remaining,
    limit,
  };
}
