package com.nbs2droid;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.zip.GZIPInputStream;

/**
 * 极简 tar 解压器（只读，支持 gzip）。
 *
 * <p>为什么不调系统 tar：Android 上普通应用没有 CAP_CHOWN，toybox tar 会对每个条目
 * 尝试 {@code chown 0:0}。实测以非 root 身份解压本项目 rootfs 时，tar 解到第 594 项
 * 就因 chown 失败而中止，python3.12 和 musl 加载器都没落地——直接导致首次启动失败。
 * {@code -o} / {@code --no-same-owner} 在 toybox 上不被支持，无法解决。
 *
 * <p>因此这里自己解：所有权本来也不需要还原（app 只能以自己的 uid 运行），
 * 只保留文件内容、目录结构和可执行位。
 *
 * <p>格式覆盖 rootfs 里实际出现的全部条目类型：
 * 普通文件、目录、符号链接、硬链接；以及 ustar 的 GNU 长文件名（'L'）和
 * PAX 扩展头（'x' / 'g'）。不认识的类型跳过而不是报错。
 */
final class TarExtractor {

    interface Progress {
        void onProgress(int percent);
    }

    private static final int BLOCK = 512;
    private static final int TYPE_FILE = '0';
    private static final int TYPE_FILE_OLD = '\0';
    private static final int TYPE_HARDLINK = '1';
    private static final int TYPE_SYMLINK = '2';
    private static final int TYPE_DIR = '5';
    private static final int TYPE_GNU_LONGNAME = 'L';
    private static final int TYPE_GNU_LONGLINK = 'K';
    private static final int TYPE_PAX_NEXT = 'x';
    private static final int TYPE_PAX_GLOBAL = 'g';

    private final File destDir;
    private final Progress progress;
    private long bytesRead;
    private long totalBytes;

    TarExtractor(File destDir, Progress progress) {
        this.destDir = destDir;
        this.progress = progress;
    }

    /**
     * 解压 tar.gz。
     *
     * @param archive     .tar.gz 文件
     * @param totalBytes  压缩包大小（用于进度），未知传 -1
     */
    void extract(File archive, long totalBytes) throws IOException {
        this.totalBytes = totalBytes;
        this.bytesRead = 0;
        if (!destDir.isDirectory() && !destDir.mkdirs()) {
            throw new IOException("无法创建解压目录: " + destDir);
        }
        InputStream raw = new BufferedInputStream(new FileInputStream(archive), 64 * 1024);
        CountingInputStream counting = new CountingInputStream(raw);
        GZIPInputStream gz = new GZIPInputStream(counting, 64 * 1024);
        BufferedInputStream in = new BufferedInputStream(gz, 64 * 1024);
        try {
            extractStream(in, counting);
        } finally {
            closeQuietly(in);
        }
    }

    private void extractStream(BufferedInputStream in, CountingInputStream counting)
            throws IOException {
        byte[] header = new byte[BLOCK];
        String longName = null;
        String longLink = null;

        while (true) {
            int read = readBlock(in, header);
            if (read < 0) {
                break;                    // 流结束
            }
            if (read == 0) {
                // 连续的全零块表示归档结束；单个全零块也按结束处理，避免死循环
                break;
            }
            if (isZeroBlock(header)) {
                break;
            }

            char type = (char) header[156];
            String name = parseName(header);
            long size = parseSize(header);
            int mode = parseMode(header);

            // GNU 长名/长链接：内容是一段以 NUL 结尾的字符串，紧跟下一个真实条目
            if (type == TYPE_GNU_LONGNAME) {
                longName = readLongString(in, size);
                continue;
            }
            if (type == TYPE_GNU_LONGLINK) {
                longLink = readLongString(in, size);
                continue;
            }
            if (type == TYPE_PAX_NEXT || type == TYPE_PAX_GLOBAL) {
                String pax = readLongString(in, size);
                String paxName = paxLookup(pax, "path");
                if (paxName != null) {
                    longName = paxName;
                }
                String paxLink = paxLookup(pax, "linkpath");
                if (paxLink != null) {
                    longLink = paxLink;
                }
                continue;
            }

            String effectiveName = longName != null ? longName : name;
            String effectiveLink = longLink != null ? longLink : parseLinkName(header);
            longName = null;
            longLink = null;

            // 跳过绝对路径和 .. 逃逸，防止解到目标目录之外
            String safeName = sanitize(effectiveName);
            if (safeName == null || safeName.isEmpty()) {
                skipFully(in, paddedSize(size));
                continue;
            }
            File target = new File(destDir, safeName);
            ensureParent(target);

            try {
                switch (type) {
                    case TYPE_DIR:
                        if (!target.isDirectory() && !target.mkdirs() && !target.isDirectory()) {
                            throw new IOException("无法创建目录: " + target);
                        }
                        break;
                    case TYPE_SYMLINK:
                        if (effectiveLink != null && !effectiveLink.isEmpty()) {
                            createSymlink(target, effectiveLink);
                        }
                        break;
                    case TYPE_HARDLINK:
                        // 硬链接在 Android 内部存储上常因跨目录/权限失败，
                        // 退化成内容复制更稳；失败就跳过（rootfs 里只有 1 个）。
                        createHardlink(target, effectiveLink);
                        break;
                    case TYPE_FILE:
                    case TYPE_FILE_OLD:
                    default:
                        writeFile(in, target, size, mode);
                        continue;   // writeFile 已消费数据
                }
            } catch (IOException e) {
                // 单个条目失败不应让整个解压崩掉；记录后继续，
                // 最终由 AssetInstaller 的内容校验决定是否可用。
                skipFully(in, paddedSize(size));
            }
            skipFully(in, paddedSize(size));
            report(counting);
        }
    }

