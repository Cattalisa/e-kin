import Fastify from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import cors from '@fastify/cors';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { wahaService } from '../services/waha';
import { dbPool, getUserByPhone, registerUser, deleteUserByPhone, initDbSchema } from '../services/db';
import { ReportJobData, summarizeWebhookCommandForLog } from '../types/report';

const fastify = Fastify({
  logger: {
    level: process.env.NODE_ENV === 'production' ? 'info' : 'debug'
  }
});

// Pengujian dan dasbor berjalan di komputer operator.
fastify.register(cors, { origin: false });
// The demo form uses URL encoding.
fastify.addContentTypeParser(
  'application/x-www-form-urlencoded',
  { parseAs: 'string' },
  (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string)))
);

// Redis Connection untuk BullMQ
const redisConnection = new IORedis({
  host: process.env.REDIS_HOST || 'localhost',
  port: Number(process.env.REDIS_PORT) || 6379,
  password: process.env.REDIS_PASSWORD,
  maxRetriesPerRequest: null,
});

export const reportQueue = new Queue<ReportJobData>('ekinerja-reports', {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 3000,
    },
    removeOnComplete: 100,
    removeOnFail: 500,
  }
});
// ==========================================
// 1. HEALTHCHECK & QUEUE METRICS
// ==========================================
fastify.get('/health', async () => {
  return { status: 'ok', timestamp: new Date().toISOString() };
});

fastify.get('/api/queue-status', async () => {
  const [waiting, active, completed, failed, delayed] = await Promise.all([
    reportQueue.getWaitingCount(),
    reportQueue.getActiveCount(),
    reportQueue.getCompletedCount(),
    reportQueue.getFailedCount(),
    reportQueue.getDelayedCount(),
  ]);

  return {
    queue: 'ekinerja-reports',
    counts: {
      waiting,
      active,
      completed,
      failed,
      delayed,
      total_in_progress: waiting + active
    }
  };
});

// ==========================================
// 2. MOCK E-KINERJA TARGET (DUMMY WEB PAGES)
// ==========================================
fastify.get('/mock/login', async (request, reply) => {
  reply.type('text/html');
  return `
    <!DOCTYPE html>
    <html lang="id">
      <head>
        <meta charset="UTF-8" />
        <title>Simulasi e-Kin - Formulir Lokal</title>
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background: #f0f2f5; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; }
          .card { background: white; padding: 30px; border-radius: 10px; box-shadow: 0 4px 12px rgba(0,0,0,0.1); width: 360px; }
          h2 { color: #1e3c72; margin-top: 0; text-align: center; }
          .badge { background: #e0f2fe; color: #0369a1; padding: 4px 8px; border-radius: 4px; font-size: 12px; display: block; text-align: center; margin-bottom: 20px; }
          label { display: block; margin-top: 12px; font-size: 13px; font-weight: 600; color: #4b5563; }
          input { width: 100%; padding: 10px; margin-top: 6px; border: 1px solid #d1d5db; border-radius: 6px; box-sizing: border-box; }
          button { width: 100%; margin-top: 20px; background: #2563eb; color: white; border: none; padding: 12px; border-radius: 6px; font-weight: bold; cursor: pointer; }
          button:hover { background: #1d4ed8; }
        </style>
      </head>
      <body>
        <div class="card">
          <h2>Simulasi e-Kin</h2>
          <span class="badge">SIMULASI LOKAL · Gunakan data fiktif</span>
          <form action="/mock/submit" method="POST">
            <label for="username">ID uji</label>
            <input type="text" id="username" name="username" placeholder="Masukkan ID uji" required />

            <label for="password">Kode demo</label>
            <input type="password" id="password" name="password" placeholder="demo-only" required />

            <button type="submit" id="btn-login" class="btn-primary">Jalankan Simulasi</button>
          </form>
        </div>
      </body>
    </html>
  `;
});

