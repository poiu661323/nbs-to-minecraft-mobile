package com.nbs2droid;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedWriter;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 转换任务的进度/日志状态，供 JS 通过 Native.progress() 轮询。
 *
 * 所有可写入口都是 synchronized 的；logs 是"自上次读取以来新增"的增量，
 * 由 {@link #snapshotAndDrain()} 取走后清空，避免 JS 侧重复追加。
 */
public final class ProgressState {

    public static final int MAX_PENDING_LOGS = 2000;

    /** 已完成事件的输出（引擎原始路径、实际导出路径、大小、方块数）。 */
    public static final class Result {
        public final String file;
        public final long size;
        public final int blocks;
        public final String error;

        Result(String file, long size, int blocks, String error) {
            this.file = file;
            this.size = size;
            this.blocks = blocks;
            this.error = error;
        }
    }

    private boolean running;
    private boolean finished;
    private int value;
    private String message = "";
    private final List<String> pendingLogs = new ArrayList<String>();

    /**
     * 持久化日志文件。转换出问题时用户往往已经关掉日志页或杀了进程，
     * 只在内存里留日志等于没有——所以每一行同时追加到文件。
     * 文件位置：filesDir/logs/last-convert.log，覆盖式，只保留最近一次。
     */
    private File logFile;
    private BufferedWriter logWriter;

    /** 由 AppPaths 在构造后注入；为 null 时退化为纯内存日志。 */
    public synchronized void attachLogFile(File file) {
        closeLogWriter();
        logFile = file;
        if (file == null) {
            return;
        }
        try {
            File dir = file.getParentFile();
            if (dir != null && !dir.isDirectory()) {
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
            }
            logWriter = new BufferedWriter(new OutputStreamWriter(
                    new FileOutputStream(file, false), "UTF-8"));
            String stamp = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US)
                    .format(new Date());
            logWriter.write("=== NBS2Droid 转换日志 " + stamp + " ===\n");
            logWriter.flush();
        } catch (Throwable ignored) {
            logWriter = null;
        }
    }

    /** 返回日志文件路径；没有启用时返回 null。 */
    public synchronized String logFilePath() {
        return logFile == null ? null : logFile.getAbsolutePath();
    }

    private void writeToFile(String line) {
        if (logWriter == null) {
            return;
        }
        try {
            logWriter.write(line);
            logWriter.write('\n');
            logWriter.flush();
        } catch (Throwable ignored) {
            // 磁盘写满等情况下不影响转换本身
        }
    }

    private void closeLogWriter() {
        if (logWriter != null) {
            try {
                logWriter.flush();
                logWriter.close();
            } catch (Throwable ignored) {
            }
            logWriter = null;
        }
    }
    private String file;
    private long size;
    private int blocks;
    private String error;

    public synchronized void start() {
        running = true;
        finished = false;
        value = 0;
        message = "";
        pendingLogs.clear();
        file = null;
        size = 0L;
        blocks = 0;
        error = null;
    }

    public synchronized boolean isRunning() {
        return running;
    }

    public synchronized void setValue(int percent) {
        if (percent < 0) {
            percent = 0;
        }
        if (percent > 100) {
            percent = 100;
        }
        if (percent > value) {
            value = percent;
        }
    }

    public synchronized void log(String line) {
        if (line == null) {
            return;
        }
        String trimmed = line.trim();
        if (trimmed.length() == 0) {
            return;
        }
        message = trimmed;
        pendingLogs.add(trimmed);
        writeToFile(trimmed);
        if (pendingLogs.size() > MAX_PENDING_LOGS) {
            pendingLogs.remove(0);
        }
    }

    public synchronized void done(String exportedFile, long fileSize, int blockCount) {
        running = false;
        finished = true;
        value = 100;
        file = exportedFile;
        size = fileSize;
        blocks = blockCount;
        error = null;
        message = "转换完成";
        pendingLogs.add(message);
    }

    public synchronized void fail(String reason) {
        running = false;
        finished = true;
        error = reason == null || reason.trim().length() == 0 ? "未知错误" : reason.trim();
        message = error;
        pendingLogs.add(error);
    }

    public synchronized Result resultOrNull() {
        if (!finished || error != null) {
            return null;
        }
        return new Result(file, size, blocks, null);
    }

    /**
     * 生成一次 progress() 响应并清空增量日志。
     */
    public synchronized JSONObject snapshotAndDrain() {
        JSONObject out = new JSONObject();
        try {
            out.put("running", running);
            out.put("value", value);
            out.put("message", message);
            JSONArray logs = new JSONArray();
            for (String line : pendingLogs) {
                logs.put(line);
            }
            out.put("logs", logs);
            if (file != null) {
                out.put("file", file);
            }
            if (size > 0L) {
                out.put("size", size);
            }
            if (blocks > 0) {
                out.put("blocks", blocks);
            }
            if (error != null) {
                out.put("error", error);
            }
        } catch (Throwable ignored) {
            // JSONObject.put 在非空 key 下不会抛异常，这里只是兜底
        }
        pendingLogs.clear();
        return out;
    }
}