    // ------------------------------------------------------------------ 条目处理

    private void writeFile(BufferedInputStream in, File target, long size, int mode)
            throws IOException {
        ensureParent(target);
        OutputStream out = new BufferedOutputStream(new FileOutputStream(target), 64 * 1024);
        try {
            long remaining = size;
            byte[] buf = new byte[64 * 1024];
            while (remaining > 0) {
                int want = (int) Math.min(buf.length, remaining);
                int n = in.read(buf, 0, want);
                if (n < 0) {
                    throw new IOException("tar 数据提前结束: " + target);
                }
                out.write(buf, 0, n);
                remaining -= n;
            }
        } finally {
            closeQuietly(out);
        }
        long padding = paddedSize(size) - size;
        if (padding > 0) {
            skipFully(in, padding);
        }
        applyMode(target, mode);
    }

    /**
     * 创建符号链接。Android 的 {@code java.nio.file.Files.createSymbolicLink} 从 API 26
     * 起可用；低版本回退到 Runtime.exec("ln -s")。
     */
    private void createSymlink(File link, String target) throws IOException {
        //noinspection ResultOfMethodCallIgnored
        link.delete();
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            try {
                java.nio.file.Files.createSymbolicLink(link.toPath(),
                        java.nio.file.Paths.get(target));
                return;
            } catch (Exception ignored) {
                // 落到下面的 ln 回退
            }
        }
        runLn(new String[]{"ln", "-s", target, link.getAbsolutePath()});
    }

    private void createHardlink(File link, String target) throws IOException {
        if (target == null || target.isEmpty()) {
            return;
        }
        //noinspection ResultOfMethodCallIgnored
        link.delete();
        String safeTarget = sanitize(target);
        if (safeTarget == null) {
            return;
        }
        File source = new File(destDir, safeTarget);
        if (source.isFile()) {
            copyFile(source, link);
            return;
        }
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            try {
                java.nio.file.Files.createLink(link.toPath(), source.toPath());
                return;
            } catch (Exception ignored) {
                // 回退到 ln
            }
        }
        runLn(new String[]{"ln", source.getAbsolutePath(), link.getAbsolutePath()});
    }

    private void runLn(String[] cmd) throws IOException {
        Process p = null;
        try {
            p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            p.waitFor();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("创建链接被中断", e);
        } finally {
            if (p != null) {
                p.destroy();
            }
        }
    }

    private static void copyFile(File source, File target) throws IOException {
        InputStream in = new BufferedInputStream(new FileInputStream(source), 64 * 1024);
        OutputStream out = new BufferedOutputStream(new FileOutputStream(target), 64 * 1024);
        try {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
            }
        } finally {
            closeQuietly(in);
            closeQuietly(out);
        }
    }

    private static void applyMode(File file, int mode) {
        // 只关心可执行位：所有权在 Android 上没有意义
        boolean executable = (mode & 0x49) != 0;   // 0111 的任意一位
        //noinspection ResultOfMethodCallIgnored
        file.setExecutable(executable, false);
    }

    // ------------------------------------------------------------------ tar 解析

    /** 读满一个 512 字节块；流干净结束返回 -1，读不满返回 -1 并视为结束。 */
    private static int readBlock(InputStream in, byte[] header) throws IOException {
        int offset = 0;
        while (offset < BLOCK) {
            int n = in.read(header, offset, BLOCK - offset);
            if (n < 0) {
                return offset == 0 ? -1 : -1;
            }
            offset += n;
        }
        return BLOCK;
    }

    private static boolean isZeroBlock(byte[] block) {
        for (byte b : block) {
            if (b != 0) {
                return false;
            }
        }
        return true;
    }

    private static String parseName(byte[] header) {
        return readCString(header, 0, 100);
    }

    private static String parseLinkName(byte[] header) {
        return readCString(header, 157, 100);
    }

    /** 尺寸是 11 位八进制（older tar 可能是 base-256，这里只处理八进制）。 */
    private static long parseSize(byte[] header) {
        // 高位若被置为 0x80 表示 base-256 编码，本项目的包里没有这种条目
        return parseOctal(header, 124, 12);
    }

    private static int parseMode(byte[] header) {
        return (int) parseOctal(header, 100, 8);
    }

    private static long parseOctal(byte[] buf, int offset, int length) {
        long value = 0;
        int end = offset + length;
        int i = offset;
        // 跳过前导空格/NUL
        while (i < end && (buf[i] == ' ' || buf[i] == 0)) {
            i++;
        }
        for (; i < end; i++) {
            byte b = buf[i];
            if (b == 0 || b == ' ') {
                break;
            }
            if (b < '0' || b > '7') {
                break;
            }
            value = value * 8 + (b - '0');
        }
        return value;
    }

    private static String readCString(byte[] buf, int offset, int length) {
        int end = offset;
        int limit = offset + length;
        while (end < limit && buf[end] != 0) {
            end++;
        }
        if (end == offset) {
            return "";
        }
        return new String(buf, offset, end - offset, java.nio.charset.StandardCharsets.UTF_8);
    }

    /** 读 GNU 长名/PAX 载荷（占 size 字节 + 填充），返回去掉尾部 NUL 的字符串。 */
    private String readLongString(InputStream in, long size) throws IOException {
        int len = (int) Math.min(size, 1024 * 1024);   // 防御异常巨型头
        ByteArrayOutputStream bos = new ByteArrayOutputStream(len);
        byte[] buf = new byte[64 * 1024];
        long remaining = size;
        long consumed = 0;
        while (remaining > 0) {
            int want = (int) Math.min(buf.length, remaining);
            int n = in.read(buf, 0, want);
            if (n < 0) {
                break;
            }
            if (consumed < len) {
                int take = (int) Math.min(n, len - consumed);
                bos.write(buf, 0, take);
                consumed += take;
            }
            remaining -= n;
        }
        long padding = paddedSize(size) - size;
        if (padding > 0) {
            skipFully(in, padding);
        }
        String text = new String(bos.toByteArray(), java.nio.charset.StandardCharsets.UTF_8);
        int nul = text.indexOf('\0');
        return nul >= 0 ? text.substring(0, nul) : text;
    }

    /** 从 PAX 记录里取某个键；格式为 "len key=value\n"。 */
    private static String paxLookup(String pax, String key) {
        if (pax == null || pax.isEmpty()) {
            return null;
        }
        String prefix = key + "=";
        int index = 0;
        while (index < pax.length()) {
            int space = pax.indexOf(' ', index);
            if (space < 0) {
                return null;
            }
            int length;
            try {
                length = Integer.parseInt(pax.substring(index, space).trim());
            } catch (NumberFormatException e) {
                return null;
            }
            if (length <= 0 || index + length > pax.length()) {
                return null;
            }
            String record = pax.substring(space + 1, index + length);
            if (record.startsWith(prefix)) {
                String value = record.substring(prefix.length());
                return value.endsWith("\n") ? value.substring(0, value.length() - 1) : value;
            }
            index += length;
        }
        return null;
    }

    // ------------------------------------------------------------------ 工具

    private static long paddedSize(long size) {
        long rem = size % BLOCK;
        return rem == 0 ? size : size + (BLOCK - rem);
    }

    private static void skipFully(InputStream in, long count) throws IOException {
        long remaining = count;
        byte[] buf = new byte[8192];
        while (remaining > 0) {
            int want = (int) Math.min(buf.length, remaining);
            int n = in.read(buf, 0, want);
            if (n < 0) {
                return;
            }
            remaining -= n;
        }
    }

    /**
     * 规范化条目路径：去掉前导 "./" 和 "/"，拒绝任何 ".." 段。
     * 返回 null 表示该条目应被跳过。
     */
    static String sanitize(String name) {
        if (name == null) {
            return null;
        }
        String value = name.replace('\\', '/');
        while (value.startsWith("./")) {
            value = value.substring(2);
        }
        while (value.startsWith("/")) {
            value = value.substring(1);
        }
        if (value.isEmpty() || ".".equals(value)) {
            return null;
        }
        String[] parts = value.split("/");
        StringBuilder out = new StringBuilder();
        for (String part : parts) {
            if (part.isEmpty() || ".".equals(part)) {
                continue;
            }
            if ("..".equals(part)) {
                return null;            // 拒绝路径逃逸
            }
            if (out.length() > 0) {
                out.append('/');
            }
            out.append(part);
        }
        return out.length() == 0 ? null : out.toString();
    }

    private static void ensureParent(File file) throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()
                && !parent.isDirectory()) {
            throw new IOException("无法创建目录: " + parent);
        }
    }

    private void report(CountingInputStream counting) {
        if (progress == null || totalBytes <= 0) {
            return;
        }
        int percent = (int) Math.min(100, counting.count * 100 / totalBytes);
        progress.onProgress(percent);
    }

    private static void closeQuietly(java.io.Closeable c) {
        if (c != null) {
            try {
                c.close();
            } catch (IOException ignored) {
            }
        }
    }

    /** 记录已读取字节数，用于进度。 */
    private static final class CountingInputStream extends InputStream {
        private final InputStream inner;
        long count;

        CountingInputStream(InputStream inner) {
            this.inner = inner;
        }

        @Override
        public int read() throws IOException {
            int b = inner.read();
            if (b >= 0) {
                count++;
            }
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            int n = inner.read(b, off, len);
            if (n > 0) {
                count += n;
            }
            return n;
        }

        @Override
        public void close() throws IOException {
            inner.close();
        }
    }
}
