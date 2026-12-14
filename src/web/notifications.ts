// Turns the alerts from GET /alerts into the messages they sent, for the page's Notifications table.

/** One alert, as GET /alerts gives it. */
export type AlertCard = {
  rule: string;
  subject: string;
  recipient: string;
  sent: boolean;
  status: "firing" | "cleared";
  firedAt: string;
  clearedAt: string | null;
  message: string | null;
};

/** One message sent: when an alert fired, or when it cleared. */
export type SentNotification = {
  status: "fired" | "cleared";
  rule: string;
  subject: string;
  message: string;
  recipient: string;
  sentAt: string;
};

/**
 * Each alert gives a "fired" row once its message went out, and a "cleared" row once it cleared. Oldest first.
 * The cleared message is not saved, so it is worded here the way the notification worker words it.
 */
export function sentNotifications(alerts: AlertCard[]): SentNotification[] {
  const notifications: SentNotification[] = [];
  for (const alert of alerts) {
    const common = { rule: alert.rule, subject: alert.subject, recipient: alert.recipient };
    if (alert.sent) notifications.push({ ...common, status: "fired", message: alert.message ?? "", sentAt: alert.firedAt });
    if (alert.clearedAt) notifications.push({ ...common, status: "cleared", message: clearedMessage(alert), sentAt: alert.clearedAt });
  }
  return notifications.sort((first, second) => first.sentAt.localeCompare(second.sentAt));
}

function clearedMessage(alert: AlertCard): string {
  return `Cleared: ${alert.rule}${alert.subject ? ` (${alert.subject})` : ""}`;
}
