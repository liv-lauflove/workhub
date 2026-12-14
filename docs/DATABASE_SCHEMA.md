# Skema Basis Data & Row Level Security (RLS)

Basis data **Workhub** berjalan di atas **PostgreSQL (Supabase Cloud)** dan terdiri atas **21 tabel utama** yang dikelola melalui sistem migrasi berurutan di `supabase/migrations/`.

---

## 1. Entity Relationship Diagram (ERD)

```mermaid
erDiagram
    TEAMS ||--o{ PROFILES : "memiliki anggota"
    TEAMS ||--o{ PROJECTS : "menaungi proyek"
    TEAMS ||--o{ TEAM_INVITATIONS : "mengundang ke"
    TEAMS ||--o| CAPACITY_SETTINGS : "memiliki baseline"
    TEAMS ||--o{ AI_WARNINGS : "menerima peringatan"
    TEAMS ||--o{ AI_KNOWLEDGE_DOCUMENTS : "memiliki panduan AI"

    PROFILES ||--o{ MILESTONES : "membuat / PIC"
    PROFILES ||--o{ PROJECTS : "membuat / PIC"
    PROFILES ||--o{ TASKS : "membuat / dev / tester"
    PROFILES ||--o| GITHUB_INTEGRATIONS : "menautkan akun"
    PROFILES ||--o{ TASK_SUBTASKS : "menguji checklist"
    PROFILES ||--o{ TASK_COMMENTS : "menulis komentar"
    PROFILES ||--o{ TASK_ATTACHMENTS : "mengunggah berkas"
    PROFILES ||--o{ ACTIVITY_LOG : "melakukan aksi"
    PROFILES ||--o{ NOTIFICATIONS : "menerima notifikasi"
    PROFILES ||--o{ TEAM_INVITATIONS : "mengirim undangan"
    PROFILES ||--o{ AI_KNOWLEDGE_DOCUMENTS : "mengunggah draf"

    MILESTONES ||--o{ PROJECTS : "memuat proyek"

    PROJECTS ||--o{ BOARD_COLUMNS : "memiliki kolom"
    PROJECTS ||--o{ TASKS : "memuat task"

    BOARD_COLUMNS ||--o{ TASKS : "menampung kartu"

    TASKS ||--o{ TASK_SUBTASKS : "memiliki checklist QA"
    TASKS ||--o{ TASK_COMMENTS : "memiliki diskusi"
    TASKS ||--o{ TASK_ATTACHMENTS : "memiliki lampiran"
    TASKS ||--o{ ACTIVITY_LOG : "mencatat riwayat"
    TASKS ||--o{ GITHUB_COMMITS : "mencatat commit"
    TASKS ||--o{ NOTIFICATIONS : "memicu notifikasi"
    TASKS ||--o{ AI_SUGGESTION_OVERRIDES : "mencatat override AI"
    TASKS ||--o{ TASK_DEPENDENCIES : "bergantung pada"
    PRIORITY_LEVELS ||--o{ TASKS : "menentukan bobot"

    TEAMS {
        uuid id PK
        text name UK "min 2 karakter"
        timestamptz created_at
    }

    PROFILES {
        uuid id PK
        text full_name
        user_role role "leader | member"
        uuid team_id FK
        text position
        int capacity_points "default 40"
        text phone
        text github_username
        text avatar_url
        timestamptz created_at
    }

    TASKS {
        uuid id PK
        uuid project_id FK
        uuid column_id FK
        text title
        text description
        uuid assignee_id FK
        uuid developer_id FK
        uuid tester_id FK
        task_purpose purpose "development | testing | full_lifecycle"
        task_dev_status dev_status "todo | in_progress | dev_done"
        task_test_status test_status "pending | testing | passed | failed"
        text test_notes
        text priority FK "critical | high | medium | low"
        int base_points "default 20"
        task_origin origin "normal | cs_complaint"
        text origin_note
        text github_branch
        text github_repo
        date due_date
        uuid created_by FK
        timestamptz created_at
        timestamptz updated_at
    }

    TASK_SUBTASKS {
        uuid id PK
        uuid task_id FK
        text title
        boolean is_completed
        uuid tested_by FK
        timestamptz tested_at
        int sort_order
        timestamptz created_at
    }

    AI_KNOWLEDGE_DOCUMENTS {
        uuid id PK
        uuid team_id FK
        int version "positif, unik per tim"
        text title "1-160 karakter"
        text markdown "UTF-8, maks 64 KB"
        text status "draft | published | archived"
        uuid uploaded_by FK
        timestamptz created_at
        timestamptz published_at
    }
```

---

## 2. Daftar Tabel & Spesifikasi Domain

### A. Organisasi, Profil, & Kapasitas

