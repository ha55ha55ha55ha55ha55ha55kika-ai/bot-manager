package com.kika.botmanager;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.system.Os;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

public class NodeService extends Service {
    static final String ACTION_STOP = "com.kika.botmanager.STOP";
    static final int PORT = 5000;
    private static final String TAG = "BotService";
    private static final String CHANNEL = "bots";
    private static boolean nodeStarted = false;
    private PowerManager.WakeLock wakeLock;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopForeground(true);
            stopSelf();
            // Node нельзя перезапустить внутри процесса — гасим процесс целиком.
            android.os.Process.killProcess(android.os.Process.myPid());
            return START_NOT_STICKY;
        }

        showNotification();

        if (wakeLock == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "botmanager:node");
            wakeLock.acquire(); // боты должны жить при выключенном экране
        }

        synchronized (NodeService.class) {
            if (!nodeStarted) {
                nodeStarted = true;
                new Thread(this::runNode, "node-main").start();
            }
        }
        return START_STICKY;
    }

    private void showNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Работа ботов", NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, NodeService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setContentTitle("Менеджер ботов работает")
                .setContentText("Нажми, чтобы открыть панель")
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentIntent(openPi)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(null, "Выключить", stopPi).build());

        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, b.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(1, b.build());
        }
    }

    private void runNode() {
        try {
            File projectDir = new File(getFilesDir(), "project");
            extractIfNeeded(projectDir);

            File dataDir = new File(getFilesDir(), "data");
            dataDir.mkdirs();
            Os.setenv("HOME", getFilesDir().getAbsolutePath(), true);
            Os.setenv("TMPDIR", getCacheDir().getAbsolutePath(), true);

            String[] args = {
                    "node",
                    new File(projectDir, "mobile-main.js").getAbsolutePath(),
                    dataDir.getAbsolutePath(),
                    String.valueOf(PORT)
            };
            int code = NodeBridge.startNode(args);
            Log.e(TAG, "Node завершился с кодом " + code);
        } catch (Throwable t) {
            Log.e(TAG, "Не удалось запустить Node", t);
        }
    }

    /** project.zip лежит в assets (APK), а Node читает только обычные файлы — распаковываем при первом запуске и после обновления. */
    private void extractIfNeeded(File dir) throws Exception {
        PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
        String stamp = String.valueOf(pi.lastUpdateTime);
        File marker = new File(dir, ".stamp");
        if (marker.exists()) {
            try (java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(marker))) {
                if (stamp.equals(br.readLine())) return;
            }
        }
        deleteRecursive(dir);
        dir.mkdirs();
        String root = dir.getCanonicalPath() + File.separator;
        try (ZipInputStream zis = new ZipInputStream(getAssets().open("project.zip"))) {
            ZipEntry e;
            byte[] buf = new byte[64 * 1024];
            while ((e = zis.getNextEntry()) != null) {
                File out = new File(dir, e.getName());
                if (!out.getCanonicalPath().startsWith(root)) continue; // защита от zip-slip
                if (e.isDirectory()) { out.mkdirs(); continue; }
                out.getParentFile().mkdirs();
                try (OutputStream os = new FileOutputStream(out)) {
                    int n;
                    while ((n = zis.read(buf)) > 0) os.write(buf, 0, n);
                }
            }
        }
        try (OutputStream os = new FileOutputStream(marker)) { os.write(stamp.getBytes()); }
    }

    private static void deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        f.delete();
    }

    @Override
    public void onDestroy() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
