export type DictionaryPos = "n" | "v" | "a" | "r";

export interface DictionaryPronunciation {
  value: string;
  variety?: string;
}

export interface DictionarySense {
  definition: string;
  examples: string[];
  synonyms: string[];
}

export interface DictionarySection {
  word: string;
  pos: DictionaryPos;
  pronunciation: DictionaryPronunciation[];
  forms: string[];
  senses: DictionarySense[];
}

export interface DictionaryLookupResult {
  query: string;
  sections: DictionarySection[];
  derived: Partial<Record<DictionaryPos, string[]>>;
}

export interface DictionaryStoredMeta {
  version: string;
  size: number;
  sha256: string;
  installedAt: number;
}

export interface DictionaryDownloadOptions {
  version: string;
  sha256: string;
  size: number;
}

export interface DictionaryProgress {
  loaded: number;
  total: number;
  percent: number;
}

export type DictionaryPhase =
  | "checking"
  | "not-installed"
  | "downloading"
  | "installed"
  | "error";

export interface DictionaryState {
  ready: boolean;
  installed: boolean;
  version: string | null;
  size: number;
  promptSeen: boolean;
  phase: DictionaryPhase;
  progress: DictionaryProgress | null;
  error: string | null;
}
