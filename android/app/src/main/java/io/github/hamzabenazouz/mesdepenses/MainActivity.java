package io.github.hamzabenazouz.mesdepenses;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    // Marges système en pixels CSS, transmises à la page (--sat / --sab)
    private int insetTop = 0;
    private int insetBottom = 0;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkInstallerPlugin.class);
        super.onCreate(savedInstanceState);
        setupSystemBars();
    }

    /**
     * Affichage bord à bord, comme une appli Android moderne : la barre d'état
     * et la barre de navigation sont transparentes et l'appli se dessine
     * dessous. La page reçoit leur hauteur pour placer l'en-tête et la barre
     * d'onglets au bon endroit. Quand le clavier s'ouvre, le WebView est
     * réduit pour que le champ saisi reste visible.
     */
    private void setupSystemBars() {
        Window w = getWindow();
        WindowCompat.setDecorFitsSystemWindows(w, false);
        w.setStatusBarColor(Color.TRANSPARENT);
        w.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
        applyBarIconColors();

        final WebView wv = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(wv, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean keyboard = ime.bottom > bars.bottom;
            ViewGroup.MarginLayoutParams mlp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
            int bottom = keyboard ? ime.bottom : 0;
            if (mlp.bottomMargin != bottom || mlp.leftMargin != bars.left || mlp.rightMargin != bars.right) {
                mlp.bottomMargin = bottom;
                mlp.leftMargin = bars.left;
                mlp.rightMargin = bars.right;
                v.setLayoutParams(mlp);
            }
            float d = getResources().getDisplayMetrics().density;
            insetTop = Math.round(bars.top / d);
            insetBottom = keyboard ? 0 : Math.round(bars.bottom / d);
            pushInsets();
            return WindowInsetsCompat.CONSUMED;
        });
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                pushInsets();
            }
        });
        ViewCompat.requestApplyInsets(wv);
    }

    private void pushInsets() {
        final WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv == null) return;
        final String js = "(function(){window.__mdInsets={top:" + insetTop + ",bottom:" + insetBottom + "};"
            + "var s=document.documentElement.style;s.setProperty('--sat','" + insetTop + "px');"
            + "s.setProperty('--sab','" + insetBottom + "px');"
            + "window.dispatchEvent(new Event('mdinsets'));})();";
        wv.post(() -> wv.evaluateJavascript(js, null));
    }

    /** Icônes sombres sur fond clair, claires en mode sombre. */
    private void applyBarIconColors() {
        boolean night = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.setAppearanceLightStatusBars(!night);
        c.setAppearanceLightNavigationBars(!night);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyBarIconColors();
    }
}
