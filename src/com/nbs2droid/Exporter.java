package com.nbs2droid;

import android.content.ContentResolver;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Environment;
import android.provider.DocumentsContract;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 把引擎输出复制到用户可见目录。
 *
 * <p>输出目录有两个来源：
 * <ol>
 *   <li>用户在界面上通过 {@code ACTION_OPEN_DOCUMENT_TREE} 选的目录（SAF），
 *       URI 持久化在 SharedPreferences，跨重启有效；</li>
 *   <li>没选过时回退到 {@code /sdcard/Download/DSH-Go/}（targetSdk=28 可直接写）。</li>
 * </ol>
 * SAF 目录用 {@link ContentResolver#openOutputStream} 流式复制，不落地中间文件。
 */
public final class Exporter {

    public static final String EXPORT_DIR_NAME = "DSH-Go";

    private static final String PREFS = "nbs2droid";
    private static final String KEY_TREE_URI = "output_tree_uri";
    private static final String KEY_TREE_LABEL = "output_tree_label";

    private Exporter() {
    }

    // ------------------------------------------------------------------
    // 输出目录持久化（SAF）
    // ------------------------------------------------------------------

    static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** 保存用户选中的 tree URI 与展示名。 */
    public static void saveOutputTree(Context ctx, Uri treeUri, String label) {
        prefs(ctx).edit()
                .putString(KEY_TREE_URI, treeUri == null ? null : treeUri.toString())
                .putString(KEY_TREE_LABEL, label)
                .apply();
    }

    /** 已选中的 tree URI；没选过返回 null。 */
    public static Uri outputTreeUri(Context ctx) {
        try {
            String raw = prefs(ctx).getString(KEY_TREE_URI, null);
            if (raw == null || raw.trim().length() == 0) {
                return null;
            }
            return Uri.parse(raw.trim());
        } catch (Throwable e) {
            return null;
        }
    }

    /** 已选目录的展示名；没选过返回空串。 */
    public static String outputTreeLabel(Context ctx) {
        try {
            String label = prefs(ctx).getString(KEY_TREE_LABEL, null);
            return label == null ? "" : label;
        } catch (Throwable e) {
            return "";
        }
    }

    /** 清除已选目录（回到默认下载目录）。 */
    public static void clearOutputTree(Context ctx) {
        prefs(ctx).edit().remove(KEY_TREE_URI).remove(KEY_TREE_LABEL).apply();
    }

    /**
     * 当前输出目录的可读描述：选过就是 SAF 目录的展示名，否则是下载目录路径。
     */
    public static String describeOutputDir(Context ctx) {
        Uri tree = ctx == null ? null : outputTreeUri(ctx);
        if (tree != null) {
            String label = outputTreeLabel(ctx);
            return label != null && label.length() > 0 ? label : tree.toString();
        }
        return defaultDownloadDir().getAbsolutePath();
    }

    /**
     * 选过 SAF 目录时它的路径（能拿到就返回，拿不到返回 URI 字符串）；没选过返回下载目录。
     */
    public static String outputDirPath(Context ctx) {
        Uri tree = ctx == null ? null : outputTreeUri(ctx);
        if (tree != null) {
            String path = SafOutputDir.treePath(tree);
            return path != null ? path : tree.toString();
        }
        return defaultDownloadDir().getAbsolutePath();
    }

    // ------------------------------------------------------------------
    // 导出
    // ------------------------------------------------------------------

    /**
     * 导出文件，返回最终可访问的绝对路径（优先用户选定的目录）。
     */
    public static String export(Context ctx, File source, ProgressState progress) {
        if (source == null || !source.isFile()) {
            return null;
        }
        // 1) 用户选过 SAF 目录：流式写入
        Uri tree = ctx == null ? null : outputTreeUri(ctx);
        if (tree != null) {
            String uriPath = SafOutputDir.copyIntoTree(ctx, tree, source, progress);
            if (uriPath != null) {
                return uriPath;
            }
            if (progress != null) {
                progress.log("写入所选输出目录失败，回退到默认下载目录");
            }
        }
        // 2) 默认下载目录
        return exportToDownloads(source, progress);
    }

    /** 复制到 /sdcard/Download/DSH-Go/；不可写时保留应用内路径。 */
    private static String exportToDownloads(File source, ProgressState progress) {
        File targetDir = defaultDownloadDir();
        if (targetDir == null) {
            return source.getAbsolutePath();
        }
        if (!targetDir.isDirectory() && !targetDir.mkdirs()) {
            return source.getAbsolutePath();
        }
        File target = uniqueTarget(targetDir, source.getName());
        InputStream in = null;
        OutputStream out = null;
        try {
            in = new FileInputStream(source);
            out = new FileOutputStream(target);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
            if (progress != null) {
                progress.log("已导出到 " + target.getAbsolutePath());
            }
            return target.getAbsolutePath();
        } catch (Throwable e) {
            if (progress != null) {
                progress.log("导出到下载目录失败（" + e.getMessage() + "），保留应用内路径");
            }
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            return source.getAbsolutePath();
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    @SuppressWarnings("deprecation")
    static File defaultDownloadDir() {
        try {
            File downloads = Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS);
            if (downloads == null) {
                return new File("/sdcard/Download/" + EXPORT_DIR_NAME);
            }
            return new File(downloads, EXPORT_DIR_NAME);
        } catch (Throwable e) {
            return new File("/sdcard/Download/" + EXPORT_DIR_NAME);
        }
    }

    /** 目标目录里同名文件不覆盖，追加 -1/-2… */
    private static File uniqueTarget(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) {
            return candidate;
        }
        String base = name;
        String ext = "";
        int dot = name.lastIndexOf('.');
        if (dot > 0) {
            base = name.substring(0, dot);
            ext = name.substring(dot);
        }
        for (int i = 1; i < 1000; i++) {
            candidate = new File(dir, base + "-" + i + ext);
            if (!candidate.exists()) {
                return candidate;
            }
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }

    static void closeQuietly(java.io.Closeable c) {
        if (c != null) {
            try {
                c.close();
            } catch (Throwable ignored) {
            }
        }
    }

    /** 设备是否支持公开下载目录写入（用于界面提示）。 */
    public static boolean canWritePublicDownloads() {
        try {
            File downloads = Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS);
            return downloads != null && (downloads.isDirectory() || downloads.mkdirs());
        } catch (Throwable e) {
            return false;
        }
    }

    /**
     * SAF 目录操作的最小实现。
     *
     * <p>项目里没有 androidx 依赖（构建只靠 android.jar + dx），所以不能直接用
     * {@code DocumentFile}。这里改用系统 API {@link DocumentsContract} 直接操作：
     * tree URI 的 document id 就是 {@code DocumentsContract.getTreeDocumentId}，
     * 子项按 {@code <treeId>/<name>} 规则构造（ExternalStorageProvider 与
     * DownloadsProvider 都遵循这个约定），写入走 ContentResolver 的流接口。
     */
    static final class SafOutputDir {

        private SafOutputDir() {
        }

        /** tree URI 对应的文件系统路径（ExternalStorageProvider 才有）；否则 null。 */
        static String treePath(Uri tree) {
            try {
                String docId = DocumentsContract.getTreeDocumentId(tree);
                if (docId == null) {
                    return null;
                }
                // 形如 "primary:Download/DSH-Go" 或 "1A2B-3C4D:foo"
                int colon = docId.indexOf(':');
                if (colon < 0) {
                    return null;
                }
                String volume = docId.substring(0, colon);
                String relative = docId.substring(colon + 1);
                String root;
                if ("primary".equalsIgnoreCase(volume)) {
                    root = "/sdcard";
                } else if ("home".equalsIgnoreCase(volume)) {
                    root = "/sdcard/Documents";
                } else {
                    // 可移动存储卷：/storage/<volume>
                    root = "/storage/" + volume;
                }
                if (relative.length() > 0) {
                    root = root + "/" + relative;
                }
                return root;
            } catch (Throwable e) {
                return null;
            }
        }

        /**
         * 把文件流式复制进 SAF 目录。成功返回可读路径/URI，失败返回 null。
         */
        static String copyIntoTree(Context ctx, Uri tree, File source, ProgressState progress) {
            ContentResolver resolver = ctx.getContentResolver();
            String treeId;
            try {
                treeId = DocumentsContract.getTreeDocumentId(tree);
            } catch (Throwable e) {
                return null;
            }
            if (treeId == null) {
                return null;
            }
            Uri parentDoc = DocumentsContract.buildDocumentUriUsingTree(tree, treeId);
            String name = uniqueChildName(resolver, tree, treeId, source.getName());
            Uri target = DocumentsContract.buildDocumentUriUsingTree(tree, treeId + "/" + name);

            InputStream in = null;
            OutputStream out = null;
            try {
                // 先尝试按已有 document 打开（"w" 覆盖）；不存在时创建新 document。
                try {
                    out = resolver.openOutputStream(target, "w");
                } catch (Throwable ignored) {
                    out = null;
                }
                if (out == null) {
                    target = createChild(resolver, parentDoc, treeId, name, source.getName());
                    if (target == null) {
                        return null;
                    }
                    out = resolver.openOutputStream(target, "w");
                }
                if (out == null) {
                    return null;
                }
                in = new FileInputStream(source);
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
                if (progress != null) {
                    progress.log("已导出到所选目录: " + name);
                }
                String path = treePath(tree);
                if (path != null) {
                    return path + "/" + name;
                }
                return target.toString();
            } catch (Throwable e) {
                if (progress != null) {
                    progress.log("写入所选目录失败: " + e.getMessage());
                }
                return null;
            } finally {
                closeQuietly(in);
                closeQuietly(out);
            }
        }

        /** 目录里已有同名文件时追加 -1/-2…，避免覆盖用户产物。 */
        private static String uniqueChildName(ContentResolver resolver, Uri tree, String treeId,
                                              String name) {
            if (!childExists(resolver, tree, treeId, name)) {
                return name;
            }
            String base = name;
            String ext = "";
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                base = name.substring(0, dot);
                ext = name.substring(dot);
            }
            for (int i = 1; i < 1000; i++) {
                String candidate = base + "-" + i + ext;
                if (!childExists(resolver, tree, treeId, candidate)) {
                    return candidate;
                }
            }
            return base + "-" + System.currentTimeMillis() + ext;
        }

        private static boolean childExists(ContentResolver resolver, Uri tree, String treeId,
                                           String name) {
            InputStream probe = null;
            try {
                Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, treeId + "/" + name);
                probe = resolver.openInputStream(child);
                return probe != null;
            } catch (Throwable e) {
                return false;
            } finally {
                closeQuietly(probe);
            }
        }

        private static Uri createChild(ContentResolver resolver, Uri parentDoc, String treeId,
                                       String name, String mimeFallbackName) {
            try {
                String mime = mimeFor(mimeFallbackName);
                return DocumentsContract.createDocument(resolver, parentDoc, mime, name);
            } catch (Throwable e) {
                return null;
            }
        }

        private static String mimeFor(String name) {
            String lower = name == null ? "" : name.toLowerCase();
            if (lower.endsWith(".mcfunction") || lower.endsWith(".txt")) {
                return "text/plain";
            }
            if (lower.endsWith(".json")) {
                return "application/json";
            }
            // .schem 是压缩 NBT，按二进制处理
            return "application/octet-stream";
        }
    }
}
