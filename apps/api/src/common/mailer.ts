import { createTransport, type Transporter } from 'nodemailer';
import type { AppConfig } from '../config.js';
import { logger } from './logger.js';

export interface Mailer {
  send(to: string, subject: string, text: string): Promise<void>;
}

/** SMTP mailer (Mailpit on developer PCs). Failures are logged, never shown to the user. */
export function createMailer(cfg: AppConfig): Mailer {
  const t: Transporter = createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: false,
    requireTLS: cfg.smtp.requireTls,
  });
  return {
    async send(to, subject, text) {
      try {
        await t.sendMail({ from: cfg.smtp.from, to, subject, text });
      } catch (e) {
        logger.error(
          { event: 'mail_failed', subject, err: e instanceof Error ? e.message : String(e) },
          'mail',
        );
      }
    },
  };
}

/** Collects mail in memory (tests). */
export class MemoryMailer implements Mailer {
  readonly sent: { to: string; subject: string; text: string }[] = [];
  send(to: string, subject: string, text: string): Promise<void> {
    this.sent.push({ to, subject, text });
    return Promise.resolve();
  }
}