1. **`teams`**: Menyimpan unit tim/squad organisasi (misal: `Aegis`, `Sentinel`, `Management`, serta tim baru yang dibuat secara dinamis oleh otoritas Management dengan batasan `CHECK (length(trim(name)) >= 2)`).
   - Tim **`Management`** (`id: e3333333-3333-3333-3333-333333333333`) berfungsi sebagai otoritas lintas-tim (Head of Tech / Executive) dan diproteksi agar namanya tidak dapat diubah atau dihapus.
2. **`profiles`**: Memperluas `auth.users` Supabase dengan atribut aplikasi: `full_name`, `role` (`leader` | `member`), `team_id`, `position` (jabatan teknis), `capacity_points` (kapasitas poin individu, default `40`), `phone`, `github_username`, dan `avatar_url`.
3. **`team_invitations`**: Menyimpan undangan anggota tim berbasis email dengan token unik, status (`pending`, `accepted`, `expired`, `revoked`), dan masa berlaku 7 hari.
4. **`priority_levels`**: Tabel referensi bobot prioritas untuk kalkulasi beban kerja (`critical = 4`, `high = 3`, `medium = 2`, `low = 1`).
5. **`capacity_settings`**: Menyimpan _baseline_ kapasitas poin standar per tim (`baseline_points`, default `20`).

### B. Hierarki Kerja (Milestone, Project, Kanban, Task)

6. **`milestones`**: Target strategis tingkat atas lintas tim. Memiliki `status` (`planned`, `in_progress`, `completed`, `at_risk`), `pic_id`, `start_date`, `target_date`, dan dukungan pengarsipan (`archived_at`).
7. **`projects`**: Proyek kerja yang menginduk pada satu `milestone_id` dan terikat ke satu `team_id`. Memiliki `status` (`planned`, `in_progress`, `completed`, `blocked`) dan `archived_at`.
8. **`board_columns`**: Kolom papan Kanban kustom per proyek (`position` terurut, misal: _To Do_, _In Progress_, _Review / QA_, _Done_).
9. **`tasks`**: Unit pekerjaan utama di papan Kanban. Mendukung:
   - **Dual-Assignee & Alur QA**: `developer_id`, `tester_id`, `purpose` (`development`, `testing`, `full_lifecycle`), `dev_status` (`todo`, `in_progress`, `dev_done`), `test_status` (`pending`, `testing`, `passed`, `failed`), dan `test_notes`.
   - **Pelacakan Komplain CS**: `origin` (`normal` | `cs_complaint`) dengan constraint wajib `origin_note` apabila berasal dari komplain CS.
   - Webhook mencatat commit jika nama branch dan identitas lengkap `owner/repo` cocok dengan konfigurasi task. Nilai `github_repo` kosong atau berupa nama pendek menunggu konfigurasi pemilik repo.
10. **`task_subtasks`**: Daftar periksa (_checklist_) pengujian per task yang mencatat status selesai (`is_completed`), penguji (`tested_by`), dan waktu pengujian (`tested_at`).
11. **`task_dependencies`**: Relasi ketergantungan antar-task (`task_id` menunggu `depends_on_task_id` selesai), dilengkapi constraint anti-self-dependency (`task_id <> depends_on_task_id`).
12. **`task_comments`**: Diskusi berulir pada halaman detail task.
13. **`task_attachments`**: Metadata lampiran berkas yang disimpan di bucket Supabase Storage `task-attachments` (batas ukuran 5 MB).
14. **`activity_log`**: Catatan audit otomatis dan _immutable_ (read-only bagi client Data API) untuk setiap perubahan 14 field penting pada task (`column_id`, `priority`, `assignee_id`, `developer_id`, `tester_id`, `dev_status`, `test_status`, `test_notes` [redacted metadata], `due_date`, `title`, `description`, `project_id`, `github_branch`, `github_repo`), dengan pembedaan eksplisit `actor_type` (`user` vs `system`).

### C. Integrasi GitHub, Notifikasi, & Kecerdasan Buatan (AI)

15. **`github_integrations`**: Menyimpan metadata tautan manual atau OAuth. Token OAuth berada di Supabase Vault dengan nama `workhub.github.<id integrasi>`. Server memverifikasi pemilik token sebelum menyimpan. Penghapusan integrasi juga menghapus rahasia Vault.
16. **`github_commits`**: Menyimpan riwayat commit GitHub yang disinkronkan melalui webhook push (`task_id`, `commit_sha`, `commit_message`, `author_username`, `committed_at`, `url`), dengan constraint unik `(task_id, commit_sha)` agar idempoten.
17. **`notifications`**: Notifikasi dalam aplikasi (_in-app_) untuk kejadian `task_assigned`, `comment_mention`, `due_soon`, `overdue`, dan `ai_warning`.
18. **`ai_query_cache`**, **`ai_warnings`**, & **`ai_suggestion_overrides`**:
    - `ai_query_cache`: Menyimpan cache prompt dan respons AI secara terisolasi per pemilik (`user_id`), scope tim (`team_id`), `cache_scope`, `provider`, `model`, `prompt_version`, serta _hash_ kanonik (`query_hash`) dengan TTL terbatas dan pembersihan kadaluwarsa. Untuk entri SOP (`cache_scope LIKE 'knowledge:%'`), visibilitas baca terikat pada status `published` dokumen sumber di `ai_knowledge_documents`.
    - `ai_warnings`: Peringatan risiko beban kerja dan kuartalan dari asisten AI.
    - `ai_suggestion_overrides`: Mencatat perbandingan saran prioritas/durasi dari AI dengan keputusan akhir yang dipilih oleh Leader.
