package com.nbs2droid;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 用户插件仓库。
 *
 * <p>插件放在 {@code filesDir/plugins/&lt;id&gt;/}，每个插件是一个目录：
 *
 * <pre>
 * plugins/echo-filter/
 *   plugin.json   {id,name,version,author,description,entry,enabled}
 *   plugin.js     入口脚本（WebView 里执行）
 *   data.json     插件自己的持久化数据（可选，由插件通过 api.storage 写入）
 * </pre>
 *
 * <p>为什么脚本从磁盘读成字符串再 eval，而不是 {@code <script src>}：
 * WebView 从 {@code file:///android_asset} 加载页面，再去 fetch
 * {@code file:///data/data/...} 属于跨源读取，各版本行为不一致；
 * 通过 JS 桥拿字符串再用 {@code new Function} 执行，行为完全确定。
 *
 * <p>插件的运行沙箱就是 WebView 本身：能调到的原生能力全部经由
 * {@link NativeBridge} 暴露的窗口对象，插件拿不到额外的 Android 权限。
 */
public final class PluginStore {

    /** 插件 zip 包 / 单文件脚本的选择请求码。 */
    public static final int REQUEST_PICK_PLUGIN = 0x504C;

    /** plugin.json 里没有 size/entry 时的兜底。 */
    private static final String DEFAULT_ENTRY = "plugin.js";

    /** 单个插件脚本上限：防止误装超大文件把 WebView 卡死。 */
    private static final long MAX_SCRIPT_BYTES = 2L * 1024L * 1024L;

    private final AppPaths paths;

    public PluginStore(AppPaths paths) {
        this.paths = paths;
    }

    // ------------------------------------------------------------------
    // 选择器
    // ------------------------------------------------------------------

    /** 构造选择 Intent：zip 插件包、.js 脚本、.json 描述都可以。 */
    public static Intent buildIntent() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "application/zip", "application/javascript", "text/javascript",
                "application/json", "text/plain", "application/octet-stream", "*/*"
        });
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }

    /** 处理选择结果，安装插件并返回 {@code {ok,id,name,version}}。 */
    public String handleResult(Context ctx, int resultCode, Intent data) {
        if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
            return canceled();
        }
        Uri uri = data.getData();
        File staged = null;
        try {
            String name = resolveDisplayName(ctx, uri);
            File tmpDir = new File(paths.tmpDir, "plugin-import");
            if (!tmpDir.isDirectory() && !tmpDir.mkdirs()) {
                return err("无法创建导入目录");
            }
            staged = new File(tmpDir, "picked-" + System.currentTimeMillis() + "-"
                    + ProjectStore.safeFileName(name));
            copyUri(ctx, uri, staged);
            return install(staged, name);
        } catch (Throwable e) {
            return err("安装插件失败: " + describe(e));
        } finally {
            if (staged != null && staged.isFile()) {
                //noinspection ResultOfMethodCallIgnored
                staged.delete();
            }
        }
    }

    // ------------------------------------------------------------------
    // 安装
    // ------------------------------------------------------------------

    /**
     * 从本地文件安装插件。支持三种形态：
     *
     * <ol>
     *   <li>zip 包：根目录（或唯一顶层目录）里有 plugin.json / plugin.js；</li>
     *   <li>单个 .js：自动生成 plugin.json，id 取文件名；</li>
     *   <li>单个 .json：当 plugin.json 用，entry 指向同目录同名 .js（少见）。</li>
     * </ol>
     */
    public String install(File source, String displayName) throws Exception {
        if (source == null || !source.isFile()) {
            return err("文件不存在");
        }
        String lower = source.getName().toLowerCase(java.util.Locale.ROOT);
        if (lower.endsWith(".zip")) {
            return installZip(source, displayName);
        }
        if (lower.endsWith(".js")) {
            return installSingleScript(source, displayName);
        }
        return err("只支持 .zip 插件包或 .js 插件脚本");
    }

    private String installZip(File zip, String displayName) throws Exception {
        String metaText = null;
        String scriptText = null;
        String scriptName = DEFAULT_ENTRY;
        File destDir = null;

        ZipInputStream zis = new ZipInputStream(new java.io.FileInputStream(zip));
        try {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (entry.isDirectory()) {
                    continue;
                }
                String path = normalizeZipPath(entry.getName());
                if (path == null) {
                    continue;  // 绝对路径、上跳、隐藏文件一律忽略
                }
                String base = path.substring(path.lastIndexOf('/') + 1);
                if (path.equals("plugin.json") && metaText == null) {
                    metaText = readCapped(zis, 256 * 1024);
                } else if (path.equals("plugin.js") && scriptText == null) {
                    scriptText = readCapped(zis, (int) MAX_SCRIPT_BYTES);
                } else if (base.equals("plugin.json") && metaText == null) {
                    metaText = readCapped(zis, 256 * 1024);
                } else if (base.equals("plugin.js") && scriptText == null) {
                    scriptText = readCapped(zis, (int) MAX_SCRIPT_BYTES);
                    scriptName = base;
                }
            }
        } finally {
            Exporter.closeQuietly(zis);
        }

        if (scriptText == null || scriptText.trim().length() == 0) {
            return err("插件包缺少 plugin.js");
        }

        JSONObject meta = new JSONObject();
        if (metaText != null && metaText.trim().length() > 0) {
            try {
                meta = new JSONObject(metaText);
            } catch (Throwable e) {
                return err("plugin.json 不是合法 JSON");
            }
        }
        String id = AppPaths.safePluginId(firstNonEmpty(
                meta.optString("id", ""), stripExt(zip.getName())));
        destDir = paths.pluginDir(id);
        if (!destDir.isDirectory() && !destDir.mkdirs()) {
            return err("无法创建插件目录");
        }
        writeText(new File(destDir, scriptName), scriptText);
        JSONObject finalMeta = buildMeta(meta, id, displayName, scriptName);
        writeText(new File(destDir, "plugin.json"), finalMeta.toString(2));

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("id", id);
        out.put("name", finalMeta.optString("name", id));
        out.put("version", finalMeta.optString("version", ""));
        return out.toString();
    }

    private String installSingleScript(File script, String displayName) throws Exception {
        if (script.length() > MAX_SCRIPT_BYTES) {
            return err("插件脚本超过 2MB");
        }
        String code = ProjectStore.readText(script);
        if (code == null || code.trim().length() == 0) {
            return err("插件脚本是空的");
        }
        String id = AppPaths.safePluginId(stripExt(script.getName()));
        File dir = paths.pluginDir(id);
        if (!dir.isDirectory() && !dir.mkdirs()) {
            return err("无法创建插件目录");
        }
        writeText(new File(dir, "plugin.js"), code);
        JSONObject meta = buildMeta(new JSONObject(), id, displayName, "plugin.js");
        writeText(new File(dir, "plugin.json"), meta.toString(2));

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("id", id);
        out.put("name", meta.optString("name", id));
        out.put("version", meta.optString("version", ""));
        return out.toString();
    }

    private static JSONObject buildMeta(JSONObject raw, String id, String displayName,
                                        String entry) {
        JSONObject meta = new JSONObject();
        try {
            meta.put("id", id);
            String name = raw.optString("name", "");
            if (name.trim().length() == 0) {
                name = displayName == null || displayName.trim().length() == 0 ? id : displayName;
            }
            meta.put("name", name);
            meta.put("version", raw.optString("version", "1.0.0"));
            meta.put("author", raw.optString("author", ""));
            meta.put("description", raw.optString("description", ""));
            meta.put("entry", raw.optString("entry", entry));
            // 新装的插件默认启用，装完就能用；用户可以在插件页关掉。
            meta.put("enabled", raw.optBoolean("enabled", true));
            meta.put("installedAt", System.currentTimeMillis());
        } catch (Throwable ignored) {
        }
        return meta;
    }

    // ------------------------------------------------------------------
    // 读取 / 开关 / 删除
    // ------------------------------------------------------------------

    /** 列出全部已安装插件，按启用在先、名称升序。 */
    public String list() {
        try {
            List<JSONObject> items = new ArrayList<JSONObject>();
            File root = paths.pluginsDir;
            File[] dirs = root == null ? null : root.listFiles();
            if (dirs != null) {
                for (File dir : dirs) {
                    if (dir == null || !dir.isDirectory()) {
                        continue;
                    }
                    JSONObject meta = readMeta(dir);
                    if (meta == null) {
                        continue;
                    }
                    items.add(meta);
                }
            }
            Collections.sort(items, new java.util.Comparator<JSONObject>() {
                @Override
                public int compare(JSONObject a, JSONObject b) {
                    boolean ea = a.optBoolean("enabled", true);
                    boolean eb = b.optBoolean("enabled", true);
                    if (ea != eb) {
                        return ea ? -1 : 1;
                    }
                    return a.optString("name", "").compareToIgnoreCase(b.optString("name", ""));
                }
            });
            JSONArray array = new JSONArray();
            for (JSONObject item : items) {
                array.put(item);
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("dir", root == null ? "" : root.getAbsolutePath());
            out.put("plugins", array);
            return out.toString();
        } catch (Throwable e) {
            return err("读取插件列表失败: " + describe(e));
        }
    }

    /** 读某个插件的元信息 + 脚本源码，供界面 eval。 */
    public String read(String id) {
        try {
            File dir = paths.pluginDir(id);
            JSONObject meta = readMeta(dir);
            if (meta == null) {
                return err("插件不存在: " + id);
            }
            String entry = meta.optString("entry", DEFAULT_ENTRY);
            File script = new File(dir, entry);
            if (!script.isFile()) {
                script = new File(dir, DEFAULT_ENTRY);
            }
            String code = script.isFile() ? ProjectStore.readText(script) : null;
            if (code == null) {
                code = "";
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("meta", meta);
            out.put("code", code);
            return out.toString();
        } catch (Throwable e) {
            return err("读取插件失败: " + describe(e));
        }
    }

    /** 覆盖插件脚本源码（插件页的简易编辑器用）。 */
    public String writeScript(String id, String code) {
        try {
            File dir = paths.pluginDir(id);
            JSONObject meta = readMeta(dir);
            if (meta == null) {
                return err("插件不存在: " + id);
            }
            String entry = meta.optString("entry", DEFAULT_ENTRY);
            writeText(new File(dir, entry), code == null ? "" : code);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("id", id);
            return out.toString();
        } catch (Throwable e) {
            return err("保存插件失败: " + describe(e));
        }
    }

    /** 启用 / 停用插件：只改 plugin.json 的 enabled，不动脚本。 */
    public String setEnabled(String id, boolean enabled) {
        try {
            File dir = paths.pluginDir(id);
            JSONObject meta = readMeta(dir);
            if (meta == null) {
                return err("插件不存在: " + id);
            }
            meta.put("enabled", enabled);
            writeText(new File(dir, "plugin.json"), meta.toString(2));
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("id", id);
            out.put("enabled", enabled);
            return out.toString();
        } catch (Throwable e) {
            return err("切换插件状态失败: " + describe(e));
        }
    }

    /** 删除插件目录（递归删除，仅限 plugins/ 下的一层目录）。 */
    public String delete(String id) {
        try {
            File dir = paths.pluginDir(id);
            if (dir == null || !dir.isDirectory()) {
                return err("插件不存在: " + id);
            }
            // 再确认一次目标确实在 pluginsDir 之下，避免任何拼路径的意外
            String root = paths.pluginsDir.getCanonicalPath();
            String target = dir.getCanonicalPath();
            if (!target.startsWith(root + File.separator)) {
                return err("插件路径非法");
            }
            deleteTree(dir);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("id", id);
            return out.toString();
        } catch (Throwable e) {
            return err("删除插件失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 插件自带数据
    // ------------------------------------------------------------------

    public String readData(String id) {
        try {
            File file = new File(paths.pluginDir(id), "data.json");
            String text = ProjectStore.readText(file);
            if (text == null || text.trim().length() == 0) {
                text = "{}";
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("data", new JSONObject(text));
            return out.toString();
        } catch (Throwable e) {
            // 数据坏了不该让插件起不来，返回空对象
            JSONObject out = new JSONObject();
            try {
                out.put("ok", true);
                out.put("data", new JSONObject());
            } catch (Throwable ignored) {
            }
            return out.toString();
        }
    }

    public String writeData(String id, String json) {
        try {
            File dir = paths.pluginDir(id);
            if (!dir.isDirectory()) {
                return err("插件不存在: " + id);
            }
            JSONObject parsed = new JSONObject(json == null || json.trim().length() == 0 ? "{}" : json);
            writeText(new File(dir, "data.json"), parsed.toString(2));
            JSONObject out = new JSONObject();
            out.put("ok", true);
            return out.toString();
        } catch (Throwable e) {
            return err("保存插件数据失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 内部
    // ------------------------------------------------------------------

    private JSONObject readMeta(File dir) {
        if (dir == null || !dir.isDirectory()) {
            return null;
        }
        File metaFile = new File(dir, "plugin.json");
        String text = ProjectStore.readText(metaFile);
        JSONObject meta;
        if (text == null || text.trim().length() == 0) {
            // 没有 plugin.json 但存在 plugin.js：当作单脚本插件，补一份元信息
            if (!new File(dir, DEFAULT_ENTRY).isFile()) {
                return null;
            }
            meta = new JSONObject();
            try {
                meta.put("id", dir.getName());
                meta.put("name", dir.getName());
                meta.put("version", "1.0.0");
                meta.put("entry", DEFAULT_ENTRY);
                meta.put("enabled", true);
                meta.put("description", "");
                meta.put("author", "");
            } catch (Throwable ignored) {
            }
            return meta;
        }
        try {
            meta = new JSONObject(text);
        } catch (Throwable e) {
            return null;
        }
        try {
            if (meta.optString("id", "").trim().length() == 0) {
                meta.put("id", dir.getName());
            }
            if (meta.optString("entry", "").trim().length() == 0) {
                meta.put("entry", DEFAULT_ENTRY);
            }
            if (!meta.has("enabled")) {
                meta.put("enabled", true);
            }
            meta.put("dir", dir.getAbsolutePath());
        } catch (Throwable ignored) {
        }
        return meta;
    }

    /** zip 内路径规整：拒绝绝对路径与上跳，统一用 / 分隔。 */
    private static String normalizeZipPath(String raw) {
        if (raw == null) {
            return null;
        }
        String path = raw.replace('\\', '/').trim();
        while (path.startsWith("./")) {
            path = path.substring(2);
        }
        if (path.startsWith("/") || path.indexOf("..") >= 0) {
            return null;
        }
        // macOS 打包会带 __MACOSX 资源分支，直接跳过
        if (path.startsWith("__MACOSX/") || path.startsWith(".")) {
            return null;
        }
        return path;
    }

    private static String readCapped(InputStream in, int limit) throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > limit) {
                break;
            }
            out.write(buf, 0, n);
        }
        return new String(out.toByteArray(), "UTF-8");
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
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Throwable ignored) {
                }
            }
        }
        if (name == null || name.trim().length() == 0) {
            name = uri.getLastPathSegment();
        }
        return name == null ? "plugin" : name;
    }

    private static void writeText(File file, String text) throws Exception {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IllegalStateException("无法创建目录: " + parent);
        }
        OutputStream out = null;
        try {
            out = new FileOutputStream(file);
            out.write((text == null ? "" : text).getBytes("UTF-8"));
            out.flush();
        } finally {
            Exporter.closeQuietly(out);
        }
    }

    private static void deleteTree(File file) {
        if (file == null) {
            return;
        }
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteTree(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private static String stripExt(String name) {
        if (name == null) {
            return "plugin";
        }
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    private static String firstNonEmpty(String a, String b) {
        if (a != null && a.trim().length() > 0) {
            return a.trim();
        }
        return b == null ? "" : b.trim();
    }

    private static String canceled() {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("canceled", true);
        } catch (Throwable ignored) {
        }
        return obj.toString();
    }

    private static String err(String message) {
        return NativeBridge.err(message);
    }

    private static String describe(Throwable e) {
        String msg = e.getMessage();
        if (msg == null || msg.trim().length() == 0) {
            msg = e.getClass().getSimpleName();
        }
        return msg;
    }
}
