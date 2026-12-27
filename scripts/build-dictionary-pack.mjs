// Builds the offline English dictionary pack from open data:
//   - Open English WordNet 2026 (CC BY 4.0, derived from Princeton WordNet)
//   - CMU Pronouncing Dictionary (BSD-style license) for IPA pronunciation fallback
//
// Outputs:
//   public/dictionary/dictionary-en-<version>.pack  (sharded, gzip-compressed pack)
//   public/dictionary/manifest.json
//   public/dictionary/NOTICE.txt
//   src/dictionary/packInfo.ts
//
// Usage: bun run build:dictionary
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { unzipSync } from "fflate";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cacheDir = resolve(rootDir, ".cache/dictionary-src");
const outDir = resolve(rootDir, "public/dictionary");
const version = "2026.12";
const fileBase = `dictionary-en-${version}`;

const SOURCES = {
  oewnZip:
    "https://github.com/globalwordnet/english-wordnet/releases/download/2026-edition/english-wordnet-2026-plus-json.zip",
  cmudict: "https://raw.githubusercontent.com/cmusphinx/cmudict/master/cmudict.dict",
  oewnLicense:
    "https://raw.githubusercontent.com/globalwordnet/english-wordnet/main/LICENSE.md",
  wordnetLicense:
    "https://raw.githubusercontent.com/globalwordnet/english-wordnet/main/WNDB_License.txt",
  cmuLicense: "https://raw.githubusercontent.com/cmusphinx/cmudict/master/LICENSE",
};

const ensureDir = (dir) => mkdirSync(dir, { recursive: true });

const fetchTextOrCache = async (name, url) => {
  ensureDir(cacheDir);
  const path = resolve(cacheDir, name);
  if (existsSync(path) && readFileSync(path).length > 0) {
    return readFileSync(path);
  }
  console.log(`Downloading ${name} from ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`Failed to download ${name}: HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  writeFileSync(path, buffer);
  return buffer;
};

const readJsonBytes = (bytes) =>
  JSON.parse(new TextDecoder().decode(bytes));

const normalizeWord = (raw) =>
  raw.replace(/[’‘]/g, "'").trim().toLowerCase();

const formatExample = (example) => {
  if (typeof example === "string") return example.trim();
  if (example && typeof example === "object") {
    const text = typeof example.text === "string" ? example.text.trim() : "";
    if (!text) return "";
    const source =
      typeof example.source === "string" ? example.source.trim() : "";
    return source ? `${text} — ${source}` : text;
  }
  return "";
};

const POS_KEYS = new Set(["n", "v", "a", "r"]);

// ARPAbet -> IPA for CMUdict pronunciation fallback.
const ARPABET_IPA = {
  AA: "ɑ",
  AE: "æ",
  AH: "ʌ",
  AO: "ɔ",
  AW: "aʊ",
  AY: "aɪ",
  B: "b",
  CH: "tʃ",
  D: "d",
  DH: "ð",
  EH: "ɛ",
  ER: "ɝ",
  EY: "eɪ",
  F: "f",
  G: "ɡ",
  HH: "h",
  IH: "ɪ",
  IY: "i",
  JH: "dʒ",
  K: "k",
  L: "l",
  M: "m",
  N: "n",
  NG: "ŋ",
  OW: "oʊ",
  OY: "ɔɪ",
  P: "p",
  R: "ɹ",
  S: "s",
  SH: "ʃ",
  T: "t",
  TH: "θ",
  UH: "ʊ",
  UW: "u",
  V: "v",
  W: "w",
  Y: "j",
  Z: "z",
  ZH: "ʒ",
};
const VOWEL_PHONEMES = new Set([
  "AA",
  "AE",
  "AH",
  "AO",
  "AW",
  "AY",
  "EH",
  "ER",
  "EY",
  "IH",
  "IY",
  "OW",
  "OY",
  "UH",
  "UW",
]);

const arpabetToIpa = (tokens) => {
  let out = "";
  for (const rawToken of tokens) {
    const match = /^([A-Z]+)([0-2]?)$/.exec(rawToken);
    if (!match) continue;
    const [, phoneme, stress] = match;
    let ipa = ARPABET_IPA[phoneme];
    if (!ipa) continue;
    if (VOWEL_PHONEMES.has(phoneme)) {
      if (phoneme === "AH" && stress === "0") ipa = "ə";
      else if (phoneme === "ER" && stress === "0") ipa = "ɚ";
      if (stress === "1") ipa = `ˈ${ipa}`;
      else if (stress === "2") ipa = `ˌ${ipa}`;
    }
    out += ipa;
  }
  return out;
};

const parseCmudict = (text) => {
  const result = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith(";;;")) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const word = parts[0].replace(/\(\d+\)$/, "").toLowerCase();
    if (result.has(word)) continue;
    const ipa = arpabetToIpa(parts.slice(1));
    if (ipa) result.set(word, ipa);
  }
  return result;
};

