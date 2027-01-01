export interface ReadingSpeedCommit {
  words: number;
  seconds: number;
}

export interface ReadingSpeedAccumulator {
  add(words: number, seconds: number): ReadingSpeedCommit | null;
  flush(): ReadingSpeedCommit | null;
  reset(): void;
  peek(): { words: number; seconds: number };
}

// Human reading speeds rarely exceed this; samples above it are treated as
// navigation/layout bursts rather than reading progress.
export const MAX_READING_WPM = 1000;
export const MAX_SPEED_INTERVAL_SECONDS = 180;
export const MAX_READING_TIME_INTERVAL_SECONDS = 300;

const SPEED_FLUSH_WORDS = 25;
const SPEED_FLUSH_SECONDS = 5;
const MAX_ZERO_WORD_PENDING_SECONDS = 180;

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const WHITESPACE_RE = /\s/;

const isWordToken = (token: string): boolean => WORD_CHAR_RE.test(token);

export const countWordsInText = (text: string): number => {
  if (!text) return 0;
  let count = 0;
  let tokenStart = -1;
  let hasWordChar = false;
  const flushToken = (end: number) => {
    if (tokenStart < 0) return;
    if (hasWordChar && end > tokenStart) {
      count += 1;
    }
    tokenStart = -1;
    hasWordChar = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (WHITESPACE_RE.test(ch)) {
      flushToken(i);
    } else {
      if (tokenStart < 0) tokenStart = i;
      if (!hasWordChar && isWordToken(ch)) hasWordChar = true;
    }
  }
  flushToken(text.length);
  return count;
};

// Counts words whose first character falls in [start, end). Anchors are often
// reported at line/word boundaries but can land mid-word; counting only by
// token start guarantees a word is attributed to exactly one interval.
export const countWordsInRange = (
  text: string,
  start: number,
  end: number,
): number => {
  if (!text) return 0;
  const clampedStart = Math.max(0, Math.floor(start));
  const clampedEnd = Math.min(text.length, Math.max(0, Math.floor(end)));
  if (clampedEnd <= clampedStart) return 0;
  let count = 0;
  let tokenStart = -1;
  let hasWordChar = false;
  const flushToken = () => {
    if (
      tokenStart >= clampedStart &&
      tokenStart < clampedEnd &&
      hasWordChar
    ) {
      count += 1;
    }
    tokenStart = -1;
    hasWordChar = false;
  };
  for (let i = 0; i <= clampedEnd - 1; i++) {
    const ch = text[i];
    if (WHITESPACE_RE.test(ch)) {
      flushToken();
    } else {
      if (tokenStart < 0) tokenStart = i;
      if (!hasWordChar && isWordToken(ch)) hasWordChar = true;
    }
  }
  // Flush the token spanning clampedEnd: its start may still fall inside the
  // range even if the remainder of the word extends past clampedEnd.
  if (tokenStart >= 0) {
    flushToken();
  }
  return count;
};

export const isPlausibleReadingSpeed = (
  words: number,
  seconds: number,
): boolean => {
  if (!Number.isFinite(words) || !Number.isFinite(seconds)) return false;
  if (words <= 0 || seconds <= 0) return true;
  return (words / seconds) * 60 <= MAX_READING_WPM;
};

export const createReadingSpeedAccumulator = (): ReadingSpeedAccumulator => {
  let pendingWords = 0;
  let pendingSeconds = 0;

  const drain = (): ReadingSpeedCommit | null => {
    if (pendingWords > 0) {
      const commit =
        pendingSeconds > 0
          ? { words: pendingWords, seconds: pendingSeconds }
          : null;
      pendingWords = 0;
      pendingSeconds = 0;
      return commit;
    }
    // Keep accumulated zero-word active time so it attributes to the next
    // word crossing (unless callers explicitly reset()).
    if (pendingSeconds > MAX_ZERO_WORD_PENDING_SECONDS) {
      pendingSeconds = 0;
    }
    return null;
  };

  return {
    add(words: number, seconds: number): ReadingSpeedCommit | null {
      if (
        !Number.isFinite(words) ||
        !Number.isFinite(seconds) ||
        seconds <= 0 ||
        words < 0
      ) {
        return null;
      }
      if (words === 0) {
        pendingSeconds += seconds;
        if (pendingSeconds > MAX_ZERO_WORD_PENDING_SECONDS) {
          pendingSeconds = 0;
          pendingWords = 0;
        }
        return null;
      }
      if (!isPlausibleReadingSpeed(words, seconds)) {
        return null;
      }
      pendingWords += words;
      pendingSeconds += seconds;
      if (
        pendingWords >= SPEED_FLUSH_WORDS ||
        pendingSeconds >= SPEED_FLUSH_SECONDS
      ) {
        return drain();
      }
      return null;
    },
    flush(): ReadingSpeedCommit | null {
      return drain();
    },
    reset() {
      pendingWords = 0;
      pendingSeconds = 0;
    },
    peek() {
      return { words: pendingWords, seconds: pendingSeconds };
    },
  };
};

export const mergeSpeedCommits = (
  first: ReadingSpeedCommit | null,
  second: ReadingSpeedCommit | null,
): ReadingSpeedCommit | null => {
  if (!first) return second;
  if (!second) return first;
  return {
    words: first.words + second.words,
    seconds: first.seconds + second.seconds,
  };
};
