# Verifikasi Keamanan & Regresi Otorisasi CI (Issue #162 / Audit B08)

Dokumen ini menjelaskan desain runner pengujian _fail-closed_, cakupan regresi otorisasi implementasi nyata, isolasi workflow fork/secret, transparansi status pemindaian keamanan, serta daftar periksa aktivasi verifikasi basis data **staging** sebelum rilis produksi.

---

## 1. Prinsip Desain CI Keamanan

1. **Fail-Closed & Bebas Placeholder**
   - `package.json` (`"test": "node scripts/run-security-tests.mjs"`) tidak lagi memakai placeholder `"No tests specified yet"`.
   - `scripts/run-security-tests.mjs` memverifikasi keberadaan seluruh berkas suite pada manifest `REQUIRED_SECURITY_SUITES` sebelum eksekusi, berhenti segera (_fail-fast_) pada kode keluar non-nol atau sinyal error, dan menolak manifest kosong maupun suite yang terlewati.
   - `scripts/test-runner-guards.mjs` menguji perilaku runner itu sendiri (manifest kosong gagal, berkas hilang gagal, assertion gagal menghentikan eksekusi, dan placeholder `package.json` tidak boleh muncul kembali).
   - `scripts/check-security-coverage.mjs` memastikan tidak ada berkas `scripts/test-*.mjs` maupun `supabase/tests/*.test.sql` baru yang terlupakan di luar manifest wajib.

2. **Implementasi Nyata dengan Fixture Sintetis**
   - Seluruh suite regresi memuat dan memanggil handler/Server Action/helper asli aplikasi (`src/...`) menggunakan data sintetis di memori — **tidak pernah** mengakses basis data produksi, proyek Supabase aktif, atau penyedia AI/GitHub eksternal.

3. **Izin Minimum & Isolasi PR Fork**
   - Seluruh workflow (`ci.yml`, `test.yml`, `security-verification.yml`, `docker.yml`) menetapkan `permissions: contents: read`, `persist-credentials: false`, `timeout-minutes`, dan tidak pernah menggunakan `pull_request_target`.
   - PR dari fork hanya menjalankan job tanpa secret (`ci.yml`, `test.yml`, dan job `security-scan` di `security-verification.yml`).
   - Job `staging-db-verification` hanya berjalan pada `workflow_dispatch` atau `push` langsung ke repositori utama (`liv-lauflove/workhub`) di dalam GitHub Environment `staging`.

---

## 2. Matriks Cakupan Suite Regresi Aplikasi (16/16 Wajib di CI)

Dijalankan serentak via `pnpm run test`:

