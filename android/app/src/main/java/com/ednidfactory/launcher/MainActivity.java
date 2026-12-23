package com.ednidfactory.launcher;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** Affiche l'interface d'Ednid Factory (assets/www, copiée de src/) dans une WebView. */
public class MainActivity extends Activity {
    /** Adresse réservée par Google aux fichiers d'une application : rien ne sort sur Internet. */
    static final String HOTE = "appassets.androidplatform.net";
    private static final String ACCUEIL = "https://" + HOTE + "/src/index.html";

    private FrameLayout racine;
    private WebView web;
    private Pont pont;

    @Override
    protected void onCreate(Bundle etat) {
        super.onCreate(etat);
        racine = new FrameLayout(this);
        racine.setBackgroundColor(Color.parseColor("#161a23"));
        setContentView(racine);
        appliquerMarges();
        ouvrirInterface();
        recevoirLien(getIntent());
    }

    private void ouvrirInterface() {
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0f1117"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new Client());
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        if (pont != null) pont.fermer();
        pont = new Pont(this, web);
        web.addJavascriptInterface(pont, "EdnidNatif");
        racine.addView(web, new FrameLayout.LayoutParams(-1, -1));
        web.loadUrl(ACCUEIL);
    }

    /** Laisse la place de la barre d'état, de la barre de navigation et du clavier. */
    private void appliquerMarges() {
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            racine.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets m = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(m.left, m.top, m.right, m.bottom);
                return WindowInsets.CONSUMED;
            });
        }
    }

    /** Couleur derrière les barres du système, et icônes foncées sur le thème clair. */
    void colorerBarres(int fond, boolean clair) {
        racine.setBackgroundColor(fond);
        if (Build.VERSION.SDK_INT < 35) {
            getWindow().setStatusBarColor(fond);
            getWindow().setNavigationBarColor(fond);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            int m = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (c != null) c.setSystemBarsAppearance(clair ? m : 0, m);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(clair ? View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
        }
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        recevoirLien(i);
    }

    private void recevoirLien(Intent i) {
        if (i == null) return;
        String nav = i.getStringExtra(Pont.EXTRA_NAV);
        if (nav != null) pont.evenement("notify-click", nav);
        Uri u = i.getData();
        if (u != null && "ednid-factory".equals(u.getScheme())) pont.evenement("lien", JSONObject.quote(u.toString()));
        i.removeExtra(Pont.EXTRA_NAV);
        i.setData(null);
    }

    @Override
    protected void onActivityResult(int code, int resultat, Intent donnees) {
        super.onActivityResult(code, resultat, donnees);
        pont.resultat(code, resultat, donnees);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        pont.auPremierPlan(true);
    }

    @Override
    protected void onPause() {
        // La page continue de vivre un moment : téléchargements et messages des amis
        pont.auPremierPlan(false);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        pont.fermer();
        web.destroy();
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("!!(window.__ednidRetour && window.__ednidRetour())", utilise -> {
            if (!"true".equals(utilise)) moveTaskToBack(true);
        });
    }

    private final class Client extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!HOTE.equals(u.getHost())) return null;
            String chemin = u.getPath() == null ? "" : u.getPath();
            try {
                if (chemin.contains("..")) throw new IOException("chemin refusé");
                if (chemin.startsWith("/media/")) {
                    return reponse("image/png", new FileInputStream(new File(pont.dossierImages(), Pont.nomSur(chemin.substring(7)))));
                }
                InputStream f = getAssets().open("www" + chemin);
                if (chemin.equals("/src/index.html")) {
                    // Le jeton n'est donné qu'à notre page : une vidéo intégrée ne peut pas appeler Android
                    String html = new String(toutLire(f), StandardCharsets.UTF_8).replace("__JETON__", pont.jeton());
                    f = new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8));
                }
                return reponse(type(chemin), f);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Introuvable", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            if (!r.isForMainFrame() || HOTE.equals(r.getUrl().getHost())) return false;
            pont.ouvrirLien(r.getUrl().toString()); // tout autre site s'ouvre dans le navigateur
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            // Mémoire reprise par Android pendant que l'application était en arrière-plan
            racine.removeView(web);
            web.destroy();
            ouvrirInterface();
            return true;
        }
    }

    private static WebResourceResponse reponse(String type, InputStream f) {
        return new WebResourceResponse(type, "utf-8", 200, "OK", Collections.singletonMap("Cache-Control", "no-cache"), f);
    }

    private static String type(String chemin) {
        if (chemin.endsWith(".html")) return "text/html";
        if (chemin.endsWith(".js")) return "text/javascript";
        if (chemin.endsWith(".css")) return "text/css";
        if (chemin.endsWith(".json")) return "application/json";
        if (chemin.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    static byte[] toutLire(InputStream f) throws IOException {
        try (InputStream in = f) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] t = new byte[16384];
            for (int n; (n = in.read(t)) > 0; ) b.write(t, 0, n);
            return b.toByteArray();
        }
    }
}