const VOWELS = new Set(["a", "e", "i", "o", "u"]);
const CONSONANTS = new Set("bcdfghjklmnpqrstvwxyz".split(""));
const isVowel = (ch) => VOWELS.has(ch);
const isConsonant = (ch) => CONSONANTS.has(ch);

const pluralForm = (word) => {
  if (/(?:s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  return `${word}s`;
};

const thirdPersonForm = (word) => {
  if (/(?:s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  if (/[^aeiou]o$/.test(word)) return `${word}es`;
  return `${word}s`;
};

const generatePastForms = (word) => {
  if (word.endsWith("e")) return [`${word}d`];
  if (/[^aeiou]y$/.test(word)) return [`${word.slice(0, -1)}ied`];
  return [`${word}ed`];
};

const generateIngForms = (word) => {
  if (word.endsWith("ie")) return [`${word.slice(0, -2)}ying`];
  if (
    word.endsWith("e") &&
    !word.endsWith("ee") &&
    !word.endsWith("oe") &&
    !word.endsWith("ye")
  ) {
    return [`${word.slice(0, -1)}ing`];
  }
  return [`${word}ing`];
};

const doubledConsonantEnding = (word) => {
  if (word.length < 3) return false;
  const last = word[word.length - 1];
  const prev = word[word.length - 2];
  const before = word[word.length - 3];
  return isConsonant(last) && isVowel(prev) && isConsonant(before);
};

const pushUnique = (list, seen, value) => {
  if (!value || seen.has(value)) return;
  seen.add(value);
  list.push(value);
};

const buildInflections = (lemma, pos, oewnForms, lexicon) => {
  const normalizedForms = [];
  const formSeen = new Set();
  for (const raw of oewnForms || []) {
    if (typeof raw !== "string" || /\s/.test(raw)) continue;
    pushUnique(normalizedForms, formSeen, raw.toLowerCase());
  }

  const includeGenerated = (candidate, allowWithoutLexicon) => {
    if (!candidate || candidate === lemma || /\s/.test(candidate)) return false;
    if (lexicon.has(candidate) || allowWithoutLexicon) return true;
    return false;
  };

  if (pos === "n") {
    // OEWN lists irregular plurals; generate a regular plural when none are listed.
    if (normalizedForms.length === 0) {
      const p = pluralForm(lemma);
      pushUnique(normalizedForms, formSeen, p);
    }
    return normalizedForms;
  }

  if (pos === "v") {
    const hasIrregular = normalizedForms.length > 0;
    const generated3 = thirdPersonForm(lemma);
    if (includeGenerated(generated3, !hasIrregular)) {
      pushUnique(normalizedForms, formSeen, generated3);
    }

    for (const c of generatePastForms(lemma)) {
      if (includeGenerated(c, !hasIrregular)) pushUnique(normalizedForms, formSeen, c);
    }
    if (doubledConsonantEnding(lemma)) {
      // Doubled-consonant spellings are only kept when attested in the lexicon
      // (OEWN) or CMUdict, avoiding forms like "opennered" / "betterred".
      const doubledPast = `${lemma}${lemma[lemma.length - 1]}ed`;
      if (lexicon.has(doubledPast)) pushUnique(normalizedForms, formSeen, doubledPast);
    }

    for (const c of generateIngForms(lemma)) {
      if (includeGenerated(c, !hasIrregular)) pushUnique(normalizedForms, formSeen, c);
    }
    if (doubledConsonantEnding(lemma)) {
      const doubledIng = `${lemma}${lemma[lemma.length - 1]}ing`;
      if (lexicon.has(doubledIng)) pushUnique(normalizedForms, formSeen, doubledIng);
    }
    return normalizedForms;
  }

  if (pos === "a") {
    if (normalizedForms.length === 0) {
      const comp = `${lemma}er`;
      const sup = `${lemma}est`;
      if (lexicon.has(comp)) pushUnique(normalizedForms, formSeen, comp);
      if (lexicon.has(sup)) pushUnique(normalizedForms, formSeen, sup);
    }
    return normalizedForms;
  }

  return normalizedForms;
};

const buildVerbDisplayForms = (lemma, forms) => {
  // Put present 3sg first, then irregular forms, then regular past/participle
  // and present participle. The lookup form map still contains everything.
  const firstGenerated = thirdPersonForm(lemma);
  const ingCandidates = new Set(generateIngForms(lemma));
  if (doubledConsonantEnding(lemma)) {
    ingCandidates.add(`${lemma}${lemma[lemma.length - 1]}ing`);
  }
  const pastCandidates = new Set([
    ...generatePastForms(lemma),
    ...(doubledConsonantEnding(lemma)
      ? [`${lemma}${lemma[lemma.length - 1]}ed`]
      : []),
  ]);

  const set = new Set(forms);
  const ordered = [];
  const add = (w) => {
    if (!w || w === lemma || ordered.includes(w) || !set.has(w)) return;
    ordered.push(w);
  };

  add(firstGenerated);
  for (const form of forms) {
    if (form === firstGenerated) continue;
    if (ingCandidates.has(form) || pastCandidates.has(form)) continue;
    add(form);
  }
  for (const form of forms) {
    if (pastCandidates.has(form)) add(form);
  }
  for (const form of forms) {
    if (ingCandidates.has(form)) add(form);
  }
  // Safety: include anything left (unusual OEWN forms).
  for (const form of forms) add(form);
  return ordered;
};

const main = async () => {
  ensureDir(outDir);
  ensureDir(resolve(rootDir, "src/dictionary"));

  const [oewnZipBuffer, cmudictBuffer, oewnLicense, wordnetLicense, cmuLicense] =
    await Promise.all([
      fetchTextOrCache("english-wordnet-2026-plus-json.zip", SOURCES.oewnZip),
      fetchTextOrCache("cmudict.dict", SOURCES.cmudict),
      fetchTextOrCache("OEWN-LICENSE.md", SOURCES.oewnLicense),
      fetchTextOrCache("WNDB_LICENSE.txt", SOURCES.wordnetLicense),
      fetchTextOrCache("CMU-LICENSE.txt", SOURCES.cmuLicense),
    ]);

  console.log("Reading Open English WordNet...");
  const zipEntries = unzipSync(new Uint8Array(oewnZipBuffer));
  const rawEntries = {};
  let synsets = {};
  for (const [name, bytes] of Object.entries(zipEntries)) {
    if (!name.startsWith("src/yaml/") || !name.endsWith(".json")) continue;
    const base = name.slice("src/yaml/".length);
    if (base === "frames.json") continue;
    if (base.startsWith("entries-")) {
      Object.assign(rawEntries, readJsonBytes(bytes));
    } else {
      synsets = { ...synsets, ...readJsonBytes(bytes) };
    }
  }

  const cmudict = parseCmudict(new TextDecoder().decode(cmudictBuffer));

  const singleWordEntries = Object.keys(rawEntries).filter(
    (word) => !/\s/.test(word),
  );
  console.log(
    `Parsed ${Object.keys(rawEntries).length} entries (${singleWordEntries.length} single-word), ` +
      `${Object.keys(synsets).length} synsets, ${cmudict.size} CMUdict pronunciations.`,
  );

  // Case-insensitive merge of headwords (e.g. "May"/"may", "NASA"/"nasa").
  const merged = new Map();
  for (const rawWord of singleWordEntries) {
    const lower = normalizeWord(rawWord);
    if (!lower) continue;
    let record = merged.get(lower);
    if (!record) {
      record = { key: lower, display: rawWord, hasLowercaseDisplay: rawWord === lower, variants: [] };
      merged.set(lower, record);
    } else if (rawWord === lower && !record.hasLowercaseDisplay) {
      record.display = rawWord;
      record.hasLowercaseDisplay = true;
    }
    for (const [posKey, posValue] of Object.entries(rawEntries[rawWord])) {
      const pos = posKey.split("-")[0];
      if (!POS_KEYS.has(pos)) continue;
      record.variants.push({ rawWord, pos, posKey, value: posValue });
    }
  }

  // Sense id -> owning lemma/pos (including multi-word entries so references resolve).
  const senseOwners = new Map();
  for (const [rawWord, posMap] of Object.entries(rawEntries)) {
    for (const [posKey, posValue] of Object.entries(posMap)) {
      const pos = posKey.split("-")[0];
      if (!POS_KEYS.has(pos)) continue;
      for (const sense of posValue.sense || []) {
        if (sense.id) senseOwners.set(sense.id, { rawWord, pos });
      }
    }
  }

  const displayForLower = (lower) => merged.get(lower)?.display ?? lower;

  // Derivation links in both directions (derived word and base word).
  const derivedMap = new Map();
  const addDerived = (targetLower, pos, word) => {
    const sourceLower = normalizeWord(word);
    if (!targetLower || !sourceLower || targetLower === sourceLower) return;
    if (/\s/.test(word)) return;
    let byPos = derivedMap.get(targetLower);
    if (!byPos) {
      byPos = new Map();
      derivedMap.set(targetLower, byPos);
    }
    let set = byPos.get(pos);
    if (!set) {
      set = new Set();
      byPos.set(pos, set);
    }
    set.add(displayForLower(sourceLower));
  };

  for (const rawWord of singleWordEntries) {
    const sourceLower = normalizeWord(rawWord);
    const sourceDisplay = displayForLower(sourceLower);
    for (const [posKey, posValue] of Object.entries(rawEntries[rawWord])) {
      const pos = posKey.split("-")[0];
      if (!POS_KEYS.has(pos)) continue;
      for (const sense of posValue.sense || []) {
        const linkedIds = [
          ...(sense.derivation || []),
          ...(sense.pertainym || []),
        ];
        for (const derivId of linkedIds) {
          const target = senseOwners.get(derivId);
          if (!target) continue;
          const targetLower = normalizeWord(target.rawWord);
          if (/\s/.test(target.rawWord)) continue;
          // Forward: this word has derived word `target` with target's POS.
          addDerived(sourceLower, target.pos, target.rawWord);
          // Reverse: target word lists this word as a derived form with this word's POS.
          addDerived(targetLower, pos, sourceDisplay);
        }
      }
    }
  }

  // Also catch common single-word derivational suffixes that OEWN doesn't
  // explicitly link (e.g. dreamless, dreamlike, dreamy from dream).
  const DERIVATION_SUFFIXES = [
    "ness",
    "ment",
    "able",
    "ible",
    "less",
    "like",
    "ful",
    "ish",
    "ers",
    "er",
    "ly",
    "y",
  ];
  for (const record of merged.values()) {
    const lower = record.key;
    if (lower.length < 4) continue;
    for (const suffix of DERIVATION_SUFFIXES) {
      if (!lower.endsWith(suffix)) continue;
      const base = lower.slice(0, -suffix.length);
      if (base.length < 2 || !merged.has(base)) continue;
      const baseRecord = merged.get(base);
      for (const variant of record.variants) {
        addDerived(baseRecord.key, variant.pos, record.display);
      }
      // Only one derivation suffix applies to a given word; stop at the
      // longest matching suffix.
      break;
    }
  }

  const lexicon = new Set();
  for (const word of Object.keys(rawEntries)) {
    if (!/\s/.test(word)) lexicon.add(normalizeWord(word));
  }
  for (const word of cmudict.keys()) lexicon.add(word);

  console.log("Building dictionary entries and inflections...");
  const entriesByLower = {};
  const formMap = new Map(); // inflected form -> Map("lemma\0pos" -> [lemma, pos])

  const addFormMapping = (form, lemma, pos) => {
    if (!form || form === lemma || /\s/.test(form)) return;
    if (!lexicon.has(form) && form !== thirdPersonForm(lemma)) {
      // Generated forms for extremely obscure lemmas are still valid for
      // regular words with no irregular forms; callers pass those explicitly.
    }
    let list = formMap.get(form);
    if (!list) {
      list = new Map();
      formMap.set(form, list);
    }
    list.set(`${lemma}\0${pos}`, [lemma, pos]);
  };

  let senseCount = 0;
  for (const record of merged.values()) {
    const key = record.key;
    const display = record.display;
    const sections = [];

    for (const variant of record.variants) {
      const { rawWord, pos, value } = variant;
      const senses = [];
      for (const sense of value.sense || []) {
        const synset = synsets[sense.synset];
        if (!synset) continue;
        const definition = (synset.definition || []).join("; ").trim();
        if (!definition) continue;
        const examples = (synset.example || [])
          .map(formatExample)
          .filter(Boolean)
          .slice(0, 4);
        const synonyms = [];
        const synonymSeen = new Set();
        for (const member of synset.members || []) {
          if (typeof member !== "string") continue;
          const memberLower = member.toLowerCase();
          if (memberLower === rawWord.toLowerCase() || memberLower === key) continue;
          if (!synonymSeen.has(memberLower)) {
            synonymSeen.add(memberLower);
            synonyms.push(member);
            if (synonyms.length >= 12) break;
          }
        }
        const item = { d: definition };
        if (examples.length > 0) item.e = examples;
        if (synonyms.length > 0) item.s = synonyms;
        senses.push(item);
        senseCount += 1;
      }
      if (senses.length === 0) continue;

      const section = { p: pos, senses };

      const pronSeen = new Set();
      const pronunciations = [];
      for (const pron of value.pronunciation || []) {
        const val = typeof pron?.value === "string" ? pron.value.trim() : "";
        if (!val) continue;
        const variety = typeof pron?.variety === "string" ? pron.variety.trim() : "";
        const id = `${val}\0${variety}`;
        if (pronSeen.has(id)) continue;
        pronSeen.add(id);
        pronunciations.push(variety ? [val, variety] : [val]);
        if (pronunciations.length >= 4) break;
      }
      if (pronunciations.length === 0 && cmudict.has(rawWord.toLowerCase())) {
        pronunciations.push([cmudict.get(rawWord.toLowerCase()), "US"]);
      }
      if (pronunciations.length > 0) section.pron = pronunciations;

      const oewnForms = (value.form || []).filter(
        (form) => typeof form === "string" && !/\s/.test(form),
      );
      const forms = buildInflections(key, pos, oewnForms, lexicon);
      for (const form of forms) {
        addFormMapping(form, key, pos);
      }

      if (pos === "v" && forms.length > 0) {
        const displayForms = buildVerbDisplayForms(key, forms);
        if (displayForms.length > 0) section.forms = displayForms;
      }
      sections.push(section);
    }

    if (sections.length === 0) continue;

    const packed = { sections };
    if (display !== key) packed.h = display;

    const derived = derivedMap.get(key);
    if (derived) {
      const packedDerived = {};
      for (const pos of ["n", "v", "a", "r"]) {
        const words = derived.get(pos);
        if (!words || words.size === 0) continue;
        const sorted = [...words]
          .filter((word) => normalizeWord(word) !== key)
          .sort((a, b) => a.localeCompare(b))
          .slice(0, 10);
        if (sorted.length > 0) packedDerived[pos] = sorted;
      }
      if (Object.keys(packedDerived).length > 0) packed.d = packedDerived;
    }

    entriesByLower[key] = packed;
  }

  // Exclude generated forms that aren't real words for lemmas with no OEWN forms
  // is intentionally avoided for regular verbs/nouns; formMap only contains
  // forms produced by buildInflections.
  console.log(
    `Packed ${Object.keys(entriesByLower).length} headwords, ${senseCount} senses, ` +
      `${formMap.size} inflected forms.`,
  );

  // Shard by initial letter; non a-z go to "other".
  const buckets = new Map();
  for (const [key, record] of Object.entries(entriesByLower)) {
    const first = key[0];
    const shard = first >= "a" && first <= "z" ? first : "other";
    let bucket = buckets.get(shard);
    if (!bucket) {
      bucket = {};
      buckets.set(shard, bucket);
    }
    bucket[key] = record;
  }
  const shardNames = [...buckets.keys()].sort((a, b) =>
    a === "other" ? 1 : b === "other" ? -1 : a.localeCompare(b),
  );

  const shardBlobs = [];
  const shardMeta = [];
  for (const name of shardNames) {
    const raw = Buffer.from(
      JSON.stringify(buckets.get(name)),
      "utf8",
    );
    const gz = gzipSync(raw, { level: 9 });
    shardBlobs.push(gz);
    shardMeta.push({ name, length: gz.length, rawLength: raw.length });
  }

  const formsObject = {};
  for (const form of [...formMap.keys()].sort()) {
    const targets = [...formMap.get(form).values()].sort((a, b) =>
      a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
    );
    formsObject[form] = targets;
  }

  const header = {
    format: 1,
    version,
    entryCount: Object.keys(entriesByLower).length,
    shards: shardMeta,
    forms: formsObject,
  };
  const headerGz = gzipSync(Buffer.from(JSON.stringify(header), "utf8"), {
    level: 9,
  });

  const magic = Buffer.from("LYTD", "ascii");
  const headerLen = Buffer.alloc(4);
  headerLen.writeUInt32LE(headerGz.length, 0);
  const packBuffer = Buffer.concat([magic, headerLen, headerGz, ...shardBlobs]);

  const sha256 = createHash("sha256").update(packBuffer).digest("hex");
  const packFile = `${fileBase}.pack`;
  writeFileSync(resolve(outDir, packFile), packBuffer);

  const sizeLabel = `${(packBuffer.length / 1024 / 1024).toFixed(1)} MB`;
  const manifest = {
    version,
    file: packFile,
    size: packBuffer.length,
    sizeLabel,
    sha256,
    entryCount: header.entryCount,
    format: 1,
    sources: [
      "Open English WordNet 2026 (CC BY 4.0; derived from Princeton WordNet)",
      "CMU Pronouncing Dictionary (BSD-style license)",
    ],
    notice: "NOTICE.txt",
  };
  writeFileSync(
    resolve(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );

  const notice = [
    "Offline English dictionary data notices",
    "========================================",
    "",
    "This dictionary pack combines:",
    "  - Open English WordNet 2026 (https://github.com/globalwordnet/english-wordnet),",
    "    licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),",
    "    and derived from Princeton WordNet under the WordNet license.",
    "  - CMU Pronouncing Dictionary (https://github.com/cmusphinx/cmudict),",
    "    Copyright (C) 1993-2015 Carnegie Mellon University. All rights reserved.",
    "",
    "The pack format, inflection tables, and derived-form indexes are part of LytReader.",
    "",
    "------------------------------------------------------------------------",
    "Open English WordNet LICENSE",
    "------------------------------------------------------------------------",
    new TextDecoder().decode(oewnLicense).trim(),
    "",
    "------------------------------------------------------------------------",
    "Princeton WordNet / Open English WordNet license text",
    "------------------------------------------------------------------------",
    new TextDecoder().decode(wordnetLicense).trim(),
    "",
    "------------------------------------------------------------------------",
    "CMU Pronouncing Dictionary LICENSE",
    "------------------------------------------------------------------------",
    new TextDecoder().decode(cmuLicense).trim(),
    "",
  ].join("\n");
  writeFileSync(resolve(outDir, "NOTICE.txt"), notice);

  const packInfo = `// Generated by scripts/build-dictionary-pack.mjs. Do not edit by hand.
export const DICTIONARY_PACK_VERSION = ${JSON.stringify(version)};
export const DICTIONARY_PACK_FILE = ${JSON.stringify(packFile)};
export const DICTIONARY_PACK_SIZE = ${packBuffer.length};
export const DICTIONARY_PACK_SHA256 = ${JSON.stringify(sha256)};
export const DICTIONARY_ENTRY_COUNT = ${header.entryCount};
export const DICTIONARY_SIZE_LABEL = ${JSON.stringify(sizeLabel)};
export const DICTIONARY_SOURCE_LABEL =
  "Open English WordNet 2026 + CMUdict";
`;
  writeFileSync(resolve(rootDir, "src/dictionary/packInfo.ts"), packInfo);

  console.log(`\nDictionary pack ready:`);
  console.log(`  file:     public/dictionary/${packFile}`);
  console.log(`  size:     ${sizeLabel} (${packBuffer.length} bytes)`);
  console.log(`  entries:  ${header.entryCount}`);
  console.log(`  shards:   ${shardNames.length} (header ${(headerGz.length / 1024).toFixed(1)} KB gz)`);
  console.log(`  sha256:   ${sha256}`);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