| #   | Suite ID                       | Berkas                                            | Issue Terkait         | Cakupan Otorisasi & Keamanan                                       |
| --- | :----------------------------- | :------------------------------------------------ | :-------------------- | :----------------------------------------------------------------- |
| 1   | `profile-permissions`          | `scripts/test-profile-permissions.mjs`            | #145                  | Mutasi role, tim, dan otorisasi profil pengguna                    |
| 2   | `task-kanban-checklist`        | `scripts/test-task-kanban-checklist.mjs`          | #146, #160            | Mutasi task, pindah kolom Kanban lintas proyek, dan checklist      |
| 3   | `workflow-actors`              | `scripts/test-workflow-actor-validation.mjs`      | #151                  | Validasi aktor QA reviewer & developer pada transisi status        |
| 4   | `task-attachments`             | `scripts/test-task-attachments-authorization.mjs` | #147                  | Otorisasi unggah/baca/hapus objek lampiran task                    |
| 5   | `atomic-invitation-claim`      | `scripts/test-atomic-invitation-claim.mjs`        | #148                  | Klaim undangan atomik dengan verifikasi email                      |
| 6   | `ai-cache-isolation`           | `scripts/test-ai-cache-isolation.mjs`             | #149, #153, #171      | Isolasi cache AI privat, SOP tim, dan kuota per akun               |
| 7   | `ai-scope`                     | `scripts/test-ai-scope-and-workload.mjs`          | #157                  | Pembatasan cakupan tim AI & minimisasi data workload               |
| 8   | `audit-log`                    | `scripts/test-audit-log-and-redaction.mjs`        | #158                  | Audit log server terpercaya & redaksi PII/secret di log            |
| 9   | `auth-rate-limit`              | `scripts/test-auth-rate-limit.mjs`                | #153                  | Validasi proxy IP terpercaya & pembatasan laju auth/middleware     |
| 10  | `github-oauth`                 | `scripts/test-github-oauth.mjs`                   | #152, #155            | Perlindungan token Vault OAuth & validasi origin redirect          |
| 11  | `dashboard-export-permissions` | `scripts/test-dashboard-export-permissions.mjs`   | #159                  | Otorisasi ekspor dashboard khusus leader                           |
| 12  | `dashboard-csv`                | `scripts/test-dashboard-csv.mjs`                  | #154                  | Netralisasi injeksi formula CSV                                    |
| 13  | `dashboard-workbook`           | `scripts/test-dashboard-workbook.mjs`             | #154                  | Pembuatan workbook Excel terformat                                 |
| 14  | `archive-authorization`        | `scripts/test-archive-authorization.mjs`          | #140, #162            | Otorisasi arsip/pulihkan milestone & proyek (implementasi nyata)   |
| 15  | `github-webhook-security`      | `scripts/test-github-webhook-security.mjs`        | #41, #133, #161, #162 | HMAC-SHA256, identitas lengkap repositori, dan deduplikasi commit  |
| 16  | `dependency-security`          | `scripts/test-dependency-security.mjs`            | #150                  | Versi patch Next.js/Zod, higienitas dependencies, & keterjangkauan |

---

## 3. Matriks Suite Verifikasi SQL Staging (11/11 Rollback-Safe)

Divalidasi manifest & keamanannya di setiap PR via `node scripts/run-staging-sql-tests.mjs --check-only`, dan dieksekusi terhadap basis data staging terisolasi via `pnpm run test:staging-sql`:

| #   | Suite ID                              | Berkas                                                        | Issue Terkait | Cakupan RLS / Trigger / RPC                      |
| --- | :------------------------------------ | :------------------------------------------------------------ | :------------ | :----------------------------------------------- |
| 1   | `activity-audit-log`                  | `supabase/tests/activity-audit-log.test.sql`                  | #158          | Imutabilitas dan insert terpercaya audit log     |
| 2   | `ai-cache-isolation`                  | `supabase/tests/ai-cache-isolation.test.sql`                  | #149          | Isolasi cache AI privat per pengguna             |
| 3   | `atomic-invitation-claim`             | `supabase/tests/atomic-invitation-claim.test.sql`             | #148          | RPC klaim undangan atomik terverifikasi email    |
| 4   | `github-oauth`                        | `supabase/tests/github-oauth.test.sql`                        | #152          | Proteksi secret token GitHub OAuth di Vault      |
| 5   | `member-task-creation-and-done-rules` | `supabase/tests/member-task-creation-and-done-rules.test.sql` | #146, #151    | Aturan pembuatan task member & transisi Done     |
| 6   | `profile-permissions`                 | `supabase/tests/profile-permissions.test.sql`                 | #145          | RLS/trigger proteksi perubahan role & tim profil |
| 7   | `task-attachments-authorization`      | `supabase/tests/task-attachments-authorization.test.sql`      | #147          | RLS tabel dan storage lampiran task              |
| 8   | `task-column-project`                 | `supabase/tests/task-column-project.test.sql`                 | #160          | Trigger integritas kolom Kanban lintas proyek    |
| 9   | `task-kanban-checklist-rls`           | `supabase/tests/task-kanban-checklist-rls.test.sql`           | #146          | RLS otorisasi task, Kanban, dan checklist        |
| 10  | `team-ai-knowledge`                   | `supabase/tests/team-ai-knowledge.test.sql`                   | #149, #171    | Isolasi pengetahuan SOP AI per tim               |
| 11  | `workhub-quota`                       | `supabase/tests/workhub-quota.test.sql`                       | #153          | Konsumsi & batas kuota AI per akun               |

