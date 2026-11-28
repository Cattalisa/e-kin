# e-Kin

e-Kin adalah prototipe asisten pelaporan kegiatan melalui WhatsApp. Staf mengetik uraian kegiatan, lalu bot memberi tahu saat laporan masuk antrean dan saat hasil simulasi tersimpan. Paket ini bisa dipasang di komputer dinas untuk demonstrasi internal dengan data fiktif.

**Status serah terima.** Versi ini menyediakan alur simulasi lokal. Integrasi dengan e-Kinerja BKN, SSO BKN, dan pengiriman laporan resmi masih memerlukan kerja lanjutan dan persetujuan pengelola sistem. Pelaporan resmi tetap dilakukan melalui portal instansi.

## Untuk pimpinan dan staf dinas

| Peran | Yang dilakukan |
| --- | --- |
| Pimpinan atau penanggung jawab uji | Menentukan tujuan uji, menunjuk operator, dan memilih peserta uji. |
| Operator dinas | Menyiapkan komputer, menautkan nomor WhatsApp khusus uji, dan memasukkan ID WhatsApp peserta yang diizinkan. |
| Peserta uji | Mengirim kegiatan fiktif melalui WhatsApp dan memeriksa konfirmasi hasil simulasi. |

Setelah operator menyatakan bot siap, kirim pesan berikut ke nomor uji dinas.

| Pesan | Yang terjadi |
| --- | --- |
| `DAFTAR#000000000000000001` | Mendaftarkan ID uji. Operator dapat memberi setiap peserta ID berbeda, misalnya dengan mengganti angka terakhir. |
| `LAPOR Simulasi pendataan alat pertanian` | Memasukkan kegiatan fiktif ke antrean. Tunggu konfirmasi kedua yang bertanda `MOCK LOCAL` atau `MOCK_SUCCESS`. |
| `ABSEN` | Memulai pengisian terpandu. Kirim uraian kegiatan fiktif setelah bot membalas. |
| `PROFIL` atau `STATUS` | Menampilkan profil peserta uji atau ringkasan antrean. |
| `BATAL` | Membatalkan pengisian terpandu yang masih menunggu jawaban. |

Gunakan ID dan uraian fiktif. Simpan kata sandi, OTP, NIP, dan dokumen kerja yang sebenarnya di luar percakapan uji. Konfirmasi `MOCK_SUCCESS` berarti laporan tersimpan di basis data simulasi dinas.

## Pemasangan untuk operator

Panduan ini memakai Windows dan PowerShell. Siapkan satu komputer operator dengan Docker Desktop aktif, koneksi internet untuk mengunduh komponen, serta nomor WhatsApp yang memang disiapkan untuk uji. Komputer perlu tetap menyala selama uji.

### 1. Siapkan konfigurasi dan jalankan layanan

Unduh repositori atau minta operator IT untuk mengkloningnya. Buka PowerShell di folder yang berisi `docker-compose.yml`, lalu jalankan:

```powershell
.\scripts\setup-config.ps1
docker compose up -d --build --wait
docker compose ps
```

Skrip membuat `.env` dengan kata sandi dan kunci acak khusus instalasi ini. Jika `.env` sudah ada, skrip mempertahankannya. Simpan berkas itu di komputer operator. Pemasangan pertama bisa memerlukan beberapa menit karena Docker mengunduh browser dan komponen lain.

