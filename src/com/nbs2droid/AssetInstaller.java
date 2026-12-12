package com.nbs2droid;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

/**
 * 首次启动/版本升级时的运行时安装。
 *
 * <ul>
 *   <li>assets/rootfs.tar.gz → filesDir/runtime/rootfs/（按 rootfs.version 判断是否重解压）</li>
 *   <li>assets/py/           → filesDir/py/（每次覆盖，跟随 APK 升级脚本）</li>
 *   <li>assets/www/          不解压，WebView 直接 file:///android_asset/www/index.html</li>
 * </ul>
 *
 * rootfs 用纯 Java 的 {@link TarExtractor} 解压，不调用系统 tar：Android 上普通
 * 应用没有 CAP_CHOWN，toybox tar 会对每个条目尝试 chown 0:0 并中途失败。
 */
public final class AssetInstaller {

    public interface ProgressListener {
        void onProgress(String stage, int percent);
    }

    private static final String ASSET_ROOTFS_TAR = "rootfs.tar.gz";
    private static final String ASSET_ROOTFS_VERSION = "rootfs.version";
    private static final String ASSET_PY_DIR = "py";

    private final AppPaths paths;

    public AssetInstaller(AppPaths paths) {
        this.paths = paths;
    }

    /**
     * 安装运行时。必须在后台线程调用。
     *
     * @return 是否发生了 rootfs 解压（首次或版本变化）
     */
    public boolean install(Context ctx, ProgressListener listener) throws IOException {
        paths.ensureDirs();
        AssetManager am = ctx.getAssets();

        listener.onProgress("检查运行时", 2);
        String wantedVersion = readAssetText(am, ASSET_ROOTFS_VERSION);
        if (wantedVersion == null) {
            // assets 里没有版本文件时，用 tar 的大小/时间戳作为兜底标识
            wantedVersion = fallbackVersionTag(am);
        }

        boolean rootfsReady = isRootfsUsable();
        String installedVersion = readTextFile(paths.rootfsVersionFile());
        boolean needRootfs = !rootfsReady || installedVersion == null
                || !installedVersion.trim().equals(wantedVersion.trim());

        if (needRootfs) {
            listener.onProgress("解压运行时（首次启动，比较慢）", 5);
            extractRootfs(am, listener);
            writeTextFile(paths.rootfsVersionFile(), wantedVersion.trim());
            listener.onProgress("设置可执行权限", 85);
            fixRootfsPermissions(listener);
        } else {
            listener.onProgress("运行时已就绪", 85);
        }

        listener.onProgress("安装 Python 脚本", 90);
        extractAssetTree(am, ASSET_PY_DIR, paths.pyDir);
        ensureMainPy();

        listener.onProgress("准备配置", 96);
        // 乐器配置与项目文件由引擎的 defaultconfig / defaultproject 生成
        // （MainActivity 在安装完成后调用），这里只保证目录存在，
        // 避免写出与引擎不一致的占位内容。
        if (!paths.configDir.isDirectory()) {
            //noinspection ResultOfMethodCallIgnored
            paths.configDir.mkdirs();
        }
        if (!paths.projectDir.isDirectory()) {
            //noinspection ResultOfMethodCallIgnored
            paths.projectDir.mkdirs();
        }
        listener.onProgress("完成", 100);
        return needRootfs;
    }

    private boolean isRootfsUsable() {
        return missingRootfsPieces().isEmpty();
    }

    /**
     * 返回缺失或不完整的运行时关键文件描述；空列表表示可用。
     *
     * <p>注意 numpy：为规避 Android 的 SIGSYS，rootfs 里放的是纯 Python 单文件
     * shim {@code site-packages/numpy.py}，<b>不是</b>真正的 numpy 包目录。
     * 早期版本这里错写成 {@code numpy/__init__.py}，导致解压明明成功却每次都被
     * 判为"不完整"，安装直接失败——这正是 1.9 版启动报错的根因。
     */
    private List<String> missingRootfsPieces() {
        File rootfs = paths.rootfsDir;
        List<String> missing = new ArrayList<String>();
        if (!rootfs.isDirectory()) {
            missing.add("rootfs 目录");
            return missing;
        }
        check(missing, new File(paths.pythonExePath()), 32 * 1024, "usr/bin/python3.12");
        check(missing, new File(rootfs, "lib/ld-musl-aarch64.so.1"), 256 * 1024,
                "lib/ld-musl-aarch64.so.1");
        check(missing, new File(rootfs, "usr/lib/python3.12/os.py"), 8 * 1024,
                "usr/lib/python3.12/os.py");
        check(missing, new File(rootfs, "usr/lib/python3.12/site-packages/numpy.py"), 512,
                "usr/lib/python3.12/site-packages/numpy.py");
        return missing;
    }

    private static void check(List<String> missing, File file, long minBytes, String label) {
        if (!file.isFile()) {
            missing.add(label + "（缺失）");
        } else if (file.length() < minBytes) {
            missing.add(label + "（仅 " + file.length() + " 字节，疑似截断）");
        }
    }

