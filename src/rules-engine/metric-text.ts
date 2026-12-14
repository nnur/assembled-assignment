import type { MetricName } from "./metrics.ts";

// How the demo screen and notifications word each metric: in a rule's condition, and for one queue's or agent's value.
export const METRIC_TEXT: Record<
  MetricName,
  { subjectKind: "queue" | "agent"; condition: string; value: (subject: string, value: number) => string; threshold: (value: number) => string }
> = {
  tickets_waiting: {
    subjectKind: "queue",
    condition: "tickets waiting",
    value: (subject, value) => `${subject}: ${value} waiting`,
    threshold: String,
  },
  seconds_over_sla: {
    subjectKind: "queue",
    condition: "over SLA by",
    value: (subject, value) =>
      value > 0 ? `${subject}: ${duration(value)} over SLA` : value < 0 ? `${subject}: ${duration(-value)} under SLA` : `${subject}: at SLA`,
    threshold: duration,
  },
  seconds_out_of_adherence: {
    subjectKind: "agent",
    condition: "out of adherence for",
    value: (subject, value) => (value > 0 ? `${subject}: out ${duration(value)}` : `${subject}: in adherence`),
    threshold: duration,
  },
  seconds_on_call: {
    subjectKind: "agent",
    condition: "on one call for",
    value: (subject, value) => (value > 0 ? `${subject}: on a call ${duration(value)}` : `${subject}: not on a call`),
    threshold: duration,
  },
};

/** Seconds as "45s", "4m", "21m 40s" or "1h 5m". */
function duration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.round(totalSeconds % 60);
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}
