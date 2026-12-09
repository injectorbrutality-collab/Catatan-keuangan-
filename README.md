# CATAT UANG — Full-stack Cloudflare project

Aplikasi pencatat keuangan pribadi. Stack: React + TypeScript + Vite, Hono API, Cloudflare Workers, D1, R2, Drizzle.

## Fitur
- Registrasi/login email dan password (PBKDF2-SHA256, cookie sesi HttpOnly).
- Dashboard saldo, pemasukan, pengeluaran, transaksi terbaru.
- CRUD transaksi, dompet, kategori, anggaran, utang/piutang, target tabungan, dan transfer.
- Riwayat transfer, pembayaran utang, kontribusi tabungan.
- Laporan tren bulanan interaktif.
- Ekspor CSV, Excel kompatibel `.xls`, dan cetak ke PDF melalui dialog Print browser.
- Backup JSON per akun dan pemulihan backup dengan validasi kepemilikan data.
- Lampiran privat di Cloudflare R2 (batas 5 MB; JPEG/PNG/WebP/PDF).
- Header keamanan dasar dan pemeriksaan Origin untuk permintaan API.

## Prasyarat
- Node.js 20+
- Akun Cloudflare
- Wrangler CLI (sudah tercantum di devDependencies)

## Setup lokal
1. `npm install`
2. Buat database D1 bernama `catat-uang-db`, lalu sesuaikan `database_id` di `wrangler.jsonc`.
3. `npm run db:migrate:local`
4. Terminal pertama: `npm run dev:worker`
5. Terminal kedua: `npm run dev`
6. Buka alamat Vite yang ditampilkan (umumnya `http://localhost:5173`).

## Deploy Cloudflare
1. `npx wrangler login`
2. Buat database: `npx wrangler d1 create catat-uang-db`.
3. Salin `database_id` dari hasil perintah ke `wrangler.jsonc` menggantikan `GANTI_DENGAN_DATABASE_ID`.
4. Buat bucket R2: `npx wrangler r2 bucket create catat-uang-files`.
5. Pastikan binding `DB` dan `FILES` di `wrangler.jsonc` sesuai nama database dan bucket.
6. Jalankan migrasi: `npm run db:migrate:prod`.
7. Set `APP_ORIGIN` pada konfigurasi Worker ke origin domain produksi yang persis, misalnya `https://catatuang.domainmu.com`.
8. Deploy: `npm run deploy`.

Jangan deploy sebelum mengganti placeholder D1 dan menetapkan `APP_ORIGIN`. Jangan masukkan password, token, atau kredensial ke source control.

## Keamanan operasional sebelum dipakai publik
- Aktifkan Cloudflare Rate Limiting/WAF untuk `/api/auth/login` dan `/api/auth/register`; pembatasan per-isolate bukan pengganti rate limiting edge.
- Gunakan domain HTTPS. Cookie sesi `Secure` otomatis aktif saat HTTPS.
- Buat backup D1 berkala dan uji pemulihan pada database staging.
- Terapkan monitoring Worker, alarm error, dan kebijakan retensi backup.
- Uji alur restore dengan salinan data; restore mengganti data keuangan akun yang sedang login.
- Atur batas ukuran upload dan biaya R2 sesuai kebutuhan operasional.

## Ekspor dan backup
- CSV: `/api/reports/export.csv`
- Excel kompatibel `.xls`: `/api/reports/export.xls`
- Backup JSON privat: `/api/backup`
- Restore JSON: `/api/backup/restore` (hanya backup akun yang sama; membutuhkan konfirmasi pengguna di UI).
- PDF: gunakan tombol **Simpan PDF / Cetak**, lalu pilih **Save as PDF** pada dialog cetak browser.

## Pemeriksaan yang tersedia
- `npm run test:smoke` menjalankan pemeriksaan konfigurasi JSON, migrasi SQL di SQLite, tabel inti, dan keberadaan route/UI penting.
- `npm run typecheck` dan `npm run build` perlu dijalankan setelah `npm install` berhasil.

## Batas verifikasi paket ini
Pemeriksaan SQL dan smoke test statis berhasil di lingkungan pembuat ZIP. Instalasi dependency npm mengalami timeout sehingga typecheck, bundling Vite, simulasi Worker, pengujian API live, dan deploy ke akun Cloudflare belum dapat diverifikasi di sini. Karena itu paket ini adalah **release candidate untuk finalisasi deploy**, bukan klaim bahwa deployment produksi telah berhasil. Jalankan semua langkah verifikasi di atas sebelum dipakai dengan data nyata.