fastify.post('/mock/submit', async (request, reply) => {
  const body = request.body as { username?: string; password?: string } | null;
  if (!body?.username || !/^000000\d{12}$/.test(body.username) || body.password !== 'demo-only') {
    return reply.code(400).send({ error: 'Gunakan ID dan kode simulasi.' });
  }

  // Simulasi latensi pemrosesan server e-Kinerja (800ms)
  await new Promise(resolve => setTimeout(resolve, 800));

  reply.type('text/html');
  return `
    <!DOCTYPE html>
    <html>
      <head><title>Success</title></head>
      <body style="font-family: sans-serif; text-align: center; padding: 50px;">
        <div class="toast-success" style="background: #dcfce7; color: #15803d; padding: 20px; border-radius: 8px; font-size: 18px; font-weight: bold;">
          ✅ Formulir simulasi berhasil diproses.
        </div>
      </body>
    </html>
  `;
});

// ==========================================
// 3. WEBHOOK INGRESS DARI WAHA (WHATSAPP)
// ==========================================
const BOT_MESSAGE_PREFIXES = [
  '🤖', '📋', '⏳', '🚫', '🔴', '🟢', '🟡', '⚠️', '✅', '❌', '👤', '📊', '📝', '🗑️', '🔐'
];

function isExplicitUserCommand(text: string): boolean {
  const upper = text.trim().toUpperCase();
  if (!upper) return false;
  return (
    upper === 'BATAL' ||
    upper === 'STATUS' ||
    upper === 'PROFIL' ||
    upper === 'AKUN' ||
    upper === 'CEK AKUN' ||
    upper === 'ABSEN' ||
    upper === 'ISI KINERJA' ||
    upper === 'HAPUS AKUN' ||
    upper === 'RESET AKUN' ||
    upper === 'MENU' ||
    upper === 'HELP' ||
    upper === 'BANTUAN' ||
    upper.startsWith('LAPOR') ||
    upper.startsWith('DAFTAR') ||
    upper.startsWith('REGISTER')
  );
}