19. **`ai_knowledge_documents`**: Menyimpan dokumen panduan SOP Markdown berversi per tim (`team_id`, `version`, `title`, `markdown`, `status`, `uploaded_by`, `created_at`, `published_at`) yang menjadi rujukan jawaban SOP asisten AI.
    - Dilengkapi batasan `version > 0`, `UNIQUE (team_id, version)`, panjang judul `1` hingga `160` karakter setelah `btrim`, ukuran `markdown` maksimal `65536` byte (64 KB) dan tidak kosong, status dalam `('draft', 'published', 'archived')` dengan default `'draft'`, serta syarat `published_at IS NOT NULL` saat `status = 'published'`.
    - Dua partial unique index menjaga konsistensi siklus hidup per tim: `ai_knowledge_one_published_per_team` (`(team_id) WHERE status = 'published'`) dan `ai_knowledge_one_draft_per_team` (`(team_id) WHERE status = 'draft'`).

---

## 3. Database Triggers Otomatis

| Nama Trigger                        | Tabel Target              | Fungsi & Perilaku                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :---------------------------------- | :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `on_auth_user_created`              | `auth.users`              | Menjalankan `public.handle_new_user()` untuk membuat baris `profiles` (`role = 'member'`, `team_id = NULL`) secara aman saat pengguna baru mendaftar. Klaim undangan hanya dijalankan jika email pengguna sudah terverifikasi (misalnya via OAuth).                                                                                                                                                                                                                                       |
| `on_auth_user_email_confirmed`      | `auth.users`              | Menjalankan `public.handle_user_email_confirmed()` (`AFTER UPDATE OF email_confirmed_at`) untuk mengklaim undangan tim secara atomik via `public.claim_team_invitation()` segera setelah pengguna menyelesaikan verifikasi email.                                                                                                                                                                                                                                                         |
| `before_task_write_guards`          | `public.tasks`            | Menjalankan `public.enforce_task_write_guards()` (`BEFORE INSERT OR UPDATE`) untuk menegakkan konsistensi kolom Kanban dengan project, memvalidasi keanggotaan tim assignee/developer/tester, membatasi perubahan field sensitif berdasarkan peran (Leader, Developer, Tester QA), serta memblokir kelulusan QA (`passed` / kolom `Done`) jika masih ada item `task_subtasks` yang belum selesai.                                                                                         |
| `trg_task_attachments_write_guards` | `public.task_attachments` | Menjalankan `public.before_task_attachment_write_guards()` (`BEFORE INSERT OR UPDATE OR DELETE`) untuk memvalidasi hak akses upload/delete lampiran, membatasi ukuran maksimal 5 MB, mencegah manipulasi path penyimpanan storage, dan menjaga sifat _immutable_ metadata berkas.                                                                                                                                                                                                         |
| `on_task_activity_updated`          | `public.tasks`            | Menjalankan `public.log_task_activity()` (`AFTER UPDATE`, `SECURITY DEFINER`, `search_path = ''`) untuk membandingkan nilai lama (`OLD`) dan nilai baru (`NEW`) pada 14 kolom utama dan workflow QA task (`developer_id`, `tester_id`, `dev_status`, `test_status`, `test_notes` teredaksi), membedakan actor pengguna (`actor_type = 'user'`) dan actor sistem (`actor_type = 'system'`, `actor_id = NULL`), serta menyisipkan riwayat perubahan ke `public.activity_log` secara atomik. |

---

## 4. Arsitektur Row Level Security (RLS)

Seluruh tabel di skema `public` mengaktifkan **Row Level Security (`ENABLE ROW LEVEL SECURITY`)** dengan prinsip berikut:

