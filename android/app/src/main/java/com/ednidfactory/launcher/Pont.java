package com.ednidfactory.launcher;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Ce que l'interface (android/web/pont.js) demande à Android : installer, lancer et désinstaller
 * des applications, garder l'état, choisir une image, prévenir.
 */
final class Pont {
    static final String EXTRA_NAV = "ednid.nav";
    static final String EXTRA_REJOINDRE = "ednid.join";
    private static final String PAQUET = "com\\.ednidfactory\\.[a-z][a-z0-9_]*";
    private static final int CODE_SOURCES = 1, CODE_IMAGE = 2, CODE_SUPPRIMER = 3, CODE_NOTIFICATIONS = 4;
    private static final long TAILLE_MAX = 2L * 1024 * 1024 * 1024;

    private final Activity activite;
    private final WebView web;
    private final String jeton;
    private final Handler principal = new Handler(Looper.getMainLooper());
    private final ExecutorService taches = Executors.newCachedThreadPool();
    private final ExecutorService fichiers = Executors.newSingleThreadExecutor(); // écritures dans l'ordre
    private final List<String> enAttente = new ArrayList<>(); // événements reçus avant que la page soit prête
    private boolean pagePrete;
    private boolean ferme;
    private boolean visible;
    private int numeroNotification = 1;

    // Demandes qui attendent un écran d'Android
    private int demandeImage, tailleImage, demandeSuppression;
    private String paquetSupprime;
    private Installation installation; // une seule à la fois

