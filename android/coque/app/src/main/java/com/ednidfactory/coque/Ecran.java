package com.ednidfactory.coque;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** L'unique écran d'un logiciel Ednid : sa page (assets/www) dans une WebView. */
public class Ecran extends Activity {
    /** Adresse réservée par Google aux fichiers d'une application : rien ne sort sur Internet. */
    static final String HOTE = "appassets.androidplatform.net";
    private static final String ACCUEIL = "https://" + HOTE + "/renderer/index.html";

    private FrameLayout racine;
    private WebView web;
    private Natif natif;
    private View pleinEcran;
    private int orientation; // celle du manifeste, reprise en sortant du plein écran
    private WebChromeClient.CustomViewCallback finPleinEcran;

    @Override
    protected void onCreate(Bundle etat) {
        super.onCreate(etat);
        racine = new FrameLayout(this);
        racine.setBackgroundColor(getColor(R.color.fond));
        setContentView(racine);
        appliquerMarges();
        ouvrirPage();
    }

    private void ouvrirPage() {
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.fond));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebChromeClient(new Chrome());
        web.setWebViewClient(new Client());
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        if (natif != null) natif.fermer();
        natif = new Natif(this, web);
        web.addJavascriptInterface(natif, "EdnidNatif");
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

    @SuppressWarnings("deprecation")
    void cacherBarres(boolean cacher) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (cacher) c.hide(WindowInsets.Type.systemBars());
            else c.show(WindowInsets.Type.systemBars());
        } else {
            getWindow().getDecorView().setSystemUiVisibility(cacher ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY : 0);
        }
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        natif.nouveauxArguments(i);
    }

    @Override
    protected void onActivityResult(int code, int resultat, Intent donnees) {
        super.onActivityResult(code, resultat, donnees);
        natif.resultat(code, resultat, donnees);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] resultats) {
        super.onRequestPermissionsResult(code, permissions, resultats);
        natif.permissionsRepondues(code);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        natif.evenement("retour", "null");
    }

    @Override
    protected void onPause() {
        natif.evenement("pause", "null"); // le logiciel enregistre
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        natif.fermer();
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
                if (chemin.startsWith("/__p/")) return natif.medias.repondre(r, u.getEncodedPath().substring(5));
                if (chemin.contains("..")) throw new IOException("chemin refusé");
                InputStream f = getAssets().open("www" + chemin);
                if (chemin.equals("/renderer/index.html")) {
                    // Le jeton n'est donné qu'à notre page : un contenu intégré ne peut pas appeler Android
                    String html = new String(Natif.toutLire(f), StandardCharsets.UTF_8).replace("__JETON__", natif.jeton());
                    f = new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8));
                }
                Map<String, String> entetes = new HashMap<>();
                entetes.put("Cache-Control", "no-cache");
                return new WebResourceResponse(type(chemin), "utf-8", 200, "OK", entetes, f);
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Introuvable", Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            if (!r.isForMainFrame() || HOTE.equals(r.getUrl().getHost())) return false;
            natif.ouvrirLien(r.getUrl().toString()); // tout autre site s'ouvre dans le navigateur
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            // Mémoire reprise par Android pendant que le logiciel était en arrière-plan
            racine.removeView(web);
            web.destroy();
            ouvrirPage();
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        private boolean demander(String texte, android.webkit.JsResult r, boolean choix) {
            android.app.AlertDialog.Builder d = new android.app.AlertDialog.Builder(Ecran.this).setMessage(texte)
                    .setPositiveButton("OK", (x, n) -> r.confirm()).setOnCancelListener(x -> r.cancel());
            if (choix) d.setNegativeButton("Annuler", (x, n) -> r.cancel());
            d.show();
            return true;
        }

        @Override
        public boolean onJsAlert(WebView v, String url, String texte, android.webkit.JsResult r) {
            return demander(texte, r, false);
        }

        @Override
        public boolean onJsConfirm(WebView v, String url, String texte, android.webkit.JsResult r) {
            return demander(texte, r, true);
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> retour, FileChooserParams p) {
            return natif.choisirPourLaPage(retour, p);
        }

        @Override
        public void onPermissionRequest(PermissionRequest r) {
            // Micro et caméra : seulement pour notre page, et si Android l'accorde
            runOnUiThread(() -> {
                if (HOTE.equals(r.getOrigin().getHost())) natif.demanderPourLaPage(r);
                else r.deny();
            });
        }

        @Override
        public void onShowCustomView(View v, CustomViewCallback fin) {
            onHideCustomView();
            pleinEcran = v;
            orientation = getRequestedOrientation();
            finPleinEcran = fin;
            v.setBackgroundColor(Color.BLACK);
            racine.addView(v, new FrameLayout.LayoutParams(-1, -1));
            web.setVisibility(View.INVISIBLE);
            cacherBarres(true);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE); // une vidéo se regarde couché
        }

        @Override
        public void onHideCustomView() {
            if (pleinEcran == null) return;
            racine.removeView(pleinEcran);
            pleinEcran = null;
            web.setVisibility(View.VISIBLE);
            cacherBarres(false);
            setRequestedOrientation(orientation);
            finPleinEcran.onCustomViewHidden();
        }
    }

    private static String type(String chemin) {
        String ext = chemin.substring(chemin.lastIndexOf('.') + 1).toLowerCase(java.util.Locale.ROOT);
        switch (ext) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "svg": return "image/svg+xml";
            case "jpg": return "image/jpeg";
            case "wasm": return "application/wasm";
            case "woff2": return "font/woff2";
            default:
                String t = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
                return t == null ? "application/octet-stream" : t;
        }
    }
}