1. Seluruh kebijakan RLS menggunakan `(select auth.uid())` alih-alih `auth.uid()` langsung agar PostgreSQL mengevaluasi sesi satu kali per query (_initPlan_), bukan per baris.
2. Pengguna dengan peran `authenticated` dapat membaca direktori profil, tim, milestone, project, dan task untuk kebutuhan kolaborasi lintas fungsi, sementara `notifications` dan `github_integrations` dibatasi ketat hanya untuk pemilik data (`user_id = (select auth.uid())`).
3. Otorisasi mutasi (`INSERT / UPDATE / DELETE`) dibagi menjadi tiga tingkatan:
   - **Management Team**: Memiliki hak akses lintas-squad untuk membuat/mengedit tim baru, mengelola proyek, dan menugaskan anggota.
   - **Leader Squad**: Memiliki hak membuat/mengubah Milestone, Project pada timnya, mengundang anggota ke timnya, serta mengatur kolom Kanban.
   - **Member Squad**: Memiliki hak memperbarui status pengerjaan task, menambahkan komentar, mengunggah lampiran, mencentang subtask pengujian, dan menautkan branch/repository GitHub.
4. Endpoint mesin-ke-mesin seperti `/api/github-webhook` menggunakan `createAdminClient()` setelah memverifikasi tanda tangan kriptografis HMAC-SHA256.

### Mutasi profil dan pengelolaan anggota

- Self-service `profiles` memakai policy baris milik sendiri dan grant UPDATE hanya untuk `full_name`, `avatar_url`, `github_username`, `phone`, serta `position`. Client tidak memiliki hak INSERT profil atau UPDATE langsung pada `id`, `role`, `team_id`, `capacity_points`, dan `created_at`.
- Trigger Auth tetap membuat profil; penetapan `team_id` dilakukan oleh operasi server yang terotorisasi. Verifikasi email pada klaim undangan dilacak terpisah pada issue #148.
- `public.update_team_member(p_user_id uuid, p_team_id uuid, p_role user_role default null, p_capacity_points integer default null)` mengembalikan UUID anggota yang diperbarui. RPC ini memakai `auth.uid()`, memeriksa role leader dan tim target, serta mengizinkan leader Management berdasarkan ID tim sistem untuk mengelola lintas tim. Tidak ada parameter actor atau pemindahan tim pada RPC ini.
- RPC menolak target yang tidak ditemukan, kapasitas di luar 10–1000, dan perubahan kosong. Pemeriksaan leader terakhir saat menurunkan role sendiri dilakukan dalam transaksi yang mengunci tim.
- Pengenalan Management untuk otorisasi memakai `MANAGEMENT_TEAM_ID`, bukan nama tim yang dapat berubah. Function berjalan sebagai `SECURITY DEFINER` dengan `search_path` kosong dan hanya dapat dipanggil role `authenticated` setelah pemeriksaan izin di dalam function.

Regresi Server Action dijalankan dengan `pnpm run test:profile-permissions`. Matriks izin database terdapat pada `supabase/tests/profile-permissions.test.sql` dan dapat dijalankan pada project Supabase development/test yang sudah menerima migrasi:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/profile-permissions.test.sql
```

Tes database memakai identitas sintetis dan melakukan rollback terhadap seluruh fixture/helper. Kesalahan assertion menghasilkan error SQL, bukan status sukses tanpa pengujian.

### Mutasi task, kolom Kanban, dan checklist pengujian

- Fungsi helper otorisasi `public.is_project_leader(p_project_id uuid)`, `public.can_create_project_task(p_project_id uuid)`, `public.can_access_task_checklist(p_task_id uuid)`, dan `public.can_verify_task_checklist(p_task_id uuid)` berjalan sebagai `SECURITY DEFINER` dengan `search_path` kosong dan hanya dapat dieksekusi oleh `authenticated` serta `service_role`.
- **`public.board_columns`**: Hak `SELECT` tetap terbuka bagi `authenticated` untuk visibilitas lintas tim, sedangkan `INSERT`, `UPDATE (name, position, is_default)`, dan `DELETE` dibatasi hanya untuk Leader tim pemilik project atau Leader Tim Management (`public.is_project_leader(project_id)`).
- **`public.tasks`**:
  - `INSERT` diizinkan untuk anggota tim pemilik project atau Tim Management (`public.can_create_project_task(project_id)`), dengan kewajiban `created_by = (select auth.uid())` dan `column_id` milik `project_id` yang sama. Anggota lintas tim tetap diblokir.
  - `DELETE` hanya diizinkan untuk Leader project (`public.is_project_leader(project_id)`).
  - `UPDATE` (termasuk drag-and-drop antar kolom Kanban) diizinkan untuk Leader project atau pihak yang ditugaskan pada task tersebut (`assignee_id`, `developer_id`, `tester_id`). Anggota tim lain yang tidak ditugaskan dilarang memindahkan atau mengedit task. Kolom identitas (`id`, `project_id`, `created_by`, `created_at`) tidak dapat diubah oleh client.
  - Trigger `before_task_write_guards` (`public.enforce_task_write_guards()`):
    - Memastikan `assignee_id`, `developer_id`, dan `tester_id` berasal dari tim project atau Tim Management.
    - Melarang non-leader mengubah penugasan utama atau metadata prioritas (`assignee_id`, `developer_id`, `priority`, `base_points`, `origin`, `due_date`, `purpose`).
    - Melarang siapa pun memindahkan task ke kolom **Done / Selesai** sebelum pengerjaan development tuntas (`dev_status = 'dev_done'`) dan lulus review pengujian QA (`test_status = 'passed'`).
    - Mewajibkan seluruh item `task_subtasks` selesai (`is_completed = true`) sebelum task dinyatakan `passed` atau dipindahkan ke kolom Done.
- **`public.task_subtasks`**:
  - Penambahan item baru (`is_completed = false`) dan penghapusan item yang belum dicentang dapat dilakukan oleh Leader project, Developer, atau Tester yang ditugaskan (`public.can_access_task_checklist(task_id)`).
  - Verifikasi/pencetakan checklist (`UPDATE` `is_completed`, `tested_by`, `tested_at`) dan penghapusan item yang sudah terverifikasi hanya dapat dilakukan oleh Tester QA yang ditugaskan atau Leader project (`public.can_verify_task_checklist(task_id)`), dengan validasi `tested_by = (select auth.uid())`.

Regresi Server Action dijalankan dengan `pnpm run test:task-kanban-checklist`, sedangkan verifikasi langsung di database dilakukan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/member-task-creation-and-done-rules.test.sql
```

