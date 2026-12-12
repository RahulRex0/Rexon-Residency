import { createHash } from 'node:crypto';
import nodemailer from 'nodemailer';

// The booking form accepts a single bare mailbox. Do not parse address lists.
function mailbox(address) {
  if (typeof address !== 'string' || address.length > 254) return false;
  const parts = address.split('@');
  if (parts.length !== 2 || parts[0].length > 64) return false;
  const labels = parts[1].split('.');
  return parts[0].split('.').every(atom => /^[a-z0-9!#$%&'*+/=?^_\x60{|}~-]+$/i.test(atom)) &&
    labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function createGmailSender(address, appPassword) {
  const pass = typeof appPassword === 'string' ? appPassword.replaceAll(' ', '') : '';
  if (!mailbox(address) || !/^[a-z0-9]{16}$/i.test(pass)) throw new Error('Invalid Gmail configuration');
  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    tls: { minVersion: 'TLSv1.2' },
    auth: { user: address, pass },
    dnsTimeout: 5000,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  async function send({ to, subject, text, html, idempotencyKey }) {
    if (!mailbox(to) || typeof subject !== 'string' || /[\x00-\x1f\x7f\u2028\u2029]/.test(subject) ||
        typeof text !== 'string' || (html !== undefined && typeof html !== 'string') ||
        typeof idempotencyKey !== 'string' || !idempotencyKey) {
      throw new Error('Invalid booking message');
    }
    // Retries share a Message-ID. SMTP itself does not guarantee deduplication.
    const digest = createHash('sha256').update(idempotencyKey).digest('hex');
    try {
      const result = await transport.sendMail({
        from: { name: 'Rexon Residency', address },
        to: { name: '', address: to },
        envelope: { from: address, to: [to] },
        subject, text, html,
        messageId: '<' + digest + '@rexonresidency.company>',
      });
      if (result.accepted.length !== 1) throw new Error();
    } catch {
      throw new Error('Gmail did not confirm acceptance of the booking message');
    }
  }

  send.verify = async () => {
    try {
      return await transport.verify();
    } catch {
      throw new Error('Could not verify Gmail SMTP access');
    }
  };
  return send;
}