fastify.post('/webhook/waha', async (request, reply) => {
  const expected = process.env.WAHA_WEBHOOK_SECRET || '';
  const provided = request.headers['x-waha-webhook-key'];
  if (!/^[a-f0-9]{64}$/.test(expected) || typeof provided !== 'string' ||
      !/^[a-f0-9]{64}$/.test(provided) ||
      !timingSafeEqual(Buffer.from(provided, 'hex'), Buffer.from(expected, 'hex'))) {
    return reply.code(401).send({ error: 'Webhook tidak terautentikasi.' });
  }
  const body = request.body as any;

  // Fast ACK: Segera balas 200 OK ke WAHA agar koneksi tidak timeout (< 20ms)
  reply.status(200).send({ status: 'ACK_RECEIVED' });

  // Parsing event dari WAHA (dukung 'message' dan 'message.any' untuk self-chat)
  if (!body || (body.event !== 'message' && body.event !== 'message.any') || !body.payload) {
    return;
  }

  const payload = body.payload;
  const sessionName = body.session || payload.session || undefined;
  const rawText = typeof payload.body === 'string' ? payload.body.trim() : '';
  const hasMedia = Boolean(payload.hasMedia || payload.media);

  // Abaikan pesan balasan dari bot sendiri agar tidak terjadi loop
  if (BOT_MESSAGE_PREFIXES.some((prefix) => rawText.startsWith(prefix))) {
    return;
  }

  const from = typeof payload.from === 'string' ? payload.from.trim() : '';
  if (!wahaService.isAllowedParticipant(from)) return;

  if (payload.fromMe) {
    // Izinkan self-chat dari nomor pemilik sesi hanya jika berupa command eksplisit
    if (!isExplicitUserCommand(rawText) || payload.to !== from) {
      return;
    }
  } else if (body.event === 'message.any') {
    // Untuk pesan masuk dari nomor lain, cukup diproses lewat event 'message'
    return;
  }

  // Deduplikasi ID pesan agar event 'message' + 'message.any' tidak diproses 2 kali
  const msgId = payload.id;
  if (msgId) {
    const dedupKey = `webhook_dedup:${msgId}`;
    const alreadySeen = await redisConnection.set(dedupKey, '1', 'EX', 60, 'NX');
    if (!alreadySeen) {
      return;
    }
  }

  const commandKind = summarizeWebhookCommandForLog(rawText);
  fastify.log.info({ kind: commandKind, hasMedia }, 'Pesan WhatsApp yang diizinkan diterima');

  const stateKey = `user_state:${from}`;
  const currentState = await redisConnection.get(stateKey);
  const todayDate = new Date().toISOString().split('T')[0];

  // ----------------------------------------------------
  // SKENARIO 0: Registrasi ID uji
  // ----------------------------------------------------
  if (/^(DAFTAR|REGISTER)(#|\s|$)/i.test(rawText)) {
    await redisConnection.del(stateKey);
    const nip = /^(?:DAFTAR|REGISTER)#(000000\d{12})$/i.exec(rawText)?.[1];
    if (!nip) {
      await wahaService.sendMessage(
        from,
        '📝 *Registrasi simulasi*\nKetik DAFTAR#000000000000000001. Gunakan ID fiktif dan jangan kirim sandi atau OTP.',
        sessionName
      );
      return;
    }

    try {
      await registerUser(from, nip);
      await wahaService.sendMessage(
        from,
        '✅ *Peserta uji terdaftar.* Ketik LAPOR diikuti uraian kegiatan fiktif, atau ABSEN untuk pengisian terpandu.',
        sessionName
      );
    } catch (error) {
      fastify.log.error({ err: error }, 'Registrasi peserta uji gagal');
      await wahaService.sendMessage(from, '❌ Registrasi uji gagal. Hubungi operator.', sessionName);
    }
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 0.5: Command Profil / Akun
  // ----------------------------------------------------
  if (rawText.toUpperCase() === 'PROFIL' || rawText.toUpperCase() === 'AKUN' || rawText.toUpperCase() === 'CEK AKUN') {
    const existingUser = await getUserByPhone(from);
    if (!existingUser) {
      await wahaService.sendMessage(
        from,
        `⚠️ *Nomor Anda Belum Terdaftar!*\n\n` +
        `Silakan daftarkan akun Anda terlebih dahulu:\n` +
        `\`DAFTAR#000000000000000001\``,
        sessionName
      );
      return;
    }

    const reportCountRes = await dbPool.query('SELECT count(*) FROM reports WHERE user_id = $1', [existingUser.id]);
    const reportCount = reportCountRes.rows[0]?.count || 0;

    await wahaService.sendMessage(
      from,
      `👤 *PROFIL PESERTA UJI*\n\n` +
      `• ID uji: *${existingUser.nip}*\n` +
      `• WhatsApp ID: \`${from}\`\n` +
      `• Terdaftar Sejak: ${new Date(existingUser.created_at).toLocaleDateString('id-ID')}\n` +
      `• Total Laporan Tersimpan: *${reportCount} Laporan*\n\n` +
      `_Ketik *DAFTAR#ID_UJI_BARU* jika ingin memperbarui ID uji._\n` +
      `_Ketik *HAPUS AKUN* jika ingin menghapus akun ini dari sistem._`,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 0.8: Command Hapus / Reset Akun - "HAPUS AKUN"
  // ----------------------------------------------------
  if (rawText.toUpperCase() === 'HAPUS AKUN' || rawText.toUpperCase() === 'RESET AKUN') {
    await deleteUserByPhone(from);
    await redisConnection.del(stateKey);
    await wahaService.sendMessage(
      from,
      `🗑️ *Akun Anda Telah Dihapus dari Sistem!*\n\n` +
      `ID uji dan riwayat laporan nomor ini telah dibersihkan.\n` +
      `Jika ingin mendaftar ulang dengan ID uji baru, silakan ketik:\n` +
      `👉 \`DAFTAR#000000000000000001\`\n\n` +
      `_Contoh:_\n` +
      `\`DAFTAR#000000000000000001\``,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 1: Command Batal
  // ----------------------------------------------------
  if (rawText.toUpperCase() === 'BATAL') {
    await redisConnection.del(stateKey);
    await wahaService.sendMessage(from, '🚫 *Pengisian laporan dibatalkan.* Anda dapat mengetik *ABSEN* kapan saja.', sessionName);
    return;
  }

  // Cek registrasi untuk command pelaporan (LAPOR, ABSEN, AWAITING_ACTIVITY)
  const user = await getUserByPhone(from);
  if (!user && (rawText.toUpperCase().startsWith('LAPOR') || rawText.toUpperCase() === 'ABSEN' || rawText.toUpperCase() === 'ISI KINERJA' || currentState === 'AWAITING_ACTIVITY')) {
    await redisConnection.del(stateKey);
    await wahaService.sendMessage(
      from,
      `⚠️ *Nomor WhatsApp Anda Belum Terdaftar!*\n\n` +
      `Sebelum mengisi laporan kinerja, silakan lakukan registrasi ID simulasi (cukup 1 kali):\n\n` +
      `👉 Format: \`DAFTAR#000000000000000001\`\n\n` +
      `_Contoh:_\n` +
      `\`DAFTAR#000000000000000001\``,
      sessionName
    );
    return;
  }

  const activeNip = user?.nip || from.replace(/[^0-9]/g, '').slice(0, 18).padEnd(18, '0');

  // ----------------------------------------------------
  // SKENARIO 2: Command Langsung (One-Shot) - "LAPOR <kegiatan>" atau "LAPOR#..."
  // Mendukung:
  // - Lapor akun sendiri: "LAPOR pemantauan panen padi..."
  // - Titip lapor rekan (Pinjam HP): "LAPOR#<ID_UJI_REKAN>#<kegiatan>"
  // - Format berpagar tanggal: "LAPOR#2026-08-28#<kegiatan>#<output>"
  // ----------------------------------------------------
  if (rawText.toUpperCase().startsWith('LAPOR')) {
    await redisConnection.del(stateKey);

    let activity = '';
    let output = '1 Laporan';
    let date = todayDate;
    let targetNip = activeNip;
    let isGuestReport = false;

    if (rawText.includes('#')) {
      const parts = rawText.split('#').map((p: string) => p.trim());
      // Cek apakah parts[1] adalah ID uji rekan
      if (parts[1] && /^000000\d{12}$/.test(parts[1])) {
        targetNip = parts[1];
        isGuestReport = targetNip !== activeNip;
        activity = parts[2] || (hasMedia ? 'Dokumentasi foto kegiatan penyuluhan lapangan' : 'Kegiatan pendampingan lapangan');
        output = parts[3] || '1 Laporan';
      } else if (parts[1] && /^\d{4}-\d{2}-\d{2}$/.test(parts[1])) {
        date = parts[1];
        activity = parts[2] || 'Kegiatan pendampingan lapangan';
        output = parts[3] || '1 Laporan';
      } else {
        activity = parts[1] || 'Kegiatan pendampingan lapangan';
        output = parts[2] || '1 Laporan';
      }
    } else {
      activity = rawText.replace(/^LAPOR\s*/i, '').trim();
      if (!activity) {
        activity = hasMedia ? 'Dokumentasi aktivitas dan penyuluhan lapangan' : 'Kegiatan harian fiktif';
      }
    }

    const job = await reportQueue.add('process-report', {
      from,
      nip: targetNip,
      date,
      activity,
      output,
      hasPhoto: hasMedia,
      sessionName,
      timestamp: Date.now(),
    });

    const waitingCount = await reportQueue.getWaitingCount();
    const photoBadge = hasMedia ? '📸 Foto Dokumentasi: Terlampir ✅\n' : '';
    const guestBadge = isGuestReport ? `👥 Mode: *Titip Lapor Rekan*\n👤 ID uji rekan: *${targetNip}*\n📱 Akun Utama HP: *${activeNip}*\n` : `👤 ID uji: *${targetNip}*\n`;

    await wahaService.sendMessage(
      from,
      `⏳ *Laporan Diterima & Masuk Antrean!*\n\n` +
      guestBadge +
      `📅 Tanggal: ${date}\n` +
      `📝 Kegiatan: ${activity}\n` +
      photoBadge +
      `📊 Antrean Sebelum Anda: ${waitingCount}\n\n` +
      `_Simulasi sedang diproses pada server lokal._`,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 3: Command Interaktif - "ABSEN"
  // ----------------------------------------------------
  if (rawText.toUpperCase() === 'ABSEN' || rawText.toUpperCase() === 'ISI KINERJA') {
    await redisConnection.set(stateKey, 'AWAITING_ACTIVITY', 'EX', 900);

    await wahaService.sendMessage(
      from,
      `📋 *FORMULIR SIMULASI LAPORAN*\n` +
      `👤 ID uji: *${activeNip}*\n\n` +
      `Silakan balas pesan ini dengan mendeskripsikan:\n` +
      `• *Kegiatan & Lokasi* pelaksanaan hari ini\n` +
      `• *(Opsional)* Lampirkan *FOTO dokumentasi* kegiatan\n\n` +
      `_Contoh balasan:_\n` +
      `\`Pemantauan panen bawang merah bersama Poktan Makmur di Desa Sukamaju\`\n\n` +
      `_Ketik *BATAL* untuk membatalkan._`,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 4: User Sedang Dalam State "AWAITING_ACTIVITY"
  // ----------------------------------------------------
  if (currentState === 'AWAITING_ACTIVITY') {
    await redisConnection.del(stateKey);

    let activity = rawText;
    if (!activity && hasMedia) {
      activity = 'Dokumentasi foto kegiatan penyuluhan lapangan';
    } else if (!activity) {
      activity = 'Aktivitas tugas harian penyuluh lapangan';
    }

    const job = await reportQueue.add('process-report', {
      from,
      nip: activeNip,
      date: todayDate,
      activity,
      output: '1 Laporan',
      hasPhoto: hasMedia,
      sessionName,
      timestamp: Date.now(),
    });

    const waitingCount = await reportQueue.getWaitingCount();
    const photoBadge = hasMedia ? '📸 Foto Dokumentasi: Terlampir ✅\n' : '';

    await wahaService.sendMessage(
      from,
      `⏳ *Laporan Berhasil Dicatat!*\n\n` +
      `👤 ID uji: ${activeNip}\n` +
      `📅 Tanggal: ${todayDate}\n` +
      `📝 Kegiatan: ${activity}\n` +
      photoBadge +
      `📊 Tugas menunggu: ${waitingCount}\n\n` +
      `_Simulasi sedang diproses pada server lokal._`,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // SKENARIO 5: Command Cek Status
  // ----------------------------------------------------
  if (rawText.toUpperCase() === 'STATUS') {
    const counts = await reportQueue.getJobCounts('waiting', 'active', 'completed');
    await wahaService.sendMessage(
      from,
      `📊 *Status Sistem e-Kinerja Bot*\n` +
      `- Antrean Menunggu: ${counts.waiting}\n` +
      `- Sedang Diproses: ${counts.active}\n` +
      `- Tugas selesai: ${counts.completed}`,
      sessionName
    );
    return;
  }

  // ----------------------------------------------------
  // DEFAULT / MENU BANTUAN
  // ----------------------------------------------------
  await wahaService.sendMessage(
    from,
    `🤖 *Selamat datang di simulasi e-Kin*\n\n` +
    `Pilih perintah yang tersedia:\n\n` +
    `1️⃣ *Registrasi Akun:* \`DAFTAR#000000000000000001\`\n` +
    `2️⃣ *Isi Kinerja Terpandu:* Ketik *ABSEN*\n` +
    `3️⃣ *Lapor Langsung:* Ketik \`LAPOR <kegiatan>\`\n` +
    `4️⃣ *Titip Lapor Rekan (Pinjam HP):*\n` +
    `👉 Ketik: \`LAPOR#<ID_UJI_REKAN>#<kegiatan>\`\n` +
    `5️⃣ *Cek Profil & Status:* Ketik *PROFIL* atau *STATUS*\n`,
    sessionName
  );
});

const start = async () => {
  try {
    await initDbSchema();
    const port = Number(process.env.PORT) || 8080;
    const host = process.env.API_BIND_HOST || '0.0.0.0';
    await fastify.listen({ port, host });
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

if (require.main === module) {
  start();
}
