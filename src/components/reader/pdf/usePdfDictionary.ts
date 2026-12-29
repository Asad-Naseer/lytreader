import { useCallback, useEffect, useRef, useState } from "react";
import { openExternalUrl } from "../../../platform";
import type { ShelfTheme } from "../../../theme";
import {
  getDictionarySnapshot,
  initDictionary,
  lookupDictionaryWord,
} from "../../../dictionary/store";
import type { DictionaryLookupResult } from "../../../dictionary/types";

interface UsePdfDictionaryParams {
  themeRef: { readonly current: ShelfTheme };
  closeContextUI: () => void;
  getSelectionText: () => string;
}

export function usePdfDictionary({
  themeRef,
  closeContextUI,
  getSelectionText,
}: UsePdfDictionaryParams) {
  const [dictionaryPromptQuery, setDictionaryPromptQuery] = useState<
    string | null
  >(null);
  const [definitionResult, setDefinitionResult] =
    useState<DictionaryLookupResult | null>(null);
  const getSelectionTextRef = useRef(getSelectionText);
  useEffect(() => {
    getSelectionTextRef.current = getSelectionText;
  }, [getSelectionText]);

  const openGoogleDictionarySearch = useCallback(
    (query: string) => {
      const searchUrl = `https://www.google.com/search?q=${encodeURIComponent("define " + query)}`;
      void openExternalUrl(searchUrl, themeRef.current);
      closeContextUI();
    },
    [closeContextUI, themeRef],
  );

  const completeSingleWordDictionaryLookup = useCallback(
    async (query: string, allowPrompt: boolean) => {
      await initDictionary();
      const dictionary = getDictionarySnapshot();
      if (dictionary.installed) {
        const result = await lookupDictionaryWord(query);
        if (result) {
          closeContextUI();
          setDictionaryPromptQuery(null);
          setDefinitionResult(result);
          return;
        }
        openGoogleDictionarySearch(query);
        return;
      }
      if (!allowPrompt || dictionary.promptSeen) {
        openGoogleDictionarySearch(query);
        return;
      }
      closeContextUI();
      setDictionaryPromptQuery(query);
    },
    [closeContextUI, openGoogleDictionarySearch],
  );

  const handleDictionaryLookup = useCallback(
    (forceOnline: boolean) => {
      const query = getSelectionTextRef.current().replace(/\s+/g, " ").trim();
      if (!query) return;
      if (forceOnline || /\s/.test(query)) {
        openGoogleDictionarySearch(query);
        return;
      }
      void completeSingleWordDictionaryLookup(query, true);
    },
    [completeSingleWordDictionaryLookup, openGoogleDictionarySearch],
  );

  const handleDefinitionModalLookup = useCallback(
    (rawQuery: string, forceOnline: boolean) => {
      const query = rawQuery.replace(/\s+/g, " ").trim();
      if (!query) return;
      if (forceOnline || /\s/.test(query)) {
        openGoogleDictionarySearch(query);
        return;
      }
      void completeSingleWordDictionaryLookup(query, true);
    },
    [completeSingleWordDictionaryLookup, openGoogleDictionarySearch],
  );

  const handleDictionaryPromptDownloaded = useCallback(() => {
    const query = dictionaryPromptQuery;
    setDictionaryPromptQuery(null);
    if (query) {
      void completeSingleWordDictionaryLookup(query, false);
    }
  }, [completeSingleWordDictionaryLookup, dictionaryPromptQuery]);

  const handleDictionaryPromptDeclined = useCallback(() => {
    const query = dictionaryPromptQuery;
    setDictionaryPromptQuery(null);
    if (query) openGoogleDictionarySearch(query);
  }, [dictionaryPromptQuery, openGoogleDictionarySearch]);

  const handleDictionaryPromptCancel = useCallback(() => {
    setDictionaryPromptQuery(null);
  }, []);

  return {
    dictionaryPromptQuery,
    definitionResult,
    handleDictionaryLookup,
    handleDefinitionModalLookup,
    handleDictionaryPromptDownloaded,
    handleDictionaryPromptDeclined,
    handleDictionaryPromptCancel,
    closeDefinition: () => setDefinitionResult(null),
  };
}
