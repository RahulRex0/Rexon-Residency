import assert from 'node:assert/strict';
import test from 'node:test';
import nodemailer from 'nodemailer';
import { createGmailSender } from './gmail.mjs';

const hotel = 'desk@example.test';
const password = 'abcd efgh ijkl mnop';
const guest = {
  to: 'guest+stay@example.test', subject: 'Stay confirmed', text: 'Thanks for booking.',
  html: '<strong>Thanks for booking.</strong>', idempotencyKey: 'rexon-guest/123',
};

test('verifies SMTP access without sending and uses TLS and the app password', async t => {
  const verify = t.mock.fn(async () => true);
  const sendMail = t.mock.fn();
  const create = t.mock.method(nodemailer, 'createTransport', () => ({ verify, sendMail }));
  const send = createGmailSender(hotel, password);
  assert.equal(await send.verify(), true);
  assert.equal(verify.mock.callCount(), 1);
  assert.equal(sendMail.mock.callCount(), 0);
  const [config] = create.mock.calls[0].arguments;
  assert.equal(config.host, 'smtp.gmail.com');
  assert.equal(config.port, 465);
  assert.equal(config.secure, true);
  assert.equal(config.disableFileAccess, true);
  assert.equal(config.disableUrlAccess, true);
  assert.deepEqual(config.auth, { user: hotel, pass: 'abcdefghijklmnop' });
});

test('renders only the intended recipient and body, with consistent per-message IDs', async t => {
  // The stream transport exercises real MIME construction entirely in memory.
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const messages = [];
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail(options) {
      const mail = await stream.sendMail(options);
      messages.push(mail);
      return { accepted: mail.envelope.to };
    },
  }));
  const send = createGmailSender(hotel, password);
  await send({
    ...guest, bcc: 'other@example.test', from: 'other@example.test', headers: { 'X-Extra': 'bad' },
    attachments: [{ content: 'secret' }], envelope: { to: 'other@example.test' },
  });
  await send(guest);
  await send({ ...guest, to: hotel, html: undefined, idempotencyKey: 'rexon-booking/123' });
  const [first, retry, staff] = messages;
  assert.deepEqual(first.envelope, { from: hotel, to: [guest.to] });
  assert.deepEqual(staff.envelope, { from: hotel, to: [hotel] });
  assert.equal(first.messageId, retry.messageId);
  assert.notEqual(first.messageId, staff.messageId);
  const mime = first.message.toString();
  assert.match(mime, /^To: guest\+stay@example\.test\r?$/m);
  assert.match(mime, /^From: Rexon Residency <desk@example\.test>\r?$/m);
  assert.match(mime, /multipart\/alternative/);
  assert.match(mime, /text\/plain/);
  assert.match(mime, /text\/html/);
  assert.doesNotMatch(mime, /other@example|X-Extra|secret|rexon-guest/);
  assert.doesNotMatch(staff.message.toString(), /text\/html/);
});

test('rejects lists, injected headers and file or URL message objects before SMTP', async t => {
  const sendMail = t.mock.fn();
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail }));
  assert.throws(() => createGmailSender('bad\n@example.test', password), /Invalid Gmail/);
  assert.throws(() => createGmailSender(hotel, ''), /Invalid Gmail/);
  const send = createGmailSender(hotel, password);
  for (const overrides of [
    { to: 'a@example.test,b@example.test' }, { to: 'a@example.test\r\nBcc: b@example.test' },
    { to: 'a <a@example.test>' }, { to: 'guest..a@example.test' }, { to: [guest.to] },
    { subject: 'Order\r\nBcc: b@example.test' }, { text: { path: '/file' } },
    { html: { href: 'https://example.test/file' } }, { idempotencyKey: '' },
  ]) {
    await assert.rejects(send({ ...guest, ...overrides }), /Invalid booking message/);
  }
  assert.equal(sendMail.mock.callCount(), 0);
});

test('does not pass through confidential SMTP errors or treat rejected mail as sent', async t => {
  const fail = async () => { throw new Error('sensitive upstream response'); };
  t.mock.method(nodemailer, 'createTransport', () => ({ verify: fail, sendMail: fail }));
  const send = createGmailSender(hotel, password);
  await assert.rejects(send.verify(), { message: 'Could not verify Gmail SMTP access' });
  await assert.rejects(send(guest), { message: 'Gmail did not confirm acceptance of the booking message' });
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async () => ({ accepted: [] }) }));
  await assert.rejects(createGmailSender(hotel, password)(guest), /Gmail did not confirm/);
});
