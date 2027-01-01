import { lazy, Suspense } from "react";
import type { ShelfTheme } from "../theme";

const ThemeBloodMassScene = lazy(() => import("./ThemeBloodMassScene"));

interface ThemeBloodMassProps {
  theme: ShelfTheme;
}

export default function ThemeBloodMass({ theme }: ThemeBloodMassProps) {
  if (theme !== "blood-dark") return null;

  return (
    <Suspense fallback={null}>
      <ThemeBloodMassScene />
    </Suspense>
  );
}
