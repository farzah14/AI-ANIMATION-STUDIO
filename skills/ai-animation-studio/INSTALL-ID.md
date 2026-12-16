# AI Animation Studio v1.7.2-B — Panduan Instalasi Voxelverse Preview

Panduan resmi pemasangan, manajemen Style Pack modular, pemakaian 16 slash command / bahasa natural, diagnosis, pembaruan aman, dan penghapusan aman **AI Animation Studio**. Shared Core Engine **1.7.2** menyertakan **Voxelverse 1.1.0**, **Clay / Toy Diorama 1.1.1**, dan enam style lain pada 1.0.0. Tidak perlu website SaaS, tidak perlu server penjual, dan tidak perlu pemrograman.

Untuk dokumentasi global Bahasa Inggris, lihat [README.md](./README.md) dan [STYLE-PACKS.md](./STYLE-PACKS.md).

---

## 1. Konsep Produk

**Satu Produk · Satu Instalasi · Satu Shared Core Engine · Delapan Style Modular.**
Anda cukup memasang engine dan cache dependency satu kali. Menambah atau menghapus Style Pack tidak pernah menggandakan Blender scripts, Remotion, `node_modules`, Chromium, FFmpeg, atau Visual QA.

---

## 2. Mulai Cepat

### Agent Skills lewat npx

Repositori GitHub menyediakan satu skill utama dan 16 pintasan. Siapkan Node.js 22+, npm dan npx. Jalankan dari proyek tujuan dan ganti `claude-code` dengan ID agen pilihan. Periksa tujuan sebelum memasang. Jika ada konflik dengan Smart Installer atau metode lain, berhenti agar instalasi lama tetap utuh.

Pilih **satu** perintah. Contoh pertama memasang core saja dengan delapan gaya dan akses bahasa natural.

~~~sh
npx skills@1.11.0 add farzah14/AI-ANIMATION-STUDIO -a claude-code --copy --skill ai-animation-studio
~~~

Contoh kedua memasang core dan 16 pintasan untuk satu agen. Tanda `'*'` memilih semua skill dalam sumber tersebut.

~~~sh
npx skills@1.11.0 add farzah14/AI-ANIMATION-STUDIO -a claude-code --copy --skill '*'
~~~

Kedua contoh membuat salinan di proyek. Untuk global, tambahkan `-g` jika didukung. Ganti `--copy` dengan `--symlink` untuk meminta tautan ke satu salinan bersama jika didukung. Jika hanya memasang satu pintasan, gunakan perintah core pada agen dan lingkup yang sama. Pintasan memerlukan core terpasang dan tidak mengunduhnya otomatis.

Pemasangan ini tidak menjalankan Smart Installer atau menyiapkan Blender, FFmpeg dan cache engine. Buka sesi baru dan minta agen menunjukkan lokasi skill. Coba “Buat cerita gaya Clay tentang kelinci yang menemukan bunga” atau “Buat cerita gaya Voxelverse tentang robot yang menanam pohon”. Daftar CLI menunjukkan skill yang tersedia. Tampilan `/` bergantung pada aplikasi.

### Prasyarat render untuk kedua metode

Selain Node.js 22+, npm dan npx, siapkan Python 3.10+, Blender 4+ dengan glTF dan NumPy, FFmpeg, FFprobe, serta Chrome atau Chromium dengan sandbox aktif. eSpeak NG hanya diperlukan untuk suara lokal. Bila Blender tidak membawa NumPy, gunakan lingkungan yang sesuai lewat EXTRA_PY atau uv.

