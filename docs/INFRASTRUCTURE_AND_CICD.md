# Infrastruktur & CI/CD

Dokumen ini menjelaskan arsitektur infrastruktur cloud, konfigurasi lingkungan, penyimpanan berkas, integrasi webhook eksternal, dan alur pemeriksaan kualitas pada proyek **Workhub**.

---

## 1. Basis Data & Autentikasi (Supabase Cloud)

- Workhub menggunakan **Supabase Cloud** sebagai penyedia basis data PostgreSQL, autentikasi sesi (`@supabase/ssr`), dan penyimpanan objek (_Supabase Storage_) tanpa ketergantungan pada kontainer Docker lokal.
- Empat modul klien di `src/lib/supabase/` memisahkan konteks eksekusi:
  - `client.ts`: Klien peramban (`createBrowserClient`) untuk interaksi _client-side_.
  - `server.ts`: Klien server (`createServerClient` terikat pada `cookies()` Next.js) yang menghormati penuh kebijakan Row Level Security (RLS) pengguna aktif.
  - `admin.ts`: Klien administratif (`service_role`) khusus untuk operasi belakang layar yang telah memverifikasi otorisasi secara mandiri (seperti pencatatan commit dari webhook GitHub atau klaim undangan tim).
  - `middleware.ts`: Penyegar sesi otomatis pada setiap permintaan rute terproteksi, dilengkapi penanganan toleransi selisih waktu jam (_JWT clock skew tolerance_).

---

## 2. Variabel Lingkungan (`.env.local`)

Berikut daftar variabel lingkungan yang wajib dikonfigurasi pada lingkungan pengembangan maupun produksi:

| Variabel                               | Sifat            | Kegunaan                                                                                                 |
| :------------------------------------- | :--------------- | :------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`             | Publik           | URL endpoint proyek Supabase Cloud.                                                                      |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`        | Publik           | Kunci anonim publik Supabase untuk inisialisasi klien SSR.                                               |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Publik           | Kunci publikasi Supabase.                                                                                |
| `SUPABASE_SERVICE_ROLE_KEY`            | Rahasia (Server) | Kunci _service role_ untuk operasi admin dan webhook. Tidak boleh diekspos ke klien.                     |
| `NEXT_PUBLIC_SITE_URL`                 | Publik           | Origin Workhub untuk OAuth. Isi sebelum build, misalnya `http://localhost:3000` untuk dev.               |
| `GITHUB_CLIENT_ID`                     | Rahasia (Server) | Client ID aplikasi GitHub OAuth.                                                                         |
| `GITHUB_CLIENT_SECRET`                 | Rahasia (Server) | Client Secret aplikasi GitHub OAuth.                                                                     |
| `GITHUB_WEBHOOK_SECRET`                | Rahasia (Server) | Kunci rahasia bersama untuk memverifikasi tanda tangan `X-Hub-Signature-256` pada `/api/github-webhook`. |

---

### Konfigurasi image Docker opsional

Next.js menyertakan konfigurasi publik di bundel saat build. Perintah berikut mengambil URL dan kunci publik Supabase dari environment shell.

```sh
docker build -t workhub --build-arg NEXT_PUBLIC_SUPABASE_URL --build-arg NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY --build-arg NEXT_PUBLIC_SITE_URL .
```

Jika proyek memakai kunci anon, gunakan `NEXT_PUBLIC_SUPABASE_ANON_KEY` sebagai pengganti `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Pasok kredensial server seperti `SUPABASE_SERVICE_ROLE_KEY` melalui konfigurasi rahasia platform saat kontainer dijalankan. Untuk pengujian lokal, `docker run --env-file <file-runtime> -p 3000:3000 workhub` membaca berkas konfigurasi saat startup.

### Kuota AI, login, dan registrasi

Terapkan migrasi `20261203000000_shared_workhub_quota.sql` sebelum merilis aplikasi. Semua instance Next.js untuk satu lingkungan perlu memakai project Supabase dan service key yang sama. Penghitung memakai jendela 60 detik sejak permintaan pertama. Rotasi service key memulai penghitung baru.

- Setiap akun mendapat 10 permintaan AI per menit untuk chat, prediksi prioritas, dan pratinjau panduan. Kuota juga menghitung permintaan yang dijawab dari cache.
- Login dan registrasi masing-masing mendapat 20 percobaan per menit untuk satu alamat email. Jika kuota habis, API mengirim 429 dengan `Retry-After` dalam detik. Server Actions meneruskan waktu tunggu ke formulir. Jika penyimpanan kuota gagal, operasi yang memerlukannya memberi status 503.
- Biarkan `WORKHUB_TRUSTED_IP_HEADER` kosong pada lingkungan tanpa proxy terverifikasi. Kuota akun dan email tetap aktif. Untuk mengaktifkan batas tambahan per IP, pastikan origin hanya dapat dijangkau melalui proxy dan proxy **menimpa** satu header (`x-real-ip`, `x-forwarded-for`, atau `cf-connecting-ip`) dengan satu alamat IP. Isi variabel dengan nama header tersebut. Header yang hilang atau berisi daftar alamat pada mode ini menghasilkan 503. Batas per IP adalah 20 permintaan autentikasi, 60 permintaan API, dan 120 permintaan umum per menit. Pemeriksaan `/api/health` dikecualikan.

## 3. Supabase Storage (`task-attachments`)

- Lampiran berkas pada task disimpan di dalam bucket **`task-attachments`** (dikonfigurasi melalui migrasi `20261006120000_storage_attachments_bucket.sql`).
- Batas ukuran berkas maksimum adalah **5 MB** per unggahan (`MAX_FILE_SIZE` di `src/lib/constants.ts`).
- Tipe MIME yang diizinkan meliputi gambar (`jpeg`, `png`, `webp`, `svg`), dokumen PDF, Word (`.doc`, `.docx`), dan lembar sebar Excel (`.xls`, `.xlsx`).

---

## 4. Konfigurasi GitHub Webhook Multi-Repository

Untuk menghubungkan satu atau beberapa repositori GitHub ke Workhub:

1. Buka **Settings -> Webhooks -> Add webhook** pada repositori GitHub (atau pada level GitHub Organization jika ingin otomatis menangkap semua repositori di organisasi).
2. Isi **Payload URL** dengan `https://<domain-workhub>/api/github-webhook`.
3. Pilih **Content type**: `application/json`.
4. Isi **Secret** sesuai nilai `GITHUB_WEBHOOK_SECRET` di `.env.local`.
5. Pilih peristiwa **Just the `push` event** dan aktifkan webhook.
6. Di bagian **Development** pada detail task, isi nama branch dan repositori lengkap, misalnya `liv-lauflove/workhub`, URL GitHub, atau alamat SSH GitHub. Untuk task lama dengan repo kosong atau nama pendek, isi pemilik dan nama repo agar push berikutnya tercatat. Riwayat commit yang sudah tersimpan tetap dapat dibaca.

