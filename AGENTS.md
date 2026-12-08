# AGENTS.md — Pedoman Pengembangan WA-UNO Bot

## Konteks Proyek
Proyek ini adalah bot multi-game & asisten AI untuk WhatsApp menggunakan Node.js, TypeScript, `@whiskeysockets/baileys`, SQLite (`better-sqlite3`), dan Gemini API. Seluruh spesifikasi fungsional, arsitektur, aturan domain, operasional, dan rencana pengujian berada di folder `docs/`:
- `docs/01-PRD.md` — Product Requirements Document & Matriks Perintah
- `docs/02-ARCHITECTURE.md` — Arsitektur Sistem & Finite State Machine
- `docs/03-ERD-SCHEMA.md` — Entity Relationship Diagram & Kontrak Tipe Data
- `docs/04-FLOWCHARTS.md` — Flowchart Validasi Kartu & Sequence Diagram Grup–DM
- `docs/05-GAME-RULES-SPEC.md` — Spesifikasi Aturan UNO & Edge Cases
- `docs/06-UX-MESSAGE-TEMPLATES.md` — Template Pesan UX Grup & DM
- `docs/07-TEST-PLAN.md` — Rencana & Cakupan Pengujian (Vitest)
- `docs/08-ADR.md` — Architecture Decision Records
- `docs/09-RUNBOOK-OPS.md` — Deployment & Operations Runbook
- `docs/10-SECURITY-ABUSE.md` — Keamanan, Anti-Spam & Protokol JID/LID

## Aturan Arsitektur Wajib
1. **Strict Separation of Concerns:** Modul `src/engine/` dan `src/games/*/engine.ts` tidak boleh mengimpor `@whiskeysockets/baileys` atau melakukan operasi I/O jaringan. Semua aturan game harus berupa *pure functions* yang deterministik dan mudah diuji.
2. **Anti-Ban Protection:** Semua pengiriman pesan WhatsApp (teks maupun stiker) wajib melalui wrapper `OutgoingQueue` (`p-queue` dengan konkurensi 1 dan jeda acak 450–850 ms). Dilarang memanggil `sock.sendMessage()` langsung dari command handler.
3. **Concurrency Safety:** Setiap mutasi objek sesi (`GameRoom` atau sesi game di `SessionStore`) wajib memeriksa dan mengunci flag `isProcessing` di dalam blok `try...finally`.
4. **Normalisasi Identitas WA:** Wajib menormalisasi pengirim grup (`@lid` maupun `@s.whatsapp.net`) agar identitas pemain saat `.join` selalu konsisten dengan tujuan pengiriman kartu/peran rahasia via DM.
5. **Testing First:** Pastikan seluruh unit & integration test lulus (`npm test` / `npx vitest run`) serta `npm run typecheck` bebas error sebelum perubahan dianggap selesai.
6. **Keamanan Kredensial:** Folder `auth_info/`, database `data/*.sqlite`, dan `.env` wajib terdaftar di `.gitignore`.