#### Pemeriksaan data sebelum migrasi Kanban #160

Sebelum menerapkan `20261211000000_task_column_project_fk.sql`, jalankan kueri baca ini dengan akun migrasi agar seluruh task dalam database diperiksa.

```sql
select t.id as task_id, t.project_id as task_project_id, t.column_id, c.project_id as column_project_id
from public.tasks t
left join public.board_columns c on c.id = t.column_id
where t.project_id is null or c.id is null or c.project_id <> t.project_id;
```

Hasil kosong berarti semua pasangan valid. Jika ada baris, tunda migrasi dan konfirmasikan project serta kolom tujuan dengan pemilik board. Catat ID dan posisi lama setiap task. Siapkan koreksi terpisah untuk ID yang sudah disepakati, pertahankan ID task beserta riwayatnya, lalu ulangi pemeriksaan. Task lama dengan project kosong perlu penanganan khusus karena trigger melindungi perubahan `tasks.project_id`.

Migrasi mewajibkan `tasks.project_id` dan menghubungkan pasangan `tasks(column_id, project_id)` ke `board_columns(id, project_id)` melalui satu foreign key. PostgreSQL memvalidasi seluruh baris dan menolak perubahan yang akan memisahkan task dari kolom project-nya, termasuk saat dua transaksi berjalan bersamaan. Nama relasi `tasks_column_id_fkey` tetap tersedia untuk pembacaan board, detail task, dan workload.

Setelah migrasi, jalankan kedua tes berikut di **Supabase dev/test**. Tes SQL menggunakan transaksi rollback. Tes Data API membutuhkan `.env.local` untuk project dev/test yang sama dengan Supabase CLI. Tes ini membuat akun dan board sintetis, menguji dua permintaan bersamaan, memeriksa poin workload, lalu membersihkan data uji.

```sh
pnpm exec supabase db query --linked --file supabase/tests/task-column-project.test.sql
node --env-file=.env.local scripts/verify-task-column-project.mjs
```

### Otorisasi lampiran task dan objek storage (Issue #147)

- Fungsi helper otorisasi `public.can_view_task_attachment(target_task_id uuid)`, `public.can_upload_task_attachment(target_task_id uuid)`, dan `public.can_delete_task_attachment(target_attachment_id uuid)` berjalan sebagai `SECURITY DEFINER` dengan `search_path = public`.
- **`public.task_attachments`**:
  - `SELECT`: Diizinkan untuk anggota tim project, Tim Management, pihak yang ditugaskan pada task (`assignee_id`, `developer_id`, `tester_id`), atau pengunggah lampiran (`uploaded_by = (select auth.uid())`). Anggota lintas-squad dilarang melihat daftar lampiran task privat.
  - `INSERT`: Diizinkan bagi anggota tim project, Tim Management, atau pihak yang ditugaskan pada task, dengan kewajiban `uploaded_by = (select auth.uid())`.
  - `UPDATE`: Dibatasi oleh trigger `trg_task_attachments_write_guards` yang menegakkan sifat _immutable_ (field `task_id`, `file_url`, dan `uploaded_by` dilarang diubah setelah dicatat).
  - `DELETE`: Hanya diizinkan bagi pengunggah asli (`uploaded_by = (select auth.uid())`), Leader tim pemilik project, atau Tim Management. Anggota tim lain yang bukan pengunggah dilarang menghapus berkas.
  - Trigger `trg_task_attachments_write_guards` (`public.before_task_attachment_write_guards()`):
    - Memvalidasi keberadaan task dan hak akses actor.
    - Menegakkan batas ukuran maksimum berkas sebesar 5 MB (`file_size <= 5242880`).
    - Menegakkan isolasi path penyimpanan agar selalu berformat `tasks/<task_id>/<file>` dan mencegah manipulasi path lintas-task.
