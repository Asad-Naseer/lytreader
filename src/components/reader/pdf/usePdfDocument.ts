import { useCallback, useEffect, useRef, useState } from "react";
import type { Book } from "../../../App";
import { PdfSession } from "../../../pdf/pdfSession";
import {
  isPdfIncorrectPasswordError,
  isPdfPasswordError,
} from "../../../pdf/pdfEngine";

export type PdfDocumentStatus = "loading" | "password" | "ready" | "error";

export function usePdfDocument(bookData: Book) {
  const [status, setStatus] = useState<PdfDocumentStatus>("loading");
  const [session, setSession] = useState<PdfSession | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordAttempt, setPasswordAttempt] = useState(0);
  const attemptRef = useRef(0);
  const sessionRef = useRef<PdfSession | null>(null);
  const pendingPasswordRef = useRef<string | undefined>(undefined);
  const lastSubmittedPasswordRef = useRef<string | null>(null);

  const destroyCurrentSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.destroy();
      sessionRef.current = null;
    }
  }, []);

  const load = useCallback(
    async (password: string | undefined, attempt: number) => {
      try {
        const loaded = await PdfSession.load(
          bookData.data,
          password,
          bookData.id,
        );
        if (attempt !== attemptRef.current) {
          loaded.destroy();
          return;
        }
        destroyCurrentSession();
        sessionRef.current = loaded;
        setSession(loaded);
        setErrorMessage(null);
        setPasswordError(null);
        setStatus("ready");
      } catch (err) {
        if (attempt !== attemptRef.current) return;
        if (isPdfPasswordError(err)) {
          if (
            password !== undefined &&
            lastSubmittedPasswordRef.current === password &&
            (isPdfIncorrectPasswordError(err) || password.length > 0)
          ) {
            setPasswordError("Incorrect password. Please try again.");
          } else {
            setPasswordError(null);
          }
          setStatus("password");
          return;
        }
        console.error("Failed to open PDF:", err);
        setErrorMessage("Could not open this PDF. The file may be corrupted or unsupported.");
        setStatus("error");
      }
    },
    [bookData.data, bookData.id, destroyCurrentSession],
  );

  useEffect(() => {
    const attempt = ++attemptRef.current;
    setStatus("loading");
    setSession(null);
    setErrorMessage(null);
    setPasswordError(null);
    pendingPasswordRef.current = undefined;
    lastSubmittedPasswordRef.current = null;
    destroyCurrentSession();
    void load(undefined, attempt);
    return () => {
      attemptRef.current += 1;
      destroyCurrentSession();
    };
  }, [bookData.id, bookData.data, destroyCurrentSession, load]);

  const submitPassword = useCallback(
    (password: string) => {
      pendingPasswordRef.current = password;
      lastSubmittedPasswordRef.current = password;
      setPasswordError(null);
      setPasswordAttempt((n) => n + 1);
      const attempt = ++attemptRef.current;
      void load(password, attempt);
    },
    [load],
  );

  const dismissSession = useCallback(() => {
    attemptRef.current += 1;
    destroyCurrentSession();
    setSession(null);
  }, [destroyCurrentSession]);

  return {
    status,
    session,
    errorMessage,
    passwordError,
    submitPassword,
    passwordAttempt,
    dismissSession,
  };
}
