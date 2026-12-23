package com.ednidfactory.launcher;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.util.function.Consumer;

/** Reçoit la réponse d'Android à une demande d'installation (voir Pont.Installation). */
public class RetourInstallation extends BroadcastReceiver {
    static volatile Consumer<Intent> ecouteur;

    @Override
    public void onReceive(Context c, Intent i) {
        Consumer<Intent> e = ecouteur;
        if (e != null) e.accept(i);
    }
}
