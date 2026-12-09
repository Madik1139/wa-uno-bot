# 08 - Architecture Decision Records (ADR)

## ADR-001: Penggunaan Protokol Multi-Device (Baileys) vs WhatsApp Cloud API
- **Status:** Accepted
- **Konteks:** Bot membutuhkan kemampuan membaca pesan grup secara real-time, mengirim stiker, dan mengirimkan DM kartu secara bersamaan.
- **Keputusan:** Menggunakan `@whiskeysockets/baileys`.
- **Konsekuensi:** Bot dapat beroperasi penuh di dalam grup WhatsApp biasa tanpa biaya per percakapan, namun wajib menggunakan nomor cadangan dan antrean jeda pesan (*rate limiter*) untuk mencegah pemblokiran akun.

## ADR-002: Penyimpanan State Aktif di Memori (`Map`) + Persistensi SQLite
- **Status:** Accepted
- **Konteks:** Setiap giliran UNO membutuhkan pembacaan dan mutasi array kartu dalam hitungan milidetik.
- **Keputusan:** Menyimpan `GameRoom` dan sesi game aktif pada struktur `Map` di RAM, sementara statistik kemenangan dan aturan grup disimpan secara sinkron ke SQLite (`better-sqlite3` mode WAL).
- **Konsekuensi:** Latensi pemrosesan giliran mendekati 0 ms tanpa ketergantungan server Redis eksternal, dengan konsekuensi sesi yang sedang berlangsung akan ter-reset jika proses Node.js di-restart.

## ADR-003: Pre-Rendered Static WebP Stickers vs Dynamic Canvas Rendering
- **Status:** Accepted
- **Konteks:** Me-render gambar kartu setiap kali pemain mengeluarkan kartu akan membebani CPU saat beberapa grup bermain bersamaan.
- **Keputusan:** Men-generate 108 aset kartu `.webp` (512x512 px) sekali saat proses build (`scripts/generateCards.ts`) dan memuatnya ke `Map<string, Buffer>` saat startup.
- **Konsekuensi:** Penggunaan RAM bertambah sekitar ~8–12 MB, tetapi waktu respons pengiriman stiker ke grup menjadi konstan dan sangat cepat.
