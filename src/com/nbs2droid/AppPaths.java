package com.nbs2droid;

import android.content.Context;

import java.io.File;

/**
 * 应用内所有运行时路径的单一来源。
 *
 * <pre>
 * filesDir/
 *   runtime/rootfs/           Alpine rootfs
 *   py/                       Python 转换脚本（每次启动覆盖）
 *   config/instruments.json   乐器映射（长期偏好，永不覆盖）
 *   project/current.json      当前项目（轨道布局 + app_config）
 *   plugins/&lt;id&gt;/             用户插件（plugin.json + plugin.js + data.json）
 *   in/NBS/                   pickNbs 复制进来的 .nbs
 *   out/                      convert 的 --out 基准目录
 *   tmp/                      转换前落盘的 project/instruments 临时文件
 * </pre>
 */
public final class AppPaths {

    public final File filesDir;
    public final File runtimeDir;
    public final File rootfsDir;
    public final File pyDir;
    public final File configDir;
    public final File projectDir;
    public final File inDir;
    public final File outDir;
    public final File logsDir;
    public final File tmpDir;
    /** 用户插件根目录；每个子目录是一个插件，内部有 plugin.json 与 plugin.js。 */
    public final File pluginsDir;

    private final String nativeLibDir;

    public AppPaths(Context ctx) {
        filesDir = ctx.getFilesDir();
        runtimeDir = new File(filesDir, "runtime");
        rootfsDir = new File(runtimeDir, "rootfs");
        pyDir = new File(filesDir, "py");
        configDir = new File(filesDir, "config");
        projectDir = new File(filesDir, "project");
        inDir = new File(filesDir, "in");
        outDir = new File(filesDir, "out");
        logsDir = new File(filesDir, "logs");
        tmpDir = new File(filesDir, "tmp");
        pluginsDir = new File(filesDir, "plugins");
        String lib = null;
        try {
            lib = ctx.getApplicationInfo().nativeLibraryDir;
        } catch (Throwable ignored) {
            // nativeLibraryDir 理论上一定存在，忽略异常即可
        }
        nativeLibDir = lib;
    }

    public void ensureDirs() {
        mkdirs(filesDir);
        mkdirs(runtimeDir);
        mkdirs(rootfsDir);
        mkdirs(pyDir);
        mkdirs(configDir);
        mkdirs(projectDir);
        mkdirs(inDir);
        mkdirs(outDir);
        mkdirs(logsDir);
        mkdirs(tmpDir);
        mkdirs(pluginsDir);
    }

    /** 乐器映射文件（只含 instruments，不含轨道分组）。 */
    public File instrumentsFile() {
        return new File(configDir, "instruments.json");
    }

    /** 当前项目文件；格式与桌面版一致（app_config + group_config）。 */
    public File projectFile() {
        return new File(projectDir, "current.json");
    }

    /** convert 时写给引擎的项目临时文件（内容来自界面，可能未落盘）。 */
    public File tmpProjectFile() {
        return new File(tmpDir, "project.json");
    }

    /** convert 时写给引擎的乐器临时文件。 */
    public File tmpInstrumentsFile() {
        return new File(tmpDir, "instruments.json");
    }

    /** 某个插件的目录。 */
    public File pluginDir(String id) {
        return new File(pluginsDir, safePluginId(id));
    }

    /** 插件 id 只允许字母数字、下划线、短横线、点，避免路径穿越。 */
    public static String safePluginId(String id) {
        String text = id == null ? "" : id.trim();
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < text.length() && sb.length() < 64; i++) {
            char c = text.charAt(i);
            if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.') {
                sb.append(c);
            }
        }
        return sb.length() == 0 ? "plugin" : sb.toString();
    }

    public File nbsInboxDir() {
        return new File(inDir, "NBS");
    }

    public File rootfsVersionFile() {
        return new File(runtimeDir, ".rootfs-version");
    }

    public String pythonExePath() {
        return new File(rootfsDir, "usr/bin/python3.12").getAbsolutePath();
    }

    public String mainPyPath() {
        return new File(pyDir, "main.py").getAbsolutePath();
    }

    /**
     * musl 动态加载器。优先用 rootfs 自带的 ld-musl，其次回退到 APK 的
     * nativeLibDir/libmloader.so。
     */
    public String findLoaderPath() {
        String[] candidates = new String[]{
                new File(rootfsDir, "lib/ld-musl-aarch64.so.1").getAbsolutePath(),
                new File(rootfsDir, "lib/ld-musl-aarch64.so").getAbsolutePath(),
                new File(runtimeDir, "libmloader.so").getAbsolutePath(),
                nativeLibDir == null ? null : new File(nativeLibDir, "libmloader.so").getAbsolutePath(),
                nativeLibDir == null ? null : new File(nativeLibDir, "libmloader.so.1").getAbsolutePath()
        };
        for (String candidate : candidates) {
            if (candidate != null && new File(candidate).isFile()) {
                return candidate;
            }
        }
        return candidates[0];
    }

    public String libraryPath() {
        String root = rootfsDir.getAbsolutePath();
        return root + "/usr/lib:" + root + "/lib:" + root + "/usr/local/lib";
    }

    private static void mkdirs(File dir) {
        if (dir != null && !dir.isDirectory()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
    }
}
