package com.ednidfactory.coque;

import android.Manifest;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.print.FabriquePdf;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.util.Base64;
import android.view.PixelCopy;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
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
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Ce que la page (android/coque/node/*.js) demande à Android. */
final class Natif {
    private static final int CODE_OUVRIR = 1, CODE_CREER = 2, CODE_PAGE = 3, CODE_NOTIFICATIONS = 4, CODE_MEDIAS = 5, CODE_DOSSIER = 6;
    private static final Uri LAUNCHER = Uri.parse("content://com.ednidfactory.launcher.lien");

    private final Ecran ecran;
    private final WebView web;
    private final String jeton;
    private final Handler principal = new Handler(Looper.getMainLooper());
    private final ExecutorService taches = Executors.newCachedThreadPool();
    private final SharedPreferences documents; // numéro -> adresse Android d'un fichier choisi
    private final Dossiers dossiers;
    final Medias medias = new Medias(this);
    private final List<String> enAttente = new ArrayList<>();
    private boolean pagePrete;
    private volatile boolean ferme;
    private int numeroNotification = 1;

    // Demandes qui attendent un écran d'Android
    private int demandeOuvrir, demandeCreer, demandeDossier;
    private boolean dossierEcriture;
    private ValueCallback<Uri[]> demandePage;
    private PermissionRequest demandeMedias;

    Natif(Ecran e, WebView w) {
        ecran = e;
        web = w;
        documents = e.getSharedPreferences("documents", 0);
        dossiers = new Dossiers(e.getContentResolver());
        byte[] b = new byte[24];
        new SecureRandom().nextBytes(b);
        jeton = Base64.encodeToString(b, Base64.NO_WRAP | Base64.URL_SAFE | Base64.NO_PADDING);
        new File(e.getFilesDir(), "data/tmp").mkdirs();
    }

    String jeton() {
        return jeton;
    }

    // -------------------------------------------------------------------------
    // Échanges avec la page
    // -------------------------------------------------------------------------
    @JavascriptInterface
    public void appeler(String cle, int id, String methode, String arguments) {
        if (!jeton.equals(cle)) return;
        principal.post(() -> {
            if (ferme) return;
            try {
                executer(id, methode, new JSONObject(arguments));
            } catch (Exception e) {
                echec(id, message(e));
            }
        });
    }

    /** Réponse immédiate (fichiers, presse-papiers) : appelé hors du fil principal. */
    @JavascriptInterface
    public String direct(String cle, String methode, String arguments) {
        if (!jeton.equals(cle)) return "{\"erreur\":\"refusé\"}";
        try {
            Object v = executerDirect(methode, new JSONObject(arguments));
            return new JSONObject().put("valeur", v == null ? JSONObject.NULL : v).toString();
        } catch (Exception e) {
            try {
                JSONObject r = new JSONObject().put("erreur", message(e));
                if (e instanceof FileNotFoundException) r.put("code", "ENOENT").put("erreur", "ENOENT: " + message(e));
                return r.toString();
            } catch (JSONException impossible) {
                return "{\"erreur\":\"erreur\"}";
            }
        }
    }

    private void repondre(int id, Object valeur) {
        envoyer("window.__ednidReponse(" + id + ",true," + (valeur == null ? "null" : valeur instanceof String ? JSONObject.quote((String) valeur) : valeur.toString()) + ")");
    }

    private void echec(int id, String raison) {
        envoyer("window.__ednidReponse(" + id + ",false," + JSONObject.quote(raison) + ")");
    }

    /** donnees : déjà en JSON. */
    void evenement(String nom, String donnees) {
        String js = "window.__ednidEvenement(" + JSONObject.quote(nom) + "," + donnees + ")";
        principal.post(() -> {
            if (pagePrete) envoyer(js);
            else if (nom.equals("arguments")) enAttente.add(js);
        });
    }

    private void envoyer(String js) {
        principal.post(() -> {
            if (!ferme) web.evaluateJavascript(js.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"), null);
        });
    }

    private static String message(Throwable e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private interface Travail {
        Object faire() throws Exception;
    }

    private void enFond(int id, Travail t) {
        taches.execute(() -> {
            try {
                repondre(id, t.faire());
            } catch (Exception e) {
                echec(id, message(e));
            }
        });
    }

    private Object executerDirect(String methode, JSONObject a) throws Exception {
        switch (methode) {
            case "infos":
                principal.post(() -> {
                    pagePrete = true;
                    // Reçus pendant l'ouverture : la page doit d'abord finir de se charger
                    for (String js : enAttente) principal.postDelayed(() -> envoyer(js), 1500);
                    enAttente.clear();
                });
                return new JSONObject().put("nom", ecran.getApplicationInfo().loadLabel(ecran.getPackageManager()).toString())
                        .put("version", BuildConfig.VERSION_NAME).put("package", ecran.getPackageName()).put("arguments", arguments(ecran.getIntent()));
            case "fsLire": {
                byte[] b;
                try (InputStream in = lire(a.getString("p"))) {
                    b = toutLire(in);
                }
                return a.getBoolean("texte") ? new String(b, StandardCharsets.UTF_8) : base64(b);
            }
            case "fsEcrire": {
                byte[] b = a.getBoolean("texte") ? a.getString("d").getBytes(StandardCharsets.UTF_8) : Base64.decode(a.getString("d"), Base64.DEFAULT);
                try (OutputStream o = ecrire(a.getString("p"), a.getBoolean("ajouter"))) {
                    o.write(b);
                }
                return null;
            }
            case "fsInfos": {
                String p = a.getString("p");
                if (dansUnDossier(p)) {
                    try {
                        Dossiers.Element e = dossiers.trouver(racine(p), p);
                        return new JSONObject().put("fichier", !e.dossier).put("taille", e.taille).put("date", e.date);
                    } catch (FileNotFoundException e) {
                        return null;
                    }
                }
                if (p.startsWith("/documents/")) {
                    try (android.os.ParcelFileDescriptor f = ecran.getContentResolver().openFileDescriptor(document(p), "r")) {
                        return new JSONObject().put("fichier", true).put("taille", f == null ? 0 : f.getStatSize()).put("date", System.currentTimeMillis());
                    } catch (IOException | SecurityException e) {
                        return null; // déplacé, supprimé, ou accès retiré
                    }
                }
                File f = fichier(p);
                return f.exists() ? new JSONObject().put("fichier", f.isFile()).put("taille", f.length()).put("date", f.lastModified()) : null;
            }
            case "fsListe": {
                if (dansUnDossier(a.getString("p"))) return new JSONArray(dossiers.lister(racine(a.getString("p")), a.getString("p")));
                String[] noms = fichier(a.getString("p")).list();
                if (noms == null) throw new FileNotFoundException(a.getString("p"));
                return new JSONArray(noms);
            }
            case "fsRenommer": {
                File de = fichier(a.getString("a"));
                if (a.getString("b").startsWith("/documents/")) {
                    try (InputStream in = new FileInputStream(de); OutputStream o = ecrire(a.getString("b"), false)) {
                        copier(in, o);
                    }
                    de.delete();
                    return null;
                }
                if (!de.exists()) throw new FileNotFoundException(a.getString("a"));
                if (!de.renameTo(fichier(a.getString("b")))) throw new IOException("Enregistrement impossible");
                return null;
            }
            case "fsMorceau":
                return base64(morceau(a.getString("p"), a.getLong("de"), a.getInt("n")));
            case "fsCopier":
                try (InputStream in = lire(a.getString("a")); OutputStream o = ecrire(a.getString("b"), false)) {
                    copier(in, o);
                }
                return null;
            case "fsDossier": {
                if (dansUnDossier(a.getString("p"))) {
                    dossiers.creerDossiers(racine(a.getString("p")), a.getString("p"));
                    return null;
                }
                File d = fichier(a.getString("p"));
                if (!d.isDirectory() && !d.mkdirs()) throw new IOException("Dossier impossible à créer");
                return null;
            }
            case "fsSupprimer":
                if (dansUnDossier(a.getString("p"))) return dossiers.supprimer(racine(a.getString("p")), a.getString("p"));
                return supprimer(fichier(a.getString("p")));
            case "empreinte":
                return base64(algorithme(a.getString("nom")).digest(Base64.decode(a.getString("d"), Base64.DEFAULT)));
            case "copier":
                ecran.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Ednid", a.getString("texte")));
                return null;
            case "coller": {
                ClipData c = ecran.getSystemService(ClipboardManager.class).getPrimaryClip();
                return c == null || c.getItemCount() == 0 ? "" : String.valueOf(c.getItemAt(0).coerceToText(ecran));
            }
            default:
                throw new IOException("Fonction inconnue : " + methode);
        }
    }

    private void executer(int id, String methode, JSONObject a) throws Exception {
        switch (methode) {
            case "requete":
                enFond(id, () -> requete(a));
                break;
            case "fluxLire":
                enFond(id, () -> {
                    byte[] b = Flux.trouver(a.getInt("flux")).lire();
                    return b == null ? null : base64(b);
                });
                break;
            case "fluxFermer":
                enFond(id, () -> {
                    Flux.fermer(a.getInt("flux"));
                    return null;
                });
                break;
            case "fluxVersFichier":
                enFond(id, () -> {
                    try (InputStream in = Flux.trouver(a.getInt("flux")).entree(); OutputStream o = ecrire(a.getString("p"), false)) {
                        copier(in, o);
                    }
                    return null;
                });
                break;
            case "empreinteFichier":
                enFond(id, () -> {
                    MessageDigest h = algorithme(a.getString("nom"));
                    try (InputStream in = lire(a.getString("p"))) {
                        byte[] t = new byte[65536];
                        for (int n; (n = in.read(t)) > 0; ) h.update(t, 0, n);
                    }
                    return base64(h.digest());
                });
                break;
            case "protocole":
                medias.reponse(a);
                repondre(id, null);
                break;
            case "resoudre":
                enFond(id, () -> {
                    JSONArray l = new JSONArray();
                    for (java.net.InetAddress x : java.net.InetAddress.getAllByName(a.getString("nom"))) l.put(x.getHostAddress());
                    return l;
                });
                break;
            case "ouvrirDossier":
                if (demandeDossier != 0) repondre(demandeDossier, null);
                demandeDossier = id;
                dossierEcriture = a.optBoolean("ecriture");
                lancer(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), CODE_DOSSIER);
                break;
            case "activite":
                Lecture.changer(ecran, this, a);
                repondre(id, null);
                break;
            case "launcher":
                enFond(id, () -> launcher(a.getString("demande")));
                break;
            case "ouvrirDocument":
                if (demandeOuvrir != 0) repondre(demandeOuvrir, new JSONArray());
                demandeOuvrir = id;
                lancer(choisir(types(a.getJSONArray("extensions")), a.getBoolean("plusieurs")), CODE_OUVRIR);
                break;
            case "creerDocument":
                if (demandeCreer != 0) repondre(demandeCreer, null);
                demandeCreer = id;
                lancer(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime(a.getString("nom"))).putExtra(Intent.EXTRA_TITLE, a.getString("nom")), CODE_CREER);
                break;
            case "ouvrirFichier": {
                String p = a.getString("p");
                Uri u = p.startsWith("/documents/") ? document(p) : copiePartagee(fichier(p));
                String nom = p.substring(p.lastIndexOf('/') + 1);
                try {
                    ecran.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(u, mime(nom)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                } catch (ActivityNotFoundException e) {
                    throw new IOException("Aucune application pour ouvrir ce fichier.");
                }
                repondre(id, null);
                break;
            }
            case "ouvrirAvec":
                enFond(id, () -> ouvrirAvec(a));
                break;
            case "partagerImage": {
                File f = new File(Partage.dossier(ecran), "image.png");
                try (OutputStream o = new FileOutputStream(f)) {
                    o.write(Base64.decode(a.getString("d"), Base64.DEFAULT));
                }
                Uri u = Partage.adresse(ecran, f.getName());
                Intent i = new Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                i.setClipData(ClipData.newRawUri(null, u));
                ecran.startActivity(Intent.createChooser(i, null));
                repondre(id, null);
                break;
            }
            case "capturer":
                capturer(id, a);
                break;
            case "pdf":
                pdf(id, a);
                break;
            case "imprimer":
                pageCachee(a.getString("html"), v -> {
                    ecran.getSystemService(PrintManager.class).print(a.optString("nom", "Ednid"), v.createPrintDocumentAdapter(a.optString("nom", "Ednid")), null);
                    repondre(id, null);
                });
                break;
            case "message":
                message(id, a);
                break;
            case "ouvrirLien":
                ouvrirLien(a.getString("url"));
                repondre(id, null);
                break;
            case "notifier":
                repondre(id, notifier(a));
                break;
            case "barres":
                ecran.colorerBarres(Color.parseColor(a.getString("fond")), a.getBoolean("clair"));
                repondre(id, null);
                break;
            case "pleinEcran":
                ecran.cacherBarres(a.getBoolean("actif"));
                repondre(id, null);
                break;
            case "garderEcran":
                if (a.getBoolean("actif")) ecran.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else ecran.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                repondre(id, null);
                break;
            case "quitter":
                ecran.finishAndRemoveTask();
                break;
            default:
                echec(id, "Fonction inconnue : " + methode);
        }
    }

    // -------------------------------------------------------------------------
    // Fichiers : /data/... (données du logiciel) et /documents/<numéro>/<nom> (choisis par l'utilisateur)
    // -------------------------------------------------------------------------
    private File fichier(String p) throws IOException {
        if (!(p.equals("/data") || p.startsWith("/data/"))) throw new FileNotFoundException(p);
        File racine = new File(ecran.getFilesDir(), "data");
        File f = new File(ecran.getFilesDir(), p.substring(1)).getCanonicalFile();
        if (!f.equals(racine.getCanonicalFile()) && !f.getPath().startsWith(racine.getCanonicalPath() + "/")) throw new IOException("chemin refusé");
        return f;
    }

    private Uri racine(String p) throws IOException {
        String[] m = p.split("/");
        String u = m.length >= 4 ? documents.getString(m[2], null) : null;
        if (u == null) throw new FileNotFoundException(p);
        return Uri.parse(u);
    }

    /** Dossier choisi par l'utilisateur, ou élément dedans. */
    private boolean dansUnDossier(String p) {
        try {
            return p.startsWith("/documents/") && Dossiers.estUnDossier(racine(p));
        } catch (IOException e) {
            return false;
        }
    }

    private Uri document(String p) throws IOException {
        Uri u = racine(p);
        if (Dossiers.estUnDossier(u)) return dossiers.trouver(u, p).adresse;
        if (p.split("/").length != 4) throw new FileNotFoundException(p);
        return u;
    }

    long taille(String p) throws IOException {
        if (!p.startsWith("/documents/")) return fichier(p).length();
        try (android.os.ParcelFileDescriptor f = ecran.getContentResolver().openFileDescriptor(document(p), "r")) {
            return f == null ? 0 : Math.max(0, f.getStatSize());
        } catch (SecurityException e) {
            throw new FileNotFoundException(p);
        }
    }

    private byte[] morceau(String p, long de, int n) throws IOException {
        try (InputStream in = lire(p)) {
            for (long reste = de; reste > 0; ) {
                long k = in.skip(reste);
                if (k <= 0) return new byte[0];
                reste -= k;
            }
            byte[] b = new byte[n];
            int lu = Flux.remplir(in, b);
            return lu == n ? b : java.util.Arrays.copyOf(b, lu);
        }
    }

    InputStream lire(String p) throws IOException {
        if (!p.startsWith("/documents/")) return new FileInputStream(fichier(p));
        try {
            InputStream in = ecran.getContentResolver().openInputStream(document(p));
            if (in == null) throw new FileNotFoundException(p);
            return in;
        } catch (SecurityException e) {
            throw new FileNotFoundException(p);
        }
    }

    private OutputStream ecrire(String p, boolean ajouter) throws IOException {
        if (!p.startsWith("/documents/")) return new FileOutputStream(fichier(p), ajouter);
        boolean dossier = dansUnDossier(p);
        try {
            OutputStream o = ecran.getContentResolver().openOutputStream(dossier ? dossiers.fichier(racine(p), p) : document(p), ajouter ? "wa" : "wt");
            if (o == null) throw new FileNotFoundException(p);
            return o;
        } catch (SecurityException e) {
            throw new IOException("Android ne donne plus accès à ce fichier : enregistre-le sous un nouveau nom.");
        }
    }

    /** Garde l'accès à un fichier choisi, et lui donne un chemin. */
    private String cheminDocument(Uri u, boolean ecriture) {
        try {
            ecran.getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION | (ecriture ? Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0));
        } catch (SecurityException e) {
            // accès seulement jusqu'à la fermeture du logiciel
        }
        String numero = null;
        int max = 0;
        for (Map.Entry<String, ?> e : documents.getAll().entrySet()) {
            if (u.toString().equals(e.getValue())) numero = e.getKey();
            max = Math.max(max, Integer.parseInt(e.getKey()));
        }
        if (numero == null) {
            numero = String.valueOf(max + 1);
            documents.edit().putString(numero, u.toString()).apply();
        }
        String nom = "fichier";
        Uri decrit = Dossiers.estUnDossier(u) ? android.provider.DocumentsContract.buildDocumentUriUsingTree(u, android.provider.DocumentsContract.getTreeDocumentId(u)) : u;
        try (android.database.Cursor c = ecran.getContentResolver().query(decrit, new String[] {android.provider.OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) nom = c.getString(0).replace('/', '_');
        } catch (RuntimeException e) {
            // nom inconnu
        }
        return "/documents/" + numero + "/" + nom;
    }

    private Uri copiePartagee(File f) throws IOException {
        File copie = new File(Partage.dossier(ecran), f.getName());
        try (InputStream in = new FileInputStream(f); OutputStream o = new FileOutputStream(copie)) {
            copier(in, o);
        }
        return Partage.adresse(ecran, copie.getName());
    }

    /** Ouvre un fichier dans un autre logiciel Ednid : false s'il n'est pas installé. */
    private boolean ouvrirAvec(JSONObject a) throws Exception {
        String p = a.getString("p"), logiciel = a.getString("package");
        if (!logiciel.startsWith("com.ednidfactory.")) throw new IOException("Logiciel refusé");
        Uri u = p.startsWith("/documents/") ? document(p) : copiePartagee(fichier(p));
        // L'action correspond au filtre du manifeste, exigé depuis Android 13 ; l'adresse va dans clipData, que le filtre ignore
        Intent i = new Intent("com.ednidfactory.LOGICIEL").setClassName(logiciel, Ecran.class.getName()).putExtra("ednid.ouvrir", a.optString("id"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        i.setClipData(ClipData.newRawUri(null, u));
        try {
            ecran.startActivity(i);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    private static boolean supprimer(File f) {
        File[] dedans = f.listFiles();
        if (dedans != null) for (File x : dedans) supprimer(x);
        return f.delete();
    }

    static String mime(String nom) {
        String ext = nom.substring(nom.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        // Type inconnu d'Android (.edn, .ewd…) : octet-stream, pour que le nom choisi soit gardé tel quel
        return t == null ? "application/octet-stream" : t;
    }

    private static String[] types(JSONArray extensions) throws JSONException {
        List<String> r = new ArrayList<>();
        for (int i = 0; i < extensions.length(); i++) {
            String t = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extensions.getString(i).toLowerCase(Locale.ROOT));
            if (t == null) return new String[0]; // extension inconnue d'Android : on montre tout
            r.add(t);
        }
        return r.toArray(new String[0]);
    }

    private static Intent choisir(String[] types, boolean plusieurs) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.length == 1 ? types[0] : "*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, plusieurs);
        if (types.length > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types);
        return i;
    }

    private void lancer(Intent i, int code) throws IOException {
        try {
            ecran.startActivityForResult(i, code);
        } catch (ActivityNotFoundException e) {
            if (code == CODE_OUVRIR) demandeOuvrir = 0;
            if (code == CODE_CREER) demandeCreer = 0;
            if (code == CODE_DOSSIER) demandeDossier = 0;
            throw new IOException("Ce téléphone n'a pas de gestionnaire de fichiers.");
        }
    }

    private static List<Uri> choisis(int resultat, Intent d) {
        List<Uri> r = new ArrayList<>();
        if (resultat != Ecran.RESULT_OK || d == null) return r;
        ClipData c = d.getClipData();
        if (c != null) for (int i = 0; i < c.getItemCount(); i++) r.add(c.getItemAt(i).getUri());
        else if (d.getData() != null) r.add(d.getData());
        return r;
    }

    void resultat(int code, int resultat, Intent donnees) {
        List<Uri> uris = choisis(resultat, donnees);
        if (code == CODE_OUVRIR && demandeOuvrir != 0) {
            JSONArray l = new JSONArray();
            for (Uri u : uris) l.put(cheminDocument(u, true));
            repondre(demandeOuvrir, l);
            demandeOuvrir = 0;
        }
        if (code == CODE_CREER && demandeCreer != 0) {
            repondre(demandeCreer, uris.isEmpty() ? null : cheminDocument(uris.get(0), true));
            demandeCreer = 0;
        }
        if (code == CODE_DOSSIER && demandeDossier != 0) {
            repondre(demandeDossier, uris.isEmpty() ? null : cheminDocument(uris.get(0), dossierEcriture));
            demandeDossier = 0;
        }
        if (code == CODE_PAGE && demandePage != null) {
            demandePage.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
            demandePage = null;
        }
    }

    /** « input type=file » de la page. */
    boolean choisirPourLaPage(ValueCallback<Uri[]> retour, WebChromeClient.FileChooserParams p) {
        if (demandePage != null) demandePage.onReceiveValue(null);
        demandePage = retour;
        try {
            List<String> t = new ArrayList<>();
            for (String x : p.getAcceptTypes()) {
                if (x.contains("/")) t.add(x);
                else if (x.startsWith(".")) t.add(mime(x));
            }
            ecran.startActivityForResult(choisir(t.contains("application/octet-stream") ? new String[0] : t.toArray(new String[0]), p.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE), CODE_PAGE);
        } catch (ActivityNotFoundException e) {
            demandePage = null;
            return false;
        }
        return true;
    }

    // -------------------------------------------------------------------------
    // Internet (requêtes du « processus principal », sans les limites des pages web)
    // -------------------------------------------------------------------------
    private static JSONObject requete(JSONObject a) throws Exception {
        URL url = new URL(a.getString("url"));
        if (!"https".equals(url.getProtocol()) && !(BuildConfig.HTTP && "http".equals(url.getProtocol()))) throw new IOException("Adresse refusée : " + url.getProtocol());
        HttpURLConnection c = (HttpURLConnection) url.openConnection();
        boolean suite = false;
        try {
            if ("manual".equals(a.optString("redirection"))) c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(60000);
            c.setRequestMethod(a.getString("methode"));
            JSONObject h = a.getJSONObject("entetes");
            for (Iterator<String> i = h.keys(); i.hasNext(); ) {
                String k = i.next();
                if (!k.equalsIgnoreCase("accept-encoding") && !k.equalsIgnoreCase("content-length")) c.setRequestProperty(k, h.getString(k));
            }
            if (!a.isNull("corps")) {
                byte[] b = Base64.decode(a.getString("corps"), Base64.DEFAULT);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(b.length);
                try (OutputStream o = c.getOutputStream()) {
                    o.write(b);
                }
            }
            int etat = c.getResponseCode();
            JSONObject entetes = new JSONObject();
            for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                if (e.getKey() != null && !e.getKey().equalsIgnoreCase("set-cookie")) entetes.put(e.getKey(), String.join(", ", e.getValue()));
            }
            InputStream in = etat >= 400 ? c.getErrorStream() : c.getInputStream();
            byte[] corps = new byte[1 << 20];
            int lu = in == null ? 0 : Flux.remplir(in, corps);
            if (lu == corps.length) { // plus de 1 Mo : la suite sera lue à la demande
                Flux f = new Flux(c, corps, in);
                suite = true;
                return new JSONObject().put("status", etat).put("url", c.getURL().toString()).put("entetes", entetes).put("flux", f.numero);
            }
            corps = java.util.Arrays.copyOf(corps, lu);
            return new JSONObject().put("status", etat).put("url", c.getURL().toString()).put("entetes", entetes).put("corps", base64(corps));
        } catch (java.net.UnknownHostException | java.net.ConnectException e) {
            throw new IOException("ERR_INTERNET_DISCONNECTED");
        } catch (java.net.SocketTimeoutException e) {
            throw new IOException("ERR_TIMED_OUT");
        } finally {
            if (!suite) c.disconnect();
        }
    }

    /** Compte et apparence donnés par l'application Ednid Factory ; { ok: false } si elle n'est pas installée. */
    private JSONObject launcher(String demande) throws JSONException {
        try {
            Bundle b = ecran.getContentResolver().call(LAUNCHER, demande, null, null);
            if (b != null && b.getString("json") != null) return new JSONObject(b.getString("json"));
        } catch (IllegalArgumentException | SecurityException e) {
            // launcher absent, ou signé autrement
        }
        return new JSONObject().put("ok", false);
    }

    void ouvrirLien(String url) {
        if (!url.startsWith("https://") && !url.startsWith("mailto:") && !url.startsWith("ednid-factory://")) return;
        try {
            ecran.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            android.widget.Toast.makeText(ecran, "Aucun navigateur pour ouvrir ce lien.", android.widget.Toast.LENGTH_LONG).show();
        }
    }

    // -------------------------------------------------------------------------
    // Arguments donnés par le launcher (« Rejoindre », « Reprendre ») ou par ROM Library (jeu à ouvrir)
    // -------------------------------------------------------------------------
    private JSONArray arguments(Intent i) {
        JSONArray r = new JSONArray();
        if (i == null) return r;
        String join = i.getStringExtra("ednid.join"), resume = i.getStringExtra("ednid.resume");
        if (join != null) r.put("--ednid-join=" + join);
        if (resume != null) r.put("--ednid-resume=" + resume);
        String jeu = i.getStringExtra("ednid.ouvrir");
        ClipData c = i.getClipData();
        if (jeu != null && c != null && c.getItemCount() > 0 && c.getItemAt(0).getUri() != null) {
            r.put("--ednid-ouvrir=" + jeu.replace("|", "") + "|" + cheminDocument(c.getItemAt(0).getUri(), false));
        }
        i.removeExtra("ednid.ouvrir");
        i.removeExtra("ednid.join");
        i.removeExtra("ednid.resume");
        return r;
    }

    void nouveauxArguments(Intent i) {
        JSONArray l = arguments(i);
        if (l.length() > 0) evenement("arguments", l.toString());
    }

    // -------------------------------------------------------------------------
    // Écran, impression, messages
    // -------------------------------------------------------------------------
    private void capturer(int id, JSONObject a) throws JSONException {
        int[] ou = new int[2];
        web.getLocationInWindow(ou);
        Rect r = new Rect(ou[0] + a.getInt("x"), ou[1] + a.getInt("y"), ou[0] + a.getInt("x") + a.getInt("l"), ou[1] + a.getInt("y") + a.getInt("h"));
        if (!r.intersect(ou[0], ou[1], ou[0] + web.getWidth(), ou[1] + web.getHeight())) {
            echec(id, "Rien à capturer");
            return;
        }
        Bitmap b = Bitmap.createBitmap(r.width(), r.height(), Bitmap.Config.ARGB_8888);
        PixelCopy.request(ecran.getWindow(), r, b, etat -> {
            if (etat != PixelCopy.SUCCESS) {
                echec(id, "Capture impossible");
                return;
            }
            enFond(id, () -> {
                ByteArrayOutputStream o = new ByteArrayOutputStream();
                b.compress(Bitmap.CompressFormat.PNG, 100, o);
                return base64(o.toByteArray());
            });
        }, principal);
    }

    private interface PagePrete {
        void faire(WebView v) throws Exception;
    }

    /** Page sans JavaScript ni accès au pont, pour l'impression et le PDF. */
    private void pageCachee(String html, PagePrete ensuite) {
        WebView v = new WebView(ecran);
        v.getSettings().setAllowFileAccess(false);
        v.setWebViewClient(new WebViewClient() {
            private boolean fait;

            @Override
            public void onPageFinished(WebView w, String url) {
                if (fait) return;
                fait = true;
                try {
                    ensuite.faire(w);
                } catch (Exception e) {
                    android.util.Log.w("Ednid", e);
                }
            }
        });
        v.loadDataWithBaseURL("https://" + Ecran.HOTE + "/impression/", html, "text/html", "utf-8", null);
    }

    private void pdf(int id, JSONObject a) throws JSONException {
        String format = a.getString("format");
        JSONArray m = a.getJSONArray("marges"); // millièmes de pouce : gauche, haut, droite, bas
        PrintAttributes.MediaSize taille = format.equalsIgnoreCase("Letter") ? PrintAttributes.MediaSize.NA_LETTER : format.equalsIgnoreCase("A5") ? PrintAttributes.MediaSize.ISO_A5 : format.equalsIgnoreCase("A3") ? PrintAttributes.MediaSize.ISO_A3 : PrintAttributes.MediaSize.ISO_A4;
        PrintAttributes reglages = new PrintAttributes.Builder().setMediaSize(a.getBoolean("paysage") ? taille.asLandscape() : taille.asPortrait())
                .setResolution(new PrintAttributes.Resolution("pdf", "pdf", 300, 300)).setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                .setMinMargins(new PrintAttributes.Margins(m.getInt(0), m.getInt(1), m.getInt(2), m.getInt(3))).build();
        pageCachee(a.getString("html"), v -> {
            File f = new File(ecran.getCacheDir(), "export.pdf");
            FabriquePdf.ecrire(v.createPrintDocumentAdapter("export"), reglages, f, erreur -> {
                v.destroy();
                if (erreur != null) echec(id, erreur);
                else enFond(id, () -> {
                    byte[] b = toutLire(new FileInputStream(f));
                    f.delete();
                    return base64(b);
                });
            });
        });
    }

    private void message(int id, JSONObject a) throws JSONException {
        JSONArray b = a.getJSONArray("boutons");
        AlertDialog.Builder d = new AlertDialog.Builder(ecran).setOnCancelListener(x -> repondre(id, -1));
        if (!a.getString("titre").isEmpty()) d.setTitle(a.getString("titre"));
        if (b.length() <= 3 && !a.optBoolean("liste")) {
            d.setMessage(a.getString("texte"));
            d.setPositiveButton(b.getString(0), (x, n) -> repondre(id, 0));
            if (b.length() > 1) d.setNegativeButton(b.getString(b.length() - 1), (x, n) -> repondre(id, b.length() - 1));
            if (b.length() > 2) d.setNeutralButton(b.getString(1), (x, n) -> repondre(id, 1));
        } else {
            String[] noms = new String[b.length()];
            for (int i = 0; i < noms.length; i++) noms[i] = b.getString(i);
            if (!a.getString("texte").isEmpty()) d.setTitle(a.getString("texte"));
            d.setItems(noms, (x, n) -> repondre(id, n));
        }
        d.show();
    }

    private boolean notifier(JSONObject a) throws JSONException {
        if (Build.VERSION.SDK_INT >= 33 && ecran.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ecran.requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, CODE_NOTIFICATIONS);
            return false;
        }
        NotificationManager nm = ecran.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("general", "Notifications", NotificationManager.IMPORTANCE_DEFAULT));
        Intent i = new Intent(ecran, Ecran.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int n = numeroNotification++;
        nm.notify(n, new Notification.Builder(ecran, "general").setSmallIcon(R.drawable.ic_notification).setContentTitle(a.getString("titre")).setContentText(a.getString("texte"))
                .setStyle(new Notification.BigTextStyle().bigText(a.getString("texte"))).setAutoCancel(true)
                .setContentIntent(PendingIntent.getActivity(ecran, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)).build());
        return true;
    }

    // -------------------------------------------------------------------------
    // Micro et caméra
    // -------------------------------------------------------------------------
    private static String permission(String ressource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(ressource)) return Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(ressource)) return Manifest.permission.CAMERA;
        return null;
    }

    void demanderPourLaPage(PermissionRequest r) {
        List<String> manque = new ArrayList<>();
        for (String x : r.getResources()) {
            String p = permission(x);
            if (p != null && ecran.checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) manque.add(p);
        }
        if (demandeMedias != null) demandeMedias.deny();
        demandeMedias = r;
        if (manque.isEmpty()) permissionsRepondues(CODE_MEDIAS);
        else ecran.requestPermissions(manque.toArray(new String[0]), CODE_MEDIAS);
    }

    void permissionsRepondues(int code) {
        if (code != CODE_MEDIAS || demandeMedias == null) return;
        List<String> accordees = new ArrayList<>();
        for (String x : demandeMedias.getResources()) {
            String p = permission(x);
            if (p != null && ecran.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) accordees.add(x);
        }
        if (accordees.isEmpty()) demandeMedias.deny();
        else demandeMedias.grant(accordees.toArray(new String[0]));
        demandeMedias = null;
    }

    // -------------------------------------------------------------------------
    private static MessageDigest algorithme(String nom) throws java.security.NoSuchAlgorithmException {
        return MessageDigest.getInstance(nom.replaceAll("(?i)^sha-?(\\d+)$", "SHA-$1"));
    }

    private static String base64(byte[] b) {
        return Base64.encodeToString(b, Base64.NO_WRAP);
    }

    private static void copier(InputStream in, OutputStream o) throws IOException {
        byte[] t = new byte[65536];
        for (int n; (n = in.read(t)) > 0; ) o.write(t, 0, n);
    }

    static byte[] toutLire(InputStream f) throws IOException {
        try (InputStream in = f) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            copier(in, b);
            return b.toByteArray();
        }
    }

    void fermer() {
        ferme = true;
        Lecture.arreter(ecran);
        taches.shutdown();
    }
}
