# 09 - Deployment & Operations Runbook

## 1. Variabel Lingkungan (`.env.example`)
```env
NODE_ENV=development
BOT_PREFIX=.
TURN_TIMEOUT_MS=45000
LOBBY_TIMEOUT_MS=300000
QUEUE_MIN_DELAY_MS=450
QUEUE_MAX_DELAY_MS=850
INCOMING_COOLDOWN_MS=1500
ALLOW_STACKING=false
AFK_MODE=auto_play
GROUP_ACCESS_MODE=public
ALLOWED_GROUP_JIDS=
LOG_LEVEL=info
BAILEYS_LOG_LEVEL=warn
PAIRING_PHONE_NUMBER=
GEMINI_API_KEY=
GEMINI_MODEL=gemini-flash-lite-latest
GEMINI_FALLBACK_MODELS=gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-flash-latest
AI_COOLDOWN_MS=8000
AI_GROUP_COOLDOWN_MS=15000
AI_DAILY_LIMIT=150
AI_COMMENTARY=true
AI_COMMENTARY_COOLDOWN_MS=30000
AI_RECAP=true
BOT_TURN_DELAY_MS=1500
```

## 2. Daftar Periksa Keamanan Sebelum Push ke Git
Pastikan `.gitignore` mencakup seluruh berkas sensitif berikut:
- `node_modules/`
- `auth_info/` *(Berisi kunci kriptografi sesi WhatsApp)*
- `data/*.sqlite`
- `.env`

## 3. Penanganan Error Koneksi WhatsApp (Baileys Disconnect Reasons)
- **`DisconnectReason.connectionClosed` / `timedOut` / `restartRequired` (515):** Bot otomatis melakukan *reconnect* dengan jeda eksponensial (2s, 4s, 8s) tanpa menghapus folder `auth_info/`.
- **`DisconnectReason.loggedOut` (401):** Sesi perangkat tertaut dicabut dari HP. Hentikan proses bot, hapus folder `auth_info/`, lalu jalankan ulang bot untuk memindai QR Code baru.
- **`DisconnectReason.badSession` (500) / 405:** Bot melakukan *reconnect* dengan *exponential backoff* (3s–30s); jika terus gagal atau kredensial lokal rusak, hapus `auth_info/` dan tautkan ulang perangkat.

## 4. Menjalankan di Produksi (Linux VPS dengan PM2)
```bash
npm run build
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```
