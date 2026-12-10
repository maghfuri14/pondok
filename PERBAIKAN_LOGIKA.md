# Perbaikan Logika Bisnis — Sistem Informasi Pondok Al Hidayah

Dokumen ini merangkum perubahan logika bisnis terhadap versi awal, dan mana yang masih perlu keputusan atau pekerjaan lanjutan.

## 1. Data keuangan tidak lagi bisa hilang diam-diam
- Pembacaan localStorage memakai `readJsonStrict` (`src/lib/core.ts`). Jika data rusak, operasi berhenti dan error ditampilkan. Sebelumnya data direset ke kosong/mock lalu tertimpa.
- Data demo (santri, kas, pendaftaran, tarif arsip) hanya dimuat saat `npm run dev`. Build produksi mulai dari data kosong.
- Santri yang sudah punya riwayat pembayaran tidak bisa dihapus; ubah statusnya menjadi Tidak Aktif (riwayat tetap tampil sesuai PRD).

## 2. Pembayaran (syahriyah, kilatan, iuran)
- Semua validasi dijalankan dulu: nominal bilangan bulat rupiah > 0, tidak ada bulan/event ganda dalam satu transaksi, tidak melebihi sisa tagihan, tidak sebelum tanggal masuk.
- Pencatatan kas dan transaksi bersifat satu paket. Jika pencatatan kas gagal, matriks, riwayat, dan nomor kuitansi dikembalikan ke kondisi semula.
- Kas hasil pembayaran diberi penanda sumber dan tidak bisa diedit atau dihapus langsung dari menu Kas. Pembatalan dilakukan dari menu asalnya lewat panel "Riwayat Transaksi": lihat §10.
- Event kilatan yang tidak dikenal kini ditolak; sebelumnya diabaikan diam-diam.
- Santri kategori Kilatan ditolak jika dicatat sebagai syahriyah bulanan.

## 3. Nomor kuitansi (sesuai PRD)
- Format `AH/tahun/nomor urut`, berurutan per tahun, dibuat hanya setelah transaksi tervalidasi.
- Modal pembayaran dan cetak kwitansi memakai nomor resmi ini, bukan ID internal.

## 4. Tarif (sesuai PRD)
- Default tarif baru berlaku mulai bulan berikutnya.
- Periode tarif tidak boleh di masa lalu.
- Perubahan ditolak jika bulan efektif sudah ada pembayaran.
- Migrasi diam-diam di `getTarif` (mengubah periode `2025-07`) dihapus. Sesuai keputusan PRD, tidak ada migrasi data lama.

## 5. Tunggakan dan laporan
- Tagihan syahriyah hanya dihitung mulai bulan masuk santri sampai bulan berjalan. Sebelumnya bulan sebelum masuk dan bulan mendatang ikut dihitung sebagai tunggakan. **Aturan emas (final 2026-11): bulan mendatang tidak menjadi tunggakan, tetapi dapat dibayar di muka** — lihat §17.
- Tanggal laporan dibaca dari teks `YYYY-MM-DD`, bukan lewat `Date` (sebelumnya bisa bergeser zona waktu).
- Semua tanggal "hari ini" dan "bulan berjalan" memakai zona waktu lokal (WIB). Sebelumnya memakai UTC, sehingga sebelum pukul 07.00 tanggal default bisa menunjuk hari sebelumnya.

## 6. Pendaftaran
- Konversi ke santri hanya untuk pendaftar berstatus Diterima, dan hanya sekali.
- Status "Menjadi Santri" tidak bisa diubah lagi.

## 7. Autentikasi
- Fallback password default (`admin123`) untuk akun yang tidak ditemukan dihapus, sehingga akun yang dihapus tidak bisa login kembali.
- Akun tanpa password tidak bisa dipakai login.

## 8. Keamanan output dan ekspor
- Data santri dan keterangan di kwitansi/kop di-escape sebelum dicetak (mencegah HTML injection).
- Sel Excel/CSV yang diawali `= + - @` diberi apostrof agar tidak dieksekusi sebagai rumus.
- **File backup berisi password akun dalam teks biasa** (`al_hidayah_users`). File backup harus disimpan sebagai file rahasia dan tidak boleh dibagikan. Saat migrasi ke database MySQL, password perlu di-hash (bcrypt) sebelum disimpan. Lihat `MIGRASI_DB.md`.

## 9. Lain-lain
- Dependensi `react-is` ditambahkan. Tanpanya build produksi gagal.
- Pesan error spesifik (misalnya "riwayat pembayaran") kini tampil di UI, tidak lagi "Gagal menghapus".
- README: password default tidak lagi ditampilkan.

