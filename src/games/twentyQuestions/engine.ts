import { normalizeComparableText } from '../../core/utils.js';
import type {
  SecretTarget,
  TwentyQuestionsRules,
  TwentyQuestionsSession,
  YesNoVerdict,
} from './types.js';

export const DEFAULT_MAX_QUESTIONS = 20;
export const MAX_HINTS = 3;

export const DEFAULT_TWENTY_QUESTIONS_RULES: Readonly<TwentyQuestionsRules> = {
  maxQuestions: DEFAULT_MAX_QUESTIONS,
  maxHints: MAX_HINTS,
  idleTimeoutMin: 3,
};

export function getEffectiveTwentyQuestionsRules(
  source?: Partial<TwentyQuestionsRules> | Pick<TwentyQuestionsSession, 'rules'> | null,
): TwentyQuestionsRules {
  const partial: Partial<TwentyQuestionsRules> =
    source && 'rules' in source
      ? (source.rules ?? {})
      : ((source as Partial<TwentyQuestionsRules> | null) ?? {});
  const maxQuestions =
    typeof partial.maxQuestions === 'number' &&
    Number.isInteger(partial.maxQuestions) &&
    partial.maxQuestions >= 10 &&
    partial.maxQuestions <= 30
      ? partial.maxQuestions
      : DEFAULT_TWENTY_QUESTIONS_RULES.maxQuestions;
  const maxHints =
    typeof partial.maxHints === 'number' &&
    Number.isInteger(partial.maxHints) &&
    partial.maxHints >= 0 &&
    partial.maxHints <= MAX_HINTS
      ? partial.maxHints
      : DEFAULT_TWENTY_QUESTIONS_RULES.maxHints;
  const idleTimeoutMin =
    typeof partial.idleTimeoutMin === 'number' &&
    Number.isInteger(partial.idleTimeoutMin) &&
    partial.idleTimeoutMin >= 2 &&
    partial.idleTimeoutMin <= 10
      ? partial.idleTimeoutMin
      : DEFAULT_TWENTY_QUESTIONS_RULES.idleTimeoutMin;
  return { maxQuestions, maxHints, idleTimeoutMin };
}

export function updateTwentyQuestionsRules(
  current: TwentyQuestionsRules,
  patch: Partial<TwentyQuestionsRules>,
): TwentyQuestionsRules {
  return getEffectiveTwentyQuestionsRules({ ...current, ...patch });
}

