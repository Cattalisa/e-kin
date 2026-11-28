import assert from 'node:assert/strict';
import test from 'node:test';
import { WahaService } from '../services/waha';
import { MOCK_LOGIN_URL, assertSafeQueueJobPayload, summarizeWebhookCommandForLog } from '../types/report';

test('worker uses the internal demo form and rejects credentials in queue data', () => {
  assert.equal(MOCK_LOGIN_URL, 'http://api-ingress:8080/mock/login');
  assert.doesNotThrow(() => assertSafeQueueJobPayload({ activity: 'Kegiatan fiktif' }));
  for (const field of ['password', 'otp', 'cookie']) {
    assert.throws(() => assertSafeQueueJobPayload({ [field]: 'fixture-value' }), /must never contain secret field/);
  }
});

test('log events record the command category without user input', () => {
  assert.equal(summarizeWebhookCommandForLog('DAFTAR#000000000000000001'), 'REGISTER_REDACTED');
  assert.equal(summarizeWebhookCommandForLog('LAPOR Kegiatan fiktif'), 'LAPOR_REDACTED');
  assert.equal(summarizeWebhookCommandForLog('Pesan bebas fiktif'), 'MESSAGE_REDACTED');
});

test('WhatsApp accepts only configured participants and blocks sending with an empty allowlist', async () => {
  const waha = new WahaService();
  const previous = process.env.WAHA_ALLOWED_RECIPIENT;
  try {
    process.env.WAHA_ALLOWED_RECIPIENT = 'demo-operator@c.us, demo-participant@lid';
    assert.equal(waha.isAllowedParticipant('demo-participant@lid'), true);
    assert.equal(waha.isAllowedParticipant('demo-unlisted@lid'), false);
    process.env.WAHA_ALLOWED_RECIPIENT = '';
    assert.equal(await waha.sendMessage('demo-participant@lid', 'Pesan uji'), false);
  } finally {
    if (previous === undefined) delete process.env.WAHA_ALLOWED_RECIPIENT;
    else process.env.WAHA_ALLOWED_RECIPIENT = previous;
  }
});
