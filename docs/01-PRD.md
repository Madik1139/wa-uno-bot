# 01 - Product Requirements Document (PRD)

## 1. Ringkasan Produk
**WA-UNO Bot (WA Game Bot)** adalah bot wasit & asisten AI berbasis WhatsApp yang memfasilitasi permainan kartu **UNO** *multiplayer* (2–10 pemain) beserta 5 modul game tambahan (**Domino/Gaple**, **Remi Cangkulan**, **Kuis Trivia**, **Tebak Kata / 20 Pertanyaan**, dan **Undercover**) dengan aturan *1 chat = 1 sesi game aktif* serta distribusi kartu/peran rahasia melalui pesan pribadi (*Direct Message* / DM).

## 2. Target Pengguna & Peran
- **Host Room:** Pemain yang membuka lobi permainan di grup (`.uno`) dan memulai pertandingan (`.start`).
- **Pemain Aktif:** Anggota grup yang bergabung ke sesi (`.join`), memantau kartu di DM, dan mengeksekusi giliran di grup (`.play`, `.draw`).
- **Bot Wasit (Sistem):** Mengocok dek, mengirim kartu rahasia via DM, memvalidasi aturan kartu, mengirim stiker kartu terbuka ke grup, serta menegakkan batas waktu giliran.

## 3. Kebutuhan Fungsional (*Functional Requirements*)
- **FR-01 Manajemen Lobi:** Pemain dapat membuat room baru per grup (`1 grup = 1 sesi aktif`), bergabung, atau keluar sebelum permainan dimulai.
- **FR-02 Distribusi Kartu Rahasia:** Saat `.start` dijalankan, sistem mengocok 108 kartu UNO standar, membagikan 7 kartu ke tiap pemain via DM, dan membuka 1 kartu awal (non-Wild Draw 4) di grup.
- **FR-03 Validasi Aturan Kartu:** Sistem hanya menerima kartu yang cocok berdasarkan **warna**, **angka/simbol**, atau kartu **Wild**, serta menolak input di luar giliran pemain.
- **FR-04 Efek Kartu Spesial:** Mendukung penuh kartu `Skip`, `Reverse` (pada 2 pemain bertindak seperti `Skip`), `Draw Two (+2)`, `Wild`, dan `Wild Draw Four (+4)` beserta pemilihan warna baru.
- **FR-05 Penalti Lupa UNO:** Pemain yang menyisakan 1 kartu wajib mengetik `.uno!`. Jika lawan mengetik `.catch` sebelum pemain tersebut melapor, sistem memberi penalti +2 kartu.
- **FR-06 Proteksi Anti-AFK:** Setiap giliran memiliki batas waktu 45 detik (dapat dikonfigurasi). Secara default bot menjalankan `auto_play` (atau `auto_draw` sesuai konfigurasi `AFK_MODE` / `.rule afk`) dan memindahkan giliran.
- **FR-07 Daur Ulang Dek:** Jika tumpukan ambil (`drawPile`) habis, seluruh tumpukan buang (`discardPile`) kecuali kartu teratas dikocok ulang menjadi dek baru.

## 4. Kebutuhan Non-Fungsional (*Non-Functional Requirements*)
- **NFR-01 Anti-Ban Rate Limiting:** Seluruh pesan keluar wajib melewati antrean berjeda (*jitter* acak 450–850 ms) agar pembagian kartu ke banyak DM tidak memicu pembatasan akun WhatsApp.
- **NFR-02 Concurrency Safety:** Setiap room dilindungi *mutex lock* per `groupJid` untuk mencegah *race condition* saat dua pemain mengirim perintah di milidetik yang sama.
- **NFR-03 Performa & Aset:** 108 aset stiker kartu `.webp` (`512x512` px) dimuat ke memori saat startup agar pengiriman stiker ke grup berjalan di bawah 1 detik.

## 5. Matriks Perintah Chat (*Command Specification*)

| Perintah | Ruang Lingkup | Aktor | Deskripsi & Validasi |
| :--- | :--- | :--- | :--- |
| `.uno` | Grup | Semua anggota | Membuka lobi permainan baru jika belum ada sesi aktif di grup. |
| `.join` | Grup | Semua anggota | Bergabung ke lobi (maksimal 10 pemain, status room harus `LOBBY`). |
| `.leave` | Grup | Pemain terdaftar | Keluar dari lobi sebelum game dimulai (jika aktif, dianggap menyerah). |
| `.start` | Grup | Host / Pemain | Memulai permainan (minimal 2 pemain), mengocok dek, dan mengirim DM kartu. |
| `.play <warna> <nilai>` | Grup | Pemain giliran | Memainkan kartu, misal `.play merah 7` atau `.play wild biru`. |
| `.draw` | Grup | Pemain giliran | Mengambil 1 kartu dari dek jika tidak ada kartu yang bisa dimainkan. |
| `.uno!` | Grup | Pemain sisa 1 kartu | Deklarasi kartu sisa satu agar terhindar dari penalti `.catch`. |
| `.catch` | Grup | Pemain lain | Menangkap pemain yang sisa 1 kartu tetapi belum mengetik `.uno!` (+2 kartu). |
| `.hand` | Grup / DM | Pemain aktif | Meminta bot mengirim ulang daftar kartu/batu terbaru ke DM pemain. |
| `.stop` | Grup | Host / Admin Grup | Menghentikan paksa sesi permainan dan membersihkan memori room. |
| `.rule [opsi]` | Grup | Host / Pemain | Mengatur aturan kustom meja (misal `.rule standar`, `.rule seru`, `.rule lanjut`, atau aturan game lain). |
| `.addbot [n]` / `.delbot` | Grup | Host / Pemain | Menambah atau menghapus pemain Bot AI di lobi. |
| `.hint` / `.saran` | Grup / DM | Pemain aktif | Meminta saran langkah terbaik (UNO di DM atau Tebak Kata). |
| `.rank [game]` | Grup / DM | Semua pengguna | Melihat statistik & peringkat pribadi per game. |
| `.leaderboard [game\|all]` | Grup / DM | Semua pengguna | Menampilkan Top 10 pemain per game atau gabungan (`.lb all`). |
| `.ai <pertanyaan>` | Grup / DM | Semua pengguna | Bertanya ke asisten AI Gemini (`.ai reset` untuk menghapus memori chat). |
| `.tanya <pertanyaan>` | Grup / DM | Pemain Tebak Kata | Mengajukan pertanyaan Ya/Tidak pada sesi Tebak Kata / 20 Pertanyaan aktif. |
| `.help [game]` | Grup / DM | Semua pengguna | Menampilkan panduan utama atau panduan detail per game. |
| `.domino`, `.cangkulan`, `.kuis`, `.tebakkata`, `.undercover` | Grup (dan DM untuk Kuis/Tebak Kata) | Semua pengguna | Membuka sesi modul game tambahan sesuai aturan *1 chat = 1 sesi aktif*. |
