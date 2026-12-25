import { DbClient, pool } from '../config/db';

export class WebhookEventRepository {
  /**
   * Attempts to claim a webhook event ID atomically.
   * Returns true if this delivery is NEW (claimed for processing),
   * or false if the exact (provider, event_id) was already recorded.
   */
  async claimEvent(
    input: {
      provider: string;
      eventId: string;
      eventType: string;
      payload: Record<string, unknown>;
    },
    db: DbClient
  ): Promise<boolean> {
    const { rowCount } = await db.query(
      `INSERT INTO webhook_events (provider, event_id, event_type, payload, processing_status)
       VALUES ($1, $2, $3, $4::jsonb, 'PROCESSING')
       ON CONFLICT (provider, event_id) DO NOTHING`,
      [input.provider, input.eventId, input.eventType, JSON.stringify(input.payload)]
    );
    return (rowCount ?? 0) > 0;
  }

  async markProcessed(
    provider: string,
    eventId: string,
    status: 'PROCESSED' | 'IGNORED' | 'FAILED',
    db: DbClient,
    errorMessage?: string
  ): Promise<void> {
    await db.query(
      `UPDATE webhook_events
       SET processing_status = $3,
           error_message = $4,
           processed_at = NOW()
       WHERE provider = $1 AND event_id = $2`,
      [provider, eventId, status, errorMessage ?? null]
    );
  }

  async listRecent(limit = 20, db: DbClient = pool) {
    const { rows } = await db.query(
      `SELECT id, provider, event_id, event_type, processing_status, processed_at, created_at
       FROM webhook_events
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    );
    return rows;
  }
}

export const webhookEventRepository = new WebhookEventRepository();
