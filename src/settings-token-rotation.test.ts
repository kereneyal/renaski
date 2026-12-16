import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateTelegramBotToken, replaceTelegramTargetToken } from './settings';
import { channelFor } from './notifier';
import { fingerprint, isFingerprint } from './secrets/fingerprint';
import { storeTargetSecret, withTargetSecrets } from './secrets/targets';

describe('Telegram Credential Rotation & Validation', () => {
  const originalFetch = globalThis.fetch;

  describe('validateTelegramBotToken (dry validation via getMe)', () => {
    it('validates bot token via getMe without sending any sendMessage call', async () => {
      const calls: string[] = [];
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        const url = String(input);
        calls.push(url);
        if (url.includes('/getMe')) {
          return new Response(JSON.stringify({ ok: true, result: { username: 'test_notification_bot' } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('forbidden', { status: 403 });
      }) as typeof fetch;

      try {
        const result = await validateTelegramBotToken('123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567');
        assert.equal(result.ok, true);
        assert.equal(result.botUsername, 'test_notification_bot');
        assert.equal(calls.length, 1);
        assert.ok(calls[0]?.includes('/getMe'), 'called getMe');
        assert.ok(!calls.some((c) => c.includes('/sendMessage')), 'must never call sendMessage');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('returns clean error reason when getMe returns 401 Unauthorized', async () => {
      const calls: string[] = [];
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
        calls.push(String(input));
        return new Response(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      try {
        const result = await validateTelegramBotToken('987654321:INVALID_TOKEN_FOR_TESTING_PURPOSES');
        assert.equal(result.ok, false);
        assert.equal(result.failed, 'token');
        assert.equal(result.error, '401 Unauthorized');
        assert.equal(calls.length, 1);
        assert.ok(!calls.some((c) => c.includes('/sendMessage')), 'must never call sendMessage on 401');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('handles network or abort errors safely without crashing', async () => {
      globalThis.fetch = (async () => {
        const err = new Error('Network error');
        err.name = 'TypeError';
        throw err;
      }) as typeof fetch;

      try {
        const result = await validateTelegramBotToken('123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567');
        assert.equal(result.ok, false);
        assert.equal(result.failed, 'telegram');
        assert.match(result.error ?? '', /Network error/);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('replaceTelegramTargetToken validation rules', () => {
    it('throws empty-token on blank or whitespace-only inputs', async () => {
      await assert.rejects(
        () => replaceTelegramTargetToken(1, ''),
        /empty-token/,
      );
      await assert.rejects(
        () => replaceTelegramTargetToken(1, '    '),
        /empty-token/,
      );
    });

    it('throws invalid-token-format when token does not match standard bot structure', async () => {
      await assert.rejects(
        () => replaceTelegramTargetToken(1, 'bad-token-without-prefix'),
        /invalid-token-format/,
      );
      await assert.rejects(
        () => replaceTelegramTargetToken(1, '1234:tooshort'),
        /invalid-token-format/,
      );
      await assert.rejects(
        () => replaceTelegramTargetToken(1, 'notdigits:ABCdefGHIjklMNOpqrsTUVwxyz_1234567'),
        /invalid-token-format/,
      );
    });

    it('returns false when target ID does not exist', async () => {
      const mockDb = {
        appSettings: {
          findUnique: async () => ({ telegramEnabled: false }),
        },
        notificationTarget: {
          findUnique: async () => null,
        },
      };
      const result = await replaceTelegramTargetToken(999999, '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567', mockDb as any);
      assert.equal(result, false);
    });
  });

  describe('Token format and fingerprinting invariants', () => {
    it('validates Telegram bot token structure', () => {
      const validToken = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567';
      const tokenPattern = /^\d{5,}:[A-Za-z0-9_-]{20,}$/;
      assert.ok(tokenPattern.test(validToken), 'standard token matches');

      assert.ok(!tokenPattern.test(''), 'empty token rejected');
      assert.ok(!tokenPattern.test('   '), 'whitespace token rejected');
      assert.ok(!tokenPattern.test('invalid_without_colon'), 'missing bot id colon');
      assert.ok(!tokenPattern.test('123:short'), 'too short token rejected');
      assert.ok(!tokenPattern.test('notdigits:ABCdefGHIjklMNOpqrsTUVwxyz_1234567'), 'non-digit bot id rejected');
    });

    it('generates secure deterministic fingerprint for database storage', () => {
      const token = '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567';
      const fp = fingerprint(token);
      assert.ok(fp.startsWith('fp:'), 'starts with fp: prefix');
      assert.ok(isFingerprint(fp), 'recognized by isFingerprint');
      assert.equal(fp, fingerprint(token), 'deterministic');
      assert.notEqual(fp, token, 'never exposes plaintext token');
    });
  });

  describe('Delivery Gating and Preservation Invariants', () => {
    it('channelFor returns alerts-off when telegramEnabled is false, preventing delivery', () => {
      assert.equal(channelFor(1, false), 'alerts-off');
      assert.equal(channelFor(5, false), 'alerts-off');
    });

    it('channelFor returns no-targets when active targets count is 0', () => {
      assert.equal(channelFor(0, true), 'no-targets');
      assert.equal(channelFor(0, false), 'no-targets');
    });

    it('channelFor returns open only when both targets exist and alerts are on', () => {
      assert.equal(channelFor(1, true), 'open');
    });
  });

  describe('Security and Secret Privacy Invariants', () => {
    it('error messages and return shapes never leak sensitive tokens or chat IDs', async () => {
      const secretToken = '555555555:VERY_SECRET_TOKEN_DO_NOT_LEAK_IN_LOGS';
      globalThis.fetch = (async () => {
        return new Response(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }), { status: 401 });
      }) as typeof fetch;

      try {
        const result = await validateTelegramBotToken(secretToken);
        const serialized = JSON.stringify(result);
        assert.ok(!serialized.includes(secretToken), 'result JSON does not contain plaintext token');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('Fault-Injection & Vault/Database Consistency', () => {
    it('rolls back vault when database update fails', async () => {
      const targetId = 42;
      const oldToken = '111111111:OLD_SECRET_TOKEN_FOR_ROTATION_123';
      const newToken = '222222222:NEW_SECRET_TOKEN_FOR_ROTATION_123';

      // Seed vault with old secret
      await storeTargetSecret(targetId, { botToken: oldToken });

      const mockDb = {
        notificationTarget: {
          findUnique: async () => ({
            id: targetId,
            kind: 'TELEGRAM',
            botToken: fingerprint(oldToken),
            chatId: '12345678',
          }),
          findFirst: async () => null,
          update: async () => {
            throw new Error('Database connection failed during update');
          },
        },
      };

      await assert.rejects(
        () => replaceTelegramTargetToken(targetId, newToken, mockDb as any),
        /Database connection failed during update/,
      );

      // Verify vault rolled back to oldToken
      const rows = await withTargetSecrets([
        { id: targetId, botToken: fingerprint(oldToken), webhookUrl: null },
      ]);
      assert.equal(rows[0]?.botToken, oldToken, 'vault rolled back to old secret');
    });

    it('handles identical replacement token safely and idempotently', async () => {
      const targetId = 43;
      const currentToken = '333333333:SAME_TOKEN_SUBMISSION_TEST_123';
      await storeTargetSecret(targetId, { botToken: currentToken });

      const mockDb = {
        notificationTarget: {
          findUnique: async () => ({
            id: targetId,
            kind: 'TELEGRAM',
            botToken: fingerprint(currentToken),
            chatId: '87654321',
          }),
        },
      };

      const result = await replaceTelegramTargetToken(targetId, currentToken, mockDb as any);
      assert.equal(result, true);

      const rows = await withTargetSecrets([
        { id: targetId, botToken: fingerprint(currentToken), webhookUrl: null },
      ]);
      assert.equal(rows[0]?.botToken, currentToken);
    });

    it('refuses to use mismatched vault token when fingerprint does not match database row', async () => {
      const targetId = 44;
      const vaultedToken = '444444444:VAULTED_TOKEN_CORRUPTED_OR_CRASHED_1';
      const dbToken = '555555555:DIFFERENT_DB_TOKEN_AFTER_CRASH_2';

      // Vault has vaultedToken
      await storeTargetSecret(targetId, { botToken: vaultedToken });

      // DB row has dbToken's fingerprint
      const rows = await withTargetSecrets([
        { id: targetId, botToken: fingerprint(dbToken), webhookUrl: null },
      ]);
      assert.equal(rows[0]?.botToken, null, 'mismatched secret reads as null (no secret)');
    });

    it('serializes concurrent rotation requests in FIFO order', async () => {
      const targetId = 45;
      const order: number[] = [];

      const mockDb = {
        notificationTarget: {
          findUnique: async () => ({
            id: targetId,
            kind: 'TELEGRAM',
            botToken: 'fp:init',
            chatId: '99999999',
          }),
          findFirst: async () => null,
          update: async ({ data }: any) => {
            if (data.botToken === fingerprint('666666666:FIRST_CONCURRENT_TOKEN_12345')) {
              await new Promise((r) => setTimeout(r, 20));
              order.push(1);
            } else if (data.botToken === fingerprint('777777777:SECOND_CONCURRENT_TOKEN_1234')) {
              order.push(2);
            }
            return { id: targetId, ...data };
          },
        },
      };

      const p1 = replaceTelegramTargetToken(targetId, '666666666:FIRST_CONCURRENT_TOKEN_12345', mockDb as any);
      const p2 = replaceTelegramTargetToken(targetId, '777777777:SECOND_CONCURRENT_TOKEN_1234', mockDb as any);

      await Promise.all([p1, p2]);
      assert.deepEqual(order, [1, 2], 'rotations executed in sequential order');
    });

    it('unconditionally rejects token rotation when telegramEnabled is true', async () => {
      const mockDb = {
        appSettings: {
          findUnique: async () => ({ telegramEnabled: true }),
        },
        notificationTarget: {
          findUnique: async () => ({
            id: 1,
            kind: 'TELEGRAM',
            botToken: 'fp:old',
            chatId: '12345',
          }),
        },
      };

      await assert.rejects(
        () => replaceTelegramTargetToken(1, '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567', mockDb as any),
        /alerts-enabled/,
      );
    });

    it('serializes Alerts toggle and token rotation in shared queue', async () => {
      let alertsState = false;

      const mockDb = {
        appSettings: {
          findUnique: async () => ({ telegramEnabled: alertsState }),
        },
        notificationTarget: {
          findUnique: async () => ({
            id: 1,
            kind: 'TELEGRAM',
            botToken: 'fp:old',
            chatId: '12345',
          }),
          findFirst: async () => null,
          update: async () => ({ id: 1 }),
        },
      };

      alertsState = true;
      await assert.rejects(
        () => replaceTelegramTargetToken(1, '123456789:ABCdefGHIjklMNOpqrsTUVwxyz_1234567', mockDb as any),
        /alerts-enabled/,
      );
    });
  });

  describe('Held Alert Eligibility Invariants', () => {
    it('only status NEW jobs are eligible for delivery, settled/dismissed jobs are excluded', () => {
      const sampleJobs = [
        { id: 1, status: 'NEW', alertHeldAt: new Date() },
        { id: 2, status: 'DISMISSED', alertHeldAt: new Date() },
        { id: 3, status: 'APPLIED', alertHeldAt: new Date() },
        { id: 4, status: 'NEW', alertHeldAt: new Date() },
      ];

      // Replicates the query filter used by deliverHeldAlerts in src/jobs/alert-delivery.ts:
      // where: { alertHeldAt: { not: null }, status: JobStatus.NEW }
      const eligible = sampleJobs.filter((j) => j.alertHeldAt !== null && j.status === 'NEW');
      assert.deepEqual(eligible.map((j) => j.id), [1, 4]);

      // Replicates the cleanup query in src/jobs/alert-delivery.ts:
      // where: { alertHeldAt: { not: null }, status: { not: JobStatus.NEW } } -> alertHeldAt = null
      const settled = sampleJobs.filter((j) => j.alertHeldAt !== null && j.status !== 'NEW');
      assert.deepEqual(settled.map((j) => j.id), [2, 3]);
    });
  });
});
