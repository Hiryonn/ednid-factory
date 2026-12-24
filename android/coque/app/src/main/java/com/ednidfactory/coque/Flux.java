package com.ednidfactory.coque;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/** Gros téléchargements en cours : début déjà lu, suite encore sur Internet. */
final class Flux {
    private static final Map<Integer, Flux> EN_COURS = new ConcurrentHashMap<>();
    private static final AtomicInteger NUMERO = new AtomicInteger(1);

    final int numero = NUMERO.getAndIncrement();
    private final HttpURLConnection connexion;
    private final InputStream suite;
    private byte[] debut;

    Flux(HttpURLConnection c, byte[] debut, InputStream suite) {
        connexion = c;
        this.debut = debut;
        this.suite = suite;
        EN_COURS.put(numero, this);
    }

    static Flux trouver(int numero) throws IOException {
        Flux f = EN_COURS.get(numero);
        if (f == null) throw new IOException("Téléchargement interrompu");
        return f;
    }

    static void fermer(int numero) {
        Flux f = EN_COURS.get(numero);
        if (f != null) f.fermer();
    }

    private void fermer() {
        EN_COURS.remove(numero);
        connexion.disconnect();
    }

    /** Environ 1 Mo, ou null à la fin. */
    byte[] lire() throws IOException {
        if (debut != null) {
            byte[] d = debut;
            debut = null;
            return d;
        }
        byte[] b = new byte[1 << 20];
        int n = remplir(suite, b);
        if (n == 0) {
            fermer();
            return null;
        }
        return n == b.length ? b : java.util.Arrays.copyOf(b, n);
    }

    static int remplir(InputStream in, byte[] b) throws IOException {
        int n = 0;
        for (int k; n < b.length && (k = in.read(b, n, b.length - n)) > 0; ) n += k;
        return n;
    }

    InputStream entree() {
        return new InputStream() {
            private byte[] bloc;
            private int ou;

            private boolean pret() throws IOException {
                if (bloc != null && ou < bloc.length) return true;
                if (debut != null) bloc = debut;
                else {
                    byte[] b = new byte[1 << 16];
                    int n = suite.read(b);
                    if (n <= 0) return false;
                    bloc = java.util.Arrays.copyOf(b, n);
                }
                debut = null;
                ou = 0;
                return true;
            }

            @Override
            public int read() throws IOException {
                return pret() ? bloc[ou++] & 255 : -1;
            }

            @Override
            public int read(byte[] b, int de, int max) throws IOException {
                if (!pret()) return -1;
                int n = Math.min(max, bloc.length - ou);
                System.arraycopy(bloc, ou, b, de, n);
                ou += n;
                return n;
            }

            @Override
            public void close() {
                fermer();
            }
        };
    }
}
