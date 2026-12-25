package com.ednidfactory.coque;

import android.app.Service;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Programme Java fourni avec un logiciel (config.json, « programme ») : l'équivalent de « java -jar … » sur PC.
 * Chaque demande a son propre processus : il repart de zéro, et rend toute sa mémoire à la fin.
 * La classe indiquée a une méthode « public static String repondre(String[]) ».
 */
public final class Programme extends Service {
    private final Messenger porte = new Messenger(new Handler(Looper.getMainLooper(), m -> {
        Bundle demande = m.getData();
        Messenger retour = m.replyTo;
        new Thread(null, () -> executer(demande, retour), "programme", 16 << 20).start();
        return true;
    }));

    private static void executer(Bundle demande, Messenger retour) {
        ByteArrayOutputStream journal = new ByteArrayOutputStream();
        PrintStream p = new PrintStream(journal, true);
        System.setOut(p);
        System.setErr(p);
        Bundle r = new Bundle();
        try {
            Bundle proprietes = demande.getBundle("proprietes");
            for (String k : proprietes.keySet()) System.setProperty(k, proprietes.getString(k));
            r.putString("reponse", (String) Class.forName(BuildConfig.PROGRAMME).getMethod("repondre", String[].class).invoke(null, (Object) demande.getStringArray("arguments")));
        } catch (Throwable e) {
            e.printStackTrace(p);
        }
        String j = journal.toString();
        r.putString("journal", j.substring(Math.max(0, j.length() - 20000)));
        Message m = Message.obtain();
        m.setData(r);
        try {
            retour.send(m);
        } catch (RemoteException e) {
            // le logiciel a été fermé entre-temps
        }
    }

    @Override
    public IBinder onBind(Intent i) {
        return porte.getBinder();
    }

    @Override
    public void onDestroy() {
        System.exit(0);
    }

    /** Attend la réponse : à appeler hors du fil principal. null si le programme s'est arrêté avant la fin. */
    static Bundle lancer(Context c, String[] arguments, Bundle proprietes) throws Exception {
        CompletableFuture<Bundle> reponse = new CompletableFuture<>();
        CountDownLatch fini = new CountDownLatch(1);
        ServiceConnection lien = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName n, IBinder b) {
                Bundle d = new Bundle();
                d.putStringArray("arguments", arguments);
                d.putBundle("proprietes", proprietes);
                Message m = Message.obtain();
                m.setData(d);
                m.replyTo = new Messenger(new Handler(Looper.getMainLooper(), r -> reponse.complete(r.getData())));
                try {
                    b.linkToDeath(fini::countDown, 0);
                    new Messenger(b).send(m);
                } catch (RemoteException e) {
                    reponse.complete(null);
                }
            }

            @Override
            public void onServiceDisconnected(ComponentName n) {
                reponse.complete(null);
            }
        };
        if (!c.bindService(new Intent(c, Programme.class), lien, BIND_AUTO_CREATE)) throw new IllegalStateException("programme absent");
        try {
            return reponse.get();
        } finally {
            c.unbindService(lien);
            // Une demande qui suivrait aussitôt tomberait dans le processus en train de se fermer
            fini.await(5, TimeUnit.SECONDS);
        }
    }
}