export const FALLBACK_SECRET_BANK: readonly SecretTarget[] = [
  {
    word: 'Kucing',
    aliases: ['meong', 'cat'],
    category: 'Hewan',
    hints: [
      'Hewan peliharaan berkaki empat yang sangat populer di rumah.',
      'Suka mengeong dan punya kumis sensitif.',
      'Sering dikaitkan dengan hobi mengejar tikus.',
    ],
    traits: ['hidup', 'hewan', 'mamalia', 'peliharaan', 'bulu', 'kaki empat', 'darat'],
  },
  {
    word: 'Komodo',
    aliases: ['biawak komodo'],
    category: 'Hewan',
    hints: [
      'Reptil endemik asli dari Indonesia bagian timur.',
      'Merupakan kadal terbesar yang masih hidup di dunia.',
      'Namanya sama dengan salah satu pulau di NTT.',
    ],
    traits: ['hidup', 'hewan', 'reptil', 'indonesia', 'darat', 'karnivora', 'besar'],
  },
  {
    word: 'Pinguin',
    aliases: ['penguin'],
    category: 'Hewan',
    hints: [
      'Hewan jenis burung tetapi tidak bisa terbang.',
      'Jago berenang dan identik dengan daerah dingin bersalju.',
      'Warnanya hitam-putih seperti memakai tuksedo.',
    ],
    traits: ['hidup', 'hewan', 'burung', 'air', 'dingin', 'hitam putih'],
  },
  {
    word: 'Lumba-lumba',
    aliases: ['lumba lumba', 'dolphin'],
    category: 'Hewan',
    hints: [
      'Hidup di laut tetapi bukan ikan melainkan mamalia.',
      'Terkenal sangat cerdas dan ramah kepada manusia.',
      'Berkomunikasi menggunakan suara klik dan ekolokasi.',
    ],
    traits: ['hidup', 'hewan', 'mamalia', 'air', 'laut', 'pintar'],
  },
  {
    word: 'Gajah',
    aliases: ['elephant'],
    category: 'Hewan',
    hints: [
      'Mamalia darat terbesar di dunia.',
      'Memiliki telinga lebar dan gading.',
      'Ciri khas utamanya adalah belalai panjang.',
    ],
    traits: ['hidup', 'hewan', 'mamalia', 'darat', 'besar', 'herbivora'],
  },
  {
    word: 'Rendang',
    aliases: ['rendang padang'],
    category: 'Makanan',
    hints: [
      'Hidangan daging khas dari Sumatera Barat.',
      'Dimasak lama dengan santan dan rempah hingga kering kecokelatan.',
      'Sering disebut sebagai salah satu makanan terenak di dunia.',
    ],
    traits: ['makanan', 'indonesia', 'daging', 'pedas', 'gurih', 'santan'],
  },
  {
    word: 'Bakso',
    aliases: ['baso'],
    category: 'Makanan',
    hints: [
      'Makanan berkuah hangat yang sangat populer di Indonesia.',
      'Bentuk utamanya bulat dan terbuat dari daging giling.',
      'Biasanya disajikan bersama mie, tahu, dan sambal.',
    ],
    traits: ['makanan', 'indonesia', 'kuah', 'daging', 'bulat', 'gurih'],
  },
  {
    word: 'Nasi Goreng',
    aliases: ['nasgor'],
    category: 'Makanan',
    hints: [
      'Olahan nasi yang dimasak di wajan panas dengan bumbu.',
      'Biasanya memakai kecap manis sehingga warnanya kecokelatan.',
      'Sering disajikan dengan telur mata sapi dan kerupuk.',
    ],
    traits: ['makanan', 'indonesia', 'nasi', 'gurih', 'malam'],
  },
  {
    word: 'Martabak Manis',
    aliases: ['martabak', 'terang bulan'],
    category: 'Makanan',
    hints: [
      'Jajanan malam favorit di Indonesia yang rasanya manis.',
      'Adonannya tebal, berpori, lalu dilipat setengah lingkaran.',
      'Toping populer berupa cokelat meses, keju, dan kacang.',
    ],
    traits: ['makanan', 'indonesia', 'manis', 'malam', 'kue'],
  },
  {
    word: 'Sate Ayam',
    aliases: ['sate'],
    category: 'Makanan',
    hints: [
      'Daging potong kecil yang ditusuk menggunakan bambu.',
      'Dimasak dengan cara dibakar di atas bara arang.',
      'Disajikan dengan bumbu kacang dan lontong.',
    ],
    traits: ['makanan', 'indonesia', 'daging', 'bakar', 'gurih'],
  },
  {
    word: 'Smartphone',
    aliases: ['hp', 'handphone', 'ponsel', 'telepon genggam'],
    category: 'Benda',
    hints: [
      'Benda elektronik yang hampir selalu ada di saku orang modern.',
      'Memiliki layar sentuh dan bisa mengakses internet.',
      'Dipakai untuk chatting WhatsApp, foto, dan main game.',
    ],
    traits: ['benda', 'elektronik', 'layar', 'internet', 'kecil', 'modern'],
  },
  {
    word: 'Payung',
    aliases: ['umbrella'],
    category: 'Benda',
    hints: [
      'Benda lipat yang dibawa saat cuaca tidak menentu.',
      'Melindungi tubuh dari panas terik atau air hujan.',
      'Punya gagang dan kain melengkung di bagian atas.',
    ],
    traits: ['benda', 'hujan', 'lipat', 'rumah'],
  },
  {
    word: 'Gitar',
    aliases: ['guitar'],
    category: 'Benda',
    hints: [
      'Alat musik populer yang dimainkan dengan cara dipetik.',
      'Umumnya memiliki 6 senar.',
      'Ada versi akustik dan versi listrik.',
    ],
    traits: ['benda', 'musik', 'kayu', 'senar'],
  },
  {
    word: 'Cermin',
    aliases: ['kaca cermin', 'mirror'],
    category: 'Benda',
    hints: [
      'Benda yang biasa dipasang di kamar tidur atau kamar mandi.',
      'Permukaannya memantulkan cahaya dengan sangat jelas.',
      'Dipakai saat berdandan atau merapikan rambut.',
    ],
    traits: ['benda', 'kaca', 'rumah', 'pantul'],
  },
  {
    word: 'Sepeda',
    aliases: ['bicycle', 'gowes'],
    category: 'Benda',
    hints: [
      'Kendaraan ramah lingkungan tanpa mesin bensin.',
      'Memiliki dua roda, setang, dan rantai.',
      'Digerakkan dengan mengayuh pedal memakai kaki.',
    ],
    traits: ['benda', 'kendaraan', 'roda', 'olahraga'],
  },
  {
    word: 'Borobudur',
    aliases: ['candi borobudur'],
    category: 'Tempat',
    hints: [
      'Bangunan bersejarah megah di Jawa Tengah.',
      'Merupakan candi Buddha terbesar di dunia.',
      'Terkenal dengan ratusan stupa dan patung Buddha.',
    ],
    traits: ['tempat', 'indonesia', 'sejarah', 'wisata', 'candi'],
  },
  {
    word: 'Bali',
    aliases: ['pulau bali'],
    category: 'Tempat',
    hints: [
      'Pulau wisata Indonesia yang sangat terkenal di mancanegara.',
      'Dijuluki Pulau Dewata.',
      'Terkenal dengan Pantai Kuta, Ubud, dan Tari Kecak.',
    ],
    traits: ['tempat', 'indonesia', 'pulau', 'wisata', 'pantai'],
  },
  {
    word: 'Menara Eiffel',
    aliases: ['eiffel'],
    category: 'Tempat',
    hints: [
      'Bangunan ikonik berbahan besi di benua Eropa.',
      'Berada di kota Paris, Prancis.',
      'Sering menjadi simbol romantisme dan destinasi foto turis.',
    ],
    traits: ['tempat', 'eropa', 'menara', 'wisata', 'besi'],
  },
  {
    word: 'Soekarno',
    aliases: ['ir soekarno', 'bung karno'],
    category: 'Tokoh',
    hints: [
      'Tokoh sejarah paling terkenal di Indonesia.',
      'Presiden pertama Republik Indonesia.',
      'Membacakan teks Proklamasi pada 17 Agustus 1945.',
    ],
    traits: ['tokoh', 'manusia', 'indonesia', 'sejarah', 'presiden'],
  },
  {
    word: 'Albert Einstein',
    aliases: ['einstein'],
    category: 'Tokoh',
    hints: [
      'Ilmuwan fisika legendaris berambut putih ikonik.',
      'Peraih Nobel Fisika dan pencetus teori relativitas.',
      'Terkenal dengan rumus E = mc².',
    ],
    traits: ['tokoh', 'manusia', 'ilmuwan', 'sains', 'sejarah'],
  },
  {
    word: 'Naruto',
    aliases: ['naruto uzumaki'],
    category: 'Anime',
    hints: [
      'Karakter utama anime ninja yang sangat populer.',
      'Berambut kuning jabrik dan suka makan ramen.',
      'Bercita-cita menjadi Hokage di Desa Konoha.',
    ],
    traits: ['tokoh', 'fiksi', 'anime', 'jepang', 'ninja'],
  },
  {
    word: 'Doraemon',
    aliases: ['robot kucing'],
    category: 'Anime',
    hints: [
      'Karakter fiksi berwarna biru-putih asal Jepang.',
      'Robot kucing dari abad ke-22 yang takut tikus.',
      'Punya kantong ajaib berisi Baling-Baling Bambu.',
    ],
    traits: ['tokoh', 'fiksi', 'anime', 'jepang', 'robot'],
  },
  {
    word: 'Minecraft',
    aliases: ['mine craft'],
    category: 'Game',
    hints: [
      'Game sandbox terlaris sepanjang masa.',
      'Dunianya tersusun dari balok-balok kubus (voxel).',
      'Ada monster ikonik berwarna hijau bernama Creeper.',
    ],
    traits: ['game', 'fiksi', 'komputer', 'balok'],
  },
  {
    word: 'Sepak Bola',
    aliases: ['bola', 'football', 'soccer'],
    category: 'Olahraga',
    hints: [
      'Olahraga beregu paling populer di dunia.',
      'Dimainkan oleh 11 vs 11 pemain di lapangan rumput.',
      'Piala Dunia FIFA diadakan setiap 4 tahun sekali.',
    ],
    traits: ['olahraga', 'bola', 'tim', 'populer'],
  },
];

