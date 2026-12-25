import crypto from 'crypto';
import { Request, Response } from 'express';
import { paymentService, RazorpayWebhookPayload } from '../services/payment.service';
import { razorpayService } from '../services/razorpay.service';
import { BadRequestError, UnauthorizedError } from '../utils/errors';

export async function createOrder(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const order = await paymentService.createOrder(
    req.body.bookingId,
    req.user.id,
    req.user.role === 'admin'
  );
  res.status(201).json({ success: true, data: order });
}

export async function verifyPayment(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  const result = await paymentService.verifyPayment({
    userId: req.user.id,
    isAdmin: req.user.role === 'admin',
    bookingId: req.body.bookingId,
    razorpayOrderId: req.body.razorpayOrderId,
    razorpayPaymentId: req.body.razorpayPaymentId,
    razorpaySignature: req.body.razorpaySignature,
  });
  res.status(200).json({ success: true, data: result });
}

/**
 * Helper endpoint strictly for Razorpay test-mode mock checkout so the React UI
 * can simulate a valid signed payment callback when no live Razorpay keys exist.
 */
export async function mockCompletePayment(req: Request, res: Response): Promise<void> {
  if (!req.user) throw new UnauthorizedError();
  if (!razorpayService.isMockMode()) {
    throw new BadRequestError('Mock payment endpoint is disabled when live Razorpay keys are active.');
  }
  const paymentId = `pay_mock_${crypto.randomBytes(8).toString('hex')}`;
  const signature = razorpayService.computePaymentSignature(req.body.razorpayOrderId, paymentId);

  const result = await paymentService.verifyPayment({
    userId: req.user.id,
    isAdmin: req.user.role === 'admin',
    bookingId: req.body.bookingId,
    razorpayOrderId: req.body.razorpayOrderId,
    razorpayPaymentId: paymentId,
    razorpaySignature: signature,
  });

  res.status(200).json({
    success: true,
    data: {
      ...result,
      razorpayPaymentId: paymentId,
      mock: true,
    },
  });
}

export async function webhook(req: Request, res: Response): Promise<void> {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : req.rawBody;
  if (!rawBody) {
    throw new BadRequestError('Missing raw webhook body');
  }

  let payload: RazorpayWebhookPayload;
  try {
    payload = JSON.parse(rawBody.toString('utf8')) as RazorpayWebhookPayload;
  } catch {
    throw new BadRequestError('Malformed JSON webhook payload');
  }

  const signatureHeader = req.headers['x-razorpay-signature'];
  const eventIdHeader = req.headers['x-razorpay-event-id'];

  const result = await paymentService.handleWebhook({
    rawBody,
    signatureHeader: typeof signatureHeader === 'string' ? signatureHeader : undefined,
    eventIdHeader: typeof eventIdHeader === 'string' ? eventIdHeader : undefined,
    payload,
  });

  res.status(200).json({ success: true, data: result });
}
