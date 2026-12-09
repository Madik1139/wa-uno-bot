# 10 - Security, Anti-Abuse & WhatsApp Protocol Spec

## 1. Normalisasi Identitas WhatsApp (`@s.whatsapp.net` vs `@lid`)
Pada protokol WhatsApp Multi-Device terbaru, partisipan di dalam grup sering dikirim dengan format Linked ID (`123456789@lid`) alih-alih nomor telepon (`62812xxx@s.whatsapp.net`):
- **Aturan Wajib:** Helper `normalizePlayerJid(msg)` mengekstrak `msg.key.participantPn` (jika tersedia) atau memetakan `@lid` ke JID utama pemain, sambil menyimpan `dmJidMap` di adapter agar pengiriman DM tetap memakai transport JID natif yang konsisten dengan sesi.
- **Konsistensi Sesi:** ID pemain yang dinormalisasi saat `.join` dipetakan secara konsisten melalui `resolveTransportJid(jid)` ke `sock.sendMessage(...)` agar kartu/peran DM terkirim tepat sasaran.

## 2. Proteksi Anti-Spam Perintah Masuk (*Incoming Rate Limiter*)
Untuk mencegah bot membalas puluhan pesan per detik akibat member grup yang melakukan *flooding*:
- **Per-User Cooldown:** Terapkan jeda minimal **1.500 ms (1,5 detik)** per `senderJid` untuk setiap perintah yang masuk. Perintah yang dikirim lebih cepat dari batas ini diabaikan secara diam-diam (*silent drop*) tanpa membalas pesan error.
- **Panjang Pesan Maksimal:** Parser UNO membatasi perintah teks maksimal **64 karakter** (kecuali `.ai` hingga **300 karakter**), dan seluruh modul game membersihkan serta membatasi panjang input sebelum dikirim ke AI atau template pesan.
- **Pembatasan AI:** Perintah `.ai` memiliki *cooldown* terpisah per pengguna (`AI_COOLDOWN_MS`), per grup (`AI_GROUP_COOLDOWN_MS`), serta kuota harian (`AI_DAILY_LIMIT`) yang juga melindungi `aiClient.generate()` pada modul game AI.

## 3. Kontrol Akses Grup (*Group Allowlist*)
- Dukung konfigurasi `GROUP_ACCESS_MODE=public | allowlist` di `.env`.
- Jika mode `allowlist` aktif dan bot diundang ke grup yang tidak terdaftar di `ALLOWED_GROUP_JIDS`, bot tidak merespons perintah apa pun (atau otomatis keluar grup sesuai kebijakan).

## 4. Isolasi Sesi & Keamanan File
- Seluruh file kredensial di folder `auth_info/` wajib memiliki permission terbatas (`chmod 700` di Linux) dan dilarang keras dicatat ke dalam log (`pino`).