export function normalizeWord(raw: string): string {
  return normalizeComparableText(raw);
}

export function pickFallbackSecret(
  category?: string,
  rng: () => number = Math.random,
): SecretTarget {
  const normalizedCat = category?.trim().toLowerCase();
  const pool = normalizedCat
    ? FALLBACK_SECRET_BANK.filter(
        (item) =>
          item.category.toLowerCase().includes(normalizedCat) ||
          normalizedCat.includes(item.category.toLowerCase()),
      )
    : [];

  const source = pool.length > 0 ? pool : FALLBACK_SECRET_BANK;
  const idx = Math.floor(rng() * source.length);
  return source[Math.min(idx, source.length - 1)];
}

export function createTwentyQuestionsSession(
  chatJid: string,
  hostJid: string,
  hostName: string,
  target: SecretTarget,
  source: 'ai' | 'local',
  now = Date.now(),
  rules?: Partial<TwentyQuestionsRules>,
): TwentyQuestionsSession {
  const effectiveRules = getEffectiveTwentyQuestionsRules(rules);
  return {
    chatJid,
    hostJid,
    hostName,
    target,
    source,
    maxQuestions: effectiveRules.maxQuestions,
    maxHints: effectiveRules.maxHints,
    questionsAsked: [],
    hintsUsed: 0,
    participants: { [hostJid]: hostName },
    status: 'PLAYING',
    rules: effectiveRules,
    isProcessing: false,
    startedAt: now,
    updatedAt: now,
  };
}

