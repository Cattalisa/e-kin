export const MOCK_LOGIN_URL = 'http://api-ingress:8080/mock/login';

export interface ReportJobData {
  from: string;
  nip: string;
  date: string;
  activity: string;
  output: string;
  location?: string;
  hasPhoto?: boolean;
  sessionName?: string;
  timestamp: number;
}

const FORBIDDEN_QUEUE_SECRET_KEYS = [
  'pilotToken',
  'xPilotToken',
  'token',
  'cookie',
  'cookies',
  'sessionCookie',
  'otp',
  'otpCode',
  'password',
  'encrypted_password',
  'samlResponse',
  'authState',
] as const;

export function assertSafeQueueJobPayload(payload: unknown): void {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Queue job payload must be a non-null object.');
  }
  const record = payload as Record<string, unknown>;

  for (const forbiddenKey of FORBIDDEN_QUEUE_SECRET_KEYS) {
    if (record[forbiddenKey] !== undefined && record[forbiddenKey] !== null && record[forbiddenKey] !== '') {
      throw new Error(
        `Security violation: Queue job payload must never contain secret field "${forbiddenKey}".`
      );
    }
  }
}

export function summarizeWebhookCommandForLog(rawText: string): string {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return 'EMPTY';
  const upper = trimmed.toUpperCase();
  if (upper.startsWith('DAFTAR') || upper.startsWith('REGISTER')) return 'REGISTER_REDACTED';
  if (upper === 'PROFIL' || upper === 'AKUN' || upper === 'CEK AKUN') return 'PROFIL';
  if (upper === 'HAPUS AKUN' || upper === 'RESET AKUN') return 'DELETE_ACCOUNT';
  if (upper === 'BATAL') return 'CANCEL';
  if (upper.startsWith('LAPOR')) return 'LAPOR_REDACTED';
  if (upper === 'ABSEN' || upper === 'ISI KINERJA') return 'ABSEN';
  if (upper === 'STATUS') return 'STATUS';
  return 'MESSAGE_REDACTED';
}
