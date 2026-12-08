# Otorisasi Cakupan Tim AI & Minimisasi Data Workload ke Model

Dokumen ini menetapkan matriks akses AI lintas tim, kebijakan minimisasi data yang dikirim ke penyedia LLM eksternal, penyelarasan dengan isolasi cache (#149), dan prosedur verifikasi staging sebagai tindak lanjut **Issue #157** (**Referensi Audit: S12**).

---

## 1. Matriks Akses AI & Workload (Server-Derived)

Identitas (`user.id`), peran (`profiles.role`), dan keanggotaan tim (`profiles.team_id`) **selalu diturunkan di server** dari database melalui `resolveAuthorizedWorkloadTeamScope` (`src/features/workload/lib/workload-scope.ts`) dan `resolveServerAiIdentityContext` (`src/features/ai/lib/ai-chat-service.ts`). Field identitas dari client (`userName`, `userRole`, `teamName`) diabaikan, dan `currentQuarter` divalidasi dengan regex format kuartal ketat.

| Profil Aktor                                             | AI Chat Umum & Schema (`/api/ai/chat`, `/api/ai-chat`, `sendAiChatMessageAction`) | Konteks Workload RAG ke LLM                                                                                                                | Pilih `teamId` Tim Lain / `'all'`                                                                            | Query & Action Workload (`getTeamWorkload`, `getTeamWorkloadAction`, `getTeamCriticalWatchlist`) | Panduan SOP Tim (Issue #171)                     |
| :------------------------------------------------------- | :-------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------- | :----------------------------------------------- |
| **Akun tanpa tim** (`team_id = null`)                    | Diizinkan tanpa konteks tim                                                       | Tidak ada konteks workload (tidak pernah fallback ke `'all'`)                                                                              | **Ditolak (`403`)**                                                                                          | Tanpa argumen mengembalikan `null` / `[]`; kirim `teamId`/`'all'` **ditolak (`403`)**            | Ditolak (`403` / `400`)                          |
| **Member Squad** (`role = 'member'`, `team_id = Team A`) | Diizinkan hanya pada `Team A`                                                     | **Agregasi level tim sendiri** (`mode: 'aggregate'`) — tanpa slot individu                                                                 | **Ditolak (`403`)** termasuk variasi `'ALL'`                                                                 | Hanya `Team A` & anggota sesama `Team A`; lintas tim / `'all'` **ditolak (`403`)**               | Ditolak (`403`, pilot khusus leader)             |
| **Leader Squad** (`role = 'leader'`, `team_id = Team A`) | Diizinkan hanya pada `Team A`                                                     | **Agregasi tim + slot pseudonim beralias** (`mode: 'aliased'`) ke LLM; pemetaan nama tampilan dilakukan lokal di server pada respons akhir | **Ditolak (`403`)**                                                                                          | Hanya `Team A` & anggota sesama `Team A`; lintas tim / `'all'` **ditolak (`403`)**               | Diizinkan (`published` milik `Team A`)           |
| **Management** (`team_id = MANAGEMENT_TEAM_ID`)          | Diizinkan pada tim sendiri, UUID tim valid di DB, atau `'all'`                    | Sesuai `role` (`leader`: `aliased`, `member`: `aggregate`) pada cakupan tim target atau `'all'`                                            | **Diizinkan** untuk UUID tim valid yang ada di DB atau `'all'` (UUID tidak valid / tidak ditemukan -> `400`) | Diizinkan untuk tim valid tertentu, `'all'`, dan anggota lintas tim                              | Leader Management mengelola & membaca lintas tim |

---

## 2. Klasifikasi & Minimisasi Data ke Penyedia LLM Eksternal

Workhub membedakan secara tegas antara **data yang dikirim ke penyedia LLM eksternal** dan **data bernama yang tetap berada di server Workhub**:

### A. Data yang Diizinkan Dikirim ke Penyedia LLM (Gemini / OpenAI)

1. **Konteks Workspace Minimal (`buildSystemPromptWithContext`)**:
   - `Role` (`leader` atau `member`)
   - `Team` (nama tim target yang terotorisasi, atau dihilangkan bila akun tanpa tim)
   - `Quarter` (hanya jika lolos validasi pola kuartal `Q[1-4] YYYY` / `YYYY-Q[1-4]`)
2. **Konteks Workload Mode `aggregate` (untuk `member`)**:
   - Nama tim, jumlah total anggota, jumlah anggota per status (`Available`, `Normal`, `Overload`), rata-rata persentase kapasitas tim, serta jumlah total task aktif per level prioritas.
3. **Konteks Workload Mode `aliased` (untuk `leader` / Management Leader)**:
   - Ringkasan agregasi tim di atas ditambah daftar slot **pseudonim** (`Anggota #1`, `Anggota #2`, ...) yang diurutkan berdasarkan status dan persentase kapasitas (bukan abjad nama), kategori peran generik (`leader` atau `member`), jumlah task aktif, poin kapasitas, persentase kapasitas, dan rincian jumlah per prioritas.

### B. Data yang TIDAK PERNAH Dikirim ke Penyedia LLM

- Nama lengkap pengguna pemanggil maupun anggota tim (`profiles.full_name`)
- Alamat email, nomor telepon, avatar URL, `github_username`, dan `user_id` (UUID)
- Jabatan spesifik individu (`profiles.position`) yang dapat mengidentifikasi personal tertentu
- Judul atau deskripsi task mentah pada konteks workload RAG

### C. Catatan Kejujuran Mengenai Data Bernama (Bukan Anonim)

- Peta `localAliasMap` (`Anggota #1` -> nama tampilan anggota) berisi **data bernama (bukan data anonim)**.
- Peta ini **hanya hidup di memori server** selama satu giliran permintaan milik Leader/Management yang berwenang untuk memulihkan alias pada teks balasan akhir (`restoreWorkloadAliasesInReply`), **tidak pernah dikirim ke penyedia LLM**, dan **tidak pernah disimpan ke tabel `ai_query_cache`**.

---

## 3. Penyelarasan dengan Isolasi Cache (#149)

- Versi prompt dinaikkan menjadi `PROMPT_VERSIONS.engineeringManager = 'eng-manager-v3'` sehingga entri cache lama tidak tercampur dengan konteks baru yang diminimalkan.
- `contextDigest` mengikutsertakan `effectiveTeamId`, `workloadMode` (`aggregate` vs `aliased`), `basePromptWithContext`, serta `promptVersion`, selain pengikatan `userId` pada `generateQueryHash`.
- Kueri beban kerja real-time (`requiresWorkload === true`) tetap melewati penyimpanan `ai_query_cache` agar metrik selalu mutakhir dan balasan bernama hasil de-aliasing lokal tidak tersimpan di cache.

---

## 4. Verifikasi Otomatis & Checklist Staging

### A. Pengujian Regresi Lokal & CI (Mock LLM Adapter)

Seluruh pengujian menggunakan adapter LLM mock — **tidak ada data anggota nyata yang dikirim ke penyedia LLM**:

```powershell
pnpm run test:ai-scope
pnpm run test:ai-cache-isolation
pnpm run lint
pnpm run build
```

### B. Checklist Verifikasi Staging Sintetis (Vercel Preview + Supabase)

Gunakan akun sintetis: `Member Tim A`, `Member Tim B`, `Leader Tim A`, `Leader Management`, dan `Akun Tanpa Tim`.

1. **Anti-eskalasi cakupan tim**:
   - Dengan `Member Tim A`, `Member Tim B`, `Leader Tim A`, dan `Akun Tanpa Tim`, kirim `POST /api/ai/chat`, `POST /api/ai-chat`, dan `sendAiChatMessageAction` dengan `teamId` tim lain serta `teamId: "all"`. Pastikan seluruhnya ditolak dengan status `403`.
   - Ulangi permintaan dengan `context` palsu (`userName`, `userRole: "leader"`, `teamName: "Management"`, `currentQuarter` berisi instruksi suntikan). Pastikan seluruhnya diabaikan.
2. **Akses sah Management**:
   - Dengan `Leader Management`, kirim permintaan dengan `teamId` milik Tim A, Tim B, dan `"all"` — pastikan berhasil (`200`), sedangkan UUID acak yang tidak terdaftar ditolak dengan `400`.
3. **Verifikasi workload action & minimisasi**:
   - Pastikan `getTeamWorkloadAction` menolak `teamId` lintas tim / `"all"` untuk non-Management dan tidak membocorkan data tim bagi akun tanpa tim.
   - Verifikasi pada log debug non-produksi/mock bahwa payload ke model hanya berisi agregasi (`member`) atau alias `Anggota #N` (`leader`) tanpa nama asli, email, atau `user_id`.
