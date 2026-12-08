import type {
  TriviaAnswerMode,
  TriviaPlayerScore,
  TriviaQuestion,
  TriviaRules,
  TriviaSession,
} from './types.js';

export const TRIVIA_CORRECT_POINTS = 100;
export const TRIVIA_WRONG_PENALTY_POINTS = 25;

export const DEFAULT_TRIVIA_RULES: Readonly<TriviaRules> = {
  defaultCount: 5,
  questionTimeoutSec: 25,
  answerMode: 'first',
  wrongPenalty: false,
};

export function getEffectiveTriviaRules(
  source?: Partial<TriviaRules> | Pick<TriviaSession, 'rules'> | null,
): TriviaRules {
  const partial: Partial<TriviaRules> =
    source && 'rules' in source
      ? (source.rules ?? {})
      : ((source as Partial<TriviaRules> | null) ?? {});
  const defaultCount =
    typeof partial.defaultCount === 'number' &&
    Number.isInteger(partial.defaultCount) &&
    partial.defaultCount >= 3 &&
    partial.defaultCount <= 10
      ? partial.defaultCount
      : DEFAULT_TRIVIA_RULES.defaultCount;
  const questionTimeoutSec =
    typeof partial.questionTimeoutSec === 'number' &&
    Number.isInteger(partial.questionTimeoutSec) &&
    partial.questionTimeoutSec >= 15 &&
    partial.questionTimeoutSec <= 60
      ? partial.questionTimeoutSec
      : DEFAULT_TRIVIA_RULES.questionTimeoutSec;
  const answerMode: TriviaAnswerMode =
    partial.answerMode === 'all' ? 'all' : 'first';
  const wrongPenalty = Boolean(partial.wrongPenalty);
  return { defaultCount, questionTimeoutSec, answerMode, wrongPenalty };
}

export function updateTriviaRules(
  current: TriviaRules,
  patch: Partial<TriviaRules>,
): TriviaRules {
  return getEffectiveTriviaRules({ ...current, ...patch });
}

