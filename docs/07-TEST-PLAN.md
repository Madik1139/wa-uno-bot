# 07 - QA & Unit Test Plan (Vitest)

## Cakupan Pengujian Wajib (`tests/unoEngine.test.ts`)

| ID Test | Skenario Pengujian | Input / Kondisi Awal | Hasil yang Diharapkan (*Expected*) |
| :--- | :--- | :--- | :--- |
| **UT-01** | Inisialisasi Dek | Panggil `createDeck()` | Mengembalikan tepat 108 kartu dengan distribusi warna & simbol valid. |
| **UT-02** | Validasi Warna Cocok | Kartu atas `red_5`, pemain main `red_9` | Valid (`true`), `discardPile` bertambah 1, tangan berkurang 1. |
| **UT-03** | Validasi Angka Cocok | Kartu atas `red_5`, pemain main `blue_5` | Valid (`true`), warna aktif berubah menjadi `blue`. |
| **UT-04** | Tolak Kartu Tidak Cocok | Kartu atas `red_5`, pemain main `green_2` | Throw error `INVALID_CARD_MATCH`, state room tidak berubah. |
| **UT-05** | Tolak Salah Giliran | `turnIndex = 0`, pemain indeks `1` kirim `.play` | Throw error `NOT_YOUR_TURN`. |
| **UT-06** | Kartu Wild & Ganti Warna | Pemain main `wild` dengan `chosenColor: 'yellow'` | Valid (`true`), kartu berikutnya wajib cocok dengan `yellow` atau `wild`. |
| **UT-07** | Reverse 2 Pemain | `players.length = 2`, pemain 0 main `reverse` | `turnIndex` tetap `0` (pemain 0 main lagi). |
| **UT-08** | Reverse 3+ Pemain | `players.length = 3`, `turnIndex = 0`, main `reverse` | `direction` menjadi `-1`, `turnIndex` berpindah ke `2`. |
| **UT-09** | Efek Draw Two (`+2`) | Pemain 0 main `draw2` pada 3 pemain | Pemain 1 bertambah 2 kartu dan dilewati; `turnIndex` pindah ke `2`. |
| **UT-10** | Penalti Lupa UNO | Pemain 0 sisa 1 kartu (`calledUno = false`), pemain 1 `.catch` | Pemain 0 bertambah 2 kartu; `calledUno` tetap `false`. |
| **UT-11** | Daur Ulang Dek Habis | `drawPile.length = 0`, `discardPile.length = 15`, pemain `.draw` | `drawPile` terisi 14 kartu teracak, `discardPile` menyisakan 1 kartu atas, pemain mendapat 1 kartu. |
| **UT-12** | Kondisi Menang | Pemain 0 sisa 1 kartu sah dan memainkannya | `room.status` berubah menjadi `'FINISHED'`, pemenang tercatat. |

## Cakupan Test Suite Tambahan (`npm test`)
Selain 12 skenario inti di `tests/unoEngine.test.ts`, suite pengujian Vitest juga mencakup:
- **Adapter & Transport:** `tests/commandParser.test.ts`, `tests/outgoingQueue.test.ts`, `tests/botController.test.ts`, `tests/aiClient.test.ts`, `tests/messageTemplates.test.ts`.
- **Store & Aset:** `tests/assetCache.test.ts` (validasi 108 stiker WebP 512x512 < 100 KB), `tests/roomStore.test.ts`, `tests/statsRepository.test.ts`.
- **Multi-Game Core & Modules:** `tests/core/*` (`GameRegistry`, `SessionStore`, isolasi sesi multi-game) dan `tests/games/*` (engine & controller untuk Cangkulan, Domino, Trivia, Twenty Questions, dan Undercover).
