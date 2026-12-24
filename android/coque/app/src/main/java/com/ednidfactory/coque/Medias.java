package com.ednidfactory.coque;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Adresses /__p/<nom>/<hôte>/<chemin> : ce que le logiciel appelle media://, aqart://…
 * media://local (un fichier) est servi ici, le reste par le code du logiciel (electron.js, « protocole »).
 */
final class Medias {
    private final Natif natif;
    private final Map<Integer, CompletableFuture<JSONObject>> demandes = new ConcurrentHashMap<>();
    private final AtomicInteger numero = new AtomicInteger(1);

    Medias(Natif n) {
        natif = n;
    }

    WebResourceResponse repondre(WebResourceRequest r, String adresse) throws IOException {
        String[] m = adresse.split("/", 2); // nom, puis hôte/chemin encore encodé
        if (m.length < 2) throw new IOException("adresse incomplète");
        String plage = null, accepte = "";
        for (Map.Entry<String, String> e : r.getRequestHeaders().entrySet()) {
            if (e.getKey().equalsIgnoreCase("range")) plage = e.getValue();
            if (e.getKey().equalsIgnoreCase("accept")) accepte = e.getValue();
        }
        if (m[0].equals("media") && m[1].startsWith("local/")) return fichier(android.net.Uri.decode(m[1].substring(6)), plage, null);
        CompletableFuture<JSONObject> reponse = demander(m[0], m[1], plage);
        // Une image : la page n'attend pas la réponse, le contenu arrivera quand il sera prêt
        if (accepte.contains("image/")) return new WebResourceResponse(Natif.mime(m[1]).startsWith("image/") ? Natif.mime(m[1]) : "image/jpeg", null, 200, "OK", entetes(), new Attente(reponse));
        try {
            JSONObject o = reponse.get(60, TimeUnit.SECONDS);
            if (o.has("fichier")) return fichier(o.getString("fichier"), plage, null);
            Map<String, String> h = entetes();
            JSONObject recus = o.getJSONObject("entetes");
            for (Iterator<String> i = recus.keys(); i.hasNext(); ) {
                String k = i.next();
                h.put(k, recus.getString(k));
            }
            long debut = 0, total = 0;
            String contenu = recus.optString("content-range");
            if (contenu.matches("bytes \\d+-\\d+/\\d+")) {
                debut = Long.parseLong(contenu.substring(6, contenu.indexOf('-')));
                total = Long.parseLong(contenu.substring(contenu.indexOf('/') + 1));
            }
            InputStream in = ouvrir(o);
            int etat = o.getInt("status");
            return new WebResourceResponse(type(recus.optString("content-type", "application/octet-stream")), null, etat, etat < 400 ? "OK" : "Erreur", h, etat == 206 ? new Partie(in, debut, total) : in);
        } catch (Exception e) {
            throw new IOException(e);
        } finally {
            demandes.values().remove(reponse);
        }
    }

    private static String type(String t) {
        int i = t.indexOf(';');
        return i < 0 ? t : t.substring(0, i);
    }

    private static Map<String, String> entetes() {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-cache");
        return h;
    }

    private CompletableFuture<JSONObject> demander(String nom, String suite, String plage) throws IOException {
        int n = numero.getAndIncrement();
        CompletableFuture<JSONObject> f = new CompletableFuture<>();
        demandes.put(n, f);
        try {
            JSONObject h = new JSONObject();
            if (plage != null) h.put("range", plage);
            natif.evenement("protocole", new JSONObject().put("id", n).put("scheme", nom).put("suite", suite).put("entetes", h).toString());
        } catch (JSONException e) {
            throw new IOException(e);
        }
        return f;
    }

    void reponse(JSONObject o) throws JSONException {
        CompletableFuture<JSONObject> f = demandes.remove(o.getInt("id"));
        if (f != null) f.complete(o);
        else if (o.has("flux")) Flux.fermer(o.getInt("flux"));
    }

    private InputStream ouvrir(JSONObject o) throws IOException, JSONException {
        if (o.has("fichier")) return natif.lire(o.getString("fichier"));
        if (o.has("flux")) return Flux.trouver(o.getInt("flux")).entree();
        return new ByteArrayInputStream(android.util.Base64.decode(o.optString("corps"), android.util.Base64.DEFAULT));
    }