    // ------------------------------------------------------------------
    // rootfs 解压
    // ------------------------------------------------------------------

    private void extractRootfs(AssetManager am, ProgressListener listener) throws IOException {
        File tarFile = new File(paths.tmpDir, ASSET_ROOTFS_TAR);
        deleteRecursively(tarFile);

        // 先确认 assets 里确实有 rootfs.tar.gz
        boolean found = false;
        try {
            String[] names = am.list("");
            if (names != null) {
                for (String name : names) {
                    if (ASSET_ROOTFS_TAR.equals(name)) {
                        found = true;
                        break;
                    }
                }
            }
        } catch (IOException e) {
            found = false;
        }
        if (!found) {
            throw new IOException("APK 中缺少 assets/" + ASSET_ROOTFS_TAR
                    + "，无法安装运行时");
        }

        listener.onProgress("复制运行时压缩包", 8);
        copyAssetToFile(am, ASSET_ROOTFS_TAR, tarFile, listener);

        // 清空旧 rootfs 再解压，避免旧版本残留
        deleteRecursively(paths.rootfsDir);
        //noinspection ResultOfMethodCallIgnored
        paths.rootfsDir.mkdirs();

        listener.onProgress("解压运行时", 30);
        // 不用系统 tar：Android 上普通应用没有 CAP_CHOWN，toybox tar 会对每个
        // 条目尝试 chown 0:0 失败并中途终止（实测只解出 594/1875 项，
        // python3.12 与 musl 加载器都没落地）。TarExtractor 是纯 Java 实现，
        // 不还原所有权，只保留内容、目录结构和可执行位。
        TarExtractor extractor = new TarExtractor(paths.rootfsDir, new TarExtractor.Progress() {
            @Override
            public void onProgress(int percent) {
                listener.onProgress("解压运行时", 30 + percent * 50 / 100);
            }
        });
        extractor.extract(tarFile, tarFile.length());
        //noinspection ResultOfMethodCallIgnored
        tarFile.delete();
        if (!isRootfsUsable()) {
            throw new IOException("解压后的 rootfs 不完整：缺少 "
                    + PythonRunner.join(missingRootfsPieces(), "、"));
        }
    }