Jika memakai npx, lanjut ke [Video pertama](#video-pertama-tanpa-mengedit-json). Bagian 4–6 khusus instalasi yang dikelola Smart Installer.

### Alternatif pemasangan dengan Smart Installer

Arsip beku bernama `ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip`. Ekstrak ke folder baru lalu masuk ke `ai-animation-studio/` yang berisi launcher. Perbaikan kandidat internal hanya ada di sumber pengembangan. Untuk mengujinya, buka `skills/ai-animation-studio/` langsung.

Contoh Linux berikut memakai Codex. Ganti ID sesuai hasil `matrix`. Gunakan `--target-dir "/folder tujuan"` untuk direktori khusus. Pilih satu atau beberapa ID secara eksplisit jika ada beberapa agen. Jika tidak ada yang terdeteksi, tentukan tujuan sebelum melanjutkan. Satu agen terdeteksi dapat dipilih otomatis. `--yes` tidak memilih semua agen.

~~~sh
sh install.sh matrix
sh install.sh install --agent codex --dry-run
sh install.sh install --agent codex --voice silent
sh install.sh doctor
~~~

Instalasi lengkap memuat delapan gaya. Untuk memilih sebagian, tambahkan `--styles clay,voxel`. Dengan `--install-type core`, tambahkan gaya lewat `sh install.sh styles install clay` sebelum produksi. Instalasi pertama bisa mengunduh dependensi npm dan NumPy. Cache yang cocok dipakai ulang. Jika `--offline` gagal karena cache kosong, siapkan dependensi dengan izin unduhan. Jika Doctor menemukan alat wajib yang hilang, ikuti rekomendasinya, jalankan `sh install.sh repair --dry-run`, lalu perbaiki dan ulangi Doctor. Simpan semua take lama.

### Video pertama tanpa mengedit JSON

1. Buka sesi baru. Minta agen menemukan skill, menampilkan lokasi pemasangan dan menjalankan `node scripts/studio.js styles list` dari skill terpasang. Pastikan Clay aktif. Doctor memeriksa berkas dan kesiapan render. Penemuan skill perlu diperiksa di sesi agen.
2. Tulis “Buat video Clay vertikal 6 detik tanpa narasi, satu kelinci menemukan bunga. Tampilkan preview sebelum render.”
3. Agen membuat folder baru, brief, cerita, aset dan cue lalu menjalankan `check` dan `preview`. Tinjau gambar dan `out/qa.html`. Jika dua aktor kaku berdekatan, gunakan [audit collision](scripts/collision-audit/README.md) pada frame berisiko. Alat ini tidak memeriksa semua kontak secara otomatis atau memvalidasi deformasi Clay.
4. Sesudah Anda menyetujui preview, minta agen menjalankan `finish` pada take yang sama. Buka `out/video.mp4`, `out/qa.html` dan `out/credits.txt` di dalam take. Minta folder take baru untuk revisi.

`route` menghasilkan arahan. Formulir offline `studio.html` mengunduh brief JSON dari katalog bawaan, tanpa membaca preferensi mesin. Pilih Guided untuk mengatur suara dan durasi. CLI memakai preferensi untuk permintaan baru. Default `silent` meniadakan narasi dan subtitle, musik dan efek tetap ada. Pilih `local` atau `recorded` untuk suara tanpa layanan daring. Edge membutuhkan uv dan mengirim narasi ke Microsoft. Hanya setelah persetujuan, tambahkan `--allow-edge` di akhir satu perintah `audio`, `preview` atau `render`. Ini juga berlaku untuk brief lama bersuara tanpa provider. Izin jaringan installer dan pilihan provider tidak memberikan izin narasi.

Setiap take memiliki salinan dependensi dan dapat membuat cache build sendiri. `sh install.sh clean-cache --dry-run` hanya memperkirakan ukuran `npm-cache` dan `tmp` pada cache installer. Take, cache bundling di dalamnya serta dependensi engine berada di luar cakupannya.

## 3. Daftar 8 Style Pack & 16 Command

- **Core (4):** `/animation-studio`, `/animation-auto`, `/animation-guided`, `/animation-advanced`
- **Style (8):** `/animation-clay`, `/animation-miniature`, `/animation-lowpoly`, `/animation-voxel`, `/animation-cutaway`, `/animation-cel`, `/animation-paper`, `/animation-cinematic`
- **Utilitas (4):** `/animation-doctor`, `/animation-render`, `/animation-settings`, `/animation-help`

> **Catatan kompatibilitas command:** OMP 19.6.1 terverifikasi live menemukan 16/16 command (`/animation-*`) dan skill inti; Codex 0.177.4 terverifikasi live menemukan skill inti di `~/.agents/skills/` dan memakai `/prompts:animation-*`. Agent lain (Antigravity, OpenCode, Claude Code, Gemini CLI, Cursor) memakai format native masing-masing (status `STATICALLY_VALIDATED`). Ini bukti versi sebelumnya. Verifikasi sesi baru pada kandidat ini.

---

## 4. Mengelola Style Pack (Tambah, Nonaktifkan, Hapus Aman)

```sh
./install.sh styles list
./install.sh styles info voxel
./install.sh styles install paper
./install.sh styles disable cutaway
./install.sh styles enable cutaway
./install.sh styles update voxel --source /lokasi/pack-atau-zip
./install.sh styles repair voxel
./install.sh styles remove voxel
./install.sh styles doctor
```

- **Menambah style baru:** Gunakan `styles install <id>` (dari recovery store) atau `styles install /lokasi/folder-pack` (Style Pack deklaratif berisi `style.json` + `GUIDE.md`, tanpa script arbitrer).
- **Menghapus style tanpa kehilangan proyek:** `styles remove <id>` hanya menghapus file milik Style Pack tersebut dan command terkait. Core Engine, shared dependency, style lain, file modifikasi Anda, dan seluruh proyek/video lama tetap aman (bila ada proyek lama memakai style tersebut, sistem memberi peringatan jelas).

---

## 5. Pembaruan ke v1.7.2-B

```sh
./install.sh update --source /lokasi/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip --dry-run
./install.sh update --source /lokasi/ai-animation-studio-v1.7.2-B-voxel-preview-m8-r1.zip
```

- Preferensi (`preferences.json`), proyek, video, custom Style Pack, dan file distribusi yang Anda modifikasi tetap dilindungi (tidak ditimpa diam-diam).
- Recovery store terverifikasi SHA-256 (`<studioHome>/recovery/`) disimpan permanen sebelum folder ekstrak ZIP sementara dibersihkan, sehingga `repair` tetap berfungsi meskipun ZIP sumber sudah dihapus.
- Jika verifikasi update gagal, sistem otomatis rollback ke versi sebelumnya.

---

## 6. Diagnosis, Perbaikan Otomatis & Uninstall Aman

```sh
./install.sh doctor
./install.sh repair --dry-run
./install.sh repair
./install.sh uninstall --dry-run
./install.sh uninstall --keep-config
```

- `repair` memulihkan file skill, Style Pack, dan entry point command yang hilang/rusak dari recovery store (atau `--source <path-or-zip>` bila recovery store terhapus).
- `uninstall` hanya menghapus file distribusi yang tidak berubah dari `manifest.json` dan command terkelola. Proyek, video, file kustom, file yang Anda ubah, dan aplikasi sistem (Node, Blender, FFmpeg, Chrome) tidak pernah dihapus.

---

## 7. Batas Voxelverse Preview

Subtitle memakai satu baris transparan. Periksa teks terhadap wajah, tubuh dan properti saat preview. Snap properti lebar memakai tinggi origin. Hujan merespons medan. Susun interaksi karakter dan hadiah lewat pose dan cue per shot. Lihat [panduan Voxelverse](./styles/voxel/GUIDE.md).

## 8. Status Kompatibilitas OS & Lisensi

- **Linux x64:** Teruji runtime (Ubuntu 26.04 LTS x64). **Windows 10/11 & macOS:** Launcher tersedia, belum diuji langsung.
- **Lisensi:** Kredit musik & efek ada di `assets/audio/credits.txt` (wajib sertakan `out/credits.txt` saat mempublikasikan BGM Kevin MacLeod CC BY 4.0). Tinjau [Lisensi Remotion](https://www.remotion.dev/license) dan hak suara sebelum distribusi komersial.
