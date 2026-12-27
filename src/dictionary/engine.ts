import { gunzipSync } from "fflate";
import { getDictionaryStorage } from "../platform/dictionaryStorage";
import type {
  DictionaryLookupResult,
  DictionaryPos,
  DictionaryPronunciation,
  DictionarySection,
} from "./types";

const PACK_MAGIC = "LYTD";
const MAX_SHARD_CACHE = 5;

type PackedExample = string | { text?: unknown; source?: unknown };

interface PackedSense {
  d: string;
  e?: PackedExample[];
  s?: string[];
}

interface PackedSection {
  p: DictionaryPos;
  senses: PackedSense[];
  pron?: string[][];
  forms?: string[];
}

interface PackedRecord {
  h?: string;
  sections: PackedSection[];
  d?: Partial<Record<DictionaryPos, string[]>>;
}

interface PackHeader {
  format: number;
  version: string;
  entryCount: number;
  shards: { name: string; length: number; rawLength: number }[];
  forms: Record<string, [string, DictionaryPos][]>;
}

const POS_ORDER: DictionaryPos[] = ["n", "v", "a", "r"];

const normalizeQuery = (raw: string): string =>
  raw
    .normalize("NFC")
    .replace(/[’‘]/g, "'")
    .trim()
    .toLowerCase()
    .replace(/^[^\p{L}\p{N}'-]+|[^\p{L}\p{N}'-]+$/gu, "");

const normalizeExample = (raw: PackedExample): string => {
  if (typeof raw === "string") return raw.trim();
  if (!raw || typeof raw !== "object") return "";
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (!text) return "";
  const source = typeof raw.source === "string" ? raw.source.trim() : "";
  return source ? `${text} — ${source}` : text;
};

const shardNameFor = (key: string): string => {
  const first = key[0];
  return first >= "a" && first <= "z" ? first : "other";
};

class DictionaryEngine {
  private headerPromise: Promise<PackHeader> | null = null;
  private header: PackHeader | null = null;
  private shardRanges = new Map<string, { offset: number; length: number }>();
  private shardCache = new Map<string, Record<string, PackedRecord>>();

  private getStorage() {
    return getDictionaryStorage();
  }

  clearCache(): void {
    this.headerPromise = null;
    this.header = null;
    this.shardRanges.clear();
    this.shardCache.clear();
  }

  private async loadHeader(): Promise<PackHeader> {
    const storage = this.getStorage();
    const prefix = await storage.readRange(0, 8);
    if (prefix.byteLength < 8) {
      throw new Error("Dictionary pack is incomplete.");
    }
    const magic = new TextDecoder().decode(prefix.subarray(0, 4));
    if (magic !== PACK_MAGIC) {
      throw new Error("Dictionary pack has an invalid format.");
    }
    const headerLength = new DataView(
      prefix.buffer,
      prefix.byteOffset,
      prefix.byteLength,
    ).getUint32(4, true);
    if (headerLength <= 0 || headerLength > 16 * 1024 * 1024) {
      throw new Error("Dictionary pack header is invalid.");
    }
    const compressedHeader = await storage.readRange(8, headerLength);
    const rawHeader = gunzipSync(compressedHeader);
    const parsed = JSON.parse(
      new TextDecoder().decode(rawHeader),
    ) as PackHeader;
    if (
      parsed.format !== 1 ||
      !Array.isArray(parsed.shards) ||
      !parsed.forms ||
      typeof parsed.forms !== "object"
    ) {
      throw new Error("Dictionary pack metadata is invalid.");
    }
    let offset = 8 + headerLength;
    this.shardRanges.clear();
    for (const shard of parsed.shards) {
      if (
        typeof shard.name !== "string" ||
        !Number.isFinite(shard.length) ||
        shard.length <= 0
      ) {
        throw new Error("Dictionary pack shard table is invalid.");
      }
      this.shardRanges.set(shard.name, { offset, length: shard.length });
      offset += shard.length;
    }
    this.header = parsed;
    return parsed;
  }

  async ensureReady(): Promise<void> {
    if (this.header) return;
    if (!this.headerPromise) {
      this.headerPromise = this.loadHeader().catch((error) => {
        this.headerPromise = null;
        throw error;
      });
    }
    await this.headerPromise;
  }

