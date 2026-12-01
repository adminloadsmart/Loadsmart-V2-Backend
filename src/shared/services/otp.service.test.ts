import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, string>();
vi.mock('../../db/redis', () => ({
  redisManager: {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string | number) => {
      store.set(key, String(value));
      return 'OK';
    }),
    delete: vi.fn(async (key: string) => Number(store.delete(key))),
    incr: vi.fn(async (key: string) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return next;
    }),
    incrInFixedWindow: vi.fn(async () => 1),
  },
}));

import { env } from '../../config/env';
import { TemplatesRepository } from '../../modules/notifications/templates/templates.repository';

let templateIdValues: Record<string, string> = {};
const templateIds = {
  getTemplateId: async (key: string) => templateIdValues[key],
} as unknown as TemplatesRepository;
function setTemplateIdsForTest(entries: Record<string, string>): void {
  templateIdValues = entries;
}
import { Msg91Client } from '../../adapters/msg91.client';
import { OtpService } from './otp.service';
import { OtpChannel } from '../../modules/auth/auth.constants';

const PHONE = '6284333505';
const original = {
  msg91AuthKey: env.msg91AuthKey,
};

function build() {
  const client = new Msg91Client();
  const sendTransactional = vi.spyOn(client, 'sendTransactional').mockResolvedValue(undefined);
  return { service: new OtpService(client, templateIds), sendTransactional };
}

const request = (service: OtpService) =>
  service.requestOtpCode({ phoneNumber: PHONE, purpose: 'login', cooldownSeconds: 30 });

const verify = (service: OtpService, otp: string) =>
  service.verifyOtpCode({
    phoneNumber: PHONE,
    otp,
    purpose: 'login',
    ttlSeconds: 600,
    invalidOtpMessage: 'Invalid OTP',
    tooManyAttemptsMessage: 'Too many attempts',
  });

describe('OtpService (MSG91 Flow SMS)', () => {
  beforeEach(() => {
    store.clear();
    Object.assign(env, { msg91AuthKey: 'auth-key' });
    setTemplateIdsForTest({ MSG91_SMS_TEMPLATE_OTP: 'tpl-otp' });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    Object.assign(env, original);
    vi.restoreAllMocks();
  });

  it('sends the code as var1 on MSG91_SMS_TEMPLATE_OTP', async () => {
    const { service, sendTransactional } = build();
    await request(service);

    expect(sendTransactional).toHaveBeenCalledWith(
      PHONE,
      { var1: expect.stringMatching(/^\d{4}$/) },
      'tpl-otp',
    );
    // Only a hash is stored — never the code itself.
    const sent = sendTransactional.mock.calls[0][1].var1;
    expect([...store.values()]).not.toContain(sent);
  });

  it('accepts the sent code once', async () => {
    const { service, sendTransactional } = build();
    await request(service);
    const sent = sendTransactional.mock.calls[0][1].var1;

    await expect(verify(service, sent)).resolves.toBeUndefined();
    await expect(verify(service, sent)).rejects.toThrow('Invalid OTP');
  });

  it('rejects a wrong code', async () => {
    const { service, sendTransactional } = build();
    await request(service);
    const sent = sendTransactional.mock.calls[0][1].var1;
    const wrong = sent === '0000' ? '1111' : '0000';

    await expect(verify(service, wrong)).rejects.toThrow('Invalid OTP');
  });

  it('rejects when no code was sent (or it expired)', async () => {
    const { service } = build();
    await expect(verify(service, '1234')).rejects.toThrow('Invalid OTP');
  });

  it('fails loudly when MSG91_SMS_TEMPLATE_OTP is not set', async () => {
    setTemplateIdsForTest({});
    const { service, sendTransactional } = build();

    await expect(request(service)).rejects.toThrow(`Failed to send OTP to ${PHONE}`);
    expect(sendTransactional).not.toHaveBeenCalled();
  });
});

describe('OtpService — channel the driver picked', () => {
  beforeEach(() => {
    store.clear();
    Object.assign(env, { msg91AuthKey: 'auth-key' });
    setTemplateIdsForTest({
      MSG91_SMS_TEMPLATE_OTP: 'tpl-otp',
      MSG91_WHATSAPP_TEMPLATE_OTP: 'ls_n_0008',
    });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    Object.assign(env, original);
    vi.restoreAllMocks();
  });

  function buildWithWhatsapp() {
    const client = new Msg91Client();
    const sendTransactional = vi.spyOn(client, 'sendTransactional').mockResolvedValue(undefined);
    const sendWhatsappAuthCode = vi
      .spyOn(client, 'sendWhatsappAuthCode')
      .mockResolvedValue(undefined);
    return {
      service: new OtpService(client, templateIds),
      sendTransactional,
      sendWhatsappAuthCode,
    };
  }

  const requestOn = (service: OtpService, channel?: OtpChannel) =>
    service.requestOtpCode({ phoneNumber: PHONE, purpose: 'login', cooldownSeconds: 30, channel });

  it('without a channel (staff) sends the SMS plus a WhatsApp copy', async () => {
    const { service, sendTransactional, sendWhatsappAuthCode } = buildWithWhatsapp();
    await requestOn(service);

    expect(sendTransactional).toHaveBeenCalledTimes(1);
    expect(sendWhatsappAuthCode).toHaveBeenCalledTimes(1);
  });

  it('"sms" sends only the SMS', async () => {
    const { service, sendTransactional, sendWhatsappAuthCode } = buildWithWhatsapp();
    await requestOn(service, 'sms');

    expect(sendTransactional).toHaveBeenCalledTimes(1);
    expect(sendWhatsappAuthCode).not.toHaveBeenCalled();
  });

  it('"whatsapp" sends only on WhatsApp, and that code verifies', async () => {
    const { service, sendTransactional, sendWhatsappAuthCode } = buildWithWhatsapp();
    await requestOn(service, 'whatsapp');

    expect(sendTransactional).not.toHaveBeenCalled();
    expect(sendWhatsappAuthCode).toHaveBeenCalledWith(
      PHONE,
      expect.stringMatching(/^\d{4}$/),
      'ls_n_0008',
    );
    await expect(verify(service, sendWhatsappAuthCode.mock.calls[0][1])).resolves.toBeUndefined();
  });

  it('a failed WhatsApp send fails the request and stores no code', async () => {
    const { service, sendWhatsappAuthCode } = buildWithWhatsapp();
    sendWhatsappAuthCode.mockRejectedValue(new Error('template rejected'));

    await expect(requestOn(service, 'whatsapp')).rejects.toThrow(`Failed to send OTP to ${PHONE}`);
    expect(store.has(`login:${PHONE}:code`)).toBe(false);
  });

  it('fails loudly when MSG91_WHATSAPP_TEMPLATE_OTP is not set', async () => {
    setTemplateIdsForTest({ MSG91_SMS_TEMPLATE_OTP: 'tpl-otp' });
    const { service, sendWhatsappAuthCode } = buildWithWhatsapp();

    await expect(requestOn(service, 'whatsapp')).rejects.toThrow(`Failed to send OTP to ${PHONE}`);
    expect(sendWhatsappAuthCode).not.toHaveBeenCalled();
  });
});
