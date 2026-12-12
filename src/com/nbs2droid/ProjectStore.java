package com.nbs2droid;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;

/**
 * 项目文件与乐器映射文件的读写。
 *
 * <p>两份数据分开管理（对齐桌面原版）：
 * <ul>
 *   <li>{@code project/current.json}：轨道布局 + app_config，结构
 *       {@code {"app_config": {...}, "group_config": {...}}}，与桌面版完全一致；</li>
 *   <li>{@code config/instruments.json}：只含乐器映射的长期偏好。</li>
 * </ul>
 *
 * <p>默认内容一律由 Python 引擎生成（defaultproject / defaultconfig），
 * Java 侧只保留一份兜底常量，避免与引擎格式漂移。
 */
public final class ProjectStore {

    /** 与 main.py default_project() 保持一致的最小兜底，仅在引擎不可用时使用。 */
    private static final String FALLBACK_PROJECT =
            "{\"app_config\":{\"data_version\":\"" + ConverterEngine.DEFAULT_VERSION + "\","
            + "\"input_file\":\"\",\"type\":\"schematic\",\"output_file\":\"output\","
            + "\"custom_instruments\":[]},"
            + "\"group_config\":{\"0\":{\"base_coords\":[\"0\",\"0\",\"0\"],\"layers\":[0],"
            + "\"block\":{\"base\":\"minecraft:iron_block\",\"cover\":\"minecraft:iron_block\"},"
            + "\"generation_mode\":\"default\",\"offset_mode\":\"pan\"}}}";

    private final AppPaths paths;
    private final ConverterEngine engine;

    public ProjectStore(AppPaths paths, ConverterEngine engine) {
        this.paths = paths;
        this.engine = engine;
    }

    // ------------------------------------------------------------------
    // 项目
    // ------------------------------------------------------------------

    /** 读 current.json；不存在时先用引擎生成默认项目。 */
    public JSONObject readProject() throws Exception {
        File file = paths.projectFile();
        if (!file.isFile()) {
            String error = engine.generateDefaultProject();
            if (error != null) {
                throw new IllegalStateException(error);
            }
        }
        String text = readText(file);
        if (text == null) {
            // 引擎生成失败但文件仍不存在：用兜底常量，保证界面能起来
            text = FALLBACK_PROJECT;
        }
        return new JSONObject(text);
    }

    /** 保存项目 JSON 字符串到 current.json。 */
    public File saveProject(String json) throws Exception {
        JSONObject parsed = new JSONObject(json); // 语法校验
        File file = paths.projectFile();
        ConverterEngine.writeText(file, parsed.toString(2));
        return file;
    }

    /** 重置为默认项目（引擎生成并落盘），返回新项目对象。 */
    public JSONObject newProject() throws Exception {
        File file = paths.projectFile();
        String error = engine.generateDefaultProject();
        if (error != null) {
            // 引擎不可用也要能重置：写兜底常量
            ConverterEngine.writeText(file, FALLBACK_PROJECT);
        }
        String text = readText(file);
        return new JSONObject(text == null ? FALLBACK_PROJECT : text);
    }

    /** 默认项目对象（不落盘）；引擎可用时以引擎输出为准。 */
    public JSONObject defaultProject() throws Exception {
        File tmp = new File(paths.tmpDir, "default-project.json");
        String error = engine.generateDefaultProjectTo(tmp);
        if (error == null) {
            String text = readText(tmp);
            if (text != null) {
                return new JSONObject(text);
            }
        }
        return new JSONObject(FALLBACK_PROJECT);
    }

