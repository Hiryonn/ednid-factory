package com.ednidfactory.coque;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.util.Base64;

import org.json.JSONObject;

/**
 * Musique ou appel en cours : garde le logiciel ouvert écran éteint, avec sa notification.
 * Déclaré seulement pour les logiciels dont config.json a « service » (lecture ou appel).
 */
public class Lecture extends Service {
    private static final String ACTION = "ednid.action";
    private static JSONObject etat;
    private static Natif natif;
    private static boolean enCours;
    private MediaSession session;
    private String image;
    private Bitmap pochette;

    static void changer(Context c, Natif n, JSONObject e) {
        natif = n;
        etat = e;
        if (!e.optBoolean("actif")) {
            arreter(c);
            return;
        }
        Intent i = new Intent(c, Lecture.class);
        try {
            if (enCours) c.startService(i);
            else c.startForegroundService(i);
        } catch (IllegalStateException refuse) {
            // Android refuse de commencer pendant que le logiciel est en arrière-plan
        }
    }

    static void arreter(Context c) {
        if (enCours) c.stopService(new Intent(c, Lecture.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        enCours = true;
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("encours", "En cours", NotificationManager.IMPORTANCE_LOW));
        if (!appel()) {
            session = new MediaSession(this, "Ednid");
            session.setCallback(new MediaSession.Callback() {
                @Override
                public void onPlay() {
                    dire("play");
                }

                @Override
                public void onPause() {
                    dire("pause");
                }

                @Override
                public void onSkipToNext() {
                    dire("nexttrack");
                }

                @Override
                public void onSkipToPrevious() {
                    dire("previoustrack");
                }

                @Override
                public void onSeekTo(long ms) {
                    dire("seekto:" + ms / 1000.0);
                }
            });
            session.setActive(true);
        }
    }

    private static boolean appel() {
        return BuildConfig.SERVICE.equals("appel");
    }

    private static void dire(String action) {
        if (natif != null) natif.evenement("media", JSONObject.quote(action));
    }

    @Override
    public int onStartCommand(Intent i, int drapeaux, int numero) {
        String action = i == null ? null : i.getStringExtra(ACTION);
        if (action != null) dire(action);
        if (etat == null) {
            stopSelf();
            return START_NOT_STICKY;
        }
        Notification n = notification();
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(1000, n, appel() ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE : ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(1000, n);
        } catch (IllegalStateException | SecurityException refuse) {
            stopSelf();
        }
        if (!etat.optBoolean("actif")) stopSelf(); // arrêté avant même d'avoir commencé
        return START_NOT_STICKY;
    }

    private PendingIntent bouton(String action, int numero) {
        return PendingIntent.getService(this, numero, new Intent(this, Lecture.class).putExtra(ACTION, action), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private Notification.Action action(int icone, String nom, String action, int numero) {
        return new Notification.Action.Builder(Icon.createWithResource(this, icone), nom, bouton(action, numero)).build();
    }

    private Notification notification() {
        String titre = etat.optString("titre"), texte = etat.optString("texte");
        boolean lit = etat.optBoolean("lecture");
        PendingIntent ouvrir = PendingIntent.getActivity(this, 0, new Intent(this, Ecran.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, "encours").setSmallIcon(R.drawable.ic_notification).setContentTitle(titre).setContentText(texte)
                .setContentIntent(ouvrir).setOngoing(lit || appel()).setOnlyAlertOnce(true).setVisibility(Notification.VISIBILITY_PUBLIC);
        if (appel()) return b.addAction(action(android.R.drawable.ic_menu_close_clear_cancel, "Raccrocher", "raccrocher", 4)).build();

        String nouvelle = etat.optString("image");
        if (!nouvelle.equals(image)) {
            image = nouvelle;
            byte[] o = Base64.decode(nouvelle, Base64.DEFAULT);
            pochette = o.length == 0 ? null : BitmapFactory.decodeByteArray(o, 0, o.length);
        }
        session.setMetadata(new MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, titre).putString(MediaMetadata.METADATA_KEY_ARTIST, texte)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, Math.round(etat.optDouble("duree", 0) * 1000)).putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, pochette).build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
                .setState(lit ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, Math.round(etat.optDouble("position", 0) * 1000), lit ? 1 : 0).build());
        return b.setLargeIcon(pochette)
                .addAction(action(android.R.drawable.ic_media_previous, "Précédent", "previoustrack", 1))
                .addAction(lit ? action(android.R.drawable.ic_media_pause, "Pause", "pause", 2) : action(android.R.drawable.ic_media_play, "Lire", "play", 2))
                .addAction(action(android.R.drawable.ic_media_next, "Suivant", "nexttrack", 3))
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2)).build();
    }

    @Override
    public void onDestroy() {
        enCours = false;
        if (session != null) session.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) {
        return null;
    }
}
