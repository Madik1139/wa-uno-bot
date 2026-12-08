# 02 - System Architecture & Finite State Machine

## 1. Diagram Arsitektur 4 Lapisan
Pemisahan lapisan berikut memastikan **Core Game Engine** dapat diuji menggunakan *unit test* tanpa memerlukan koneksi WhatsApp aktif.

```mermaid
flowchart TB
    subgraph External["WhatsApp Ecosystem"]
        WAGroup["Grup WhatsApp (Meja Publik)"]
        WADM["Chat Pribadi / DM (Kartu Rahasia)"]
    end

    subgraph Adapter["1. Transport, AI & Queue Layer"]
        Baileys["Baileys WebSocket Client"]
        Parser["Command Parser & JID/LID Normalizer"]
        AIClient["Gemini AI Client (Memory & Cooldown)"]
        OutQueue["Outgoing Message Queue (p-queue + Jitter)"]
    end

    subgraph Domain["2. Multi-Game Router & Pure Engines"]
        Router["UnoBotController & GameRegistry (1 Chat = 1 Game)"]
        UnoEngine["Pure UNO Engine (108 Cards)"]
        GameMods["Game Modules (Domino, Cangkulan, Trivia, 20Q, Undercover)"]
        Timer["Turn Watchdog Timer (45s AFK Handler)"]
    end

    subgraph Storage["3. State & Asset Layer"]
        MemStore["RoomStore & SessionStore (Mutex + TTL)"]
        DB["SQLite (Stats, Leaderboard & Group Rules)"]
        Assets["WebP Sticker Buffer Cache (108 Files)"]
    end

    WAGroup <--> Baileys
    WADM <--> Baileys
    Baileys --> Parser --> Router
    Router <--> AIClient
    Router <--> UnoEngine
    Router <--> GameMods
    Router <--> Timer
    Router <--> MemStore
    Router --> DB
    Router --> OutQueue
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
