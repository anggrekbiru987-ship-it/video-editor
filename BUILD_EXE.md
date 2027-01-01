# Panduan Export ke File `.exe` (Windows)

Karena lingkungan aplikasi ini berjalan di **Linux**, file binary Windows `.exe` tidak dapat dikompilasi secara langsung di dalam ruang kerja ini. Seluruh konfigurasi **Electron + Electron Builder** sudah disiapkan agar Anda bisa menghasilkan file `.exe` (baik versi **Installer** maupun **Portable**) dengan mudah.

## Cara 1: Otomatis via GitHub Actions (Tanpa Install Apa Pun di PC)

1. Kirim/hubungkan proyek ini ke repositori GitHub Anda.
2. Buka tab **Actions** pada repositori GitHub tersebut.
3. Pilih workflow **Build Windows EXE**, lalu klik **Run workflow**.
4. Setelah selesai (±3–5 menit), unduh file `Video-Editor-2-Windows-EXE.zip` di bagian **Artifacts** untuk mendapatkan:
   - `Video-Editor-2-Portable.exe` (langsung jalan tanpa instalasi)
   - `Video-Editor-2-Setup-0.0.0-x64.exe` (installer Windows lengkap dengan shortcut desktop)

## Cara 2: Langsung di Komputer Windows Anda

1. Unduh/salin seluruh folder proyek ini ke komputer Windows Anda.
2. Pastikan **Node.js** (versi 20 atau lebih baru) sudah terpasang.
3. Klik dua kali file **`build-exe.bat`**.
4. Setelah proses selesai, file `.exe` akan muncul di dalam folder **`release\`**.

## Mengaktifkan Fitur AI di Versi `.exe`

Semua fitur editing offline (timeline multi-layer, potong/gabung, transisi 3D, chroma key, stabilisasi, color grading manual, perekaman voiceover mikrofon, dan export hingga 4K 60fps tanpa tanda air) langsung berjalan tanpa konfigurasi tambahan.

Untuk mengaktifkan **AI Color Grading** dan **AI Dubbing Multibahasa** di dalam aplikasi desktop, buat file bernama `.env` di sebelah file `.exe` Anda dengan isi:

```env
GEMINI_API_KEY="kunci_api_gemini_anda"
```