## Keputusan yang telah difinalisasi
1. **Aturan blokir tarif** (final 2026-11): memakai bunyi PRD revisi — perubahan ditolak hanya jika bulan efektif baru sendiri sudah ada pembayaran. Nominal bulan yang terbayar terkunci, bulan belum bayar ≥ periode baru otomatis di-update ke tarif baru.
2. **Urutan NIS otomatis** (final 2026-11): mulai dari **001** per tahun berjalan. Kode: `maxSequence = 0` di `pendaftaranService.generateAutoNis()`.
3. **Santri Tidak Aktif** (final 2026-11): ditambah field `tanggal_keluar` **dan riwayat periode tidak aktif** (`periode_nonaktif: { mulai, sampai? }[]`).
   - Toggle status di daftar santri otomatis mengisi tanggal keluar hari ini (bisa diubah via form).
   - **Bulan tanggal keluar masih ditagih; bulan setelahnya tidak** — `isBulanDitagihkan(tanggalMasuk, tahun, bulan, tanggalKeluar?, periodeNonaktif?)` di `core.ts`.
   - **Riwayat periode tidak aktif** menjamin sela tidak aktif tidak ditagih ulang: bulan `mulai` (penonaktifan) dan bulan `sampai` (pengaktifan kembali) tetap ditagih; bulan di antaranya **tidak ditagih, termasuk setelah santri diaktifkan kembali**. Lihat `isBulanGapNonaktif` di `core.ts`.
   - Pembayaran syahriyah/kilatan untuk bulan/event di sela tidak aktif ditolak (service guard + UI dinonaktifkan dengan label "Tidak Ditagih (Tidak Aktif)").
   - Saat aktif kembali, toggle menutup periode terbuka (`sampai = hari ini`) dan TIDAK menghapus riwayat, sehingga tidak terjadi penagihan ulang bulan sela.
   - Tunggakan laporan (`laporanService`) ikut menghormati periode tidak aktif.
   - Data lama tanpa riwayat periode tetap ditangani lewat fallback `tanggal_keluar` sederhana.

## 10. Pembatalan pembayaran (final 2026-11)
- Panel collapsible **"Riwayat Transaksi {tahun}"** di halaman Syahriyah, Kilatan, dan Iuran menampilkan semua transaksi tahun berjalan: tanggal, no. kuitansi, santri/pembayar, ringkasan bulan/event (tanda `*` = bayar sebagian), total, serta tombol **Struk** dan **Batalkan** (tombol Batalkan tidak ada untuk role pemilik yang read-only).
- `batalkanPembayaran(recordId)` di `syahriyahService` / `kilatanService` / `iuranPembayaranService` melakukan rollback atomik:
  - Syahriyah/Kilatan: `snapshotKeys` mencakup matriks + transaksi + kas; `total_dibayar` matriks dikurangi sesuai item transaksi (tidak pernah negatif) dan status bulan/event dihitung ulang → Lunas / Sebagian / Belum.
  - Iuran: `snapshotKeys` mencakup daftar pembayaran iuran + kas; record pembayaran dihapus tanpa menyentuh transaksi lain.
  - Ketiganya menghapus entri kas terkait via `kasService.deleteKasSumber(modul, ref_id)`.
  - Nomor kuitansi **tidak dipakai ulang** (counter tetap maju).
  - Jika salah satu langkah gagal (mis. matriks/kas tidak ditemukan), seluruh perubahan dikembalikan dan error ditampilkan lewat toast.
- Konfirmasi pembatalan memakai dialog kustom `ConfirmDialog` (`components/ui`), bukan `window.confirm`.
- Uji perilaku: `tests/pembatalanPembayaran.test.ts` (happy path syahriyah, kilatan & iuran, pembatalan sebagian, record tidak ditemukan, rollback atomik saat kas hilang).

## 11. Laporan Iuran (final 2026-11)
- Tab baru **"Rekap Iuran"** ditambahkan di halaman Laporan (`src/features/laporan/LaporanPage.tsx`).
- Menggunakan `laporanService.getLaporanIuran(tahun)` — rekap keuangan per program iuran: nominal tagihan (master), total pembayaran, sisa tagihan, status (Lunas / Sebagian / Belum).
- Ekspor CSV / Excel / PDF mengikuti pola tab keuangan dan rekap syahriyah yang ada.
- Filter laporan: tahun terpilih (pembayaran iuran memakai periode bulanan / tahunan / sekali).
- Filter laporan: **Program Iuran** (dropdown, default "Semua Program") — memfilter rekap keuangan per program.
- Sesuai keputusan pengguna, ruang lingkup laporan iuran disesuaikan dengan **rekap keuangan saja**.