/**
 * Prevents accidental leakage of the secret word or its aliases in AI notes.
 */
export function sanitizeSpoilerNote(
  note: string | undefined,
  target: SecretTarget,
): string | undefined {
  if (!note || !note.trim()) return undefined;
  const normalizedNote = normalizeWord(note);
  const compactNote = normalizedNote.replace(/\s+/g, '');
  const forbidden = [target.word, ...target.aliases]
    .map(normalizeWord)
    .filter((w) => w.length >= 2);

  for (const term of forbidden) {
    const compactTerm = term.replace(/\s+/g, '');
    if (
      normalizedNote.includes(term) ||
      (compactTerm.length >= 3 && compactNote.includes(compactTerm))
    ) {
      return undefined;
    }
  }
  return note.trim().slice(0, 90);
}

/**
 * Deterministic local fallback evaluator when AI is unavailable.
 */
export function evaluateYesNoLocally(
  question: string,
  target: SecretTarget,
): { verdict: YesNoVerdict; note?: string } {
  const q = normalizeWord(question);
  const categoryNorm = normalizeWord(target.category);
  if (q.includes(categoryNorm)) {
    return { verdict: 'YA', note: 'Sesuai dengan kategorinya.' };
  }
  const traits = target.traits ?? [];
  for (const trait of traits) {
    if (q.includes(normalizeWord(trait))) {
      return { verdict: 'YA' };
    }
  }
  return {
    verdict: 'TIDAK',
    note: 'Coba tanya ciri lain atau pakai .hint.',
  };
}

export function recordQuestion(
  session: TwentyQuestionsSession,
  askerJid: string,
  askerName: string,
  question: string,
  verdict: YesNoVerdict,
  note?: string,
  now = Date.now(),
): { session: TwentyQuestionsSession; exhausted: boolean } {
  const safeNote = sanitizeSpoilerNote(note, session.target);
  const nextQuestions = [
    ...session.questionsAsked,
    { askerName, question, verdict, note: safeNote },
  ];
  const exhausted = nextQuestions.length >= session.maxQuestions;

  return {
    exhausted,
    session: {
      ...session,
      questionsAsked: nextQuestions,
      participants: { ...session.participants, [askerJid]: askerName },
      status: exhausted ? 'FINISHED' : 'PLAYING',
      updatedAt: now,
    },
  };
}

export function checkSecretGuess(
  session: TwentyQuestionsSession,
  guesserJid: string,
  guesserName: string,
  rawGuess: string,
  now = Date.now(),
): { correct: boolean; session: TwentyQuestionsSession; points: number } {
  const guessNorm = normalizeWord(rawGuess);
  const validTargets = [session.target.word, ...session.target.aliases].map(
    normalizeWord,
  );
  const correct = Boolean(guessNorm) && validTargets.includes(guessNorm);

  const nextParticipants = {
    ...session.participants,
    [guesserJid]: guesserName,
  };

  if (!correct) {
    return {
      correct: false,
      points: 0,
      session: {
        ...session,
        participants: nextParticipants,
        updatedAt: now,
      },
    };
  }

  const remainingQuestions = Math.max(
    0,
    session.maxQuestions - session.questionsAsked.length,
  );
  const points = Math.max(
    50,
    100 + remainingQuestions * 10 - session.hintsUsed * 25,
  );

  return {
    correct: true,
    points,
    session: {
      ...session,
      participants: nextParticipants,
      status: 'FINISHED',
      updatedAt: now,
    },
  };
}

export function revealNextHint(
  session: TwentyQuestionsSession,
  now = Date.now(),
): { hint: string | null; hintNumber: number; session: TwentyQuestionsSession } {
  const maxHints = session.maxHints ?? getEffectiveTwentyQuestionsRules(session).maxHints;
  if (session.hintsUsed >= maxHints || session.hintsUsed >= session.target.hints.length) {
    return { hint: null, hintNumber: session.hintsUsed, session };
  }
  const hint = session.target.hints[session.hintsUsed];
  const nextCount = session.hintsUsed + 1;
  return {
    hint,
    hintNumber: nextCount,
    session: {
      ...session,
      hintsUsed: nextCount,
      updatedAt: now,
    },
  };
}
