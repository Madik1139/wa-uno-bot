# 04 - Flowcharts & Sequence Diagrams

## 1. Flowchart Eksekusi Perintah `.play`

```mermaid
flowchart TD
    Start(["Pesan Masuk: .play warna nilai"]) --> CheckRoom{"Room Aktif & Status PLAYING?"}
    CheckRoom -- "Tidak" --> Ignore(["Abaikan Pesan"])
    CheckRoom -- "Ya" --> CheckLock{"room.isProcessing == true?"}
    CheckLock -- "Ya" --> Busy(["Balas: Tunggu giliran diproses"])
    CheckLock -- "Tidak" --> SetLock["Kunci Mutex: isProcessing = true"]

    SetLock --> CheckTurn{"Pengirim == Pemain Giliran?"}
    CheckTurn -- "Tidak" --> ErrTurn["Balas: Bukan giliranmu"] --> Unlock
    CheckTurn -- "Ya" --> CheckHand{"Kartu Ada di Tangan Pemain?"}
    CheckHand -- "Tidak" --> ErrHand["Balas: Kamu tidak punya kartu itu"] --> Unlock
    CheckHand -- "Ya" --> CheckRule{"Cocok Warna / Nilai / Wild?"}
    CheckRule -- "Tidak" --> ErrRule["Balas: Kartu tidak cocok"] --> Unlock

    CheckRule -- "Ya" --> Mutate["Pindahkan Kartu ke discardPile & Reset Timer"]
    Mutate --> CheckWin{"Jumlah Kartu Pemain == 0?"}
    CheckWin -- "Ya" --> EndGame["Set Status FINISHED & Umumkan Pemenang"] --> Unlock
    CheckWin -- "Tidak" --> ApplyEffect["Jalankan Efek Skip / Reverse / +2 / +4 & Hitung nextIndex"]
    ApplyEffect --> SyncMsg["Masukkan Stiker Grup & Update Kartu DM ke OutQueue"]
    SyncMsg --> Unlock["Buka Mutex: isProcessing = false"]
```

## 2. Sequence Diagram Distribusi Kartu & Giliran (Grup vs DM)

```mermaid
sequenceDiagram
    actor Host as Host (Grup)
    participant Group as Grup WhatsApp
    participant Bot as WA-UNO Engine
    participant Queue as Outgoing Queue (Jitter)
    actor P2 as Pemain 2 (DM)

    Host->>Group: .start
    Group->>Bot: Event messages.upsert (groupJid)
    Bot->>Bot: Kocok 108 kartu (Fisher-Yates) & bagi 7 kartu/pemain

    loop Setiap Pemain
        Bot->>Queue: Enqueue daftar kartu rahasia (DM)
        Queue-->>Host: DM: Daftar 7 kartu awal
        Queue-->>P2: DM: Daftar 7 kartu awal
    end

    Bot->>Queue: Enqueue stiker kartu terbuka + info giliran
    Queue-->>Group: Stiker Kartu Awal & "Giliran: Pemain 2"
    Bot->>Bot: Mulai Timer AFK 45 detik untuk Pemain 2

    P2->>Group: .play merah 5
    Group->>Bot: Validasi giliran & aturan kartu
    Bot->>Bot: Reset Timer & pindahkan giliran berikutnya
    Bot->>Queue: Enqueue stiker Merah 5 ke Grup
    Bot->>Queue: Enqueue sisa kartu terbaru ke DM Pemain 2
    Queue-->>Group: Stiker Merah 5 & Info Giliran Berikutnya
    Queue-->>P2: DM: Sisa 6 kartu di tangan
```