    /**
     * WebView avance elle-même dans le flux jusqu'au début de la partie demandée (« Range ») :
     * on lui donne le fichier entier, avec les en-têtes de la partie.
     */
    private WebResourceResponse fichier(String p, String plage, String type) throws IOException {
        long taille = natif.taille(p);
        String t = type != null ? type : media(p);
        Map<String, String> h = entetes();
        h.put("Accept-Ranges", "bytes");
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("bytes=(\\d*)-(\\d*)").matcher(plage == null ? "" : plage);
        if (!m.matches() || taille == 0) return new WebResourceResponse(t, null, 200, "OK", h, natif.lire(p));
        long debut, fin = taille - 1;
        if (m.group(1).isEmpty()) debut = Math.max(0, taille - Long.parseLong(m.group(2)));
        else {
            debut = Long.parseLong(m.group(1));
            if (!m.group(2).isEmpty()) fin = Math.min(fin, Long.parseLong(m.group(2)));
        }
        if (debut > fin) {
            h.put("Content-Range", "bytes */" + taille);
            return new WebResourceResponse(t, null, 416, "Hors du fichier", h, new ByteArrayInputStream(new byte[0]));
        }
        h.put("Content-Range", "bytes " + debut + "-" + fin + "/" + taille);
        h.put("Content-Length", String.valueOf(fin - debut + 1));
        return new WebResourceResponse(t, null, 206, "Partie", h, new Entier(natif.lire(p)));
    }

    /** Les .mkv sont annoncés comme .webm : le lecteur de Chrome les ouvre alors, comme sur PC. */
    private static String media(String p) {
        String s = p.toLowerCase(java.util.Locale.ROOT);
        if (s.endsWith(".mkv")) return "video/webm";
        if (s.endsWith(".opus")) return "audio/ogg";
        return Natif.mime(p);
    }

    /** WebView refuse les parties au-delà de la taille annoncée ici, limitée à 2 Go : 0 veut dire « inconnue ». */
    private static final class Entier extends java.io.FilterInputStream {
        Entier(InputStream in) {
            super(in);
        }

        @Override
        public int available() throws IOException {
            int n = in.available();
            return n == Integer.MAX_VALUE ? 0 : n;
        }
    }

    /** Réponse d'un serveur commençant à « debut » : on fait semblant de sauter ce qui précède. */
    private static final class Partie extends InputStream {
        private final InputStream in;
        private final long total;
        private long aSauter;

        Partie(InputStream in, long debut, long total) {
            this.in = in;
            this.aSauter = debut;
            this.total = total;
        }

        @Override
        public int available() {
            return total > Integer.MAX_VALUE ? 0 : (int) total;
        }

        @Override
        public long skip(long n) throws IOException {
            long k = Math.min(n, aSauter);
            aSauter -= k;
            return k > 0 ? k : in.skip(n);
        }

        @Override
        public int read() throws IOException {
            return in.read();
        }

        @Override
        public int read(byte[] b, int de, int max) throws IOException {
            return in.read(b, de, max);
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }

    /** Contenu qui n'est pas encore prêt. */
    private final class Attente extends InputStream {
        private final CompletableFuture<JSONObject> reponse;
        private InputStream in;

        Attente(CompletableFuture<JSONObject> r) {
            reponse = r;
        }

        private InputStream pret() throws IOException {
            if (in != null) return in;
            try {
                JSONObject o = reponse.get(60, TimeUnit.SECONDS);
                if (o.getInt("status") >= 400) throw new IOException("indisponible");
                return in = ouvrir(o);
            } catch (IOException e) {
                throw e;
            } catch (Exception e) {
                throw new IOException(e);
            }
        }

        @Override
        public int available() {
            return 0; // taille encore inconnue
        }

        @Override
        public int read() throws IOException {
            return pret().read();
        }

        @Override
        public int read(byte[] b, int de, int max) throws IOException {
            return pret().read(b, de, max);
        }

        @Override
        public void close() throws IOException {
            if (in != null) in.close();
        }
    }
}
