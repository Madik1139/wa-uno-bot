# 02 - System Architecture & Finite State Machine

## 1. Diagram Arsitektur 4 Lapisan
Pemisahan lapisan berikut memastikan **Core Game Engine** dapat diuji menggunakan *unit test* tanpa memerlukan koneksi WhatsApp aktif.

```mermaid
flowchart TB
    subgraph External["WhatsApp Ecosystem"]
        WAGroup["Grup WhatsApp (Meja Publik)"]
        WADM["Chat Pribadi / DM (Kartu Rahasia)"]
    end

    subgraph Adapter["1. Transport & Queue Layer"]
        Baileys["Baileys WebSocket Client"]
        Parser["Command Parser & JID/LID Normalizer"]
        OutQueue["Outgoing Message Queue (p-queue + Jitter)"]
    end

    subgraph Domain["2. Session & Core Game Engine"]
        Router["Session Router & Per-Room Mutex"]
        Engine["Pure UNO State Machine (108 Cards)"]
        Timer["Turn Watchdog Timer (45s AFK Handler)"]
    end

    subgraph Storage["3. State & Asset Layer"]
        MemStore["In-Memory Room Map (TTL Cleanup)"]
        DB["SQLite (Stats & Leaderboard)"]
        Assets["WebP Sticker Buffer Cache (108 Files)"]
    end

    WAGroup <--> Baileys
    WADM <--> Baileys
    Baileys --> Parser --> Router
    Router <--> Engine
    Router <--> Timer
    Router <--> MemStore
    Engine --> DB
    Engine --> OutQueue
    Assets --> OutQueue
    OutQueue --> Baileys
```

## 2. Finite State Machine (`GameRoom` Lifecycle)

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> LOBBY : .uno (Buat Room)
    LOBBY --> LOBBY : .join / .leave
    LOBBY --> IDLE : .stop atau Timeout 5 Menit
    LOBBY --> DEALING : .start (Min. 2 Pemain)
    DEALING --> PLAYING : Kartu DM & Kartu Awal Terkirim
    PLAYING --> PLAYING : .play / .draw / Auto-Draw AFK
    PLAYING --> FINISHED : Hand Pemain == 0
    PLAYING --> IDLE : .stop (Force Stop)
    FINISHED --> IDLE : Simpan Skor & Hapus Room
    IDLE --> [*]
```