export const FALLBACK_TRIVIA_BANK: readonly TriviaQuestion[] = [
  {
    question: 'Planet terbesar di tata surya kita adalah?',
    options: ['Saturnus', 'Jupiter', 'Neptunus', 'Uranus'],
    correctIndex: 1,
    explanation: 'Jupiter adalah planet terbesar dengan diameter sekitar 11 kali Bumi.',
    tags: ['sains', 'ipa', 'umum'],
  },
  {
    question: 'Ibu kota negara Jepang adalah?',
    options: ['Kyoto', 'Osaka', 'Tokyo', 'Nagoya'],
    correctIndex: 2,
    explanation: 'Tokyo menjadi ibu kota Jepang sejak tahun 1868.',
    tags: ['geografi', 'umum'],
  },
  {
    question: 'Unsur kimia dengan simbol "Au" adalah?',
    options: ['Perak', 'Aluminium', 'Emas', 'Argon'],
    correctIndex: 2,
    explanation: 'Au berasal dari bahasa Latin "Aurum" yang berarti emas.',
    tags: ['sains', 'kimia', 'umum'],
  },
  {
    question: 'Siapakah proklamator kemerdekaan Indonesia bersama Ir. Soekarno?',
    options: ['Sutan Sjahrir', 'Mohammad Hatta', 'Ki Hajar Dewantara', 'Tan Malaka'],
    correctIndex: 1,
    explanation: 'Ir. Soekarno dan Drs. Mohammad Hatta memproklamasikan kemerdekaan pada 17 Agustus 1945.',
    tags: ['sejarah', 'indonesia', 'umum'],
  },
  {
    question: 'Gunung tertinggi di Indonesia adalah?',
    options: ['Gunung Semeru', 'Gunung Rinjani', 'Puncak Jaya (Carstensz)', 'Gunung Kerinci'],
    correctIndex: 2,
    explanation: 'Puncak Jaya di Papua memiliki ketinggian 4.884 meter di atas permukaan laut.',
    tags: ['geografi', 'indonesia', 'umum'],
  },
  {
    question: 'Berapa jumlah pemain satu tim sepak bola di lapangan saat kick-off?',
    options: ['9 orang', '10 orang', '11 orang', '12 orang'],
    correctIndex: 2,
    explanation: 'Satu tim sepak bola terdiri dari 11 pemain termasuk penjaga gawang.',
    tags: ['bola', 'olahraga', 'umum'],
  },
  {
    question: 'Bahasa pemrograman yang paling umum dipakai untuk memberi interaktivitas di browser web adalah?',
    options: ['JavaScript', 'C++', 'Swift', 'Kotlin'],
    correctIndex: 0,
    explanation: 'JavaScript dijalankan langsung oleh mesin browser web modern.',
    tags: ['teknologi', 'coding', 'umum'],
  },
  {
    question: 'Mamalia tercepat di darat adalah?',
    options: ['Singa', 'Cheetah', 'Kuda', 'Serigala'],
    correctIndex: 1,
    explanation: 'Cheetah mampu berlari hingga kecepatan sekitar 110-120 km/jam.',
    tags: ['hewan', 'sains', 'umum'],
  },
  {
    question: 'Negara yang terkenal dengan sebutan "Negeri Tirai Bambu" adalah?',
    options: ['Korea Selatan', 'Vietnam', 'Tiongkok', 'Thailand'],
    correctIndex: 2,
    explanation: 'Tiongkok (China) dijuluki Negeri Tirai Bambu karena tradisi dan budaya bambunya.',
    tags: ['geografi', 'umum'],
  },
  {
    question: 'Siapa pencipta karakter anime dan manga Naruto?',
    options: ['Eiichiro Oda', 'Masashi Kishimoto', 'Akira Toriyama', 'Tite Kubo'],
    correctIndex: 1,
    explanation: 'Naruto diciptakan oleh mangaka Masashi Kishimoto pada tahun 1999.',
    tags: ['anime', 'hiburan'],
  },
  {
    question: 'Samudra terluas di dunia adalah?',
    options: ['Samudra Atlantik', 'Samudra Hindia', 'Samudra Pasifik', 'Samudra Arktik'],
    correctIndex: 2,
    explanation: 'Samudra Pasifik mencakup hampir sepertiga luas permukaan Bumi.',
    tags: ['geografi', 'umum'],
  },
  {
    question: 'Organ tubuh manusia yang berfungsi memompa darah ke seluruh tubuh adalah?',
    options: ['Paru-paru', 'Ginjal', 'Hati', 'Jantung'],
    correctIndex: 3,
    explanation: 'Jantung memompa darah kaya oksigen ke seluruh organ tubuh.',
    tags: ['sains', 'biologi', 'umum'],
  },
  {
    question: 'Alat musik tradisional Angklung berasal dari provinsi?',
    options: ['Jawa Tengah', 'Jawa Barat', 'Bali', 'Sumatera Barat'],
    correctIndex: 1,
    explanation: 'Angklung berasal dari Jawa Barat dan telah diakui UNESCO sebagai warisan budaya.',
    tags: ['budaya', 'indonesia', 'umum'],
  },
  {
    question: 'Berapa hasil dari 15 × 12?',
    options: ['160', '170', '180', '190'],
    correctIndex: 2,
    explanation: '15 × 12 = 15 × 10 + 15 × 2 = 150 + 30 = 180.',
    tags: ['matematika', 'umum'],
  },
  {
    question: 'Candi Borobudur merupakan candi peninggalan agama?',
    options: ['Hindu', 'Buddha', 'Islam', 'Konghucu'],
    correctIndex: 1,
    explanation: 'Candi Borobudur dibangun oleh Dinasti Syailendra sebagai candi Buddha terbesar di dunia.',
    tags: ['sejarah', 'indonesia', 'umum'],
  },
  {
    question: 'Negara mana yang menjuarai Piala Dunia FIFA 2022 di Qatar?',
    options: ['Prancis', 'Brasil', 'Argentina', 'Kroasia'],
    correctIndex: 2,
    explanation: 'Argentina juara Piala Dunia 2022 setelah mengalahkan Prancis lewat adu penalti.',
    tags: ['bola', 'olahraga'],
  },
  {
    question: 'Gas utama yang dibutuhkan tumbuhan untuk proses fotosintesis adalah?',
    options: ['Oksigen', 'Nitrogen', 'Karbon Dioksida', 'Hidrogen'],
    correctIndex: 2,
    explanation: 'Tumbuhan menyerap karbon dioksida (CO2) dan air untuk menghasilkan glukosa dan oksigen.',
    tags: ['sains', 'biologi', 'umum'],
  },
  {
    question: 'Apa nama kapal bajak laut Luffy dalam serial One Piece?',
    options: ['Going Merry', 'Thousand Sunny', 'Red Force', 'Moby Dick'],
    correctIndex: 1,
    explanation: 'Thousand Sunny adalah kapal kedua kru Topi Jerami setelah Going Merry.',
    tags: ['anime', 'hiburan'],
  },
  {
    question: 'Pulau terbesar di Indonesia (secara keseluruhan wilayah) adalah?',
    options: ['Sumatera', 'Kalimantan', 'Papua', 'Sulawesi'],
    correctIndex: 2,
    explanation: 'Papua (New Guinea) adalah pulau terbesar di Indonesia sekaligus terbesar kedua di dunia.',
    tags: ['geografi', 'indonesia', 'umum'],
  },
  {
    question: 'Singkatan "HTTP" dalam alamat situs web berarti?',
    options: [
      'HyperText Transfer Protocol',
      'High Tech Transmission Program',
      'Hyper Terminal Text Process',
      'Host Transfer Text Protocol',
    ],
    correctIndex: 0,
    explanation: 'HTTP adalah protokol komunikasi utama untuk mentransfer dokumen web.',
    tags: ['teknologi', 'coding', 'umum'],
  },
  {
    question: 'Makanan khas Sumatera Barat yang pernah dinobatkan sebagai makanan terenak di dunia adalah?',
    options: ['Sate Padang', 'Rendang', 'Dendeng Balado', 'Gulai Tambusu'],
    correctIndex: 1,
    explanation: 'Rendang dari Minangkabau beberapa kali memuncaki daftar makanan terenak dunia.',
    tags: ['kuliner', 'indonesia', 'umum'],
  },
  {
    question: 'Berapa jumlah warna pelangi secara klasik?',
    options: ['5 warna', '6 warna', '7 warna', '8 warna'],
    correctIndex: 2,
    explanation: 'Pelangi klasik terdiri dari 7 warna: merah, jingga, kuning, hijau, biru, nila, ungu.',
    tags: ['sains', 'umum'],
  },
  {
    question: 'Siapa penemu bola lampu pijar komersial yang terkenal?',
    options: ['Nikola Tesla', 'Thomas Alva Edison', 'Alexander Graham Bell', 'Isaac Newton'],
    correctIndex: 1,
    explanation: 'Thomas Alva Edison mengembangkan lampu pijar yang praktis dipakai secara luas.',
    tags: ['sejarah', 'sains', 'umum'],
  },
  {
    question: 'Dalam permainan catur, bidak mana yang hanya bisa bergerak secara diagonal?',
    options: ['Benteng (Rook)', 'Gajah (Bishop)', 'Kuda (Knight)', 'Menteri (Queen)'],
    correctIndex: 1,
    explanation: 'Gajah (Bishop) bergerak menyusuri petak diagonal dengan warna yang sama.',
    tags: ['game', 'olahraga', 'umum'],
  },
  {
    question: 'Benua terkecil di dunia berdasarkan luas daratannya adalah?',
    options: ['Eropa', 'Antartika', 'Australia', 'Amerika Selatan'],
    correctIndex: 2,
    explanation: 'Australia adalah benua terkecil di dunia sekaligus sebuah negara.',
    tags: ['geografi', 'umum'],
  },
];

