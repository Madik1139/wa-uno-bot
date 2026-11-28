# WA-UNO Bot — Spec-Driven Workspace

Repositori spesifikasi lengkap untuk membangun **Bot Game Kartu UNO Multiplayer di WhatsApp** menggunakan Node.js, TypeScript, dan `@whiskeysockets/baileys`.

## Struktur Folder
```text
wa-uno-bot/
├── AGENTS.md                     # Instruksi otomatis & guardrail untuk Antigravity Agent
├── README.md                     # Panduan mulai cepat
├── .env.example                  # Template variabel lingkungan
├── .gitignore                    # Daftar pengecualian file sensitif
├── .github/workflows/ci.yml      # Pipeline verifikasi otomatis (tsc + vitest)
├── docs/
│   ├── 01-PRD.md                 # Product Requirements Document
│   ├── 02-ARCHITECTURE.md        # Arsitektur 4 Lapis & State Machine
│   ├── 03-ERD-SCHEMA.md          # ERD SQLite & Kontrak Tipe Data
│   ├── 04-FLOWCHARTS.md          # Flowchart & Sequence Diagram
│   ├── 05-GAME-RULES-SPEC.md     # Aturan UNO & Edge Cases
│   ├── 06-UX-MESSAGE-TEMPLATES.md# Format Pesan Grup & DM
│   ├── 07-TEST-PLAN.md           # 12 Skenario Unit Test (Vitest)
│   ├── 08-ADR.md                 # Architecture Decision Records
│   ├── 09-RUNBOOK-OPS.md         # Panduan Operasional & PM2
│   ├── 10-SECURITY-ABUSE.md      # Anti-Spam & Protokol JID/LID
│   └── 11-IMPLEMENTATION-PLAN.md # Roadmap Bertahap (Milestone 1–5)
└── src/
    └── types/game.ts             # Kontrak tipe data inti TypeScript
```

## Cara Menggunakan di Google Antigravity IDE
1. Ekstrak file ZIP ini ke folder proyek baru (misalnya `wa-uno-bot/`) lalu buka folder tersebut di **Google Antigravity IDE**.
2. Salin `.env.example` menjadi `.env`.
3. Jalankan perintah bertahap di panel **Agent** Antigravity:
   - **Milestone 1:** *"Baca AGENTS.md dan folder docs/. Kerjakan Milestone 1 pada docs/11-IMPLEMENTATION-PLAN.md: buat package.json, tsconfig.json, src/engine/unoEngine.ts, dan tests/unoEngine.test.ts. Jalankan vitest hingga semua 12 test lulus."*
   - **Milestone 2:** *"Kerjakan Milestone 2: buat scripts/generateCards.ts menggunakan sharp untuk merender 108 stiker kartu WebP 512x512 ke assets/cards/ serta src/store/assetCache.ts."*
   - **Milestone 3:** *"Kerjakan Milestone 3: implementasikan src/store/roomStore.ts (dengan mutex lock & auto-draw timer 45 detik) dan src/adapter/outgoingQueue.ts."*
   - **Milestone 4:** *"Kerjakan Milestone 4: implementasikan src/formatter/messageTemplates.ts dan src/adapter/whatsapp.ts menggunakan Baileys sesuai docs/04-FLOWCHARTS.md dan docs/10-SECURITY-ABUSE.md."*