  private async loadShard(
    name: string,
  ): Promise<Record<string, PackedRecord>> {
    const cached = this.shardCache.get(name);
    if (cached) {
      // Refresh LRU position.
      this.shardCache.delete(name);
      this.shardCache.set(name, cached);
      return cached;
    }
    const range = this.shardRanges.get(name);
    if (!range) throw new Error("Dictionary shard not found.");
    const compressed = await this.getStorage().readRange(
      range.offset,
      range.length,
    );
    const raw = gunzipSync(compressed);
    const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<
      string,
      PackedRecord
    >;
    this.shardCache.set(name, parsed);
    while (this.shardCache.size > MAX_SHARD_CACHE) {
      const oldestKey = this.shardCache.keys().next().value;
      if (oldestKey === undefined) break;
      this.shardCache.delete(oldestKey);
    }
    return parsed;
  }

  private async findRecord(
    key: string,
  ): Promise<PackedRecord | undefined> {
    const shard = await this.loadShard(shardNameFor(key));
    return shard[key];
  }

  async lookup(rawQuery: string): Promise<DictionaryLookupResult | null> {
    if (!this.header || !this.headerPromise) {
      await this.ensureReady();
    }
    const header = this.header;
    if (!header) return null;

    const query = normalizeQuery(rawQuery);
    if (!query || /\s/.test(query)) return null;

    const collected: {
      key: string;
      record: PackedRecord;
      sectionIndex: number;
    }[] = [];
    const included = new Set<string>();
    const recordsForDerived = new Map<string, PackedRecord>();

    const addRecordSection = (
      key: string,
      record: PackedRecord,
      sectionIndex: number,
    ) => {
      const id = `${key}\0${sectionIndex}`;
      if (included.has(id)) return;
      included.add(id);
      collected.push({ key, record, sectionIndex });
    };

    const exact = await this.findRecord(query);
    if (exact) {
      recordsForDerived.set(query, exact);
      exact.sections.forEach((_section, index) => {
        addRecordSection(query, exact, index);
      });
    }

    // Irregular/regular inflections resolved through the pack's form index.
    const formTargets = header.forms[query];
    if (formTargets) {
      for (const [lemma, pos] of formTargets) {
        if (!lemma || lemma === query) continue;
        const record = await this.findRecord(lemma);
        if (!record) continue;
        recordsForDerived.set(lemma, record);
        record.sections.forEach((section, index) => {
          if (section.p === pos) addRecordSection(lemma, record, index);
        });
      }
    }

    // Possessive: "dream's" -> look up "dream" (all sections).
    if (query.endsWith("'s") && query.length > 2) {
      const base = query.slice(0, -2);
      const record = await this.findRecord(base);
      if (record) {
        recordsForDerived.set(base, record);
        record.sections.forEach((_section, index) => {
          addRecordSection(base, record, index);
        });
      }
    }

    if (collected.length === 0) return null;

    const sections: DictionarySection[] = collected.map(
      ({ key, record, sectionIndex }) => {
        const packed = record.sections[sectionIndex];
        const word = record.h || key;
        const pronunciation: DictionaryPronunciation[] = (packed.pron ?? [])
          .filter((item) => Array.isArray(item) && typeof item[0] === "string")
          .map((item) => ({
            value: item[0],
            ...(item[1] ? { variety: item[1] } : {}),
          }));
        return {
          word,
          pos: packed.p,
          pronunciation,
          forms: packed.forms ?? [],
          senses: packed.senses.map((sense) => ({
            definition: sense.d,
            examples: (sense.e ?? [])
              .map(normalizeExample)
              .filter((example) => example.length > 0),
            synonyms: (sense.s ?? []).filter(
              (synonym): synonym is string => typeof synonym === "string",
            ),
          })),
        };
      },
    );

    const displayedWords = new Set(sections.map((section) => section.word.toLowerCase()));
    displayedWords.add(query);
    const derivedSets = new Map<DictionaryPos, Set<string>>();
    for (const record of recordsForDerived.values()) {
      if (!record.d) continue;
      for (const pos of POS_ORDER) {
        for (const word of record.d[pos] ?? []) {
          if (!word || displayedWords.has(word.toLowerCase())) continue;
          let set = derivedSets.get(pos);
          if (!set) {
            set = new Set();
            derivedSets.set(pos, set);
          }
          set.add(word);
        }
      }
    }
    const derived: Partial<Record<DictionaryPos, string[]>> = {};
    for (const pos of POS_ORDER) {
      const set = derivedSets.get(pos);
      if (set && set.size > 0) {
        derived[pos] = [...set].sort((a, b) => a.localeCompare(b)).slice(0, 12);
      }
    }

    return { query, sections, derived };
  }
}

export const dictionaryEngine = new DictionaryEngine();
