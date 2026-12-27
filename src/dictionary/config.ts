import { isWeb } from "../platform/target";
import { DICTIONARY_PACK_FILE } from "./packInfo";

export {
  DICTIONARY_ENTRY_COUNT,
  DICTIONARY_PACK_FILE,
  DICTIONARY_PACK_SHA256,
  DICTIONARY_PACK_SIZE,
  DICTIONARY_PACK_VERSION,
  DICTIONARY_SIZE_LABEL,
  DICTIONARY_SOURCE_LABEL,
} from "./packInfo";

export const DICTIONARY_PROMPT_SEEN_KEY = "reader-dictionary-prompt-seen";

const normalizeBase = (raw: string): string =>
  raw.endsWith("/") ? raw : `${raw}/`;

export function getDictionaryBaseUrl(): string {
  const envValue = import.meta.env.VITE_DICTIONARY_BASE_URL;
  if (typeof envValue === "string" && envValue.trim()) {
    return normalizeBase(envValue.trim());
  }
  // Web: same-origin /dictionary/. Native: hosted on this repo's GitHub Pages.
  if (isWeb) {
    return new URL("dictionary/", document.baseURI).href;
  }
  return "https://asad-naseer.github.io/lytreader/dictionary/";
}

export function getDictionaryPackUrl(): string {
  return `${getDictionaryBaseUrl()}${DICTIONARY_PACK_FILE}`;
}
