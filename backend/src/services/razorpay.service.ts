import Razorpay from 'razorpay';
import crypto from 'crypto';
import { env } from '../config/env';
import { hmacSha256Hex, timingSafeHexEqual } from '../utils/crypto';

export interface RazorpayOrderResult {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
  mock: boolean;
  keyId: string;
}

/**
 * Wraps the Razorpay SDK with an offline test-mode mock adapter so checkout,
 * signature verification, and webhook idempotency work seamlessly even without
 * live Razorpay credentials.
 */
export class RazorpayService {
  private readonly client: Razorpay | null;
  private readonly mockMode: boolean;

  constructor() {
    this.mockMode =
      env.RAZORPAY_MOCK_MODE ||
      !env.RAZORPAY_KEY_ID ||
      !env.RAZORPAY_KEY_SECRET ||
      env.RAZORPAY_KEY_ID.includes('mock');

    this.client = this.mockMode
      ? null
      : new Razorpay({
          key_id: env.RAZORPAY_KEY_ID,
          key_secret: env.RAZORPAY_KEY_SECRET,
        });
  }

  isMockMode(): boolean {
    return this.mockMode;
  }

  getPublicKeyId(): string {
    return env.RAZORPAY_KEY_ID;
  }

  async createOrder(params: {
    amountCents: number;
    currency: string;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrderResult> {
    if (this.mockMode || !this.client) {
      const id = `order_mock_${crypto.randomBytes(8).toString('hex')}`;
      return {
        id,
        amount: params.amountCents,
        currency: params.currency,
        receipt: params.receipt,
        status: 'created',
        mock: true,
        keyId: env.RAZORPAY_KEY_ID,
      };
    }

    const order = await this.client.orders.create({
      amount: params.amountCents,
      currency: params.currency,
      receipt: params.receipt,
      notes: params.notes,
    });

    return {
      id: order.id,
      amount: Number(order.amount),
      currency: order.currency,
      receipt: order.receipt ?? params.receipt,
      status: order.status,
      mock: false,
      keyId: env.RAZORPAY_KEY_ID,
    };
  }

  computePaymentSignature(orderId: string, paymentId: string): string {
    return hmacSha256Hex(`${orderId}|${paymentId}`, env.RAZORPAY_KEY_SECRET);
  }

  verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
    const expected = this.computePaymentSignature(orderId, paymentId);
    return timingSafeHexEqual(expected, signature);
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string): boolean {
    const expected = hmacSha256Hex(rawBody, env.RAZORPAY_WEBHOOK_SECRET);
    return timingSafeHexEqual(expected, signatureHeader);
  }
}

export const razorpayService = new RazorpayService();