- **`storage.objects` (Bucket `attachments`)**:
  - Akses baca dan download dibatasi hanya bagi pemilik berkas atau pengguna yang terotorisasi melihat task terkait melalui keterkaitan metadata `task_attachments`.
  - Penghapusan objek storage pada Server Action `deleteTaskAttachmentAction` mengambil path langsung dari database (_single source of truth_) dan mengabaikan manipulasi path yang dikirimkan oleh client.
  - Pembuatan signed URL pada `getAttachmentSignedUrlAction` mewajibkan lookup record database dan otorisasi hak baca task sebelum menghasilkan URL bertanda tangan.

Regresi Server Action dijalankan dengan `pnpm run test:task-attachments`, sedangkan verifikasi langsung di database dilakukan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/task-attachments-authorization.test.sql
```

### Klaim undangan tim dan penegakan verifikasi email (Issue #148)

- Fungsi keamanan atomik `public.claim_team_invitation(p_user_id uuid, p_email text)` berjalan sebagai `SECURITY DEFINER` dengan `search_path = public`:
  - Memvalidasi kepemilikan sesi (`auth.uid() = p_user_id` bila pemanggil terautentikasi).
  - Memverifikasi bahwa email pengguna telah terkonfirmasi (`email_confirmed_at IS NOT NULL` pada `auth.users`). Pengguna dengan email belum terverifikasi ditolak dan tidak dapat mengklaim undangan maupun memperoleh `team_id` / peran squad.
  - Memastikan keselarasan email terdaftar dengan parameter target menggunakan normalisasi huruf kecil dan pembersihan spasi (`lower(trim(email))`).
  - Mengunci baris `public.profiles` (`FOR UPDATE`) dan memastikan pengguna belum memiliki tim (`team_id IS NULL`).
  - Mencari dan mengunci undangan aktif (`FOR UPDATE` pada `public.team_invitations`) berstatus `pending` dan belum kedaluwarsa (`expires_at > now()`).
  - Memperbarui `profiles.team_id` dan `profiles.role` serta menandai undangan sebagai `accepted` dalam satu transaksi terisolasi tanpa celah _race condition_.
- **Pembaruan Trigger**:
  - `on_auth_user_created` (`auth.users`): Selalu menginisialisasi profil pengguna dengan `role = 'member'` dan `team_id = NULL`. Jika akun baru mendaftar dengan email yang sudah terverifikasi (misalnya penyedia OAuth seperti GitHub atau Google), trigger langsung memanggil `claim_team_invitation`.
  - `on_auth_user_email_confirmed` (`auth.users`): Menjalankan `public.handle_user_email_confirmed()` saat kolom `email_confirmed_at` berubah dari `NULL` menjadi bertanda waktu verifikasi, sehingga undangan pending otomatis diklaim saat verifikasi email tuntas.
- **Pemeriksaan Undangan Kedaluwarsa pada Aksi Tim**:
  - `inviteTeamMember` pada `src/features/team/actions/team.actions.ts` mendeteksi undangan pending yang telah kedaluwarsa (`expires_at <= now()`), menandainya sebagai `expired`, dan mengizinkan pengiriman undangan baru tanpa memblokir email selamanya.
  - Alur login (`src/features/auth/actions/auth.actions.ts`) memanggil RPC atomik `claim_team_invitation` secara kondisional hanya bila `email_confirmed_at` pengguna tidak bernilai null.

Regresi Server Action dan offline suite dijalankan dengan `pnpm run test:atomic-invitation-claim`, sedangkan verifikasi langsung di database dilakukan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/atomic-invitation-claim.test.sql
```

### Isolasi cache AI privat dan makna kunci query (Issue #149)

- **`public.ai_query_cache`**:
  - Menyimpan kepemilikan eksplisit (`user_id` wajib merujuk ke `public.profiles(id)` dengan `ON DELETE CASCADE`, `team_id` merujuk ke `public.teams(id)`), `cache_scope`, `provider`, `model`, `prompt_version`, serta TTL wajib `expires_at` dengan batas retensi maksimum 7 hari (`chk_ai_query_cache_ttl_bounded`).
  - Migrasi membersihkan seluruh baris cache lama tanpa pemilik agar riwayat prompt privat terdahulu tidak tetap terbaca lewat Data API.
  - Hak akses tabel mencabut seluruh `INSERT / UPDATE / DELETE` dari `public`, `anon`, dan `authenticated` (hanya `SELECT` untuk `authenticated` dan tulis/bersih melalui `service_role`).
  - Kebijakan RLS `ai_query_cache_select_own` membatasi pembacaan Data API hanya untuk pemilik baris (`user_id = (select auth.uid())`) dan entri yang belum kedaluwarsa (`expires_at > now()`), serta diperluas pada Issue #171 agar entri `cache_scope LIKE 'knowledge:%'` hanya dapat dibaca selama dokumen panduan sumbernya masih berstatus `published`.