    Pont(Activity a, WebView w) {
        activite = a;
        web = w;
        byte[] b = new byte[24];
        new SecureRandom().nextBytes(b);
        jeton = Base64.encodeToString(b, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
    }

    String jeton() {
        return jeton;
    }

    File dossierImages() {
        File d = new File(activite.getFilesDir(), "images");
        d.mkdirs();
        return d;
    }

    static String nomSur(String nom) throws IOException {
        if (!nom.matches("[A-Za-z0-9_-]{1,120}(\\.png)?")) throw new IOException("Nom de fichier refusé");
        return nom;
    }

    // -------------------------------------------------------------------------
    // Échanges avec la page
    // -------------------------------------------------------------------------
    @JavascriptInterface
    public void appeler(String cle, int id, String methode, String arguments) {
        if (!jeton.equals(cle)) return;
        principal.post(() -> {
            if (ferme) return;
            if (!pagePrete) {
                pagePrete = true;
                for (String js : enAttente) web.evaluateJavascript(js, null);
                enAttente.clear();
            }
            try {
                executer(id, methode, new JSONObject(arguments));
            } catch (Exception e) {
                echec(id, message(e));
            }
        });
    }

    private void repondre(int id, Object valeur) {
        envoyer("window.__ednidReponse(" + id + ",true," + json(valeur) + ")");
    }

    private void echec(int id, String raison) {
        envoyer("window.__ednidReponse(" + id + ",false," + JSONObject.quote(raison) + ")");
    }

    /** donnees : déjà en JSON. */
    void evenement(String nom, String donnees) {
        String js = "window.__ednidEvenement(" + JSONObject.quote(nom) + "," + donnees + ")";
        principal.post(() -> {
            if (pagePrete) envoyer(js);
            else enAttente.add(js);
        });
    }

    private void envoyer(String js) {
        principal.post(() -> {
            if (!ferme) web.evaluateJavascript(js.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"), null);
        });
    }

    private static String json(Object v) {
        if (v == null) return "null";
        return v instanceof String ? JSONObject.quote((String) v) : v.toString();
    }

    private static String message(Throwable e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private interface Travail {
        Object faire() throws Exception;
    }

    private void enFond(ExecutorService ou, int id, Travail t) {
        ou.execute(() -> {
            try {
                repondre(id, t.faire());
            } catch (Exception e) {
                echec(id, message(e));
            }
        });
    }

    private void executer(int id, String methode, JSONObject a) throws Exception {
        switch (methode) {
            case "infos":
                repondre(id, new JSONObject().put("version", BuildConfig.VERSION_NAME).put("package", activite.getPackageName()));
                break;
            case "lire": {
                File f = fichierEtat(a.getString("nom"));
                enFond(fichiers, id, () -> new String(MainActivity.toutLire(new FileInputStream(f)), StandardCharsets.UTF_8));
                break;
            }
            case "ecrire": {
                File f = fichierEtat(a.getString("nom"));
                byte[] t = a.getString("texte").getBytes(StandardCharsets.UTF_8);
                enFond(fichiers, id, () -> {
                    synchronized (LienLogiciels.SESSION) {
                        return ecrire(f, t);
                    }
                });
                break;
            }
            case "ecrireImage": {
                String d = a.getString("donnees");
                File f = new File(dossierImages(), nomSur(a.getString("nom")));
                enFond(fichiers, id, () -> ecrire(f, Base64.decode(d.substring(d.indexOf(',') + 1), Base64.DEFAULT)));
                break;
            }
            case "applications":
                repondre(id, applications(a.getJSONArray("packages")));
                break;
            case "icone": {
                String p = paquet(a);
                enFond(taches, id, () -> icone(p));
                break;
            }
            case "installer":
                if (installation != null) throw new IOException("Une installation est déjà en cours.");
                installation = new Installation(id, a);
                installation.commencer();
                break;
            case "annuler":
                if (installation != null && installation.app.equals(a.optString("id"))) installation.annuler();
                repondre(id, null);
                break;
            case "desinstaller":
                desinstaller(id, paquet(a));
                break;
            case "lancer":
                lancer(paquet(a), a.isNull("join") ? null : a.getString("join"));
                repondre(id, null);
                break;
            case "ouvrirLien":
                ouvrirLien(a.getString("url"));
                repondre(id, null);
                break;
            case "choisirImage":
                demandeImage = id;
                tailleImage = a.getInt("taille");
                activite.startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE), CODE_IMAGE);
                break;
            case "copier":
                activite.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Ednid Factory", a.getString("texte")));
                repondre(id, null);
                break;
            case "notifier":
                repondre(id, notifier(a));
                break;
            case "barres":
                ((MainActivity) activite).colorerBarres(Color.parseColor(a.getString("fond")), a.getBoolean("clair"));
                break;
            default:
                echec(id, "Fonction inconnue : " + methode);
        }
    }

    private static String paquet(JSONObject a) throws IOException {
        String p = a.optString("package");
        if (!p.matches(PAQUET)) throw new IOException("Ce logiciel n'existe pas encore sur Android.");
        return p;
    }

    // -------------------------------------------------------------------------
    // Fichiers
    // -------------------------------------------------------------------------
    private File fichierEtat(String nom) throws IOException {
        return new File(activite.getFilesDir(), nomSur(nom) + ".json");
    }

    /** Écrit à côté puis remplace : une coupure ne laisse pas un fichier à moitié écrit. */
    static Object ecrire(File f, byte[] contenu) throws IOException {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream o = new FileOutputStream(tmp)) {
            o.write(contenu);
            o.getFD().sync();
        }
        if (!tmp.renameTo(f)) throw new IOException("Enregistrement impossible");
        return null;
    }

    // -------------------------------------------------------------------------
    // Applications installées
    // -------------------------------------------------------------------------
    private JSONObject applications(JSONArray demandes) throws JSONException {
        JSONObject r = new JSONObject();
        for (int i = 0; i < demandes.length(); i++) {
            String p = demandes.getString(i);
            if (!p.matches(PAQUET)) continue;
            try {
                PackageInfo x = activite.getPackageManager().getPackageInfo(p, 0);
                ApplicationInfo ai = x.applicationInfo;
                r.put(p, new JSONObject().put("version", x.versionName).put("size", ai == null ? 0 : new File(ai.sourceDir).length()));
            } catch (PackageManager.NameNotFoundException e) {
                // pas installée
            }
        }
        return r;
    }

