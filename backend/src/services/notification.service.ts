import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { BookingConfirmationEmailJobData } from '../queues';
import { notificationRepository } from '../repositories/notification.repository';

function formatMoney(cents: number, currency: string): string {
  const amount = (cents / 100).toFixed(2);
  return currency === 'INR' ? `₹${amount}` : `${currency} ${amount}`;
}

export class NotificationService {
  private readonly transporter: nodemailer.Transporter | null;

  constructor() {
    if (env.EMAIL_MODE === 'smtp' && env.SMTP_HOST) {
      this.transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        auth:
          env.SMTP_USER && env.SMTP_PASS
            ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
            : undefined,
      });
    } else {
      this.transporter = null;
    }
  }

  async sendBookingConfirmationEmail(data: BookingConfirmationEmailJobData): Promise<string> {
    const subject = `TicketRush Confirmed: ${data.eventTitle} (${data.bookingCode})`;
    const totalFormatted = formatMoney(data.totalAmountCents, data.currency);
    const startsFormatted = new Date(data.startsAt).toUTCString();

    const text = [
      `Hi ${data.recipientName},`,
      '',
      `Your booking ${data.bookingCode} is CONFIRMED!`,
      `Event: ${data.eventTitle}`,
      `Venue: ${data.venue}`,
      `Starts: ${startsFormatted}`,
      `Seats: ${data.seatLabels.join(', ')}`,
      `Total Paid: ${totalFormatted}`,
      '',
      'Enjoy the show!',
      '— TicketRush',
    ].join('\n');

    try {
      let messageId: string;
      if (this.transporter) {
        const info = await this.transporter.sendMail({
          from: env.EMAIL_FROM,
          to: data.recipientEmail,
          subject,
          text,
        });
        messageId = info.messageId;
      } else {
        // Mock provider logs cleanly and records delivery in notifications_log.
        messageId = `mock-${crypto.randomUUID()}`;
        logger.info(
          {
            messageId,
            to: data.recipientEmail,
            bookingCode: data.bookingCode,
            seats: data.seatLabels,
          },
          'Mock confirmation email dispatched'
        );
      }

      await notificationRepository.logEmail({
        bookingId: data.bookingId,
        userId: data.userId,
        type: 'BOOKING_CONFIRMATION',
        recipient: data.recipientEmail,
        subject,
        status: 'SENT',
        providerMessageId: messageId,
      });

      return messageId;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unknown email error';
      await notificationRepository.logEmail({
        bookingId: data.bookingId,
        userId: data.userId,
        type: 'BOOKING_CONFIRMATION',
        recipient: data.recipientEmail,
        subject,
        status: 'FAILED',
        errorMessage,
      });
      throw err;
    }
  }
}

export const notificationService = new NotificationService();
