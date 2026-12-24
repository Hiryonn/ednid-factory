package com.ednidfactory.coque;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;

/** Lecture seule du dossier « partage » du cache, pour l'application que l'utilisateur a choisie. */
public class Partage extends ContentProvider {
    static File dossier(Context c) {
        File d = new File(c.getCacheDir(), "partage");
        d.mkdirs();
        return d;
    }

    static Uri adresse(Context c, String nom) {
        return new Uri.Builder().scheme("content").authority(c.getPackageName() + ".partage").appendPath(nom).build();
    }

    private File fichier(Uri u) throws FileNotFoundException {
        String nom = u.getLastPathSegment();
        if (nom == null || nom.contains("/") || nom.contains("..")) throw new FileNotFoundException();
        return new File(dossier(getContext()), nom);
    }

    @Override
    public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(fichier(u), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri u, String[] colonnes, String s, String[] a, String t) {
        MatrixCursor c = new MatrixCursor(new String[] {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE});
        try {
            File f = fichier(u);
            c.addRow(new Object[] {f.getName(), f.length()});
        } catch (FileNotFoundException e) {
            // liste vide
        }
        return c;
    }

    @Override
    public String getType(Uri u) {
        return Natif.mime(String.valueOf(u.getLastPathSegment()));
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Uri insert(Uri u, ContentValues v) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int delete(Uri u, String s, String[] a) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int update(Uri u, ContentValues v, String s, String[] a) {
        throw new UnsupportedOperationException();
    }
}
