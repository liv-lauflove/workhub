# Audit Log Tepercaya (`activity_log`), Workflow QA, & Redaksi Log Server

Dokumen ini menjelaskan penguatan integritas jejak audit perubahan task dan kebijakan minimisasi/redaksi log server sebagai tindak lanjut **Issue #158** (**Referensi Audit: S13**).

---

## 1. Integritas & Imutabilitas `public.activity_log`

1. **Penutupan Jalur Pemalsuan Data API**:
   - Policy lama `activity_log_insert_own_actor` dihapus dan seluruh hak `INSERT`, `UPDATE`, serta `DELETE` pada `public.activity_log` dicabut dari `public`, `anon`, dan `authenticated` (`supabase/migrations/20261209000000_trusted_activity_audit_log.sql`).
   - Role `authenticated` hanya memegang hak `SELECT` (read-only); penulisan audit sah hanya terjadi melalui trigger `AFTER UPDATE` pada `public.tasks` (`public.log_task_activity()`).
2. **Atomisitas & Keamanan Rollback**:
   - Karena `on_task_activity_updated` berjalan sebagai `AFTER UPDATE` di dalam transaksi mutasi task yang sama, setiap kegagalan validasi (`before_task_write_guards`) atau rollback transaksi otomatis membatalkan penulisan baris `activity_log`.
3. **Pembedaan Actor Pengguna vs Actor Sistem**:
   - `activity_log.actor_type` (`'user'` | `'system'`) dan `chk_activity_log_actor_consistency` menjamin:
     - Mutasi oleh sesi pengguna terautentikasi (`auth.uid()` ada di `public.profiles`) dicatat sebagai `actor_type = 'user'` dan `actor_id = auth.uid()`.
     - Mutasi backend/sistem (`service_role` atau sesi tanpa `auth.uid()`) dicatat sebagai `actor_type = 'system'` dan `actor_id = NULL` — **tidak pernah lagi memalsukan identitas `created_by`**.
   - Pada UI timeline (`src/features/tasks/components/task-activity-timeline.tsx`), baris `actor_type = 'system'` ditampilkan konsisten sebagai **`Sistem Workhub`** dengan lencana `Sistem`.

---

## 2. Cakupan Field Workflow QA (14 Field Terlacak)

Trigger `public.log_task_activity()` mencatat perubahan hanya saat `OLD.<field> IS DISTINCT FROM NEW.<field>` (mencegah duplikasi pada no-op update) untuk:

- **Field inti task**: `column_id`, `priority`, `assignee_id`, `due_date`, `title`, `description`, `project_id`, `github_branch`, `github_repo`.
- **Field workflow QA (baru di #158)**:
  - `developer_id`
  - `tester_id`
  - `dev_status`
  - `test_status`
  - `test_notes` — dicatat dalam bentuk metadata non-sensitif (`null` atau `'present (<N> chars)'`) agar isi catatan mentah (yang berpotensi memuat cuplikan token/PII) tidak tergandakan ke tabel audit.

---

## 3. Redaksi & Minimisasi Log Server/Client

Modul `src/lib/log-sanitizer.ts` menyediakan helper:

- `redactEmail()`: menyamarkan bagian lokal email (`a***@domain.com`).
- `redactSensitiveText()`: menyensor token GitHub (`gho_`, `ghp_`, `github_pat_`), header `Bearer`, token JWT (`eyJ...`), dan alamat email di dalam pesan error teks bebas.
- `sanitizeLogPayload()`: menyensor key sensitif (`token`, `secret`, `password`, `authorization`, `cookie`, `phone`, `full_name`, `avatar_url`, `github_username`, `session`, dll.) secara rekursif dengan perlindungan referensi melingkar.
- `summarizeInvitationForLog()`: hanya menghasilkan ringkasan non-PII `{ invitationId, teamId, role, status, actorId }`.

Perubahan pada jalur undangan tim:

- `inviteTeamMember` (`src/features/team/actions/team.actions.ts`) tidak lagi mencetak `rawData` (email mentah), objek `profile` penuh, maupun `insertedData` (yang memuat `token` undangan rahasia), serta hanya mengambil `.select('id')` saat menyisipkan `team_invitations`.
- `InviteModal` (`src/features/team/components/invite-modal.tsx`) tidak lagi memanggil `console.log` terhadap data form undangan maupun respons action.

---

## 4. Verifikasi Otomatis & Checklist Staging

### A. Pengujian Lokal & CI

```powershell
pnpm run test:audit-log
pnpm run test:atomic-invitation-claim
pnpm run lint
pnpm run build
```

### B. Verifikasi Trigger, RLS, & Rollback di Database Supabase (Development / Staging)

Setelah menerapkan migrasi `20261209000000_trusted_activity_audit_log.sql`, jalankan suite SQL sintetis (seluruh fixture otomatis di-`rollback`):

```powershell
pnpm exec supabase db push
pnpm exec supabase db query --linked --file supabase/tests/activity-audit-log.test.sql
```

Checklist bukti verifikasi staging:

1. `authenticated` gagal (`insufficient_privilege`) saat mencoba `INSERT`, `UPDATE`, atau `DELETE` langsung ke `public.activity_log`.
2. Perubahan `developer_id`, `tester_id`, `dev_status`, `test_status`, dan `test_notes` oleh user terautentikasi menghasilkan tepat 1 baris per field berubah dengan `actor_type = 'user'`, `actor_id = auth.uid()`, dan tanpa konten mentah `test_notes`.
3. Perubahan task oleh `service_role` menghasilkan `actor_type = 'system'` dan `actor_id IS NULL` (bukan `created_by`).
4. Mutasi task yang di-rollback tidak meninggalkan baris di `public.activity_log`.
5. Log server saat memanggil `inviteTeamMember` di staging tidak memuat token undangan, OAuth token, email mentah, atau objek profil lengkap.
