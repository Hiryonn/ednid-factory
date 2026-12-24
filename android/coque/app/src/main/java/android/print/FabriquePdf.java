package android.print;

import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;

import java.io.File;
import java.io.IOException;

/**
 * Transforme une page en PDF sans passer par l'écran d'impression.
 * Dans le paquet android.print parce que ces deux « callbacks » n'ont pas de constructeur public.
 */
public final class FabriquePdf {
    public interface Fin {
        void fin(String erreur);
    }

    private FabriquePdf() {
    }

    public static void ecrire(PrintDocumentAdapter page, PrintAttributes reglages, File sortie, Fin fin) {
        page.onLayout(null, reglages, new CancellationSignal(), new PrintDocumentAdapter.LayoutResultCallback() {
            @Override
            public void onLayoutFinished(PrintDocumentInfo info, boolean change) {
                ParcelFileDescriptor f;
                try {
                    f = ParcelFileDescriptor.open(sortie, ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE | ParcelFileDescriptor.MODE_READ_WRITE);
                } catch (IOException e) {
                    fin.fin(String.valueOf(e.getMessage()));
                    return;
                }
                page.onWrite(new PageRange[] {PageRange.ALL_PAGES}, f, new CancellationSignal(), new PrintDocumentAdapter.WriteResultCallback() {
                    @Override
                    public void onWriteFinished(PageRange[] pages) {
                        fermer(f);
                        page.onFinish();
                        fin.fin(null);
                    }

                    @Override
                    public void onWriteFailed(CharSequence erreur) {
                        fermer(f);
                        fin.fin("PDF impossible : " + erreur);
                    }
                });
            }

            @Override
            public void onLayoutFailed(CharSequence erreur) {
                fin.fin("PDF impossible : " + erreur);
            }
        }, null);
    }

    private static void fermer(ParcelFileDescriptor f) {
        try {
            f.close();
        } catch (IOException e) {
            // déjà fermé
        }
    }
}