## 12. Laporan Kilatan (final 2026-11)
- Tab baru **"Rekap Kilatan"** ditambahkan di halaman Laporan (`src/features/laporan/LaporanPage.tsx`), setelah tab "Rekap Iuran".
- Menggunakan `laporanService.getLaporanKilatan(tahun)` — rekap keuangan per event kilatan: total tagihan, total dibayar, sisa tunggakan, dan status event (Lunas / Sebagian / Belum).
- Data diambil dari `kilatanService.getKilatanMatrix(tahun)` dan diagregasi per event.
- Tabel tampil kolom: No, Event, Total Tagihan, Total Dibayar, Sisa Tunggakan, Status, dengan baris TOTAL di akhir.
- Ekspor CSV / Excel / PDF mengikuti pola tab keuangan dan rekap syahriyah yang ada, termasuk summary metrics dan column styles.
- Filter laporan: tahun terpilih (kilatan memakai periode tahunan).

## 13. Format periode & notifikasi (final 2026-11)
- Kolom **Periode** pada daftar pembayaran Iuran menampilkan format ringkas `Nov 2026` (bukan lagi `2026-11`). Data tetap disimpan sebagai `YYYY-MM`; hanya tampilan yang diformat (`formatPeriodeRecord`).
- Seluruh aksi sukses/gagal wajib menampilkan toast: `showToast(pesan, 'success' | 'error' | 'info')`. `ToastContainer` dan `UndoToastContainer` dipasang **satu kali** di `AppLayout` (bukan per halaman) dengan layer `z-[9999]` / `z-[9998]` sehingga selalu di atas modal dan backdrop.
- Validasi form memfokuskan field pertama yang bermasalah: `SantriFormModal`, `KasFormModal`, `PendaftaranFormModal`.
- Undo (6 detik) tersedia untuk hapus kategori kas (Pengaturan) dan hapus transaksi kas manual (`kasService.restoreKas`, id asli dipertahankan).

## 14. Fase 2 — impor, batch, riwayat, mobile (final 2026-11)
- **Pencarian/filter**: semua halaman daftar sudah memiliki pencarian + filter + reset (Santri, Pendaftaran, Syahriyah, Kilatan, Iuran, Kas, Laporan, Riwayat Aktivitas).
- **Impor santri** (`ImportSantriModal`, `santriImport.ts`, `santriService.importSantri`):
  - File `.xlsx/.xls/.csv`; template bisa diunduh dari modal. Header dinormalisasi (huruf kecil, tanpa spasi/tanda baca) sehingga "Nama Wali" = "nama_wali".
  - Kolom wajib: Nama. Kategori/status/tanggal diisi default bila kosong; tanggal `DD/MM/YYYY` dinormalkan ke `YYYY-MM-DD`.
  - NIS kosong dibuat otomatis meneruskan urutan tahun (format `YYYY001`); NIS duplikat di file atau di data lama ditolak.
  - Semua baris divalidasi dulu (`snapshot` implisit): satu baris gagal → tidak ada yang tersimpan.
- **Batch action** (Data Santri): checkbox per halaman, cetak PDF terpilih, hapus massal (Super Admin). Santri dengan riwayat pembayaran tidak bisa dihapus dan dihitung sebagai gagal.
- **Riwayat aktivitas** (`activityLogService`, menu "Riwayat Aktivitas" untuk super_admin/admin):
  - Key `al_hidayah_activity_log`, maksimal 500 entri terbaru, ikut di backup/restore (`BACKUP_SPECS`).
  - Dicatat dari service (bukan UI) untuk santri, kas, pendaftaran, pembayaran & pembatalan syahriyah/kilatan/iuran.
  - Username diambil dari sesi lokal. Pencatatan yang gagal **tidak boleh** menggagalkan aksi utama.
- **Mobile card layout**: tabel disembunyikan di < md (`hidden md:block`), kartu ditampilkan (`md:hidden`) di Santri, Pendaftaran, Syahriyah, Kilatan, Iuran, Kas, dan Aktivitas. Aksi & data yang tampil di kartu sama dengan tabel desktop.

