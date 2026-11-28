# 11 - Implementation Roadmap & Definition of Done (DoD)

## Milestone 1: Project Scaffolding & Core Game Engine
- [ ] Inisialisasi `package.json`, `tsconfig.json` (strict mode), dan struktur folder `src/`.
- [ ] Implementasi `src/types/game.ts` sesuai kontrak `docs/03-ERD-SCHEMA.md`.
- [ ] Implementasi `src/engine/unoEngine.ts` (*pure functions*, tanpa dependensi jaringan).
- [ ] **DoD:** Seluruh 12 skenario di `tests/unoEngine.test.ts` lulus (`npx vitest run` hijau 100%).

## Milestone 2: Generator Aset Stiker Kartu
- [ ] Implementasi `scripts/generateCards.ts` menggunakan `sharp` untuk merender 108 kartu ke `assets/cards/*.webp` (512x512 px, ukuran file di bawah 100 KB per stiker).
- [ ] Implementasi `src/store/assetCache.ts` untuk memuat seluruh buffer WebP ke memori saat startup.
- [ ] **DoD:** Total 108 file `.webp` valid tersedia dan fungsi `getCardStickerBuffer(card)` mengembalikan `Buffer` valid untuk setiap kombinasi warna dan nilai.

## Milestone 3: Session Store, Watchdog Timer & Outgoing Queue
- [ ] Implementasi `src/store/roomStore.ts` lengkap dengan *mutex lock* (`isProcessing`) dan *auto-draw timer* 45 detik.
- [ ] Implementasi `src/adapter/outgoingQueue.ts` menggunakan `p-queue` (concurrency: 1, jitter acak 450–850 ms).
- [ ] **DoD:** Simulasi 10 pesan keluar beruntun terbukti terkirim secara berurutan dengan jeda sesuai konfigurasi.

## Milestone 4: WhatsApp Baileys Adapter & UX Formatter
- [ ] Implementasi `src/formatter/messageTemplates.ts` sesuai `docs/06-UX-MESSAGE-TEMPLATES.md`.
- [ ] Implementasi `src/adapter/whatsapp.ts` (koneksi QR/Pairing Code, *auto-reconnect*, normalisasi JID/LID, dan routing perintah grup/DM).
- [ ] **DoD:** Uji coba end-to-end di grup privat WhatsApp (minimal 2 pemain) berhasil dari `.uno` hingga `.play` kartu terakhir.

## Milestone 5: SQLite Leaderboard & Production Hardening
- [ ] Implementasi `src/store/statsRepository.ts` (`better-sqlite3`) untuk mencatat skor dan perintah `.rank` / `.leaderboard`.
- [ ] Konfigurasi `ecosystem.config.cjs` (PM2) dan `.github/workflows/ci.yml`.
- [ ] **DoD:** `npm run build` berjalan tanpa error TypeScript dan bot stabil berjalan di background.
