package com.ednidfactory.launcher;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Process;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Donne le compte et l'apparence du launcher aux logiciels Ednid, même quand le launcher est fermé
 * (sur PC : l'adresse locale 127.0.0.1:47615). Seules les applications signées avec notre clé sont servies.
 * Les fichiers lus sont écrits par la page (android/web/pont.js) : session, serveur, profil, etat.
 */
public class LienLogiciels extends ContentProvider {
    private static final long MARGE = 120; // secondes : un jeton presque fini est renouvelé avant d'être donné
    /** La page et ce lien peuvent toucher à la session en même temps. */
    static final Object SESSION = new Object();

    @Override
    public Bundle call(String demande, String argument, Bundle extras) {
        Context c = getContext();
        if (c == null || c.getPackageManager().checkSignatures(Binder.getCallingUid(), Process.myUid()) != PackageManager.SIGNATURE_MATCH) {
            throw new SecurityException("Réservé aux logiciels Ednid");
        }
        JSONObject r;
        try {
            r = demande.equals("compte") ? compte() : demande.equals("preferences") ? preferences() : new JSONObject().put("ok", false);
        } catch (JSONException | IOException e) {
            r = new JSONObject();
        }
        Bundle b = new Bundle();
        b.putString("json", r.toString());
        return b;
    }

    private JSONObject preferences() throws JSONException {
        JSONObject reglages = null;
        try {
            reglages = lire("etat").optJSONObject("settings");
        } catch (IOException e) {
            // launcher jamais ouvert : apparence par défaut
        }
        if (reglages == null) reglages = new JSONObject();
        return new JSONObject().put("ok", true).put("theme", "light".equals(reglages.optString("theme")) ? "light" : "dark").put("accent", reglages.optString("accent")).put("language", "fr");
    }

    private JSONObject compte() throws JSONException, IOException {
        JSONObject session, serveur;
        try {
            session = lire("session");
            serveur = lire("serveur");
        } catch (IOException e) {
            return new JSONObject().put("ok", true).put("signedIn", false);
        }
        if (session.optLong("expires_at") < System.currentTimeMillis() / 1000 + MARGE) session = renouveler(session, serveur);
        String id = session.getJSONObject("user").getString("id");
        JSONObject profil = null;
        try {
            profil = lire("profil");
        } catch (IOException e) {
            // pas encore reçu
        }
        if (profil == null || !id.equals(profil.optString("id"))) profil = new JSONObject().put("id", id);
        return new JSONObject().put("ok", true).put("signedIn", true).put("user", profil)
                .put("supabase", new JSONObject().put("url", serveur.getString("url")).put("anonKey", serveur.getString("anonKey"))
                        .put("accessToken", session.getString("access_token")).put("expiresAt", session.getLong("expires_at") * 1000));
    }

    /** Même échange que la page, qui relit toujours ce fichier avant de renouveler à son tour. */
    private JSONObject renouveler(JSONObject ancienne, JSONObject serveur) throws JSONException, IOException {
        String base = serveur.getString("url");
        if (!base.startsWith("https://")) throw new IOException("Adresse refusée");
        HttpURLConnection c = (HttpURLConnection) new URL(base + "/auth/v1/token?grant_type=refresh_token").openConnection();
        JSONObject nouvelle;
        try {
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("apikey", serveur.getString("anonKey"));
            try (OutputStream o = c.getOutputStream()) {
                o.write(new JSONObject().put("refresh_token", ancienne.getString("refresh_token")).toString().getBytes(StandardCharsets.UTF_8));
            }
            if (c.getResponseCode() != 200) throw new IOException("Session expirée");
            nouvelle = new JSONObject(new String(MainActivity.toutLire(c.getInputStream()), StandardCharsets.UTF_8));
        } finally {
            c.disconnect();
        }
        if (!nouvelle.has("expires_at")) nouvelle.put("expires_at", System.currentTimeMillis() / 1000 + nouvelle.getLong("expires_in"));
        synchronized (SESSION) {
            JSONObject actuelle;
            try {
                actuelle = lire("session");
            } catch (IOException e) {
                throw new IOException("Déconnecté entre-temps");
            }
            if (!actuelle.optString("refresh_token").equals(ancienne.optString("refresh_token"))) return actuelle; // la page a été plus rapide
            Pont.ecrire(fichier("session"), nouvelle.toString().getBytes(StandardCharsets.UTF_8));
        }
        return nouvelle;
    }

    private File fichier(String nom) {
        return new File(getContext().getFilesDir(), nom + ".json");
    }

    private JSONObject lire(String nom) throws IOException {
        try {
            return new JSONObject(new String(MainActivity.toutLire(new FileInputStream(fichier(nom))), StandardCharsets.UTF_8));
        } catch (JSONException e) {
            throw new IOException("Fichier vide");
        }
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Cursor query(Uri u, String[] c, String s, String[] a, String t) {
        return null;
    }

    @Override
    public String getType(Uri u) {
        return null;
    }

    @Override
    public Uri insert(Uri u, ContentValues v) {
        return null;
    }

    @Override
    public int delete(Uri u, String s, String[] a) {
        return 0;
    }

    @Override
    public int update(Uri u, ContentValues v, String s, String[] a) {
        return 0;
    }
}