function shuffleArray<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Selects local fallback trivia questions prioritizing matching topic tags.
 */
export function getFallbackTriviaQuestions(
  topic: string,
  count: number,
  rng: () => number = Math.random,
): TriviaQuestion[] {
  const normalizedTopic = topic.trim().toLowerCase();
  const matching = normalizedTopic
    ? FALLBACK_TRIVIA_BANK.filter(
        (q) =>
          q.tags?.some((t) => normalizedTopic.includes(t) || t.includes(normalizedTopic)) ||
          q.question.toLowerCase().includes(normalizedTopic),
      )
    : [];
  const rest = FALLBACK_TRIVIA_BANK.filter((q) => !matching.includes(q));
  const combined = [...shuffleArray(matching, rng), ...shuffleArray(rest, rng)];
  return combined.slice(0, Math.min(count, combined.length));
}

export function createTriviaSession(
  chatJid: string,
  hostJid: string,
  hostName: string,
  topic: string,
  questions: TriviaQuestion[],
  source: 'ai' | 'local',
  now = Date.now(),
  rules?: Partial<TriviaRules>,
): TriviaSession {
  return {
    chatJid,
    hostJid,
    hostName,
    topic,
    source,
    questions,
    currentIndex: 0,
    answeredJids: [],
    roundCorrectNames: [],
    scores: {},
    status: 'PLAYING',
    rules: getEffectiveTriviaRules(rules),
    isProcessing: false,
    startedAt: now,
    updatedAt: now,
  };
}