## 15. Pengetatan data & E2E (final 2026-11)
- **Data rusak tidak lagi ditimpa default**: `pengaturanService.getProfil()`, `getArsipTarif()`, dan `iuranPembayaranService.getIuranTambahan()` melempar `DataRusakError` (`daftar.md` #2).
- **Backup ketat**: `BACKUP_SPECS` memvalidasi nested matriks syahriyah/kilatan (bulan 1–12, event valid, nominal & status), transaksi (tanggal kalender, items array, total), profil, tarif, dan print-log. `validateBackup()` juga menolak **relasi yatim** (santri/program iuran/transaksi kas tidak ada) sebelum restore (`daftar.md` #3 & #5).
- **Validator tanggal kalender** terpusat di `core.ts` (`isValidCalendarDate`, `isValidYearMonth`) dan dipakai santri, kas, pembayaran, pendaftaran, import, dan backup; server memakai `server/src/validation.ts` dengan aturan sama.
- **E2E**: `tests/e2e/auth.spec.ts` dan `validasi.spec.ts` dengan Playwright; 3 skenario lolos lewat `npm run test:e2e`.
- **Warning Vite hilang**: alias `@/` di `vite.config.ts` dihapus karena tidak dipakai (`daftar.md` #8).
- **PWA lengkap**: ikon PNG 192/512 dibuat oleh `scripts/generate-icons.mjs`, manifest & service worker cache aset statik saja.
- **Dependency audit bersih**: `xlsx` diganti tarball resmi SheetJS 0.20.3 (`npm audit` = 0).

## 16. Keringanan syahriyah Super Admin (final 2026-11)
- Hanya `super_admin` yang bisa memberikan/cabut keringanan (middleware server `requireRole('super_admin')`).
- Keringanan berupa **potongan rupiah per bulan** untuk rentang bulan tertentu pada tahun berjalan; bukan persentase tetap.
- Saat diberikan, `syahriyah_bulan.nominal_tagihan` bulan terkait diturunkan, status dihitung ulang, dan nominal asli disimpan di kolom `snapshot` (JSON) pada `keringanan_syahriyah`.
- Bulan yang sudah memiliki keringanan tidak bisa diberi keringanan lagi (409) sampai keringanan lama dicabut.
- Mencabut keringanan (Super Admin): histori bulan lunas adalah harga mati — pencabutan memotong periode keringanan (`bulan_selesai = bulan pembatalan − 1`), bulan sebelumnya tetap terikat keringanan, bulan setelah pembatalan kembali tarif penuh (server & mode lokal). `getSyahriyahMatrix` tidak recalc bulan yang sudah ada pembayaran/status Lunas.
- Setiap perubahan tercatat di `activity_log` (aksi `Ubah` / `Hapus`).
- Smoke test mencakup siklus penuh: tagihan 300rb → 200rb → kembali 300rb.

## 17. Syahriyah: tagihan vs pembayaran, bayar di muka (final 2026-11 — sumber kebenaran)
Dokumen ini menjadi acuan tunggal untuk frontend, server/API, dan tes. Cadangan sebelum perubahan: `PERBAIKAN_LOGIKA.md.bak-20261130-230744`.

### 17.1 Dua fungsi kelayakan yang berbeda
- `isBulanDitagihkan()` → **tunggakan & laporan**. True hanya jika bulan ≥ bulan masuk, ≤ bulan berjalan (WIB), tidak setelah keluar, tidak di periode nonaktif. Bulan mendatang **tidak** ditagihkan.
- `isBulanDapatDibayar()` → **transaksi pembayaran**. Syarat santri sama, tetapi **bulan mendatang diizinkan** (bayar di muka) dan bulan lalu yang belum lunas tetap bisa dilunasi.
- Keduanya memakai perbandingan urut bulan `tahun*12 + bulan` (aman lintas tahun) dan tanggal yang dinormalisasi ke `YYYY-MM-DD` lokal WIB sebelum divalidasi (`normalisasiTanggal`, menerima `Date`/ISO mysql2).
- `tanggal_keluar` tetap disimpan sebagai catatan terakhir; bila ada riwayat `periode_nonaktif`, riwayat yang menjadi acuan (santri bisa aktif kembali setelahnya).

### 17.2 Periode tidak aktif
- Format baru `selesai`: bulan `mulai` s.d. `selesai` **inklusif** tidak ditagih dan tidak bisa dibayar.
- Format lama `sampai` (bulan aktif kembali) tetap didukung agar data lama tidak berubah artinya: bulan `mulai` dan `sampai` tetap ditagih, hanya sela yang tidak.
- Keduanya dinormalisasi; prioritas `selesai` > `sampai`.

### 17.3 Sumber nilai & harga mati
- `nominal_tagihan` di `syahriyah_bulan` adalah **sumber kebenaran tunggal**. `sisa = max(0, nominal_tagihan − total_dibayar)`.
- Hitung ulang `tarifDasar − potongan` **hanya** untuk `status = Belum` **dan** `total_dibayar = 0`. Bulan dengan pembayaranLunas terkunci.
- Urutan hitung: tarif periode (`arsip Dijadwalkan` yang efektif → tarif aktif → `arsip Diarsipkan` yang efektif), lalu keringanan (`penuh` = tarif, `setengah` = `round(tarif/2)`, `kustom` = `min(max(0, nominal), tarif)`), lalu `nominal_tagihan = max(0, tarif − potongan)`.
- `tarifUntukPeriode()` server dipakai bersama oleh `matriks.ts`, `keringananRoutes`, dan `sesuaikanTarifDiServer`; sejalan dengan `getTarifForPeriod()` frontend.

### 17.4 Status & transaksi
- `Belum`: `total_dibayar = 0`, `nominal_tagihan > 0`. `Sebagian` (label UI: **Bayar Sebagian**): `0 < total_dibayar < nominal_tagihan`. `Lunas`: `nominal_tagihan = 0` atau `total_dibayar ≥ nominal_tagihan`.
- `nominal` pembayaran bulat > 0 dan `≤ sisa` (no-overpay); bulan duplikat dalam satu transaksi ditolak; pembayaran ulang menambah `total_dibayar`.
- API `POST /api/pembayaran/syahriyah` memakai `isBulanDapatDibayar()`, `INSERT IGNORE` + `SELECT ... FOR UPDATE`, dan `tambahDibayar()` atomik; gagal → rollback seluruh transaksi. Mode lokal memakai `snapshotKeys` dengan aturan sama.
- Pelunasan selalu mengirim `sisa`, bukan `nominal_tagihan` penuh. Pembatalan memakai `kurangiDibayar()` (`total_dibayar = max(0, total − nominal)`); alias endpoint `POST /api/pembayaran/syahriyah/batal` ditambahkan ke `POST /api/pembayaran/:modul/:id/batalkan`.

### 17.5 Tampilan & laporan
- Grid tetap 12 bulan Jan–Des urut (kolom tidak bergeser) ditambah navigasi lintas tahun. Bulan sebelum masuk → disabled “Belum Masuk”; setelah keluar/nonaktif → disabled “Tidak Ditagih”; bulan mendatang yang valid → **aktif** dan ditandai “Bayar di Muka”.
- Tunggakan/laporan hanya memakai `isBulanDitagihkan()`, jadi tidak pernah memasukkan bulan mendatang meskipun sudah dibayar di muka.

## 18. Iuran tambahan pada pembayaran (diperbarui 2026-12-10)
- Tab **Iuran Tambahan** di Pengaturan dihapus karena sudah ada **Master Iuran** (sumber data menu Iuran). Pilihan iuran tambahan pada modal pembayaran Syahriyah dan Kilatan mengacu langsung pada **Master Iuran** yang berstatus `Aktif` (`iuranPembayaranService.getOpsiIuranMaster()`).
- ID yang dikirim ke `POST /api/pembayaran/syahriyah` dan `/kilatan` **wajib id master** (`master_iuran.id`), bukan kunci baris UI (`i_<timestamp>`). Modal menyimpan keduanya: `id` untuk React key, `master_id` untuk dikirim ke API.
- Opsi master disegarkan dari `/api/backup` saat modal membuka agar perubahan dari tab/admin lain langsung terlihat.
- Server memverifikasi iuran tambahan terhadap `master_iuran` (`status = 'Aktif'`); nominal mengikuti input positif klien (karena `nominal_default` hanya acuan dan dapat diubah di form). Untuk klien lama yang masih mengirim id UI, server fallback mencocokkan `nama` (case-insensitive) ke `master_iuran`; nama ganda/ambig ditolak.
- Setiap item iuran tambahan yang dibayarkan bersama Syahriyah atau Kilatan otomatis dicatat juga ke `iuran_pembayaran` dengan penanda `sumber_modul` + `sumber_ref_id` (mode lokal: `sumber`) dan `kas_id = NULL` (kas tetap satu entri pada transaksi induknya). Dengan begitu transaksi langsung muncul di menu Iuran dan Laporan Iuran; saat transaksi Syahriyah/Kilatan dibatalkan, entri iuran terkait ikut dibatalkan/dihapus atomik.
- Struk dari **riwayat transaksi** (Syahriyah, Kilatan, dan detail santri) wajib memetakan `transaksi_data.iuran_tambahan` ke `StrukData.iuranTambahan`, sama seperti struk saat pembayaran selesai. Tanpa ini total tampak rancu (mis. total Rp180.000 hanya menampilkan syahriyah Rp50.000).

## 19. Perbaikan struk & keringanan (2026-12-01, diperbarui 2026-12-03)
- **Format tanggal UI umum** memakai `dd mmmm yyyy` (mis. `01 Desember 2026`, nama bulan panjang + pemisah spasi). Sumber tunggal: `formatTanggalTable()` di `src/lib/formatter.ts`.
- **Tanggal struk/kwitansi** memakai `dd/mm/yyyy` (mis. `01/12/2026`, pemisah garis miring) di layar, PDF, dan cetak. Sumber tunggal: `formatTanggalStruk()` di `src/lib/formatter.ts`; `pdfHelper.formatDateIndo()` mendelegasikan ke fungsi yang sama.
- **Kas → Lihat Struk.** Entri kas yang punya `sumber` (`syahriyah`/`kilatan`/`iuran`) menampilkan aksi struk di tabel dan kartu mobile. Data diambil dari transaksi asal via `ref_id` (`src/lib/strukKas.ts`), termasuk `iuran_tambahan`; jika transaksi sudah dibatalkan/hilang, UI memberi pesan jelas.
- **Keringanan hanya untuk bulan aktif.** Server menolak bulan sebelum masuk, setelah keluar, atau di periode nonaktif. Untuk bulan aktif yang belum punya baris `syahriyah_bulan` (mis. santri baru via API), server membuat baris lewat `pastikanBarisSyahriyah()` sebelum menerapkan potongan. Form hanya menampilkan bulan yang sah dan default rentangnya adalah bulan sah pertama–terakhir, sehingga tidak lagi muncul `Tagihan bulan X/YYYY tidak ditemukan`.
- **Kategori kas.** `kategori_kas` di-seed dengan kategori default yang sama dengan `src/lib/constants.ts` (`MIGRASI_DB.md`, `INSERT IGNORE`). Tambah/hapus kategori di Pengaturan kini menulis ke API (`POST`/`DELETE /api/master/kategori-kas`) lalu menyinkronkan cache, bukan hanya localStorage; undo menghapus juga mengembalikan lewat API. Server menolak nama duplikat (case-insensitive).

## 20. Data table Iuran (2026-12-01, diperbarui 2026-12-03)
- Mode API: `syncFromApi()` menggabungkan `iuran_nama` dari `master_iuran` berdasarkan `iuran_id`. Tabel DB hanya menyimpan `iuran_id`, jadi tanpa ini kolom/nama iuran kosong dan filter iuran tidak bekerja.
- Label kolom & filter di halaman Iuran diubah dari **Program** menjadi **Iuran**; teks form terkait diselaraskan.
- Tanggal di data table dan kartu mobile Iuran memakai `formatTanggalTable()` (`dd mmmm yyyy`), konsisten dengan format UI umum.

## Belum dikerjakan / di luar cakupan
- Mode lokal (localStorage, `src/lib/*Service.ts`) masih memakai logika terpisah: pembatalan di mode lokal menghapus data dan belum mengenal alasan. Produksi (mode API) memakai server sebagai satu-satunya sumber kebenaran. Mode lokal hanya untuk demo.
- Cek konfirmasi bendahara, template kuitansi A5 dan thermal, editor kop surat, backup otomatis dan manual, dan alur desain UI dari PRD.
- Modul Dashboard, Laporan (tampilan), Kilatan (tampilan), dan Iuran (tampilan) belum ditelaah baris per baris.
- Risiko multi-tab di mode lokal: operasi baca-ubah-tulis tanpa kunci bisa saling menimpa.
- `bun.lock` perlu diperbarui dengan `bun install` karena dependensi `react-is` ditambahkan.
- Constraint CHECK di database untuk nominal > 0 pada kas dan transaksi belum dipasang (lihat revisi §17).

## 17. Revisi disiplin keuangan (final 2026-11)
Keputusan pemilik sistem: pembatalan memakai entri pembalik, kelebihan bayar ditolak, dan hanya `super_admin` yang boleh membatalkan.
- **Pembayaran atomik.** Syahriyah dan kilatan memperbarui `total_dibayar` dengan satu `UPDATE` bersyarat (`total + bayar <= tagihan`), sehingga dua pembayaran bersamaan tidak saling menimpa. Baris matriks dikunci dalam urutan konsisten untuk menghindari deadlock.
- **Pembatalan lunak.** Transaksi tidak dihapus: status menjadi `Dibatalkan` (dengan waktu, pembatal, dan alasan minimal 5 karakter). Kas asli tetap ada dan dibalik dengan entri pembalik (`buku_kas.pembalik_dari_id`, UNIQUE: satu pembalik per entri). Hanya `super_admin` yang boleh membatalkan; pembatalan ganda ditolak (409). Entri pembalik tidak bisa diubah atau dihapus dari menu Kas.
- **Keringanan.** Ditolak (409) bila tagihan baru lebih kecil dari yang sudah dibayar. Pencabutan selalu memulihkan bulan dari `snapshot` mulai bulan pencabutan sampai akhir periode, termasuk bulan yang belum mulai. Bulan pencabutan dihitung server (WIB) bila klien tidak mengirim `dariBulan`. Keringanan yang sudah berakhir menghasilkan 409 agar riwayat tidak hilang diam-diam.
- **Audit tidak dipangkas.** `activity_log` tidak lagi dibatasi 500 entri di database.
- **Iuran tambahan dari master.** Nominal diambil dari tabel `iuran_tambahan`; nominal kiriman yang berbeda ditolak (409) dan tipe harus sesuai modul (Syahriyah/Kilatan/Keduanya).
- **Validasi kas manual.** Tanggal kalender, nominal bilangan bulat > 0, jenis, dan kategori harus terdaftar di `kategori_kas`. Kategori sistem (Syahriyah, Kilatan, Iuran, Pembalikan) tidak bisa dipakai untuk entri manual. Perubahan kas dicatat dengan nilai lama dan baru. Undo penghapusan mempertahankan id asli.
- **Laporan.** Iuran yang dibatalkan tidak dihitung. Laporan iuran memakai tahun periode bila ada, bukan tahun bayar.
- **Rekonsiliasi.** `GET /api/laporan/rekonsiliasi` memeriksa setiap transaksi terhadap kasnya, pembalik untuk transaksi batal, entri kas yatim, dan total matriks terhadap item transaksi aktif. Mengembalikan `ok` dan daftar masalah. Hanya membaca.
- **Migrasi.** Urutan `ALTER` keringanan diperbaiki (sebelumnya instalasi baru gagal). Kolom pembatalan ditambahkan dengan `IF NOT EXISTS`.

- **Entri pembayaran terkunci untuk semua role (keputusan 2026-11).** Entri kas syahriyah, kilatan, dan iuran tidak bisa diedit atau dihapus, termasuk oleh super admin. Koreksi dilakukan dengan pembatalan (alasan wajib, log, atomik, entri pembalik) lalu input ulang. Entri pembalik juga terkunci.
- **Rename kategori kas.** Kategori sistem (Syahriyah, Kilatan, Iuran, Pembalikan) tidak bisa diganti namanya. Rename hanya menyentuh entri manual, dalam satu transaksi.

- **Tutup buku per tahun (keputusan 2026-11).** Super admin menutup tahun yang sudah lewat. Tahun tertutup tidak bisa ditambah, diedit, atau dibatalkan (pembayaran, kas, keringanan). Buka kembali hanya super admin dengan alasan, tercatat di log.
- **Tanggal otomatis.** Tanggal pembayaran dan entri kas manual selalu hari ini (WIB) dan tidak bisa diubah. Pengecualian: undo penghapusan kas dalam 24 jam boleh memulihkan entri dengan tanggal aslinya.

- **Waktu sama dengan log.** Entri pembayaran, kas, dan pembalik memakai satu waktu (`@waktu_tx`/waktu kas) yang sama persis dengan waktu di log pembuatannya. Edit tidak mengubah tanggal atau waktu asal; perubahan dicatat di log dengan waktunya sendiri.

- **Iuran berulang (keputusan 2026-11).** Pembayaran iuran santri boleh dicicil sampai total untuk program dan periode yang sama mencapai nominal standar. Kelebihan ditolak (409). Periode bulanan dan tahunan dihitung terpisah. Pembayar umum tidak diblokir; sistem hanya memberi peringatan bila nama yang sama sudah tercatat untuk periode itu. Pengecekan dilakukan dalam transaksi dengan kunci baris program.

- **Akses pemilik (keputusan 2026-11).** Pemilik boleh membaca kas beserta bukti. Riwayat aktivitas (`/api/aktivitas` dan `/api/print-log`) hanya untuk super admin dan admin; sebelumnya rute ini bisa dibaca pemilik lewat API walaupun menunya disembunyikan.

- **Audit detail (keputusan 2026-11).** Setiap perubahan CRUD generik mencatat `field: lama → baru`; hapus menyimpan isi entri sebelum dihapus; tambah mencatat isi entri. Nilai panjang seperti bukti dipotong 200 karakter. Kata sandi tidak pernah masuk log.

- **Mode lokal dikunci di produksi (keputusan 2026-11, tahap 1).** Build produksi selalu memakai mode API; `VITE_API_MODE=local` diabaikan. Mode lokal hanya untuk dev dan demo. Tahap 2 (menghapus layanan lokal dan mengganti demo dengan data seed di server) belum dikerjakan.

- **Seed demo lewat API (tahap 2, langkah 1).** `server/scripts/seed-demo.mjs --ya-demo` mengisi santri, tarif, program iuran, dan pembayaran contoh lewat API server, sehingga semua aturan keuangan ikut berlaku. Flag `--ya-demo` wajib agar tidak terjalankan tanpa sengaja. Hasil uji dari database kosong: rekonsiliasi bersih.

- **Pemetaan tes lokal ke tes server (tahap 2, langkah 2).**
  - Pembatalan syahriyah, kilatan, dan iuran (termasuk parsial, id tidak ada, dan hanya super admin): `smoke.mjs` bagian 3, 19a–19e.
  - Batas sisa, cicilan, dan periode iuran: `smoke.mjs` bagian 13c dan 16.
  - Potongan keringanan dan batas tarif kustom: `smoke.mjs` bagian keringanan dan 19d.
  - Atomik dan konkurensi: `konkurensi.ts`.
  - Backup tanpa sesi dan tanpa hash kata sandi: `smoke.mjs` bagian 19f.
  - Rekap kilatan (agregat per event): `smoke.mjs` bagian 20a. Rekap per santri tetap dihitung di klien; agregat server sudah konsisten dengan matriks.
  - Nominal 0 dan pecahan pada iuran: `smoke.mjs` bagian 20b. Potongan setengah keringanan: 20c.
  - Rollback penuh saat entri kas hilang: `smoke.mjs` bagian 20d.
  - Profil lembaga: `smoke.mjs` bagian 20e. Restore backup (tanpa konfirmasi, data rusak, dan restore valid): `smoke.mjs` bagian 20f.
  - **Bug yang ditemukan dan diperbaiki:** restore backup gagal karena tanggal ISO dari backup tidak diterima kolom `DATE` MySQL. Sekarang nilai dinormalkan sebelum ditulis (`normalisasiNilaiBackup`).

- **Tes lokal yang digantikan dihapus (tahap 3, bagian 1).** `pembatalanPembayaran.test.ts`, `iuranPembayaran.test.ts`, dan `authz.test.ts` (15 kasus) dihapus karena perilakunya sudah diuji di `smoke.mjs` dan `konkurensi.ts`. Unit test frontend sekarang 65 dari 65.

- **Cabang tulis lokal dihapus (tahap 3, bagian 2).** Metode tulis keuangan di `syahriyahService`, `kilatanService`, dan `iuranPembayaranService` sekarang hanya melempar error `lokalDilarang` (mode lokal tidak bisa menyimpan transaksi; gunakan server). `waiverService.create` dan `hapus` hanya jalan lewat API. Di produksi tidak ada perubahan perilaku, karena `apiBridge` sudah menimpa metode-metode ini. Fungsi pembantu lokal yang tidak terpakai masih ada dan bisa dibersihkan kemudian.

Verifikasi: `server/tests/smoke.mjs` (end-to-end ke MariaDB 10.11, database kosong) dan `server/tests/konkurensi.ts` (uji deterministik; pola lama menghasilkan 200.000 untuk dua pembayaran 200.000, pola baru benar 20 dari 20 ronde).

## Verifikasi
- `tsc --noEmit`: lolos.
- `vite build`: lolos.
- 71 uji frontend (`npm test`) lolos.
- 14 uji perilaku (pembayaran, rollback, penolakan data rusak, kuitansi berurutan, aturan santri, kilatan, konversi pendaftaran) lolos. Uji dijalankan sementara dan tidak disertakan dalam paket.
