package com.nbs2droid;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.Manifest;
import android.net.Uri;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 唯一 Activity：先原生进度界面安装运行时，完成后加载 WebView 中的 assets/www。
 */
public class MainActivity extends Activity {

    private static final String TAG = "NBS2Droid";
    private static final String WWW_URL = "file:///android_asset/www/index.html";
    public static final String WWW_ASSET_DIR = "www";

    private AppPaths paths;
    private ConverterEngine engine;
    private NativeBridge bridge;
    private AssetInstaller installer;

    private FrameLayout rootView;
    private LinearLayout loadingView;
    private ProgressBar loadingBar;
    private TextView loadingText;
    private TextView loadingPercent;
    private Button retryButton;

    private WebView webView;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    // 系统选择器的阻塞式等待（pickNbs / pickProject / pickOutputDir 共用）
    private final Object pickLock = new Object();
    private volatile CountDownLatch pickLatch;
    private volatile String pickResultJson;

    // 转换进程句柄，用于取消
    private volatile Process runningProcess;

    private static final int REQUEST_STORAGE_PERMISSION = 0x5354;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        paths = new AppPaths(this);
        paths.ensureDirs();
        engine = new ConverterEngine(this, paths);
        bridge = new NativeBridge(this, paths, engine);
        installer = new AssetInstaller(paths);
        engine.runner().setProcessListener(new PythonRunner.ProcessListener() {
            @Override
            public void onProcessStarted(Process process) {
                runningProcess = process;
            }

            @Override
            public void onProcessFinished(Process process) {
                if (runningProcess == process) {
                    runningProcess = null;
                }
            }
        });

