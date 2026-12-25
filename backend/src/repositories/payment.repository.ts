import { DbClient, pool } from '../config/db';

export type PaymentStatus = 'CREATED' | 'CAPTURED' | 'FAILED' | 'REFUND_REQUIRED' | 'REFUNDED';

export interface PaymentRecord {
  id: string;
  booking_id: string;
  provider: string;
  razorpay_order_id: string;
  razorpay_payment_id: string | null;
  razorpay_signature: string | null;
  amount_cents: number;
  currency: string;
  status: PaymentStatus;
  failure_reason: string | null;
  raw_payload: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

export class PaymentRepository {
  async createOrderRecord(
    input: {
      bookingId: string;
      razorpayOrderId: string;
      amountCents: number;
      currency: string;
      rawPayload?: Record<string, unknown>;
    },
    db: DbClient
  ): Promise<PaymentRecord> {
    const { rows } = await db.query<PaymentRecord>(
      `INSERT INTO payments (booking_id, provider, razorpay_order_id, amount_cents, currency, status, raw_payload)
       VALUES ($1, 'razorpay', $2, $3, $4, 'CREATED', $5)
       RETURNING *`,
      [
        input.bookingId,
        input.razorpayOrderId,
        input.amountCents,
        input.currency,
        input.rawPayload ? JSON.stringify(input.rawPayload) : null,
      ]
    );
    return rows[0];
  }

  async findByBookingId(bookingId: string, db: DbClient = pool): Promise<PaymentRecord | null> {
    const { rows } = await db.query<PaymentRecord>(
      `SELECT * FROM payments WHERE booking_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [bookingId]
    );
    return rows[0] ?? null;
  }

  async markCapturedByOrderId(
    input: {
      razorpayOrderId: string;
      razorpayPaymentId: string;
      razorpaySignature?: string | null;
      status?: 'CAPTURED' | 'REFUND_REQUIRED';
      failureReason?: string | null;
      rawPayload?: Record<string, unknown>;
    },
    db: DbClient
  ): Promise<PaymentRecord | null> {
    const { rows } = await db.query<PaymentRecord>(
      `UPDATE payments
       SET razorpay_payment_id = $2,
           razorpay_signature = COALESCE($3, razorpay_signature),
           status = $4,
           failure_reason = $5,
           raw_payload = COALESCE($6::jsonb, raw_payload),
           updated_at = NOW()
       WHERE razorpay_order_id = $1
       RETURNING *`,
      [
        input.razorpayOrderId,
        input.razorpayPaymentId,
        input.razorpaySignature ?? null,
        input.status ?? 'CAPTURED',
        input.failureReason ?? null,
        input.rawPayload ? JSON.stringify(input.rawPayload) : null,
      ]
    );
    return rows[0] ?? null;
  }

  async markFailedByOrderId(
    orderId: string,
    paymentId: string | null,
    reason: string,
    rawPayload: Record<string, unknown> | undefined,
    db: DbClient
  ): Promise<PaymentRecord | null> {
    const { rows } = await db.query<PaymentRecord>(
      `UPDATE payments
       SET razorpay_payment_id = COALESCE($2, razorpay_payment_id),
           status = 'FAILED',
           failure_reason = $3,
           raw_payload = COALESCE($4::jsonb, raw_payload),
           updated_at = NOW()
       WHERE razorpay_order_id = $1 AND status = 'CREATED'
       RETURNING *`,
      [orderId, paymentId, reason, rawPayload ? JSON.stringify(rawPayload) : null]
    );
    return rows[0] ?? null;
  }
}

export const paymentRepository = new PaymentRepository();