---

## 5. Penjaga Kualitas Kode & Pipeline CI/CD

### Pre-commit Guardrails (Husky & lint-staged)

Setiap kali pengembang menjalankan `git commit`, hook `.husky/pre-commit` secara otomatis menjalankan:

- `eslint --fix` dan `prettier --write` pada berkas kode (`.ts`, `.tsx`, `.js`, `.jsx`) yang di-_stage_.
- Pemformatan otomatis pada berkas `.json`, `.css`, dan `.md`.

### Pipeline GitHub Actions (Node 22.x & pnpm 12.3.4)

Seluruh workflow CI diselaraskan ke **Node.js 22.x** dan versi `pnpm` pada `package.json` (`packageManager: pnpm@12.3.4`), dengan prinsip izin minimum (`permissions: contents: read`), `persist-credentials: false`, batas waktu (`timeout-minutes`), serta pemisahan tegas dari PR fork:

- **`.github/workflows/ci.yml`** (`push` & `pull_request` ke `dev`/`master`): Menjalankan `pnpm install --frozen-lockfile`, `pnpm run lint`, dan `pnpm run build` menggunakan variabel dummy (tanpa secret produksi).
- **`.github/workflows/test.yml`** (`push` & `pull_request` ke `dev`/`master`): Menjalankan `pnpm run test:runner-guards`, `pnpm run test` (runner _fail-closed_ untuk seluruh 16 suite regresi keamanan implementasi nyata), dan `pnpm run test:security-coverage`.
- **`.github/workflows/security-verification.yml`** (`push`, `pull_request`, `workflow_dispatch`):
  - Job **`security-scan`** (aman untuk fork PR, tanpa secret): Menjalankan `pnpm run test:deps-security`, `pnpm audit --prod --audit-level=critical`, ringkasan advisory lengkap ke _Step Summary_, validasi manifest SQL (`node scripts/run-staging-sql-tests.mjs --check-only`), dan `pnpm run test:security-coverage`.
  - Job **`staging-db-verification`** (terisolasi pada GitHub Environment `staging`, **tidak berjalan pada `pull_request`/fork**, tidak memakai `pull_request_target`): Menjalankan 11 suite SQL `BEGIN; ... ROLLBACK;` terhadap `STAGING_SUPABASE_DB_URL` bila sudah dikonfigurasi, atau melapor `PENDING_STAGING_CONFIG` secara eksplisit saat masih pra-deployment.
- **`.github/workflows/docker.yml`**: Verifikasi konteks build Docker dan runtime saat konfigurasi Docker berubah.

Detail matriks cakupan pengujian, transparansi status pemindaian keamanan, dan daftar periksa aktivasi staging terdokumentasi di [`docs/SECURITY_CI_AND_VERIFICATION.md`](./SECURITY_CI_AND_VERIFICATION.md).

### Verifikasi Pra-Rilis & Skrip Pengujian

Sebelum menggabungkan Pull Request ke `dev` atau `master`, wajib lulus pemeriksaan berikut:

1. Jalankan `pnpm run test:runner-guards` dan `pnpm run test` (seluruh 16 suite regresi wajib lulus).
2. Jalankan `pnpm run test:security-coverage` dan `node scripts/run-staging-sql-tests.mjs --check-only`.
3. Jalankan `pnpm run lint` dan pastikan 0 errors.
4. Jalankan `pnpm run build` untuk memastikan seluruh halaman statis, rute dinamis, dan Server Actions terkompilasi bersih dengan Next.js Turbopack.
5. Gunakan endpoint `/api/health` untuk memantau ketersediaan layanan aplikasi setelah _deployment_.