    private void copyAssetToFile(AssetManager am, String name, File dest,
                                 ProgressListener listener) throws IOException {
        InputStream in = null;
        OutputStream out = null;
        try {
            in = am.open(name, AssetManager.ACCESS_STREAMING);
            long total = -1;
            try {
                total = am.openFd(name).getLength();
            } catch (Throwable ignored) {
                // 压缩过的 asset 拿不到长度，进度条只按复制比例粗略推进
            }
            out = new FileOutputStream(dest);
            byte[] buf = new byte[64 * 1024];
            long copied = 0;
            int n;
            int lastReported = 8;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                copied += n;
                if (total > 0) {
                    int pct = 8 + (int) (copied * 20L / total);
                    if (pct != lastReported) {
                        lastReported = pct;
                        listener.onProgress("复制运行时压缩包", Math.min(pct, 28));
                    }
                }
            }
            out.flush();
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    // ------------------------------------------------------------------
    // py 资源覆盖解压
    // ------------------------------------------------------------------

    private void extractAssetTree(AssetManager am, String assetPath, File destDir)
            throws IOException {
        String[] children;
        try {
            children = am.list(assetPath);
        } catch (IOException e) {
            children = null;
        }
        if (children == null || children.length == 0) {
            // py 目录可能不存在（引擎还没打包进来）——不视为致命错误
            return;
        }
        if (!destDir.isDirectory() && !destDir.mkdirs()) {
            throw new IOException("无法创建目录: " + destDir);
        }
        for (String child : children) {
            String childAsset = assetPath + "/" + child;
            File target = new File(destDir, child);
            if (isDirectoryAsset(am, childAsset)) {
                extractAssetTree(am, childAsset, target);
                continue;
            }
            try {
                copyAssetChild(am, childAsset, target);
            } catch (IOException e) {
                // 极少数情况下 list() 为空但实际是目录，按目录再试一次
                if (isDirectoryAsset(am, childAsset)) {
                    extractAssetTree(am, childAsset, target);
                } else {
                    throw e;
                }
            }
        }
    }

    /** assets 里没有目录元信息，用 list() 是否非空判断。 */
    private boolean isDirectoryAsset(AssetManager am, String assetPath) {
        try {
            String[] names = am.list(assetPath);
            return names != null && names.length > 0;
        } catch (IOException e) {
            return false;
        }
    }

    private void copyAssetChild(AssetManager am, String assetName, File dest) throws IOException {
        File parent = dest.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建目录: " + parent);
        }
        InputStream in = null;
        OutputStream out = null;
        try {
            in = am.open(assetName, AssetManager.ACCESS_STREAMING);
            out = new FileOutputStream(dest);
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
            out.flush();
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    // ------------------------------------------------------------------
    // 权限 / 配置
    // ------------------------------------------------------------------

    /**
     * 给 rootfs 里所有需要执行的二进制补上可执行位。
     * 注意：tar 解压通常已保留权限位；这里额外兜底，逐文件设置。
     */
    private void fixRootfsPermissions(ProgressListener listener) {
        List<File> executables = new ArrayList<File>();
        // bin 目录递归（可能有子目录），lib 目录只看一层（避免扫几千个 py 文件）
        collectExecutables(new File(paths.rootfsDir, "bin"), executables, true);
        collectExecutables(new File(paths.rootfsDir, "usr/bin"), executables, true);
        collectExecutables(new File(paths.rootfsDir, "usr/sbin"), executables, true);
        collectExecutables(new File(paths.rootfsDir, "sbin"), executables, true);
        collectExecutables(new File(paths.rootfsDir, "usr/local/bin"), executables, true);
        collectExecutables(new File(paths.rootfsDir, "lib"), executables, false);
        collectExecutables(new File(paths.rootfsDir, "usr/lib"), executables, false);

        File loader = new File(paths.rootfsDir, "lib/ld-musl-aarch64.so.1");
        if (loader.isFile()) {
            executables.add(loader);
        }
        File python = new File(paths.pythonExePath());
        if (python.isFile()) {
            executables.add(python);
        }

        int total = executables.size();
        int index = 0;
        for (File f : executables) {
            index++;
            if (!f.isFile()) {
                continue;
            }
            //noinspection ResultOfMethodCallIgnored
            f.setExecutable(true, false);
            if (index % 40 == 0 && listener != null && total > 0) {
                listener.onProgress("设置可执行权限", 85 + index * 5 / total);
            }
        }
    }

    /**
     * 收集需要可执行位的文件。
     *
     * @param recurse 是否递归子目录；符号链接一律只收不递归，避免死循环
     */
    private void collectExecutables(File dir, List<File> out, boolean recurse) {
        if (dir == null || !dir.isDirectory()) {
            return;
        }
        File[] children = dir.listFiles();
        if (children == null) {
            return;
        }
        for (File child : children) {
            if (isSymlink(child)) {
                // 符号链接的目标通常在别处，本身也会被 setExecutable 覆盖到；
                // 这里仍尝试设置（对链接生效于目标），但不再递归。
                out.add(child);
                continue;
            }
            if (child.isDirectory()) {
                if (recurse) {
                    collectExecutables(child, out, true);
                }
            } else if (child.isFile()) {
                out.add(child);
            }
        }
    }

    private static boolean isSymlink(File file) {
        try {
            return !file.getCanonicalFile().getAbsolutePath()
                    .equals(file.getAbsoluteFile().getPath().replaceAll("/+$", ""));
        } catch (Throwable e) {
            return false;
        }
    }

    private void ensureMainPy() throws IOException {
        File mainPy = new File(paths.mainPyPath());
        if (!mainPy.isFile()) {
            throw new IOException("APK 中缺少 assets/py/main.py，无法安装转换引擎");
        }
    }


    // ------------------------------------------------------------------
    // 工具
    // ------------------------------------------------------------------

    private String readAssetText(AssetManager am, String name) {
        InputStream in = null;
        try {
            in = am.open(name);
            byte[] buf = new byte[4096];
            StringBuilder sb = new StringBuilder();
            int n;
            while ((n = in.read(buf)) != -1) {
                sb.append(new String(buf, 0, n, "UTF-8"));
            }
            String text = sb.toString().trim();
            return text.length() == 0 ? null : text;
        } catch (Throwable e) {
            return null;
        } finally {
            closeQuietly(in);
        }
    }

    private String fallbackVersionTag(AssetManager am) {
        try {
            long size = am.openFd(ASSET_ROOTFS_TAR).getLength();
            return "size-" + size;
        } catch (Throwable e) {
            return "unknown";
        }
    }

    private static String readTextFile(File file) {
        if (file == null || !file.isFile()) {
            return null;
        }
        InputStream in = null;
        try {
            in = new java.io.FileInputStream(file);
            byte[] buf = new byte[4096];
            StringBuilder sb = new StringBuilder();
            int n;
            while ((n = in.read(buf)) != -1) {
                sb.append(new String(buf, 0, n, "UTF-8"));
            }
            return sb.toString();
        } catch (Throwable e) {
            return null;
        } finally {
            closeQuietly(in);
        }
    }

    private static void writeTextFile(File file, String text) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建目录: " + parent);
        }
        OutputStream out = null;
        try {
            out = new FileOutputStream(file);
            out.write(text.getBytes("UTF-8"));
            out.flush();
        } finally {
            closeQuietly(out);
        }
    }

    static void deleteRecursively(File file) {
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory() && !isSymlink(file)) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private static void closeQuietly(java.io.Closeable c) {
        if (c != null) {
            try {
                c.close();
            } catch (Throwable ignored) {
            }
        }
    }

}