        buildLoadingUi();
        requestStoragePermissionIfNeeded();
        installRuntimeAsync();
    }

    // ------------------------------------------------------------------
    // 运行时存储权限（targetSdk 28 下写 /sdcard/Download 需要）
    // ------------------------------------------------------------------

    private void requestStoragePermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return; // API 24 以下安装即授权
        }
        try {
            boolean writeGranted = checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                    == PackageManager.PERMISSION_GRANTED;
            if (writeGranted) {
                return;
            }
            requestPermissions(new String[]{
                    Manifest.permission.WRITE_EXTERNAL_STORAGE,
                    Manifest.permission.READ_EXTERNAL_STORAGE
            }, REQUEST_STORAGE_PERMISSION);
        } catch (Throwable e) {
            Log.w(TAG, "申请存储权限失败: " + describe(e));
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions,
                                           int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_STORAGE_PERMISSION) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            // 拒绝时转换仍可用，只是导出退回 filesDir/out，Exporter 已做回退
            Log.i(TAG, "存储权限" + (granted ? "已授予" : "被拒绝，导出将退回应用内目录"));
        }
    }

    // ------------------------------------------------------------------
    // 界面
    // ------------------------------------------------------------------

    private void buildLoadingUi() {
        rootView = new FrameLayout(this);

        loadingView = new LinearLayout(this);
        loadingView.setOrientation(LinearLayout.VERTICAL);
        loadingView.setGravity(Gravity.CENTER);
        loadingView.setPadding(dp(28), dp(28), dp(28), dp(28));
        loadingView.setBackgroundColor(Color.WHITE);

        TextView title = new TextView(this);
        title.setText(R.string.loading_title);
        title.setTextSize(22f);
        title.setTextColor(0xFF1A1A1A);
        title.setGravity(Gravity.CENTER);
        loadingView.addView(title);

        TextView hint = new TextView(this);
        hint.setText(R.string.loading_hint);
        hint.setTextSize(13f);
        hint.setTextColor(0xFF777777);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, dp(10), 0, dp(24));
        loadingView.addView(hint);

        loadingBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        loadingBar.setMax(100);
        loadingBar.setProgress(0);
        LinearLayout.LayoutParams barParams =
                new LinearLayout.LayoutParams(dp(220), dp(6));
        loadingView.addView(loadingBar, barParams);

        loadingPercent = new TextView(this);
        loadingPercent.setText("0%");
        loadingPercent.setTextSize(13f);
        loadingPercent.setTextColor(0xFF3D7EFF);
        loadingPercent.setGravity(Gravity.CENTER);
        loadingPercent.setPadding(0, dp(10), 0, dp(6));
        loadingView.addView(loadingPercent);

        loadingText = new TextView(this);
        loadingText.setText("准备中…");
        loadingText.setTextSize(13f);
        loadingText.setTextColor(0xFF555555);
        loadingText.setGravity(Gravity.CENTER);
        loadingView.addView(loadingText);

        retryButton = new Button(this);
        retryButton.setText(R.string.retry);
        retryButton.setVisibility(View.GONE);
        retryButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                retryButton.setVisibility(View.GONE);
                installRuntimeAsync();
            }
        });
        LinearLayout.LayoutParams btnParams =
                new LinearLayout.LayoutParams(dp(140), ViewGroup.LayoutParams.WRAP_CONTENT);
        btnParams.topMargin = dp(18);
        loadingView.addView(retryButton, btnParams);

        rootView.addView(loadingView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(rootView);
    }

    private void showLoading() {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.setVisibility(View.GONE);
                }
                loadingView.setVisibility(View.VISIBLE);
            }
        });
    }

    private void updateLoading(final String stage, final int percent) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                int p = Math.max(0, Math.min(100, percent));
                loadingBar.setProgress(p);
                loadingPercent.setText(p + "%");
                if (stage != null) {
                    loadingText.setText(stage);
                }
            }
        });
    }

    private void showFatalError(final String message) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.setVisibility(View.GONE);
                }
                loadingView.setVisibility(View.VISIBLE);
                loadingBar.setProgress(0);
                loadingPercent.setText("");
                loadingText.setText("启动失败：\n" + message);
                loadingText.setTextColor(0xFFCC2222);
                retryButton.setVisibility(View.VISIBLE);
            }
        });
    }

    // ------------------------------------------------------------------
    // 运行时安装
    // ------------------------------------------------------------------

    private void installRuntimeAsync() {
        showLoading();
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    installer.install(MainActivity.this, new AssetInstaller.ProgressListener() {
                        @Override
                        public void onProgress(String stage, int percent) {
                            updateLoading(stage, percent);
                        }
                    });
                    // 首次启动用引擎生成默认乐器配置与默认项目（已存在的不覆盖）
                    if (engine.runner().isReady()) {
                        if (!paths.instrumentsFile().isFile()) {
                            updateLoading("生成默认乐器配置", 97);
                            String error = engine.generateDefaultInstruments();
                            if (error != null) {
                                Log.w(TAG, "生成默认乐器配置失败: " + error);
                            }
                        }
                        if (!paths.projectFile().isFile()) {
                            updateLoading("生成默认项目", 98);
                            String error = engine.generateDefaultProject();
                            if (error != null) {
                                Log.w(TAG, "生成默认项目失败: " + error);
                            }
                        }
                        // 提前问一次版本表：WebView 加载后 snapshot() 就能拿到完整列表，
                        // 不用等界面触发一次子进程。
                        try {
                            engine.versions();
                        } catch (Throwable e) {
                            Log.w(TAG, "读取引擎版本列表失败: " + e);
                        }
                    }
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            if (!engine.runner().isReady()) {
                                showFatalError(engine.runner().describeMissing());
                                return;
                            }
                            loadWebUi();
                        }
                    });
                } catch (final Throwable e) {
                    Log.e(TAG, "安装运行时失败", e);
                    showFatalError(describe(e));
                }
            }
        }, "nbs-install");
        thread.setDaemon(true);
        thread.start();
    }

    // ------------------------------------------------------------------
    // WebView
    // ------------------------------------------------------------------

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void loadWebUi() {
        try {
            if (webView == null) {
                webView = new WebView(this);
                configureWebView(webView);
                rootView.addView(webView, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT));
            }
            loadingView.setVisibility(View.GONE);
            webView.setVisibility(View.VISIBLE);

            if (!assetExists(WWW_ASSET_DIR + "/index.html")) {
                showFatalError("APK 中缺少 assets/www/index.html");
                return;
            }
            webView.loadUrl(WWW_URL);
        } catch (Throwable e) {
            Log.e(TAG, "加载界面失败", e);
            showFatalError("加载界面失败: " + describe(e));
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebView(WebView view) {
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        //noinspection deprecation
        settings.setAllowFileAccessFromFileURLs(true);
        //noinspection deprecation
        settings.setAllowUniversalAccessFromFileURLs(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setSupportMultipleWindows(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setDefaultTextEncodingName("UTF-8");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        // 桥必须在 loadUrl 之前注入，保证页面脚本执行时 window.Native 已存在
        view.addJavascriptInterface(bridge, "Native");

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String url) {
                // 只允许本地 asset 与 file 页面留在 WebView 内
                if (url != null && (url.startsWith("file://") || url.startsWith("about:"))) {
                    return false;
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest request,
                                        WebResourceError error) {
                super.onReceivedError(v, request, error);
                if (request != null && request.isForMainFrame()) {
                    Log.e(TAG, "页面加载错误: " + error.getDescription());
                }
            }
        });

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                if (message != null) {
                    Log.d(TAG, "[JS] " + message.message() + " ("
                            + message.sourceId() + ":" + message.lineNumber() + ")");
                }
                return true;
            }
        });
    }

    private boolean assetExists(String name) {
        try {
            getAssets().open(name).close();
            return true;
        } catch (IOException e) {
            return false;
        } catch (Throwable e) {
            return false;
        }
    }

    // ------------------------------------------------------------------
    // 系统选择器：桥线程阻塞等待 Activity 结果
    // ------------------------------------------------------------------

    /** pickNbs：选 .nbs 并复制进 in/NBS/。 */
    String pickNbsBlocking() throws Exception {
        return awaitPicker(NbsPicker.buildIntent(), NbsPicker.REQUEST_PICK_NBS);
    }

    /** pickProject：选项目 .json 并复制进 in/project/。 */
    String pickProjectBlocking() throws Exception {
        return awaitPicker(JsonPicker.buildIntent(), JsonPicker.REQUEST_PICK_PROJECT);
    }

    /**
     * pickOutputDir：ACTION_OPEN_DOCUMENT_TREE 选目录，持久化权限并记住 URI。
     * 返回 {ok,path,display}。
     */
    String pickOutputDirBlocking() throws Exception {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        return awaitPicker(intent, REQUEST_PICK_OUTPUT_DIR);
    }

    /** pickPlugin：选插件包（zip / js）并安装，返回安装结果 JSON。 */
    String pickPluginBlocking() throws Exception {
        return awaitPicker(PluginStore.buildIntent(), PluginStore.REQUEST_PICK_PLUGIN);
    }

    private static final int REQUEST_PICK_OUTPUT_DIR = 0x4F44;

    /** 起一个系统选择器并阻塞桥线程直到 onActivityResult。 */
    private String awaitPicker(final Intent intent, final int requestCode) throws Exception {
        CountDownLatch latch = new CountDownLatch(1);
        pickLatch = latch;
        pickResultJson = null;

        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                try {
                    startActivityForResult(intent, requestCode);
                } catch (Throwable e) {
                    completePick(canceledJson());
                }
            }
        });

        boolean done = latch.await(10, TimeUnit.MINUTES);
        if (!done) {
            completePick(canceledJson());
            return canceledJson();
        }
        String result = pickResultJson;
        return result == null ? canceledJson() : result;
    }

    private void completePick(String json) {
        pickResultJson = json;
        CountDownLatch latch = pickLatch;
        if (latch != null) {
            latch.countDown();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == NbsPicker.REQUEST_PICK_NBS) {
            String json;
            try {
                json = new NbsPicker(paths).handleResult(this, resultCode, data);
            } catch (Throwable e) {
                json = NativeBridge.err("导入 NBS 失败: " + describe(e));
            }
            completePick(json);
            return;
        }
        if (requestCode == JsonPicker.REQUEST_PICK_PROJECT) {
            String json;
            try {
                json = new JsonPicker(paths).handleResult(this, resultCode, data);
            } catch (Throwable e) {
                json = NativeBridge.err("导入项目失败: " + describe(e));
            }
            completePick(json);
            return;
        }
        if (requestCode == REQUEST_PICK_OUTPUT_DIR) {
            completePick(handleOutputDirResult(resultCode, data));
            return;
        }
        if (requestCode == PluginStore.REQUEST_PICK_PLUGIN) {
            String json;
            try {
                json = new PluginStore(paths).handleResult(this, resultCode, data);
            } catch (Throwable e) {
                json = NativeBridge.err("安装插件失败: " + describe(e));
            }
            completePick(json);
        }
    }

    /** 处理目录选择结果：持久化权限、记住 URI、返回 {ok,path,display}。 */
    private String handleOutputDirResult(int resultCode, Intent data) {
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            return canceledJson();
        }
        Uri treeUri = data.getData();
        try {
            // 持久化读写权限，重启后仍可写
            getContentResolver().takePersistableUriPermission(treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Throwable e) {
            // 某些 provider 不支持持久化（或只在当前会话有效），记日志继续
            Log.w(TAG, "持久化目录权限失败: " + describe(e));
        }
        String display = data.getStringExtra("android.provider.extra.TITLE");
        if (display == null || display.trim().length() == 0) {
            display = Exporter.SafOutputDir.treePath(treeUri);
        }
        if (display == null || display.trim().length() == 0) {
            display = treeUri.toString();
        }
        Exporter.saveOutputTree(this, treeUri, display);

        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", true);
            obj.put("path", Exporter.outputDirPath(this));
            obj.put("display", display);
            obj.put("uri", treeUri.toString());
        } catch (Throwable ignored) {
        }
        return obj.toString();
    }

    private static String canceledJson() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("canceled", true);
        } catch (Throwable ignored) {
        }
        return obj.toString();
    }

    // ------------------------------------------------------------------
    // 生命周期
    // ------------------------------------------------------------------

    void cancelRunningConvert() {
        Process process = runningProcess;
        if (process != null) {
            try {
                process.destroy();
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        try {
            if (webView != null) {
                webView.loadUrl("about:blank");
                webView.removeJavascriptInterface("Native");
                webView.destroy();
                webView = null;
            }
        } catch (Throwable ignored) {
        }
        cancelRunningConvert();
        // 若此时还有 pickNbs 在等待结果，唤醒它，避免桥线程挂到超时
        completePick(canceledJson());
        super.onDestroy();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static String describe(Throwable e) {
        String msg = e.getMessage();
        if (msg == null || msg.trim().length() == 0) {
            msg = e.getClass().getSimpleName();
        }
        return msg;
    }
}
