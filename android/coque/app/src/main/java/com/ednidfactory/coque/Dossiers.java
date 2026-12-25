package com.ednidfactory.coque;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** Dossiers choisis par l'utilisateur, vus comme des chemins : /documents/<numéro>/<nom du dossier>/... Lecture seule, sauf si le logiciel demande à y écrire. */
final class Dossiers {
    static final class Element {
        Uri adresse;
        boolean dossier;
        long taille, date;
    }

    private final ContentResolver resolveur;
    private final Map<String, Element> connus = new ConcurrentHashMap<>();

    Dossiers(ContentResolver r) {
        resolveur = r;
    }

    static boolean estUnDossier(Uri u) {
        return DocumentsContract.isTreeUri(u) && u.getPathSegments().size() == 2; // « tree/…/document/… » : un fichier donné par un autre logiciel
    }

    /** racine : le dossier choisi ; chemin : /documents/3/Animés/One Piece/01.mkv */
    Element trouver(Uri racine, String chemin) throws FileNotFoundException {
        String[] m = chemin.split("/");
        if (m.length < 4) throw new FileNotFoundException(chemin);
        if (m.length == 4) {
            Element e = new Element();
            e.adresse = DocumentsContract.buildDocumentUriUsingTree(racine, DocumentsContract.getTreeDocumentId(racine));
            e.dossier = true;
            return e;
        }
        Element e = connus.get(chemin);
        if (e == null) {
            lister(racine, chemin.substring(0, chemin.lastIndexOf('/')));
            e = connus.get(chemin);
        }
        if (e == null) throw new FileNotFoundException(chemin);
        return e;
    }

    List<String> lister(Uri racine, String chemin) throws FileNotFoundException {
        Element d = trouver(racine, chemin);
        if (!d.dossier) throw new FileNotFoundException(chemin);
        List<String> noms = new ArrayList<>();
        Uri enfants = DocumentsContract.buildChildDocumentsUriUsingTree(racine, DocumentsContract.getDocumentId(d.adresse));
        String[] colonnes = {Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED};
        try (Cursor c = resolveur.query(enfants, colonnes, null, null, null)) {
            while (c != null && c.moveToNext()) {
                String nom = c.getString(1);
                if (nom == null || nom.contains("/")) continue;
                Element e = new Element();
                e.adresse = DocumentsContract.buildDocumentUriUsingTree(racine, c.getString(0));
                e.dossier = Document.MIME_TYPE_DIR.equals(c.getString(2));
                e.taille = c.getLong(3);
                e.date = c.getLong(4);
                connus.put(chemin + "/" + nom, e);
                noms.add(nom);
            }
            // Éléments supprimés depuis la dernière lecture
            String debut = chemin + "/";
            Set<String> vus = new HashSet<>(noms);
            connus.keySet().removeIf(k -> k.startsWith(debut) && !vus.contains(k.substring(debut.length()).split("/")[0]));
        } catch (RuntimeException e) {
            throw new FileNotFoundException(chemin); // dossier supprimé, ou accès retiré
        }
        return noms;
    }

    /** Le fichier où écrire, créé s'il n'existe pas. */
    Uri fichier(Uri racine, String chemin) throws IOException {
        try {
            return trouver(racine, chemin).adresse;
        } catch (FileNotFoundException absent) {
            String nom = chemin.substring(chemin.lastIndexOf('/') + 1);
            return creer(trouver(racine, chemin.substring(0, chemin.lastIndexOf('/'))).adresse, Natif.mime(nom), nom);
        } finally {
            connus.remove(chemin); // taille et date à relire
        }
    }

    void creerDossiers(Uri racine, String chemin) throws IOException {
        try {
            if (!trouver(racine, chemin).dossier) throw new IOException("Dossier impossible à créer");
        } catch (FileNotFoundException absent) {
            int fin = chemin.lastIndexOf('/');
            String parent = chemin.substring(0, fin);
            if (parent.split("/").length < 4) throw absent;
            creerDossiers(racine, parent);
            creer(trouver(racine, parent).adresse, Document.MIME_TYPE_DIR, chemin.substring(fin + 1));
        }
    }

    boolean supprimer(Uri racine, String chemin) throws IOException {
        if (chemin.split("/").length < 5) return false; // jamais le dossier choisi lui-même
        try {
            return DocumentsContract.deleteDocument(resolveur, trouver(racine, chemin).adresse);
        } catch (FileNotFoundException absent) {
            return false;
        } catch (RuntimeException e) {
            throw new IOException("Android ne permet pas de supprimer dans ce dossier.");
        } finally {
            connus.remove(chemin);
        }
    }

    private Uri creer(Uri parent, String type, String nom) throws IOException {
        try {
            Uri u = DocumentsContract.createDocument(resolveur, parent, type, nom);
            if (u != null) return u;
        } catch (RuntimeException e) {
            android.util.Log.w("Ednid", e); // écriture refusée
        }
        throw new IOException("Android ne permet pas d'écrire dans ce dossier.");
    }
}
