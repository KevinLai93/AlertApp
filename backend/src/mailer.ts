import nodemailer from 'nodemailer';
import type { AlertStore } from './store.js';

export class MailerService {
  constructor(private store: AlertStore) {}

  async sendEmail(subject: string, text: string): Promise<{ ok: boolean; detail: string }> {
    const cfg = this.store.getMailConfig();
    if (!cfg.smtpHost || !cfg.smtpUser || !cfg.smtpPass || !cfg.toEmails) {
      return { ok: false, detail: 'SMTP 設定不完整（請填寫 Host / 帳號 / 密碼 / 收件人）' };
    }

    const transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpPort === 465,
      auth: {
        user: cfg.smtpUser,
        pass: cfg.smtpPass,
      },
    });

    try {
      const info = await transporter.sendMail({
        from: `"AlertApp Monitor" <${cfg.smtpUser}>`,
        to: cfg.toEmails,
        subject,
        text,
      });
      return { ok: true, detail: `已寄出 (${info.messageId})` };
    } catch (err) {
      return {
        ok: false,
        detail: err instanceof Error ? err.message : 'SMTP 寄信失敗',
      };
    }
  }
}
