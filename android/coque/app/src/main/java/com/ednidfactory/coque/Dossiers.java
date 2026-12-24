package com.ednidfactory.coque;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;

import java.io.FileNotFoundException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Dossiers choisis par l'utilisateur, vus comme des chemins : /documents/<numéro>/<nom du dossier>/... (lecture seule). */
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
        return DocumentsContract.isTreeUri(u);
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
        } catch (RuntimeException e) {
            throw new FileNotFoundException(chemin); // dossier supprimé, ou accès retiré
        }
        return noms;
    }
}