    /**
     * 把外部选中的项目文件规整成桌面版兼容格式，落到 project/ 目录。
     *
     * <p>规整后的内容同时写入 {@code project/current.json}，让「打开项目」
     * 直接成为当前项目（重启后 readProject 读到的就是它）。
     *
     * @return 落盘后的当前项目文件（current.json）
     */
    public File importProject(File source, String displayName) throws Exception {
        File target = new File(paths.projectDir, safeFileName(displayName));
        // 先复制一份原始文件，再让引擎规整（引擎对任意来源格式都能容错）
        copyFile(source, target);
        File normalized = new File(paths.tmpDir, "normalized-project.json");
        String error = engine.normalizeProjectFile(target, normalized);
        if (error != null) {
            // 规整失败但内容本身是合法 JSON：保留原样，让引擎 convert 时自己容错
            String raw = readText(target);
            if (raw == null) {
                throw new IllegalStateException(error);
            }
            new JSONObject(raw);
        } else {
            copyFile(normalized, target);
        }
        // 规整后的项目设为当前项目
        File current = paths.projectFile();
        if (!sameFile(target, current)) {
            copyFile(target, current);
        }
        return current;
    }

    private static boolean sameFile(File a, File b) {
        try {
            return a != null && b != null && a.getCanonicalPath().equals(b.getCanonicalPath());
        } catch (Throwable e) {
            return a != null && b != null && a.getAbsolutePath().equals(b.getAbsolutePath());
        }
    }

    // ------------------------------------------------------------------
    // 乐器映射
    // ------------------------------------------------------------------

    /** 读 instruments.json；不存在时先用引擎生成默认乐器配置。 */
    public JSONObject readInstruments() throws Exception {
        File file = paths.instrumentsFile();
        if (!file.isFile()) {
            String error = engine.generateDefaultInstruments();
            if (error != null) {
                throw new IllegalStateException(error);
            }
        }
        String text = readText(file);
        if (text == null) {
            throw new IllegalStateException("读取乐器配置失败");
        }
        return new JSONObject(text);
    }

    /** 保存乐器配置 JSON 字符串到 config/instruments.json。 */
    public File saveInstruments(String json) throws Exception {
        JSONObject parsed = new JSONObject(json);
        File file = paths.instrumentsFile();
        ConverterEngine.writeText(file, parsed.toString(2));
        return file;
    }

    /** 重置乐器配置为默认（引擎生成并落盘）。 */
    public JSONObject resetInstruments() throws Exception {
        String error = engine.generateDefaultInstruments();
        if (error != null) {
            throw new IllegalStateException(error);
        }
        String text = readText(paths.instrumentsFile());
        if (text == null) {
            throw new IllegalStateException("重置后读取乐器配置失败");
        }
        return new JSONObject(text);
    }

    // ------------------------------------------------------------------
    // 工具
    // ------------------------------------------------------------------

    /** 文件名清洗：去路径分隔符与非法字符，保留 .json 后缀。 */
    static String safeFileName(String raw) {
        String name = raw == null ? "" : raw.trim();
        if (name.length() == 0) {
            name = "project.json";
        }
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
            clean = clean.substring(1).trim();
        }
        if (clean.length() == 0) {
            clean = "project.json";
        }
        if (!clean.toLowerCase().endsWith(".json")) {
            clean = clean + ".json";
        }
        if (clean.length() > 100) {
            clean = clean.substring(clean.length() - 100);
        }
        return clean;
    }

    static void copyFile(File source, File target) throws Exception {
        if (sameFile(source, target)) {
            // 同一文件不能边读边写（会先截断），直接跳过
            return;
        }
        File parent = target.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IllegalStateException("无法创建目录: " + parent);
        }
        InputStream in = null;
        java.io.OutputStream out = null;
        try {
            in = new FileInputStream(source);
            out = new java.io.FileOutputStream(target);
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
    }

    static String readText(File file) {
        if (file == null || !file.isFile()) {
            return null;
        }
        InputStream in = null;
        try {
            in = new FileInputStream(file);
            byte[] buf = new byte[8192];
            StringBuilder sb = new StringBuilder();
            int n;
            while ((n = in.read(buf)) != -1) {
                sb.append(new String(buf, 0, n, "UTF-8"));
            }
            return sb.toString();
        } catch (Throwable e) {
            return null;
        } finally {
            Exporter.closeQuietly(in);
        }
    }
}
