import { KeybindsModal } from "./KeybindsModal";
import ThemeModal from "./ThemeModal";
import UpdatePromptModal from "./UpdatePromptModal";
import WebInstallModal from "./WebInstallModal";
import AppDialogHost from "./AppDialogHost";
import { InAppBrowserBar } from "./InAppBrowserBar";
import type { AppUpdaterController } from "../platform/useAppUpdater";
import type {
  DarkShelfTheme,
  LightShelfTheme,
  ShelfTheme,
} from "../theme";
import type { WebInstallTarget } from "../utils/webInstall";

interface AppModalsProps {
  theme: ShelfTheme;
  updater: AppUpdaterController;
  showKeybinds: boolean;
  onCloseKeybinds: () => void;
  showThemeModal: boolean;
  onCloseThemeModal: () => void;
  selectedLightTheme: LightShelfTheme;
  selectedDarkTheme: DarkShelfTheme;
  onSelectTheme: (theme: ShelfTheme) => void;
  showWebInstallModal: boolean;
  webInstallTarget: WebInstallTarget | null;
  onInstallNativeApp: () => Promise<void>;
  onCloseWebInstall: () => void;
}

export default function AppModals({
  theme,
  updater,
  showKeybinds,
  onCloseKeybinds,
  showThemeModal,
  onCloseThemeModal,
  selectedLightTheme,
  selectedDarkTheme,
  onSelectTheme,
  showWebInstallModal,
  webInstallTarget,
  onInstallNativeApp,
  onCloseWebInstall,
}: AppModalsProps) {
  return (
    <>
      <KeybindsModal
        isOpen={showKeybinds}
        onClose={onCloseKeybinds}
        theme={theme}
      />

      <ThemeModal
        isOpen={showThemeModal}
        onClose={onCloseThemeModal}
        theme={theme}
        selectedLightTheme={selectedLightTheme}
        selectedDarkTheme={selectedDarkTheme}
        onSelectTheme={onSelectTheme}
      />

      <UpdatePromptModal theme={theme} updater={updater} />
      {showWebInstallModal && webInstallTarget && (
        <WebInstallModal
          theme={theme}
          target={webInstallTarget}
          onInstall={onInstallNativeApp}
          onClose={onCloseWebInstall}
        />
      )}
      <AppDialogHost theme={theme} />
      <InAppBrowserBar theme={theme} />
    </>
  );
}
