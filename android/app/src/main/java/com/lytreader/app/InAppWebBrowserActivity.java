package com.lytreader.app;

import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.activity.EdgeToEdge;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.app.AppCompatDelegate;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import org.json.JSONObject;

public class InAppWebBrowserActivity extends AppCompatActivity {

    private static volatile InAppWebBrowserActivity activeInstance = null;

    private boolean isLight = false;
    private WebView webView;
    private TextView titleView;
    private boolean pageThemeReloaded = false;
    private boolean reloadInFlight = false;

    public static void finishActive() {
        InAppWebBrowserActivity active = activeInstance;
        if (active != null) {
            active.runOnUiThread(() -> {
                if (!active.isFinishing() && !active.isDestroyed()) {
                    active.finish();
                }
            });
        }
    }

    private int dp(int value) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
            )
        );
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        Intent launchIntent = getIntent();
        String theme = launchIntent != null ? launchIntent.getStringExtra("theme") : null;
        isLight = ShelfThemePalette.isLight(theme);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getDelegate().setLocalNightMode(
                isLight ? AppCompatDelegate.MODE_NIGHT_NO : AppCompatDelegate.MODE_NIGHT_YES
            );
        }

        super.onCreate(savedInstanceState);

        EdgeToEdge.enable(this);

        final int background = ShelfThemePalette.readerBackground(theme);
        final int surface = ShelfThemePalette.surfaceColor(theme);
        final int ink = ShelfThemePalette.inkColor(theme);
        final int border = ShelfThemePalette.borderColor(theme);
        final int closeBackground = ShelfThemePalette.closeButtonBackground(theme);
        final int closeInk = ShelfThemePalette.closeButtonInk(theme);
        final int closePressedBackground = ShelfThemePalette.dangerColor(theme);
        final int closePressedInk = ShelfThemePalette.dangerInkColor(theme);

        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
            .setAppearanceLightStatusBars(isLight);
        WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView())
            .setAppearanceLightNavigationBars(isLight);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(surface);
        root.setLayoutParams(
            new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );

        FrameLayout headerWrapper = new FrameLayout(this);
        headerWrapper.setBackgroundColor(surface);

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBackgroundColor(surface);
        header.setPadding(dp(8), 0, dp(8), 0);
        header.setLayoutParams(
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(56),
                Gravity.BOTTOM
            )
        );

        TextView closeButton = new TextView(this);
        closeButton.setText("✕");
        closeButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        closeButton.setGravity(Gravity.CENTER);
        closeButton.setContentDescription("Close browser");
        closeButton.setTextColor(new ColorStateList(
            new int[][] { new int[] { android.R.attr.state_pressed }, new int[] {} },
            new int[] { closePressedInk, closeInk }
        ));
        StateListDrawable closeButtonBg = new StateListDrawable();
        GradientDrawable pressedBg = new GradientDrawable();
        pressedBg.setShape(GradientDrawable.RECTANGLE);
        pressedBg.setCornerRadius(dp(4));
        pressedBg.setColor(closePressedBackground);
        pressedBg.setStroke(dp(2), border);
        GradientDrawable restBg = new GradientDrawable();
        restBg.setShape(GradientDrawable.RECTANGLE);
        restBg.setCornerRadius(dp(4));
        restBg.setColor(closeBackground);
        restBg.setStroke(dp(2), border);
        closeButtonBg.addState(new int[] { android.R.attr.state_pressed }, pressedBg);
        closeButtonBg.addState(new int[] {}, restBg);
        closeButton.setBackground(closeButtonBg);
        closeButton.setOnClickListener(v -> finish());
        header.addView(
            closeButton,
            new LinearLayout.LayoutParams(dp(40), dp(40))
        );

        titleView = new TextView(this);
        titleView.setTextColor(ink);
        titleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        titleView.setTypeface(titleView.getTypeface(), android.graphics.Typeface.BOLD);
        titleView.setGravity(Gravity.CENTER);
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f
        );
        header.addView(titleView, titleParams);

        View spacer = new View(this);
        header.addView(spacer, new LinearLayout.LayoutParams(dp(40), dp(40)));
        headerWrapper.addView(header);

        View divider = new View(this);
        divider.setBackgroundColor(border);
        FrameLayout.LayoutParams dividerParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            dp(2),
            Gravity.BOTTOM
        );
        headerWrapper.addView(divider, dividerParams);

        root.addView(
            headerWrapper,
            new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        );

        webView = new WebView(this);
        webView.setBackgroundColor(background);
        webView.setLayoutParams(
            new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        );
        root.addView(webView);

        setContentView(root);

        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
            headerWrapper.setPadding(0, bars.top, 0, 0);
            headerWrapper.setMinimumHeight(dp(56) + bars.top);
            v.setPadding(0, 0, 0, bars.bottom);
            return insets;
        });

        String url = launchIntent != null ? launchIntent.getStringExtra("url") : null;
        if (url == null || url.isEmpty()) {
            finish();
            return;
        }
        try {
            titleView.setText(Uri.parse(url).getHost());
        } catch (Exception ignored) {
            titleView.setText("Browser");
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        webView.setWebChromeClient(
            new WebChromeClient() {
                @Override
                public void onReceivedTitle(WebView view, String title) {
                    if (!TextUtils.isEmpty(title)) {
                        titleView.setText(title);
                    }
                }
            }
        );

        webView.setWebViewClient(
            new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(
                    WebView view,
                    WebResourceRequest request
                ) {
                    return handleUrl(request.getUrl());
                }

                @Override
                public void onPageStarted(WebView view, String pageUrl, android.graphics.Bitmap favicon) {
                    if (reloadInFlight) {
                        reloadInFlight = false;
                    } else {
                        pageThemeReloaded = false;
                    }
                }

                @Override
                public void onPageFinished(WebView view, String pageUrl) {
                    verifyPageTheme(view, pageUrl);
                }
            }
        );

        activeInstance = this;
        webView.loadUrl(url);
    }

    private boolean handleUrl(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme();
        if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
            return false;
        }
        if ("lytreader".equalsIgnoreCase(scheme)) {
            try {
                Intent mainIntent = new Intent(Intent.ACTION_VIEW, uri);
                mainIntent.setClass(this, MainActivity.class);
                startActivity(mainIntent);
            } catch (Exception ignored) {
                // Ignore malformed deep links.
            }
            finish();
            return true;
        }
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
            // Ignore unsupported external schemes.
        }
        return true;
    }

    private void verifyPageTheme(final WebView view, final String pageUrl) {
        if (isFinishing() || isDestroyed()) return;
        if (pageUrl == null || !(pageUrl.startsWith("http://") || pageUrl.startsWith("https://"))) {
            return;
        }
        final String luminanceScript =
            "(function(){var parse=function(value){var m=/^rgba?\\(([^)]+)\\)$/.exec(value);if(!m)return null;var p=m[1].split(',').map(function(x){return parseFloat(x.trim());});if(p.length<3||!isFinite(p[0]))return null;if(p.length>=4&&p[3]===0)return null;return {r:p[0],g:p[1],b:p[2]};};var c=null;if(document.body)c=parse(getComputedStyle(document.body).backgroundColor);if(!c)c=parse(getComputedStyle(document.documentElement).backgroundColor);if(!c)c={r:255,g:255,b:255};return (0.2126*c.r+0.7152*c.g+0.0722*c.b)/255;})()";

        view.evaluateJavascript(
            luminanceScript,
            value -> {
                if (isFinishing() || isDestroyed()) return;
                double luminance;
                try {
                    String raw = value == null ? "" : value.trim();
                    if (raw.startsWith("\"") && raw.endsWith("\"")) {
                        raw = new JSONObject("{\"v\":" + raw + "}").getString("v");
                    }
                    luminance = Double.parseDouble(raw);
                } catch (Exception error) {
                    return;
                }
                boolean expectedDark = !isLight;
                boolean actualDark = luminance < 0.5;
                if (actualDark == expectedDark) {
                    removeThemeFilter(view);
                    return;
                }
                if (!pageThemeReloaded) {
                    pageThemeReloaded = true;
                    reloadInFlight = true;
                    view.reload();
                    return;
                }
                applyThemeFilter(view);
            }
        );
    }

    private void applyThemeFilter(WebView view) {
        final String css =
            "html{filter:invert(1) hue-rotate(180deg) !important;}" +
            "img,video,canvas,iframe,svg,picture,embed,object{filter:invert(1) hue-rotate(180deg) !important;}";
        String quotedCss;
        try {
            quotedCss = JSONObject.quote(css);
        } catch (Exception error) {
            return;
        }
        String script =
            "(function(){if(document.getElementById('lytreader-theme-filter'))return;" +
            "var s=document.createElement('style');s.id='lytreader-theme-filter';" +
            "s.textContent=" + quotedCss + ";document.documentElement.appendChild(s);})()";
        view.evaluateJavascript(script, null);
    }

    private void removeThemeFilter(WebView view) {
        view.evaluateJavascript(
            "(function(){var s=document.getElementById('lytreader-theme-filter');if(s&&s.parentNode)s.parentNode.removeChild(s);})()",
            null
        );
    }

    @Override
    protected void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        if (webView != null) {
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(new WebViewClient());
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
