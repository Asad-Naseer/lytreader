package com.lytreader.app;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LytReaderNativePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // Keep the WebView above the navigation bar (especially Android 3-button nav)
        // instead of letting system navigation controls overlay app content.
        final View content = findViewById(android.R.id.content);
        if (content != null) {
            content.setBackgroundColor(Color.parseColor("#121212"));
            final int baseLeft = content.getPaddingLeft();
            final int baseTop = content.getPaddingTop();
            final int baseRight = content.getPaddingRight();
            final int baseBottom = content.getPaddingBottom();
            ViewCompat.setOnApplyWindowInsetsListener(content, (view, insets) -> {
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars());
                Insets cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout());
                boolean keyboardVisible = insets.isVisible(WindowInsetsCompat.Type.ime());
                int bottom = keyboardVisible ? 0 : Math.max(bars.bottom, cutout.bottom);
                view.setPadding(
                    baseLeft,
                    baseTop,
                    baseRight,
                    baseBottom + bottom
                );
                if (bottom <= 0) {
                    return insets;
                }
                WindowInsetsCompat.Builder builder = new WindowInsetsCompat.Builder(insets);
                builder.setInsets(
                    WindowInsetsCompat.Type.systemBars(),
                    Insets.of(bars.left, bars.top, bars.right, 0)
                );
                builder.setInsets(
                    WindowInsetsCompat.Type.navigationBars(),
                    Insets.of(0, 0, 0, 0)
                );
                return builder.build();
            });
            content.requestApplyInsets();
        }
    }
}
