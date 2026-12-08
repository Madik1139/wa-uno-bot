# WA-UNO Bot (WA Game Bot)

Bot multi-game & asisten AI untuk WhatsApp menggunakan Node.js, TypeScript, `@whiskeysockets/baileys`, SQLite (`better-sqlite3`), dan Gemini AI.

## Permainan & Fitur Utama
- **6 Modul Game:**
  - **UNO (`.uno`)** — 2–10 pemain di grup, kartu rahasia via DM, 108 stiker kartu WebP, aturan kustom lobi (`.rule`), combo, bot AI (`.addbot`), dan saran langkah (`.hint`).
  - **Domino / Gaple (`.domino`, `.gaple`)** — 2–4 pemain di grup dengan manajemen batu rahasia via DM.
  - **Remi Cangkulan (`.cangkulan`, `.remi`)** — 2–6 pemain di grup dengan kartu rahasia via DM.
  - **Kuis Trivia (`.kuis`, `.trivia`)** — Kuis topik bebas untuk Grup maupun DM.
  - **Tebak Kata / 20 Pertanyaan (`.tebakkata`, `.tk`, `.20q`)** — AI Game Master untuk Grup maupun DM.
  - **Undercover / Mr. White (`.undercover`, `.uc`)** — Permainan deduksi sosial (minimal 3 pemain) dengan distribusi kata rahasia via DM.
- **Asisten AI (`.ai` / `.tanya`)** — Integrasi Gemini API dengan memori percakapan jangka pendek per chat (`.ai reset`), komentar permainan opsional, serta *cooldown* dan batas harian.
- **Statistik & Leaderboard** — Pencatatan skor permanen di SQLite dengan perintah `.rank [game]` dan `.leaderboard [game|all]`.
- **Anti-Ban & Stabilitas** — Antrean pesan keluar (`OutgoingQueue` dengan konkurensi 1 + *jitter* 450–850 ms), *rate limiter* perintah masuk, normalisasi JID/LID, dan *auto-reconnect*.

## Struktur Folder
```text
wa-uno-bot/
├── AGENTS.md                       # Pedoman arsitektur & pengembangan
├── README.md                       # Panduan proyek & cara menjalankan
├── .env.example                    # Template variabel lingkungan
├── ecosystem.config.cjs            # Konfigurasi PM2 untuk produksi
├── .github/workflows/ci.yml        # Pipeline CI (typecheck + vitest)
├── assets/cards/                   # 108 aset stiker kartu UNO (.webp 512x512)
├── scripts/
│   └── generateCards.ts            # Generator stiker kartu WebP via sharp
├── docs/
│   ├── 01-PRD.md                   # Product Requirements & Matriks Perintah
│   ├── 02-ARCHITECTURE.md          # Arsitektur Sistem & State Machine
│   ├── 03-ERD-SCHEMA.md            # ERD SQLite & Kontrak Tipe Data
│   ├── 04-FLOWCHARTS.md            # Flowchart & Sequence Diagram
│   ├── 05-GAME-RULES-SPEC.md       # Aturan UNO & Edge Cases
│   ├── 06-UX-MESSAGE-TEMPLATES.md  # Format Pesan Grup & DM
│   ├── 07-TEST-PLAN.md             # Rencana & Cakupan Pengujian (Vitest)
│   ├── 08-ADR.md                   # Architecture Decision Records
│   ├── 09-RUNBOOK-OPS.md           # Panduan Operasional & PM2
│   └── 10-SECURITY-ABUSE.md        # Keamanan, Anti-Spam & Protokol JID/LID
├── src/
│   ├── index.ts                    # Entrypoint aplikasi & graceful shutdown
│   ├── adapter/                    # Baileys transport, command parser, queue, Gemini AI client
│   ├── core/                       # GameRegistry, GameModule contract, SessionStore
│   ├── engine/                     # Pure UNO game engine
│   ├── formatter/                  # Template pesan grup, DM, help, dan leaderboard
│   ├── games/                      # Modul game terisolasi (uno, domino, cangkulan, trivia, twentyQuestions, undercover)
│   ├── store/                      # RoomStore, AssetCache, StatsRepository (SQLite)
│   └── types/                      # Kontrak tipe data TypeScript
└── tests/                          # Unit & integration test suite (Vitest)
```

## Mulai Cepat

### 1. Instalasi & Konfigurasi
```bash
npm install
cp .env.example .env
```
Sesuaikan nilai di `.env` (terutama `GEMINI_API_KEY` jika ingin mengaktifkan fitur AI dan game berbasis AI).

### 2. Generate Aset Stiker Kartu (opsional jika belum ada)
```bash
npm run generate:cards
```

### 3. Verifikasi Typecheck & Pengujian
```bash
npm run typecheck
npm test
```

### 4. Menjalankan Bot
Mode pengembangan:
```bash
npm run dev
```

Mode produksi (build + PM2):
```bash
npm run build
pm2 start ecosystem.config.cjs
```
Saat pertama kali dijalankan, pindai QR Code yang muncul di terminal menggunakan WhatsApp (Perangkat Tertaut).

## Panduan Perintah
Ketik `.help` di grup atau DM untuk melihat daftar lengkap permainan dan perintah, atau `.help <game>` (misal `.help uno`, `.help domino`, `.help undercover`) untuk panduan detail per game. Detail spesifikasi lainnya tersedia di folder `docs/`.
