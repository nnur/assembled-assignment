/**
 * Mock notification service: prints instead of sending a real Slack, email or push message.
 * A real service would drop a notification whose idempotency key it has already seen.
 */
export function sendNotification(recipientId: string, message: string, idempotencyKey: string): void {
  console.log(`[notify ${recipientId} key=${idempotencyKey}] ${message}`);
}
