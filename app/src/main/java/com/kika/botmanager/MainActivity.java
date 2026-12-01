package com.kika.botmanager;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;

import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends Activity {
    private static final String URL_PANEL = "http://127.0.0.1:" + NodeService.PORT + "/";
    private WebView web;
    private TextView loading;
    private volatile boolean alive = true;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#111111"));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        web.setBackgroundColor(Color.parseColor("#111111"));
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) {          // панель ещё не поднялась / упала — пробуем снова
                    web.setVisibility(ViewGroup.INVISIBLE);
                    loading.setVisibility(ViewGroup.VISIBLE);
                    waitForPanel();
                }
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        loading = new TextView(this);
        loading.setText("Запускаю Node.js…");
        loading.setTextColor(Color.WHITE);
        loading.setTextSize(18);
        loading.setGravity(Gravity.CENTER);
        root.addView(loading, new FrameLayout.LayoutParams(-1, -1));

        setContentView(root);

        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }

        Intent svc = new Intent(this, NodeService.class);
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc); else startService(svc);

        web.setVisibility(ViewGroup.INVISIBLE);
        waitForPanel();
    }

    private volatile boolean waiting = false;

    /** Ждём, пока веб-панель внутри Node начнёт отвечать, и только потом открываем её. */
    private void waitForPanel() {
        if (waiting) return;
        waiting = true;
        new Thread(() -> {
            while (alive) {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(URL_PANEL + "api/status").openConnection();
                    c.setConnectTimeout(800);
                    c.setReadTimeout(800);
                    int code = c.getResponseCode();
                    c.disconnect();
                    if (code == 200) break;
                } catch (Exception ignored) {}
                try { Thread.sleep(500); } catch (InterruptedException ignored) {}
            }
            waiting = false;
            if (!alive) return;
            ui.post(() -> {
                loading.setVisibility(ViewGroup.GONE);
                web.setVisibility(ViewGroup.VISIBLE);
                web.loadUrl(URL_PANEL);
            });
        }, "panel-wait").start();
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else moveTaskToBack(true); // сервис с ботами продолжает работать
    }

    @Override
    protected void onDestroy() {
        alive = false;
        web.destroy();
        super.onDestroy();
    }
}