- **Normalisasi & Kunci Kanonik (`src/features/ai/queries/ai-cache.queries.ts` & `src/features/ai/lib/ai-chat-service.ts`)**:
  - `normalizeQueryText` melakukan normalisasi Unicode NFKC, pemangkasan spasi ganda, dan konversi huruf kecil **tanpa** menghapus operator matematika (`+`, `-`, `*`, `/`, `=`, `<`, `>`), negasi, simbol pemrograman, atau tanda baca penting.
  - `generateQueryHash` memakai serialisasi tuple JSON kanonik yang mengikat `userId`, `teamId`, `scope`, `provider`, `model`, `promptVersion`, `contextDigest`, dan prompt ter-normalisasi sehingga bebas tabrakan delimiter.
  - Ketiga entry point chat AI (`/api/ai/chat`, `/api/ai-chat`, dan `sendAiChatMessageAction`) serta `predictTaskPriorityAction` menggunakan orkestrasi seragam: menurunkan `userName`, `userRole`, dan `teamName`/`teamId` dari database di server (mengabaikan spoofing konteks client), melewati cache untuk kueri beban kerja real-time, membatasi TTL maksimal 24 jam, dan membersihkan entri kedaluwarsa.

Regresi unit dan handler dijalankan dengan `pnpm run test:ai-cache-isolation`, sedangkan verifikasi langsung di database dilakukan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/ai-cache-isolation.test.sql
```

### Panduan pengetahuan AI per tim dan kopling visibilitas cache (Issue #171)

- **`public.ai_knowledge_documents`**:
  - Menyimpan revisi dokumen panduan SOP Markdown per tim (`team_id REFERENCES public.teams(id) ON DELETE CASCADE`, `uploaded_by REFERENCES public.profiles(id) ON DELETE SET NULL`).
  - Batasan integritas: `version > 0`, `UNIQUE (team_id, version)`, `char_length(btrim(title)) BETWEEN 1 AND 160`, `octet_length(markdown) <= 65536 AND btrim(markdown) <> ''`, `status IN ('draft', 'published', 'archived')` dengan default `'draft'`, dan `CHECK (status <> 'published' OR published_at IS NOT NULL)`.
  - Partial unique indexes:
    - `ai_knowledge_one_published_per_team` pada `(team_id) WHERE status = 'published'` memastikan maksimal satu panduan aktif terbit untuk setiap tim.
    - `ai_knowledge_one_draft_per_team` pada `(team_id) WHERE status = 'draft'` memastikan maksimal satu draf aktif untuk setiap tim.
  - Hak akses tabel: RLS aktif (`ENABLE ROW LEVEL SECURITY`); seluruh hak dicabut dari `public`, `anon`, dan `authenticated`, lalu hanya `SELECT` diberikan kepada `authenticated`. Tidak ada hak `INSERT`, `UPDATE`, atau `DELETE` langsung dari client; seluruh penulisan wajib melewati RPC.
- **Fungsi helper & Kebijakan RLS `ai_knowledge_read`**:
  - `public.can_manage_ai_knowledge()` (`STABLE`, `SECURITY DEFINER`, `search_path = ''`, `EXECUTE` hanya untuk `authenticated`) memverifikasi bahwa sesi aktif memiliki `role = 'leader'` pada tim sistem Management (`team_id = 'e3333333-3333-3333-3333-333333333333'`).
  - Kebijakan `ai_knowledge_read` (`FOR SELECT TO authenticated`) mengizinkan pembacaan apabila `(select public.can_manage_ai_knowledge())` bernilai benar (akses baca seluruh status `draft`, `published`, dan `archived` lintas tim bagi Leader Management), atau apabila `status = 'published'` dan pengguna adalah `role = 'leader'` pada `team_id` dokumen tersebut. Member (termasuk Member Management pada fase pilot) dan leader dari tim lain tidak memperoleh akses baca, dan leader tim non-Management tidak dapat membaca draf maupun versi `archived`.
- **Kopling Kebijakan Cache (`ai_query_cache_select_own`)**:
  - Kebijakan `ai_query_cache_select_own` pada `public.ai_query_cache` mewajibkan `user_id = (select auth.uid())` dan `expires_at > now()`, ditambah syarat bahwa entri dengan `cache_scope LIKE 'knowledge:%'` hanya dapat dibaca jika terdapat baris pada `public.ai_knowledge_documents d` dengan `'knowledge:' || d.id::text = ai_query_cache.cache_scope`, `d.team_id = ai_query_cache.team_id`, dan `d.status = 'published'`.
  - Ketika panduan diganti versi baru atau ditarik (`archived`), jawaban SOP ter-cache yang berasal dari dokumen lama otomatis kehilangan visibilitas baca lewat Data API.
- **RPC Manajemen Draf & Siklus Hidup (`SECURITY DEFINER`, `search_path = ''`)**:
  - `public.create_ai_knowledge_draft(p_team_id uuid, p_title text, p_markdown text)` mengembalikan `uuid`:
    - Memeriksa `public.can_manage_ai_knowledge()` dan menolak pemanggil tidak berwenang dengan SQLSTATE `42501`.
    - Mengunci baris tim target pada `public.teams` (`FOR UPDATE`) untuk menserialisasi kenaikan nomor versi secara aman dari _race condition_; jika tim tidak ditemukan, menolak dengan SQLSTATE `P0002`.
    - Mengarsipkan draf aktif sebelumnya untuk tim tersebut (`status = 'archived'`), lalu menyisipkan draf baru dengan `version = coalesce(max(version), 0) + 1`, `btrim(p_title)`, `p_markdown`, dan `uploaded_by = auth.uid()`.
  - `public.set_ai_knowledge_document_state(p_id uuid, p_action text)` mengembalikan `void`:
    - Memeriksa `public.can_manage_ai_knowledge()` (tolak `42501` jika tidak berwenang), mengunci baris tim pemilik dokumen (`FOR UPDATE`), dan memuat baris target secara ketat (`SELECT ... INTO STRICT`).
    - Aksi `'publish'`: memastikan `status = 'draft'`, tidak ada versi lebih baru untuk tim yang sama yang sudah memiliki `published_at IS NOT NULL`, serta `markdown` memiliki minimal satu heading Markdown (`(?m)^ {0,3}#{1,6}[[:blank:]]+[^[:space:]]`) (tolak dengan SQLSTATE `22023` bila tidak terpenuhi). Mengarsipkan dokumen `published` sebelumnya pada tim tersebut lalu mengubah target menjadi `status = 'published'` dan `published_at = now()`.
    - Aksi `'withdraw'`: memastikan `status = 'published'` (tolak dengan `22023` bila bukan), lalu mengubah `status = 'archived'`.
    - Aksi lain ditolak dengan SQLSTATE `22023`.
  - Hak `EXECUTE` pada `create_ai_knowledge_draft` dan `set_ai_knowledge_document_state` dicabut dari `public` dan `anon`, serta hanya diberikan kepada `authenticated`.