### Guard Anti-Produksi (`scripts/run-staging-sql-tests.mjs`)

- Hanya membaca `STAGING_SUPABASE_DB_URL` (tidak pernah jatuh balik ke `DATABASE_URL` atau variabel produksi).
- Menolak berkas SQL yang tidak membungkus mutasi sintetis dengan `BEGIN; ... ROLLBACK;` atau mengandung `COMMIT;` tingkat atas.
- Memblokir eksekusi jika hostname mengandung `prod`/`production` (kecuali di-allowlist eksplisit via `STAGING_DB_ALLOWED_HOST`), jika tidak cocok dengan `STAGING_DB_ALLOWED_HOST`, atau jika cocok dengan `STAGING_DB_DENYLIST`.
- Jika `STAGING_SUPABASE_DB_URL` belum dikonfigurasi (tahap pra-deployment), runner mencetak `PENDING_STAGING_CONFIG` di log dan _GitHub Step Summary_ — **tidak pernah** melapor lulus (_PASSED_) palsu.

---

## 4. Transparansi Pemindaian Keamanan & Batasan

- **Kegagalan Historis Windows Codex Security:** Crash alat pemindai _Codex Security_ pada lingkungan Windows sebelumnya **tidak boleh dan tidak pernah ditafsirkan sebagai nol kerentanan**.
- **Baseline Pemindaian Berulang di CI Linux (`.github/workflows/security-verification.yml`):**
  1. `pnpm run test:deps-security`: Memastikan versi ter-patch (Next.js >= 16.4.1, Zod >= 4.6.6), nol perkakas dev di `dependencies` produksi, konsistensi `pnpm-lock.yaml`, dan nol kerentanan kritis.
  2. `pnpm audit --prod --audit-level=critical`: Gate _fail-closed_ untuk memastikan nol advisory kritis pada dependency runtime.
  3. Ringkasan advisory penuh (`pnpm audit --prod --json`) dicetak ke _GitHub Step Summary_ agar sisa advisory _build-time_ transisi (`source-map-js` via `next > postcss`, `postcss-selector-parser` via `@tailwindcss/typography`) tetap terlihat transparan sampai patch upstream tersedia.
  4. Seluruh 16 suite regresi implementasi nyata dijalankan pada setiap PR dan push.

---

## 5. Daftar Periksa Aktivasi Staging (Pra-Rilis Produksi)

Karena proyek saat ini masih pada tahap pengembangan lokal (belum dideploy ke Vercel + Supabase staging/produksi), verifikasi live SQL staging berstatus **`PENDING_STAGING_CONFIG`**. Sebelum rilis produksi pertama, lakukan langkah berikut:

1. Buat proyek Supabase **staging terisolasi** (terpisah penuh dari proyek produksi) dan terapkan seluruh migrasi di `supabase/migrations/`.
2. Di GitHub repository **Settings -> Environments**, buat environment bernama **`staging`** (opsional: batasi hanya branch `dev`/`master` atau aktifkan _Required reviewers_).
3. Tambahkan secret environment `STAGING_SUPABASE_DB_URL` berisi URI koneksi PostgreSQL staging khusus uji (dengan izin minimum untuk menjalankan `supabase/tests/*.test.sql`).
4. Tambahkan variabel environment `STAGING_DB_ALLOWED_HOST` berisi hostname persis proyek staging tersebut (misalnya `db.<staging-ref>.supabase.co`), dan opsional `STAGING_DB_DENYLIST` berisi reference/hostname produksi.
5. Jalankan workflow **Actions -> Security Verification -> Run workflow** dengan opsi `require_staging_db: true` dan pastikan seluruh **11/11** suite SQL staging lulus tanpa error.
