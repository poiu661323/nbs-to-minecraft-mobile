package com.nbs2droid;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * 选择项目 .json 文件：拉起系统选择器，把内容复制到 filesDir/in/ 下，
 * 返回固定普通文件路径（Python 引擎读不了 content:// URI）。
 *
 * <p>规整成桌面版兼容格式的工作由 {@link ProjectStore#importProject} 完成，
 * 这里只负责把字节拿到普通文件系统上。
 */
public final class JsonPicker {

    public static final int REQUEST_PICK_PROJECT = 0x4E50;

    private final AppPaths paths;

    public JsonPicker(AppPaths paths) {
        this.paths = paths;
    }

    /** 构造选择 Intent：只挑 JSON。 */
    public static Intent buildIntent() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        // 部分文件管理器把 .json 标成 text/plain 或 octet-stream
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "application/json", "text/json", "text/plain", "application/octet-stream", "*/*"
        });
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    /** 处理选择结果，返回 {"ok":true,"path":...,"name":...} 或取消 JSON。 */
    @SuppressWarnings("deprecation")
    public String handleResult(Context ctx, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            return canceled();
        }
        Uri uri = data.getData();
        try {
            String name = resolveDisplayName(ctx, uri);
            String safeName = ProjectStore.safeFileName(name);
            File dir = new File(paths.inDir, "project");
            if (!dir.isDirectory() && !dir.mkdirs()) {
                return error("无法创建导入目录");
            }
            File target = new File(dir, "picked-" + System.currentTimeMillis() + "-" + safeName);
            copyUri(ctx, uri, target);

            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("path", target.getAbsolutePath());
            obj.put("name", safeName);
            obj.put("size", target.length());
            return obj.toString();
        } catch (Throwable e) {
            return error("导入项目失败: " + describe(e));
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
            name = "project.json";
        }
        return name;
    }

    static String canceled() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("canceled", true);
        } catch (Throwable ignored) {
        }
        return obj.toString();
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
