# 06 - UX Copywriting & Message Templates

## Prinsip Format Pesan
- Gunakan format bold dan italic WhatsApp (`*teks*`, `_miring_`) secara konsisten agar mudah dipindai di layar ponsel.
- Gunakan indikator warna baku: 🔴 Merah (`red`), 🟡 Kuning (`yellow`), 🟢 Hijau (`green`), 🔵 Biru (`blue`), 🌈 Wild (`wild`).

## Template Pesan Grup (Meja Publik)

### 1. Lobi Dibuka (`.uno`)
```text
🎴 *MEJA UNO DIBUKA!*
Host: @{{hostName}}
Pemain (1/10):
1. {{hostName}}

Ketik *.join* untuk ikut bermain (Min. 2 pemain).
Ketik *.start* jika semua sudah siap.
```

### 2. Giliran Pemain (Setelah `.play` atau `.start`)
*(Dikirim tepat setelah stiker kartu terbaru)*
```text
🎯 *Kartu Aktif:* {{colorEmoji}} *{{cardLabel}}*
🔄 *Arah:* {{directionText}}
👉 *Giliran:* @{{nextPlayerName}} ({{nextPlayerCardCount}} kartu)

_Ketik `.play <warna> <nilai>` atau `.draw` (Batas waktu: 45 detik)_
```

### 3. Peringatan Sisa 1 Kartu
```text
⚠️ @{{playerName}} tinggal memiliki *1 KARTU*!
```

### 4. Kemenangan (`.play` kartu terakhir)
```text
🏆 *PERMAINAN SELESAI!*
Selamat kepada *@{{winnerName}}* sebagai pemenang!

📊 *Sisa Kartu Pemain Lain:*
{{remainingHandsList}}

Ketik *.uno* untuk membuka ronde baru.
```

## Template Pesan DM (Kartu Rahasia)

### Daftar Kartu di Tangan
```text
🃏 *KARTU DI TANGANMU (Grup: {{groupName}})*
Total: *{{cardCount}} kartu*

{{formattedCardList}}

💡 *Cara main di grup:* ketik `.play merah 7` atau `.play wild biru`
```
