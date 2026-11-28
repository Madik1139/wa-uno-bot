# AGENTS.md — Pedoman Pengembangan WA-UNO Bot

## Konteks Proyek
Proyek ini adalah bot game kartu UNO multiplayer untuk WhatsApp menggunakan Node.js, TypeScript, dan `@whiskeysockets/baileys`. Seluruh spesifikasi fungsional, arsitektur, aturan domain, dan rencana pengujian berada di folder `docs/`:
- `docs/01-PRD.md` — Product Requirements Document & Matriks Perintah
- `docs/02-ARCHITECTURE.md` — Arsitektur 4 Lapisan & Finite State Machine
- `docs/03-ERD-SCHEMA.md` — Entity Relationship Diagram & Kontrak Tipe Data
- `docs/04-FLOWCHARTS.md` — Flowchart Validasi Kartu & Sequence Diagram Grup–DM
- `docs/05-GAME-RULES-SPEC.md` — Spesifikasi Aturan UNO & Edge Cases
- `docs/06-UX-MESSAGE-TEMPLATES.md` — Template Pesan UX Grup & DM
- `docs/07-TEST-PLAN.md` — Rencana Pengujian Unit Test (Vitest)
- `docs/08-ADR.md` — Architecture Decision Records
- `docs/09-RUNBOOK-OPS.md` — Deployment & Operations Runbook
- `docs/10-SECURITY-ABUSE.md` — Keamanan, Anti-Spam & Protokol JID/LID
- `docs/11-IMPLEMENTATION-PLAN.md` — Roadmap Implementasi & Definition of Done

## Aturan Arsitektur Wajib
1. **Strict Separation of Concerns:** Modul `src/engine/` tidak boleh mengimpor `@whiskeysockets/baileys` atau melakukan operasi I/O jaringan. Semua aturan UNO harus berupa *pure functions* yang deterministik dan mudah diuji.
2. **Anti-Ban Protection:** Semua pengiriman pesan WhatsApp (teks maupun stiker) wajib melalui wrapper `OutgoingQueue` (`p-queue` dengan konkurensi 1 dan jeda acak 450–850 ms). Dilarang memanggil `sock.sendMessage()` langsung dari command handler.
3. **Concurrency Safety:** Setiap mutasi objek `GameRoom` wajib memeriksa dan mengunci flag `isProcessing` di dalam blok `try...finally`.
4. **Normalisasi Identitas WA:** Wajib menormalisasi pengirim grup (`@lid` maupun `@s.whatsapp.net`) agar `Player.jid` saat `.join` selalu konsisten dengan tujuan pengiriman kartu via DM.
5. **Testing First:** Sebelum menjalankan koneksi WhatsApp, buat dan jalankan unit test menggunakan `vitest` untuk memastikan seluruh 12 skenario di `docs/07-TEST-PLAN.md` lulus 100%.
6. **Keamanan Kredensial:** Folder `auth_info/`, database `data/*.sqlite`, dan `.env` wajib terdaftar di `.gitignore`.