export type SubmitTriviaAnswerResult =
  | { outcome: 'ignored_not_playing'; session: TriviaSession }
  | { outcome: 'already_answered'; session: TriviaSession }
  | { outcome: 'wrong'; session: TriviaSession; pointsDeducted?: number }
  | {
      outcome: 'correct';
      session: TriviaSession;
      pointsAwarded: number;
      closeQuestion: boolean;
    };

export function submitTriviaAnswer(
  session: TriviaSession,
  playerJid: string,
  playerName: string,
  optionIndex: 0 | 1 | 2 | 3,
  now = Date.now(),
): SubmitTriviaAnswerResult {
  if (session.status !== 'PLAYING') {
    return { outcome: 'ignored_not_playing', session };
  }
  if (session.answeredJids.includes(playerJid)) {
    return { outcome: 'already_answered', session };
  }

  const question = session.questions[session.currentIndex];
  if (!question) {
    return { outcome: 'ignored_not_playing', session };
  }

  const rules = getEffectiveTriviaRules(session);
  const prevScore = session.scores[playerJid] ?? {
    jid: playerJid,
    name: playerName,
    points: 0,
    correctCount: 0,
  };

  const isCorrect = optionIndex === question.correctIndex;
  const penalty =
    !isCorrect && rules.wrongPenalty
      ? Math.min(prevScore.points, TRIVIA_WRONG_PENALTY_POINTS)
      : 0;
  const nextScore: TriviaPlayerScore = {
    jid: playerJid,
    name: playerName,
    points: isCorrect
      ? prevScore.points + TRIVIA_CORRECT_POINTS
      : prevScore.points - penalty,
    correctCount: prevScore.correctCount + (isCorrect ? 1 : 0),
  };

  const closeQuestion = isCorrect && rules.answerMode === 'first';
  const nextRoundCorrect = isCorrect
    ? [...(session.roundCorrectNames ?? []), playerName]
    : (session.roundCorrectNames ?? []);

  const nextSession: TriviaSession = {
    ...session,
    answeredJids: [...session.answeredJids, playerJid],
    roundCorrectNames: nextRoundCorrect,
    scores: {
      ...session.scores,
      [playerJid]: nextScore,
    },
    status: closeQuestion ? 'BETWEEN_QUESTIONS' : 'PLAYING',
    updatedAt: now,
  };

  if (isCorrect) {
    return {
      outcome: 'correct',
      session: nextSession,
      pointsAwarded: TRIVIA_CORRECT_POINTS,
      closeQuestion,
    };
  }
  return { outcome: 'wrong', session: nextSession, pointsDeducted: penalty };
}

export function advanceTriviaQuestion(
  session: TriviaSession,
  now = Date.now(),
): { session: TriviaSession; finished: boolean } {
  const nextIndex = session.currentIndex + 1;
  if (nextIndex >= session.questions.length) {
    return {
      finished: true,
      session: {
        ...session,
        status: 'FINISHED',
        answeredJids: [],
        roundCorrectNames: [],
        updatedAt: now,
      },
    };
  }

  return {
    finished: false,
    session: {
      ...session,
      currentIndex: nextIndex,
      answeredJids: [],
      roundCorrectNames: [],
      status: 'PLAYING',
      updatedAt: now,
    },
  };
}

export function getTriviaStandings(session: TriviaSession): TriviaPlayerScore[] {
  return Object.values(session.scores).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.correctCount !== a.correctCount) return b.correctCount - a.correctCount;
    return a.name.localeCompare(b.name);
  });
}
