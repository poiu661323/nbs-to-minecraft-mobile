package com.nbs2droid;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 选择 .nbs 文件：拉起系统选择器，把内容复制到 filesDir/in/NBS/，
 * 返回固定普通文件路径（WebView 和 Python 侧都要能读）。
 */
public final class NbsPicker {

    public static final int REQUEST_PICK_NBS = 0x4E42;

    private final AppPaths paths;

    public NbsPicker(AppPaths paths) {
        this.paths = paths;
    }

    /**
     * 构造选择 Intent。.nbs 没有注册 MIME，必须放宽到 *&#47;*。
     */
    public static Intent buildIntent() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        // 部分文件管理器对 application/octet-stream 的匹配更宽松
        String[] mimes = new String[]{
                "application/octet-stream", "application/x-nbs", "*/*"
        };
        intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    @SuppressWarnings("deprecation")
    public String handleResult(Context ctx, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            JSONObject obj = new JSONObject();
            try {
                obj.put("ok", false);
                obj.put("canceled", true);
            } catch (Throwable ignored) {
            }
            return obj.toString();
        }
        Uri uri = data.getData();
        try {
            String name = resolveDisplayName(ctx, uri);
            String safeName = sanitizeFileName(name);
            File inbox = paths.nbsInboxDir();
            if (!inbox.isDirectory() && !inbox.mkdirs()) {
                return error("无法创建导入目录");
            }
            File target = uniqueTarget(inbox, safeName);
            copyUri(ctx, uri, target);

            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("path", target.getAbsolutePath());
            obj.put("name", target.getName());
            obj.put("size", target.length());
            obj.put("uri", uri.toString());
            return obj.toString();
        } catch (Throwable e) {
            return error("导入 NBS 失败: " + describe(e));
        }
    }

    private static void copyUri(Context ctx, Uri uri, File target) throws Exception {
        InputStream in = null;
        OutputStream out = null;
        try {
            in = ctx.getContentResolver().openInputStream(uri);
            if (in == null) {
                throw new IllegalStateException("无法打开所选文件");
            }
            out = new FileOutputStream(target);
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
        } finally {
            Exporter.closeQuietly(in);
            Exporter.closeQuietly(out);
        }
        if (target.length() <= 0) {
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            throw new IllegalStateException("所选文件为空");
        }
    }

    @SuppressWarnings("deprecation")
    private static String resolveDisplayName(Context ctx, Uri uri) {
        String name = null;
        Cursor cursor = null;
        try {
            cursor = ctx.getContentResolver().query(uri,
                    new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    name = cursor.getString(index);
                }
            }
        } catch (Throwable ignored) {
            // 部分 provider 不支持 query，回退到路径解析
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Throwable ignored) {
                }
            }
        }
        if (name == null || name.trim().length() == 0) {
            String last = uri.getLastPathSegment();
            if (last != null && last.trim().length() > 0) {
                name = last;
            }
        }
        if (name == null || name.trim().length() == 0) {
            String ext = guessExtension(ctx, uri);
            name = "import-" + System.currentTimeMillis() + (ext == null ? ".nbs" : ext);
        }
        if (!name.toLowerCase().endsWith(".nbs")) {
            name = name + ".nbs";
        }
        return name;
    }

    private static String guessExtension(Context ctx, Uri uri) {
        try {
            String type = ctx.getContentResolver().getType(uri);
            if (type != null) {
                String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type);
                if (ext != null) {
                    return "." + ext;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private static String sanitizeFileName(String raw) {
        String name = raw == null ? "import.nbs" : raw.trim();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == '/' || c == '\\' || c == ':' || c == '*' || c == '?'
                    || c == '"' || c == '<' || c == '>' || c == '|' || c < 0x20) {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }
        String clean = sb.toString().trim();
        while (clean.startsWith(".")) {
            clean = clean.substring(1);
        }
        if (clean.length() == 0) {
            clean = "import.nbs";
        }
        if (clean.length() > 120) {
            clean = clean.substring(clean.length() - 120);
        }
        return clean;
    }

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

    private static String error(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("error", message);
        } catch (Throwable ignored) {
        }
        return obj.toString();
    }

    private static String describe(Throwable e) {
        String msg = e.getMessage();
        if (msg == null || msg.trim().length() == 0) {
            msg = e.getClass().getSimpleName();
        }
        return msg;
    }
}
