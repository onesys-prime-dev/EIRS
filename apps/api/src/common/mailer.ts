import { createTransport, type Transporter } from 'nodemailer';
import type { AppConfig } from '../config.js';
import { logger } from './logger.js';

export interface Attachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export interface Mailer {
  /** False when the message could not be handed to the mail server. */
  send(to: string, subject: string, text: string, attachments?: Attachment[]): Promise<boolean>;
}

/** SMTP mailer (Mailpit on developer PCs). Failures are logged, never shown to the user. */
export function createMailer(cfg: AppConfig): Mailer {
  const t: Transporter = createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: false,
    requireTLS: cfg.smtp.requireTls,
    auth: cfg.smtp.auth,
  });
  return {
    async send(to, subject, text, attachments) {
      try {
        await t.sendMail({ from: cfg.smtp.from, to, subject, text, attachments });
        return true;
      } catch (e) {
        logger.error(
          { event: 'mail_failed', subject, err: e instanceof Error ? e.message : String(e) },
          'mail',
        );
        return false;
      }
    },
  };
}

/** Collects mail in memory (tests). */
export class MemoryMailer implements Mailer {
  readonly sent: { to: string; subject: string; text: string; attachments?: Attachment[] }[] = [];
  send(to: string, subject: string, text: string, attachments?: Attachment[]): Promise<boolean> {
    this.sent.push({ to, subject, text, attachments });
    return Promise.resolve(true);
  }
}
