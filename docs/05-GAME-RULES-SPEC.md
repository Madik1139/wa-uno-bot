# 05 - Game Rules & Edge-Case Specification

## 1. Komposisi Dek Standar (Total 108 Kartu)
- **4 Warna Utama (`red`, `yellow`, `green`, `blue`):** masing-masing 25 kartu:
  - `0` (1 kartu per warna = 4)
  - `1` s/d `9` (2 kartu per warna = 72)
  - `skip`, `reverse`, `draw2` (2 kartu per warna = 24)
- **Kartu Wild (`wild`):** 8 kartu:
  - `wild` (4 kartu)
  - `wild_draw4` (4 kartu)

## 2. Aturan Kartu Awal (First Discard Card)
Saat `.start` dijalankan, ambil 1 kartu teratas dari `drawPile` sebagai kartu pembuka:
- Jika kartu adalah **`wild_draw4`**: kembalikan ke dalam `drawPile`, kocok ulang, dan ambil kartu baru.
- Jika kartu adalah **`wild`**: pemain pertama (`turnIndex = 0`) bebas memilih warna saat giliran pertamanya.
- Jika kartu adalah **`skip`**: pemain pertama dilewati, giliran langsung pindah ke indeks 1.
- Jika kartu adalah **`reverse`**: arah putaran menjadi `-1` (berlawanan jarum jam), giliran dimulai dari pemain terakhir.
- Jika kartu adalah **`draw2`**: pemain pertama wajib menarik 2 kartu dan kehilangan gilirannya.

## 3. Edge Cases saat Permainan Berlangsung
- **Reverse pada 2 Pemain:** Jika `players.length === 2`, kartu `reverse` bertindak persis seperti kartu `skip` (pemain yang mengeluarkan `reverse` langsung mendapat giliran lagi).
- **Aturan Stacking (+2 / +4):** Secara default **NONAKTIF** (pemain yang terkena `+2` atau `+4` langsung menerima kartu hukuman dan melewati gilirannya). Dapat diaktifkan melalui flag konfigurasi room `allowStacking: boolean`.
- **Jendela Penalti `.uno!` dan `.catch`:**
  - Saat pemain membuang kartu ke-2 terakhir (menyisakan 1 kartu di tangan), status `player.calledUno` diset `false`.
  - Pemain boleh mengetik `.uno!` bersamaan atau segera setelah `.play`.
  - Selama `player.hand.length === 1 && !player.calledUno`, pemain lain dapat mengirim `.catch` untuk menghukum pemain tersebut menarik **2 kartu** dari dek.
- **Dek Habis saat Penarikan Hukuman:** Jika sisa `drawPile` kurang dari jumlah kartu yang harus ditarik (misalnya butuh 4 kartu tetapi `drawPile` sisa 2), tarik 2 kartu yang ada, kocok ulang `discardPile` (kecuali kartu teratas) menjadi `drawPile` baru, lalu tarik 2 kartu sisanya.