    private String icone(String p) throws Exception {
        Drawable d = activite.getPackageManager().getApplicationIcon(p);
        Bitmap b = Bitmap.createBitmap(256, 256, Bitmap.Config.ARGB_8888);
        d.setBounds(0, 0, 256, 256);
        d.draw(new Canvas(b));
        return dataUrl(b);
    }

    private static String dataUrl(Bitmap b) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.PNG, 100, o);
        return "data:image/png;base64," + Base64.encodeToString(o.toByteArray(), Base64.NO_WRAP);
    }

    private void lancer(String p, String rejoindre) throws IOException {
        Intent i = activite.getPackageManager().getLaunchIntentForPackage(p);
        if (i == null) throw new IOException("Android ne trouve pas ce logiciel : réinstalle-le.");
        if (rejoindre != null) i.putExtra(EXTRA_REJOINDRE, rejoindre);
        activite.startActivity(i);
    }

    private void desinstaller(int id, String p) throws IOException {
        if (demandeSuppression != 0) throw new IOException("Une désinstallation est déjà en cours.");
        demandeSuppression = id;
        paquetSupprime = p;
        activite.startActivityForResult(new Intent(Intent.ACTION_DELETE, Uri.parse("package:" + p)), CODE_SUPPRIMER);
    }

    private boolean estInstallee(String p) {
        try {
            activite.getPackageManager().getPackageInfo(p, 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    void ouvrirLien(String url) {
        if (!url.startsWith("https://")) return;
        try {
            activite.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (android.content.ActivityNotFoundException e) {
            evenement("notice", "{\"message\":\"Aucun navigateur pour ouvrir ce lien.\",\"error\":true}");
        }
    }

    // -------------------------------------------------------------------------
    // Installation : téléchargement, contrôle de l'empreinte, puis confirmation d'Android
    // -------------------------------------------------------------------------
    private final class Installation {
        final int id;
        final String app, url, sha256, paquet;
        volatile boolean annulee;
        private volatile HttpURLConnection connexion;
        private int session = -1;
        private boolean attendSources, finie;

        Installation(int id, JSONObject a) throws Exception {
            this.id = id;
            app = a.getString("id");
            url = a.getString("url");
            sha256 = a.getString("sha256");
            paquet = Pont.paquet(a);
            if (!url.startsWith("https://github.com/") || !sha256.matches("[a-f0-9]{64}")) throw new IOException("Lien de téléchargement refusé.");
        }

        void commencer() {
            if (activite.getPackageManager().canRequestPackageInstalls()) {
                telecharger();
                return;
            }
            // Réglage d'Android à activer une seule fois : « Autoriser cette source »
            attendSources = true;
            evenement("notice", "{\"message\":\"Active « Autoriser cette source » pour qu'Ednid Factory puisse installer des logiciels.\"}");
            activite.startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activite.getPackageName())), CODE_SOURCES);
        }

        void sourcesRevenues() {
            if (!attendSources) return;
            attendSources = false;
            if (activite.getPackageManager().canRequestPackageInstalls()) telecharger();
            else terminer("Android n'autorise pas encore Ednid Factory à installer des logiciels. Réessaie et active « Autoriser cette source ».");
        }

        void annuler() {
            annulee = true;
            HttpURLConnection c = connexion;
            if (c != null) taches.execute(c::disconnect);
            if (session >= 0) {
                try {
                    installeur().abandonSession(session);
                } catch (SecurityException e) {
                    // déjà terminée
                }
                terminer("Annulé");
            }
        }

        private PackageInstaller installeur() {
            return activite.getPackageManager().getPackageInstaller();
        }

        private void telecharger() {
            progres("start", 0, 0);
            taches.execute(() -> {
                File f = new File(activite.getCacheDir(), "telechargement.apk");
                try {
                    recuperer(f);
                    controler(f);
                    progres("extract", 1, 1);
                    preparer(f);
                } catch (Exception e) {
                    principal.post(() -> terminer(annulee ? "Annulé" : e instanceof java.net.UnknownHostException ? "Pas de connexion à Internet." : message(e)));
                } finally {
                    f.delete();
                }
            });
        }

        private void recuperer(File f) throws Exception {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            connexion = c;
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            MessageDigest empreinte = MessageDigest.getInstance("SHA-256");
            try {
                if (c.getResponseCode() != 200) throw new IOException("Téléchargement impossible (erreur " + c.getResponseCode() + ").");
                long total = c.getContentLengthLong(), recu = 0, dernier = 0;
                if (total > activite.getCacheDir().getUsableSpace() / 2) throw new IOException("Pas assez de place sur le téléphone.");
                try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(f)) {
                    byte[] t = new byte[65536];
                    for (int n; (n = in.read(t)) > 0; ) {
                        if (annulee) throw new IOException("Annulé");
                        o.write(t, 0, n);
                        empreinte.update(t, 0, n);
                        recu += n;
                        if (recu > TAILLE_MAX) throw new IOException("Fichier trop gros.");
                        long now = System.currentTimeMillis();
                        if (now - dernier > 150) {
                            dernier = now;
                            progres("download", recu, Math.max(total, 0));
                        }
                    }
                }
            } finally {
                connexion = null;
                c.disconnect();
            }
            StringBuilder hex = new StringBuilder();
            for (byte b : empreinte.digest()) hex.append(String.format("%02x", b));
            if (!hex.toString().equals(sha256)) throw new IOException("Le fichier reçu n'est pas celui du catalogue : installation arrêtée. Réessaie.");
        }

        /** Le fichier doit bien être le logiciel annoncé par le catalogue. */
        private void controler(File f) throws IOException {
            PackageInfo x = activite.getPackageManager().getPackageArchiveInfo(f.getPath(), 0);
            if (x == null) throw new IOException("Ce fichier n'est pas une application Android valide.");
            if (!paquet.equals(x.packageName)) throw new IOException("Ce fichier contient une autre application : installation arrêtée.");
        }

        private void preparer(File f) throws Exception {
            PackageInstaller pi = installeur();
            PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            p.setAppPackageName(paquet);
            p.setSize(f.length());
            if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int s = pi.createSession(p);
            try (PackageInstaller.Session ses = pi.openSession(s)) {
                try (InputStream in = new FileInputStream(f); OutputStream o = ses.openWrite("base.apk", 0, f.length())) {
                    byte[] t = new byte[65536];
                    for (int n; (n = in.read(t)) > 0; ) o.write(t, 0, n);
                    ses.fsync(o);
                }
                if (annulee) {
                    ses.abandon();
                    throw new IOException("Annulé");
                }
                principal.post(() -> session = s);
                Intent retour = new Intent(activite, RetourInstallation.class).setAction("ednid.installation." + s);
                int drapeaux = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                RetourInstallation.ecouteur = i -> principal.post(() -> reponseAndroid(s, i));
                ses.commit(PendingIntent.getBroadcast(activite, s, retour, drapeaux).getIntentSender());
            }
        }

        @SuppressWarnings("deprecation")
        private void reponseAndroid(int s, Intent i) {
            if (finie || i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, s) != s) return;
            int etat = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            switch (etat) {
                case PackageInstaller.STATUS_PENDING_USER_ACTION:
                    Intent confirmer = i.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirmer != null) activite.startActivity(confirmer);
                    break;
                case PackageInstaller.STATUS_SUCCESS:
                    terminer(null);
                    break;
                case PackageInstaller.STATUS_FAILURE_ABORTED:
                    terminer("Annulé");
                    break;
                case PackageInstaller.STATUS_FAILURE_CONFLICT:
                    terminer("Une version signée autrement est déjà installée : désinstalle-la, puis réessaie.");
                    break;
                case PackageInstaller.STATUS_FAILURE_STORAGE:
                    terminer("Pas assez de place sur le téléphone.");
                    break;
                case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                    terminer("Ce logiciel n'est pas compatible avec ce téléphone.");
                    break;
                case PackageInstaller.STATUS_FAILURE_BLOCKED:
                    terminer("Android a bloqué l'installation.");
                    break;
                default:
                    terminer("Installation impossible : " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
            }
        }

        private void progres(String phase, long recu, long total) {
            try {
                evenement("installation", new JSONObject().put("id", app).put("phase", phase).put("received", recu).put("total", total).toString());
            } catch (JSONException e) {
                throw new IllegalStateException(e);
            }
        }

        private void terminer(String erreur) {
            if (finie) return;
            finie = true;
            installation = null;
            if (erreur == null) repondre(id, null);
            else echec(id, erreur);
        }
    }

    // -------------------------------------------------------------------------
    // Retours d'écrans d'Android
    // -------------------------------------------------------------------------
    void resultat(int code, int resultat, Intent donnees) {
        if (code == CODE_SOURCES && installation != null) installation.sourcesRevenues();
        if (code == CODE_SUPPRIMER && demandeSuppression != 0) {
            int id = demandeSuppression;
            String p = paquetSupprime;
            demandeSuppression = 0;
            // Android rend parfois la main juste avant d'avoir fini
            principal.postDelayed(() -> {
                if (estInstallee(p)) echec(id, "Désinstallation annulée.");
                else repondre(id, null);
            }, 700);
        }
        if (code == CODE_IMAGE && demandeImage != 0) {
            int id = demandeImage;
            demandeImage = 0;
            Uri u = resultat == Activity.RESULT_OK && donnees != null ? donnees.getData() : null;
            if (u == null) repondre(id, null);
            else enFond(taches, id, () -> image(u, tailleImage));
        }
    }

    private String image(Uri u, int max) throws IOException {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        try (InputStream in = activite.getContentResolver().openInputStream(u)) {
            BitmapFactory.decodeStream(in, null, o);
        }
        int cote = Math.max(o.outWidth, o.outHeight);
        if (cote <= 0) throw new IOException("Cette image ne peut pas être lue.");
        o.inJustDecodeBounds = false;
        o.inSampleSize = Integer.highestOneBit(Math.max(1, cote / max));
        Bitmap b;
        try (InputStream in = activite.getContentResolver().openInputStream(u)) {
            b = BitmapFactory.decodeStream(in, null, o);
        }
        if (b == null) throw new IOException("Cette image ne peut pas être lue.");
        float k = Math.min(1f, max / (float) Math.max(b.getWidth(), b.getHeight()));
        return dataUrl(k < 1 ? Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * k)), Math.max(1, Math.round(b.getHeight() * k)), true) : b);
    }

    void auPremierPlan(boolean v) {
        visible = v;
        // Une application a pu être installée ou supprimée ailleurs
        if (v && pagePrete) evenement("applications", "null");
    }

    // -------------------------------------------------------------------------
    // Notifications
    // -------------------------------------------------------------------------
    private boolean notifier(JSONObject a) throws JSONException {
        NotificationManager nm = activite.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 33 && activite.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (visible) activite.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, CODE_NOTIFICATIONS);
            return false;
        }
        nm.createNotificationChannel(new NotificationChannel("general", "Amis et mises à jour", NotificationManager.IMPORTANCE_DEFAULT));
        Intent i = new Intent(activite, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (!a.isNull("nav")) i.putExtra(EXTRA_NAV, a.getJSONObject("nav").toString());
        int n = numeroNotification++;
        nm.notify(n, new Notification.Builder(activite, "general")
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(a.getString("titre"))
                .setContentText(a.getString("texte"))
                .setStyle(new Notification.BigTextStyle().bigText(a.getString("texte")))
                .setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(activite, n, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .build());
        return true;
    }

    void fermer() {
        ferme = true;
        taches.shutdown();
        fichiers.shutdown();
    }
}