Pastikan pemeriksaan kesehatan menampilkan `ok` di [halaman status e-Kin](http://127.0.0.1:8080/health). Bila port bentrok dengan aplikasi lain, ubah `WAHA_HOST_PORT` atau `API_HOST_PORT` di `.env`, jalankan kembali `docker compose up -d`, dan sesuaikan alamat lokal pada panduan ini.

### 2. Tautkan WhatsApp khusus uji

1. Buka [dasbor WAHA](http://127.0.0.1:3000/dashboard) di komputer operator. Gunakan `WAHA_DASHBOARD_USERNAME` dan `WAHA_DASHBOARD_PASSWORD` dari `.env`. Jika dasbor meminta API key, isikan `WAHA_API_KEY` dari berkas yang sama.
2. Buat dan jalankan sesi `default`. Di ponsel WhatsApp uji, buka **Perangkat tertaut**, pilih **Tautkan perangkat**, lalu pindai QR yang tampil di dasbor. Tunggu status sesi **WORKING**.
3. Pada konfigurasi sesi, tambahkan webhook dengan pengaturan di bawah. Webhook meneruskan pesan dari WAHA ke e-Kin. URL ini memakai nama layanan Docker.

| Pengaturan | Nilai |
| --- | --- |
| URL webhook | `http://api-ingress:8080/webhook/waha` |
| Peristiwa | `message` dan `message.any` |
| Nama header | `X-Waha-Webhook-Key` |
| Nilai header | Nilai `WAHA_WEBHOOK_SECRET` dari `.env` |

Untuk konfigurasi sesi dan pemindaian QR, lihat [panduan sesi WAHA](https://waha.devlike.pro/docs/how-to/sessions/).

### 3. Izinkan peserta dan lakukan uji pertama

1. Buka **Event Monitor** pada dasbor WAHA, lalu minta peserta mengirim pesan `Uji koneksi` ke nomor khusus uji.
2. Buka peristiwa `message` yang cocok dengan pesan tadi. Salin nilai `from` di dalam bagian `payload`. ID ini bisa berakhiran `@c.us` atau `@lid`. [Panduan pemantauan pesan WAHA](https://waha.devlike.pro/docs/how-to/receive-messages/).
3. Buka `.env` di editor lokal. Tempel ID lengkap setelah `WAHA_ALLOWED_RECIPIENT=`. Pisahkan beberapa ID dengan koma. Daftar kosong menonaktifkan pemrosesan dan pengiriman balasan.

Setelah menyunting daftar, jalankan `docker compose up -d` agar API dan worker membaca pengaturan baru. Minta satu peserta mengikuti `DAFTAR` dan `LAPOR` pada tabel di atas. Uji selesai ketika peserta menerima konfirmasi simpan dan operator melihat tugas selesai di [status antrean](http://127.0.0.1:8080/api/queue-status).

### 4. Operasi harian

| Keperluan | Tindakan operator |
| --- | --- |
| Memulai ulang | Aktifkan Docker Desktop, lalu jalankan `docker compose up -d`. |
| Menghentikan sementara | Jalankan `docker compose stop`. Data uji dan sesi WhatsApp tetap ada pada volume Docker. |
| Bot belum membalas | Cek status sesi, ID dari `payload.from`, URL, dan header webhook. Periksa `docker compose logs --tail 80 api-ingress playwright-worker`. |
| Menutup uji | Putuskan perangkat tertaut dari WhatsApp uji. Serahkan pengelolaan riwayat dan volume kepada operator sesuai aturan retensi instansi. |

## Catatan untuk tim IT

```mermaid
flowchart LR
  A[WhatsApp peserta] --> B[WAHA penerima pesan]
  B --> C[API e-Kin memeriksa pengirim]
  C --> D[Redis menyimpan antrean]
  D --> E[Worker Playwright menjalankan simulasi]
  E --> F[PostgreSQL menyimpan hasil]
  E --> B
  B --> A
```

- **Akses.** Dasbor WAHA dan API hanya dibuka pada `127.0.0.1`. Redis dan PostgreSQL berada di jaringan internal Docker. Webhook memerlukan kunci sendiri dan ID pengirim yang terdaftar. Volume WhatsApp memuat sesi aktif. Simpan volume dan `.env` di lingkungan dinas.
- **Data.** Simulasi menyimpan ID pengirim dan catatan kegiatan uji. Jika peserta mengirim foto, bot mendeteksi keberadaan lampiran. Versi ini belum memindahkan foto ke e-Kinerja BKN.
- **Pengujian kode.** Dari `backend`, jalankan `npm ci` lalu `npm test`. Suite memeriksa keamanan data antrean, izin pengirim WhatsApp, dan penyembunyian isi pesan di log.
- **Akses dari luar jaringan.** Pemasangan standar memakai akses lokal pada komputer operator. Kebutuhan akses jarak jauh dinas memerlukan pilihan infrastruktur dan persetujuan tim IT.

### Sebelum pemakaian operasional

Pengelola dinas perlu menyepakati akses resmi ke e-Kinerja BKN, jenis isian yang dapat dibantu, pemeriksaan oleh pegawai, dan pihak yang berwenang menyimpan laporan. Setelah itu, tim IT dapat menguji integrasi pada lingkungan yang diizinkan, menetapkan retensi dan pemulihan data, dan meminta persetujuan sebelum membuka layanan kepada pegawai.
