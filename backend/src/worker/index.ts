import { Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { chromium, Browser } from 'playwright';
import {
  ReportJobData,
  MOCK_LOGIN_URL,
  assertSafeQueueJobPayload,
} from '../types/report';
import { wahaService } from '../services/waha';
import { saveReport, getOrCreateUserByNip, getUserByPhone } from '../services/db';
import selectorsData from '../config/selectors.json';

const redisConnection = new IORedis({
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD,
  maxRetriesPerRequest: null,
});

const concurrency = Number(process.env.WORKER_CONCURRENCY) || 5;

console.log(`[Worker] Menginisialisasi Playwright Automation Worker...`);
console.log(`[Worker] Target Portal: ${MOCK_LOGIN_URL}`);
console.log(`[Worker] Concurrency: ${concurrency} tab browser simultan`);

let sharedBrowser: Browser | null = null;

async function getBrowser(): Promise<Browser> {
  if (!sharedBrowser || !sharedBrowser.isConnected()) {
    sharedBrowser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage', // Mencegah crash SHM di container
        '--disable-gpu',
      ],
    });
    console.log('[Worker] Chromium Browser Master Instance berhasil diluncurkan.');
  }
  return sharedBrowser;
}

/**
 * Proses utama eksekusi automasi browser untuk setiap job
 */
export async function processReportJob(job: Job<ReportJobData>) {
  assertSafeQueueJobPayload(job.data);

  const { from, nip, date, activity, output } = job.data;
  const startTime = Date.now();

  console.log(`[Worker #${job.id}] 🚀 Memulai automasi simulasi laporan`);

  const browser = await getBrowser();
  // Buat context terisolasi (Ephemeral Context) agar session/cookies bersih per job
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });

  const page = await context.newPage();

  try {
    // 1. Buka halaman Login Mock Lokal
    console.log(`[Worker #${job.id}] Membuka halaman ${MOCK_LOGIN_URL}...`);
    await page.goto(MOCK_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const selectors = selectorsData.mock;

    // 2. Isi Formulir Login
    console.log(`[Worker #${job.id}] Mengisi formulir dengan ID uji dan kode demo...`);
    await page.fill(selectors.inputs.username, nip);
    await page.fill(selectors.inputs.password, 'demo-only');

    // 3. Klik Submit dan tunggu respon
    console.log(`[Worker #${job.id}] Menekan tombol submit...`);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
      page.click(selectors.buttons.submit),
    ]);

    // 4. Verifikasi apakah ada indikator sukses
    console.log(`[Worker #${job.id}] Menunggu indikator sukses: ${selectors.indicators.success}...`);
    await page.waitForSelector(selectors.indicators.success, { timeout: 15000 });

    const durationSec = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[Worker #${job.id}] ✅ Sukses simulasi mock dalam ${durationSec} detik!`);

    // 5. Simpan data transaksi ke Database PostgreSQL dengan status eksplisit MOCK_SUCCESS
    const registeredUser = await getUserByPhone(from);
    const userId = registeredUser?.nip === nip ? registeredUser.id : await getOrCreateUserByNip(nip);
    await saveReport(userId, date, activity, 1, output || 'Laporan', 'MOCK_SUCCESS');

    const photoBadge = job.data.hasPhoto ? '📸 Lampiran foto terdeteksi.\n' : '';

    // 6. Kirim notifikasi konfirmasi WhatsApp ke PPL (hanya jika penerima diizinkan / terkonfigurasi)
    try {
      await wahaService.sendMessage(
        from,
        `✅ *[MOCK LOCAL] Simulasi Laporan e-Kinerja Tersimpan!*\n\n` +
        `👤 ID uji: ${nip}\n` +
        `📅 Tanggal: ${date}\n` +
        `📝 Kegiatan: ${activity}\n` +
        photoBadge +
        `📦 Output: ${output}\n` +
        `⏱️ Waktu Proses: ${durationSec} detik\n\n` +
        `_Status: MOCK_SUCCESS (Simulasi Lokal, bukan sistem BKN asli)._`,
        job.data.sessionName
      );
    } catch (waErr: any) {
      console.warn(`[Worker #${job.id}] Konfirmasi WA tidak terkirim:`, waErr.message);
    }

    return { success: true, status: 'MOCK_SUCCESS', durationSec, nip };
  } catch (error: any) {
    console.error(`[Worker #${job.id}] ❌ Gagal memproses:`, error.message);

    // Kirim pesan error jika percobaan terakhir (attempt >= 3)
    if (job.attemptsMade >= 2) {
      try {
        await wahaService.sendMessage(
          from,
          `❌ *Simulasi belum selesai*\n` +
          `Mohon maaf, terjadi kendala saat memproses laporan Anda:\n` +
          `_${error.message}_\n\n` +
          `Silakan coba kirim ulang beberapa saat lagi.`,
          job.data.sessionName
        );
      } catch (waErr: any) {}
    }

    throw error; // Lempar error agar BullMQ retry otomatis
  } finally {
    // Selalu tutup context agar RAM langsung dibersihkan!
    await context.close().catch(() => {});
  }
}

// Inisialisasi BullMQ Worker
const worker = new Worker<ReportJobData>('ekinerja-reports', processReportJob, {
  connection: redisConnection,
  concurrency: concurrency,
  limiter: {
    max: 20, // Batasi beban simulasi lokal.
    duration: 10000,
  },
});

worker.on('completed', (job) => {
  console.log(`[BullMQ] Job #${job.id} SELESAI.`);
});

worker.on('failed', (job, err) => {
  console.warn(`[BullMQ] Job #${job?.id} GAGAL (Percobaan ke-${job?.attemptsMade}): ${err.message}`);
});

// Graceful Shutdown
process.on('SIGTERM', async () => {
  console.log('[Worker] Menerima sinyal SIGTERM. Menutup worker...');
  await worker.close();
  if (sharedBrowser) await sharedBrowser.close();
  process.exit(0);
});

console.log('⚡ Playwright BullMQ Worker Siap Menerima Antrean!');
