import type { Book, ReaderSyncUpdate } from "../../App";
import type { HighlightColor } from "../../utils/highlightColors";
import type {
  DarkShelfTheme,
  LightShelfTheme,
  ShelfTheme,
} from "../../theme";

export interface ReaderProps {
  bookData: Book;
  onClose: () => void;
  onRegisterClose?: (closeFn: (() => Promise<void> | void) | null) => void;
  syncUpdate?: ReaderSyncUpdate | null;
  showKeybinds?: boolean;
  onOpenKeybinds?: () => void;
  onCloseKeybinds?: () => void;
  initialTheme?: ShelfTheme;
  selectedLightTheme?: LightShelfTheme;
  selectedDarkTheme?: DarkShelfTheme;
  highlightColorOrder?: HighlightColor[];
  onThemeChange?: (theme: ShelfTheme) => void;
  onHighlightColorOrderChange?: (order: HighlightColor[]) => void;
}
