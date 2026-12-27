package com.lytreader.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.Nullable;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsIntent;

public class ThemedBrowserActivity extends ComponentActivity {

    private ActivityResultLauncher<Intent> customTabLauncher;

    @Override
    protected void onCreate(@Nullable Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Intent launchIntent = getIntent();
        if (launchIntent != null && launchIntent.getBooleanExtra("close", false)) {
            finish();
            return;
        }

        customTabLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> finish()
        );

        String url = launchIntent != null ? launchIntent.getStringExtra("url") : null;
        if (url == null || url.isEmpty()) {
            finish();
            return;
        }

        String theme = launchIntent.getStringExtra("theme");
        boolean isLight = ShelfThemePalette.isLight(theme);
        Uri uri = Uri.parse(url);

        int toolbarColor = ShelfThemePalette.customTabToolbarColor(theme);
        int navigationBarColor = ShelfThemePalette.customTabNavigationBarColor(theme);
        CustomTabColorSchemeParams colorParams = new CustomTabColorSchemeParams.Builder()
            .setToolbarColor(toolbarColor)
            .setSecondaryToolbarColor(toolbarColor)
            .setNavigationBarColor(navigationBarColor)
            .setNavigationBarDividerColor(navigationBarColor)
            .build();

        CustomTabsIntent.Builder builder = new CustomTabsIntent.Builder()
            .setShareState(CustomTabsIntent.SHARE_STATE_ON)
            .setColorScheme(
                isLight ? CustomTabsIntent.COLOR_SCHEME_LIGHT : CustomTabsIntent.COLOR_SCHEME_DARK
            )
            .setDefaultColorSchemeParams(colorParams)
            .setCloseButtonPosition(CustomTabsIntent.CLOSE_BUTTON_POSITION_START)
            .setUrlBarHidingEnabled(true);
        CustomTabsIntent tabsIntent = builder.build();
        tabsIntent.intent.setData(uri);
        tabsIntent.intent.putExtra(
            Intent.EXTRA_REFERRER,
            Uri.parse(Intent.URI_ANDROID_APP_SCHEME + "//" + getPackageName())
        );

        try {
            customTabLauncher.launch(tabsIntent.intent);
        } catch (ActivityNotFoundException customTabsError) {
            try {
                customTabLauncher.launch(new Intent(Intent.ACTION_VIEW, uri));
            } catch (ActivityNotFoundException ignored) {
                finish();
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent != null && intent.getBooleanExtra("close", false)) {
            finish();
        }
    }
}
