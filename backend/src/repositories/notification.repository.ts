import { DbClient, pool } from '../config/db';

export class NotificationRepository {
  async logEmail(
    input: {
      bookingId: string;
      userId: string;
      type: string;
      recipient: string;
      subject: string;
      status: 'SENT' | 'FAILED';
      providerMessageId?: string | null;
      errorMessage?: string | null;
    },
    db: DbClient = pool
  ) {
    const { rows } = await db.query(
      `INSERT INTO notifications_log
        (booking_id, user_id, channel, type, recipient, subject, status, provider_message_id, error_message)
       VALUES ($1, $2, 'email', $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        input.bookingId,
        input.userId,
        input.type,
        input.recipient,
        input.subject,
        input.status,
        input.providerMessageId ?? null,
        input.errorMessage ?? null,
      ]
    );
    return rows[0];
  }

  async findByBookingId(bookingId: string, db: DbClient = pool) {
    const { rows } = await db.query(
      `SELECT * FROM notifications_log WHERE booking_id = $1 ORDER BY created_at DESC`,
      [bookingId]
    );
    return rows;
  }
}

export const notificationRepository = new NotificationRepository();
