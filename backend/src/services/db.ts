import { Pool } from 'pg';

const databaseUrl = process.env.DATABASE_URL;

export const dbPool = new Pool({
  connectionString: databaseUrl,
  max: 10,
  idleTimeoutMillis: 30000,
});

export interface UserRecord {
  id: number;
  phone_number: string;
  nip: string;
  created_at: Date;
}

/**
 * Inisialisasi perbaikan skema database (jika ada migrasi kolom)
 */
export async function initDbSchema() {
  try {
    await dbPool.query(`
      ALTER TABLE users ALTER COLUMN phone_number TYPE VARCHAR(60);
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_nip_key;
    `);
  } catch (e) {
    // ignore jika sudah sesuai
  }
}

/**
 * Mencari data pengguna berdasarkan nomor WhatsApp / ID Pengirim
 */
export async function getUserByPhone(phoneNumber: string): Promise<UserRecord | null> {
  const query = `
    SELECT id, phone_number, nip, created_at
    FROM users
    WHERE phone_number = $1
    LIMIT 1;
  `;
  const result = await dbPool.query(query, [phoneNumber.trim()]);
  return result.rows[0] || null;
}

/**
 * Mendaftarkan atau memperbarui ID pengguna simulasi
 */
export async function registerUser(phoneNumber: string, nip: string): Promise<UserRecord> {
  const query = `
    INSERT INTO users (phone_number, nip, encrypted_password)
    VALUES ($1, $2, crypt('demo-only', gen_salt('bf')))
    ON CONFLICT (phone_number) DO UPDATE
    SET nip = EXCLUDED.nip,
        encrypted_password = EXCLUDED.encrypted_password
    RETURNING id, phone_number, nip, created_at;
  `;
  const result = await dbPool.query(query, [phoneNumber.trim(), nip.trim()]);
  return result.rows[0];
}

/**
 * Mendapatkan atau membuat user ID berdasarkan NIP (untuk mode titip laporan rekan)
 */
export async function getOrCreateUserByNip(nip: string): Promise<number> {
  const cleanNip = nip.trim();
  const existing = await dbPool.query('SELECT id FROM users WHERE nip = $1 LIMIT 1', [cleanNip]);
  if (existing.rows.length > 0) {
    return existing.rows[0].id;
  }

  // Jika NIP belum ada, buat record virtual untuk NIP tersebut
  const uniqueVirtualPhone = `${cleanNip}@nip.internal`;
  const insertRes = await dbPool.query(`
    INSERT INTO users (phone_number, nip, encrypted_password)
    VALUES ($1, $2, crypt('demo-only', gen_salt('bf')))
    ON CONFLICT (phone_number) DO UPDATE SET nip = EXCLUDED.nip
    RETURNING id;
  `, [uniqueVirtualPhone, cleanNip]);
  return insertRes.rows[0].id;
}

/**
 * Menyimpan riwayat pengisian laporan kinerja harian ke database
 */
export async function saveReport(
  userId: number,
  reportDate: string,
  activity: string,
  outputQty: number = 1,
  outputUnit: string = 'Laporan',
  status: string = 'MOCK_SUCCESS'
) {
  const query = `
    INSERT INTO reports (user_id, report_date, activity, output_qty, output_unit, status)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING *;
  `;
  const result = await dbPool.query(query, [userId, reportDate, activity, outputQty, outputUnit, status]);
  return result.rows[0];
}

/**
 * Menghapus akun pengguna dan riwayat laporannya berdasarkan nomor WhatsApp
 */
export async function deleteUserByPhone(phoneNumber: string): Promise<boolean> {
  const user = await getUserByPhone(phoneNumber);
  if (!user) return false;

  await dbPool.query('DELETE FROM reports WHERE user_id = $1;', [user.id]);
  await dbPool.query('DELETE FROM users WHERE id = $1;', [user.id]);
  return true;
}