Regresi unit dan alur pengetahuan AI dijalankan bersama `pnpm run test:ai-cache-isolation`, sedangkan verifikasi langsung di database dijalankan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/team-ai-knowledge.test.sql
```

### Audit log tepercaya dan pelacakan perubahan workflow QA (Issue #158)

- **`public.activity_log`**:
  - Kolom `actor_id` bersifat nullable dan dilengkapi kolom `actor_type text NOT NULL DEFAULT 'user'` (`CHECK (actor_type IN ('user', 'system'))`) beserta constraint konsistensi `chk_activity_log_actor_consistency` (`(actor_type = 'user' AND actor_id IS NOT NULL) OR (actor_type = 'system' AND actor_id IS NULL)`).
  - Policy `activity_log_insert_own_actor` telah dihapus; seluruh hak `INSERT / UPDATE / DELETE` dicabut dari `public`, `anon`, dan `authenticated`. Client terautentikasi hanya memiliki hak `SELECT` (read-only), sehingga pemalsuan audit melalui Data API diblokir.
- **Trigger `on_task_activity_updated` (`public.log_task_activity()`)**:
  - Berjalan sebagai `SECURITY DEFINER` dengan `search_path = ''`, hak `EXECUTE` dicabut dari seluruh role client, dan berjalan dalam transaksi yang sama dengan `UPDATE public.tasks` (bila mutasi dibatalkan/rollback, tidak ada baris audit tersisa).
  - Membedakan actor pengguna (`auth.uid()` valid di `public.profiles` -> `actor_type = 'user'`, `actor_id = auth.uid()`) dari operasi backend/sistem (`actor_type = 'system'`, `actor_id = NULL`) tanpa pernah memalsukan identitas pembuat task (`created_by`).
  - Mencatat 14 field termasuk 5 field workflow QA: `developer_id`, `tester_id`, `dev_status`, `test_status`, dan `test_notes` (untuk `test_notes` hanya mencatat metadata keberadaan & jumlah karakter seperti `'present (N chars)'` agar token/PII tidak ikut tergandakan ke tabel audit).

Regresi redaksi log server dan kontrak migrasi dijalankan dengan `pnpm run test:audit-log`, sedangkan verifikasi trigger/RLS langsung di database dilakukan melalui:

```powershell
pnpm exec supabase db query --linked --file supabase/tests/activity-audit-log.test.sql
```
