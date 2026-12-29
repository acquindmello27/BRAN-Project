package com.motionarcade.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.text.TextUtils;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.Toast;

/**
 * Motion Arcade for Android TV: a full-screen window onto the game's web page.
 *
 * It adds the things a TV browser cannot do: an icon on the home screen, a
 * screen that stays awake while nobody touches the remote, sound without
 * pressing a button first, and remote buttons handed straight to the game.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "motion-arcade";
    private static final String PREF_URL = "url";
    private static final long EXIT_WINDOW_MS = 2500;

    private WebView web;
    private String url;
    /** The game page could not be loaded; the error screen is showing. */
    private boolean failed;
    private long lastBackAt;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Nobody touches the remote during a motion game: keep the screensaver away.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        url = prefs.getString(PREF_URL, BuildConfig.START_URL);

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        setContentView(web);
        hideSystemBars();

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // remembers the TV code and the best score
        settings.setMediaPlaybackRequiresUserGesture(false); // sound without pressing OK first
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
        });

        web.requestFocus();
        load();
    }

    private void load() {
        failed = false;
        web.loadUrl(url);
    }

    private void showOffline() {
        failed = true;
        String page = "<!doctype html><meta name='viewport' content='width=device-width'>"
                + "<body style='margin:0;height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:#07061a;color:#fff;font-family:sans-serif;text-align:center'>"
                + "<div style='max-width:80%'><h1 style='font-size:5vw;margin:0 0 3vh'>Can&#39;t reach the game</h1>"
                + "<p style='font-size:2.4vw;opacity:.8;margin:0 0 3vh'>Check this TV&#39;s internet connection.</p>"
                + "<p style='font-size:2vw;color:#38e8ff;word-break:break-all;margin:0 0 5vh'>"
                + TextUtils.htmlEncode(url) + "</p>"
                + "<p style='font-size:2.4vw;margin:0'>Press <b>OK</b> to try again, or <b>Up</b> to change the address.</p>"
                + "</div></body>";
        web.loadDataWithBaseURL(null, page, "text/html", "UTF-8", null);
    }

    /** Lets the address be changed with the remote, for a game hosted somewhere else. */
    private void askForAddress() {
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(url);
        input.setSelection(input.getText().length());
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle(R.string.address_title)
                .setView(input)
                .setPositiveButton(R.string.address_open, (dialog, which) -> {
                    String typed = input.getText().toString().trim();
                    if (typed.isEmpty()) return;
                    if (!typed.startsWith("http://") && !typed.startsWith("https://")) typed = "https://" + typed;
                    setAddress(typed);
                })
                .setNeutralButton(R.string.address_reset, (dialog, which) -> setAddress(BuildConfig.START_URL))
                .setNegativeButton(R.string.address_cancel, null)
                .show();
    }

    private void setAddress(String address) {
        url = address;
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_URL, address).apply();
        load();
    }

    /** The name the game knows a remote button by, or null for buttons it does not use. */
    private static String commandFor(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_SPACE:
            case KeyEvent.KEYCODE_BUTTON_A:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                return "ok";
            case KeyEvent.KEYCODE_DPAD_UP:
                return "up";
            case KeyEvent.KEYCODE_DPAD_DOWN:
                return "down";
            case KeyEvent.KEYCODE_DPAD_LEFT:
                return "left";
            case KeyEvent.KEYCODE_DPAD_RIGHT:
                return "right";
            default:
                return null;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        boolean pressed = event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0;

        if (code == KeyEvent.KEYCODE_BACK) {
            if (event.getAction() == KeyEvent.ACTION_UP) goBack();
            return true;
        }

        String command = commandFor(code);
        if (command == null) return super.dispatchKeyEvent(event);
        if (pressed) {
            if (failed) {
                if (command.equals("ok")) load();
                else if (command.equals("up")) askForAddress();
            } else {
                web.evaluateJavascript(
                        "window.motionArcadeCommand&&window.motionArcadeCommand('" + command + "')", null);
            }
        }
        return true;
    }

    /** Back first belongs to the game (it leaves a round); pressed twice, it leaves the app. */
    private void goBack() {
        if (failed) {
            confirmExit();
            return;
        }
        web.evaluateJavascript(
                "!!(window.motionArcadeCommand&&window.motionArcadeCommand('back'))",
                handled -> {
                    if (!"true".equals(handled)) confirmExit();
                });
    }

    private void confirmExit() {
        long now = System.currentTimeMillis();
        if (now - lastBackAt < EXIT_WINDOW_MS) {
            finish();
            return;
        }
        lastBackAt = now;
        Toast.makeText(this, R.string.exit_hint, Toast.LENGTH_SHORT).show();
    }

    @SuppressWarnings("deprecation")
    private void hideSystemBars() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
