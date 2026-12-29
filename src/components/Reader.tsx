import { lazy, Suspense } from "react";
import type { ReaderProps } from "./reader/readerProps";
import EpubReader from "./EpubReader";
import { getBookFormat } from "../utils/bookFormat";

const PdfReader = lazy(() => import("./reader/PdfReader"));

export default function Reader(props: ReaderProps) {
  if (getBookFormat(props.bookData) === "pdf") {
    const theme = props.initialTheme ?? "dark";
    return (
      <Suspense
        fallback={
          <div
            className={`theme-${theme} neo-reader-paper absolute inset-0 flex items-center justify-center`}
            role="status"
            aria-live="polite"
          >
            <span className="text-sm font-bold">Opening book…</span>
          </div>
        }
      >
        <PdfReader {...props} />
      </Suspense>
    );
  }
  return <EpubReader {...props} />;
}
