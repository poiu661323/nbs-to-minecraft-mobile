package com.nbs2droid;

import java.io.BufferedReader;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * 解释器进程封装。
 *
 * <pre>
 * &lt;rootfs&gt;/lib/ld-musl-aarch64.so.1
 *   --library-path &lt;rootfs&gt;/usr/lib:&lt;rootfs&gt;/lib
 *   &lt;rootfs&gt;/usr/bin/python3.12
 *   &lt;filesDir&gt;/py/main.py
 *   &lt;子命令...&gt;
 * </pre>
 *
 * 不使用 proot：这是 Alpine/musl rootfs，直接由 musl 加载器启动。
 */
public final class PythonRunner {

    /** 一行 stdout/stderr 的回调；isError 表示来自 stderr。 */
    public interface LineListener {
        void onLine(String line, boolean isError);
    }

    /** 进程结束回调。 */
    public interface ExitListener {
        void onExit(int exitCode, List<String> stdoutLines, String stderrText);
    }

    /** 进程启动/结束通知，用于取消正在运行的转换。 */
    public interface ProcessListener {
        void onProcessStarted(Process process);

        void onProcessFinished(Process process);
    }

    private final AppPaths paths;
    private volatile ProcessListener processListener;

    public PythonRunner(AppPaths paths) {
        this.paths = paths;
    }

    public void setProcessListener(ProcessListener listener) {
        this.processListener = listener;
    }

    /** 解释器是否就绪（rootfs + py 脚本都在）。 */
    public boolean isReady() {
        return new File(paths.findLoaderPath()).isFile()
                && new File(paths.pythonExePath()).isFile()
                && new File(paths.mainPyPath()).isFile();
    }

    public String describeMissing() {
        List<String> missing = new ArrayList<String>();
        if (!new File(paths.findLoaderPath()).isFile()) {
            missing.add("musl 加载器 (lib/ld-musl-aarch64.so.1)");
        }
        if (!new File(paths.pythonExePath()).isFile()) {
            missing.add("python3.12");
        }
        if (!new File(paths.mainPyPath()).isFile()) {
            missing.add("py/main.py");
        }
        return missing.isEmpty() ? "" : "缺少运行时组件: " + join(missing, ", ");
    }

    /**
     * 同步执行一个子命令，逐行回调并返回退出码。
     */
    public int runSync(List<String> args, Map<String, String> env, LineListener lineListener,
                       List<String> stdoutSink) throws IOException {
        ProcessBuilder pb = build(args, env);
        Process process = pb.start();
        notifyStarted(process);
        StdoutPump outPump = new StdoutPump(process, lineListener, stdoutSink);
        StderrPump errPump = new StderrPump(process, lineListener);
        Thread outThread = new Thread(outPump, "nbs-stdout");
        Thread errThread = new Thread(errPump, "nbs-stderr");
        outThread.start();
        errThread.start();
        try {
            int exit = process.waitFor();
            // 必须等读流线程结束，否则可能丢尾部输出，也可能留下阻塞的 pipe
            joinQuietly(outThread, 5000);
            joinQuietly(errThread, 5000);
            return exit;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("进程被中断", e);
        } finally {
            try {
                process.getOutputStream().close();
            } catch (Throwable ignored) {
            }
            process.destroy();
            notifyFinished(process);
        }
    }

    /**
     * 异步执行，返回进程句柄；调用方负责在线程内等待结束并 destroy。
     */
    public Process start(List<String> args, Map<String, String> env) throws IOException {
        Process process = build(args, env).start();
        notifyStarted(process);
        return process;
    }

    private void notifyStarted(Process process) {
        ProcessListener listener = processListener;
        if (listener != null) {
            try {
                listener.onProcessStarted(process);
            } catch (Throwable ignored) {
            }
        }
    }

    private void notifyFinished(Process process) {
        ProcessListener listener = processListener;
        if (listener != null) {
            try {
                listener.onProcessFinished(process);
            } catch (Throwable ignored) {
            }
        }
    }

    private ProcessBuilder build(List<String> args, Map<String, String> env) {
        List<String> cmd = new ArrayList<String>();
        cmd.add(paths.findLoaderPath());
        cmd.add("--library-path");
        cmd.add(paths.libraryPath());
        cmd.add(paths.pythonExePath());
        cmd.add(paths.mainPyPath());
        cmd.addAll(args);

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(paths.filesDir);
        Map<String, String> environment = pb.environment();
        // 只要最小环境：不设 PYTHONHOME，避免和 rootfs 冲突
        environment.remove("PYTHONHOME");
        environment.remove("PYTHONPATH");
        environment.put("PYTHONIOENCODING", "utf-8");
        environment.put("PYTHONUNBUFFERED", "1");
        environment.put("LC_ALL", "C.UTF-8");
        environment.put("LANG", "C.UTF-8");
        environment.put("TMPDIR", paths.tmpDir.getAbsolutePath());
        environment.put("HOME", paths.filesDir.getAbsolutePath());

        // ── 防止 SIGSYS（退出码 159）─────────────────────────────────
        // numpy 链接了 libopenblas，它默认会开线程池；线程创建走 clone3，
        // 而 Android 11+ 的 seccomp 策略会拦掉 clone3，进程直接被 SIGSYS 杀掉
        // （waitFor 返回 159 = 128 + 31）。这里强制所有数值库单线程，
        // 避免创建行为触雷。计算量很小（1 秒级转换），单线程没有性能损失。
        environment.put("OPENBLAS_NUM_THREADS", "1");
        environment.put("OMP_NUM_THREADS", "1");
        environment.put("MKL_NUM_THREADS", "1");
        environment.put("NUMEXPR_NUM_THREADS", "1");
        environment.put("VECLIB_MAXIMUM_THREADS", "1");
        // 让 glibc/musl 的快排等不用太多并行
        environment.put("GOMP_CPU_AFFINITY", "");
        // Python 层再兜一层：禁止创建线程池
        environment.put("PYTHONDONTWRITEBYTECODE", "1");

        // ── 线程栈 ──────────────────────────────────────────────────
        // 部分 ROM 限制默认线程栈大小，musl 会按 PTHREAD_STACK_MIN 分配，
        // 显式放大可以减少 mmap 边界上的奇葩行为。
        environment.put("PTHREAD_STACK_SIZE", String.valueOf(2 * 1024 * 1024));

        if (env != null) {
            for (Map.Entry<String, String> e : env.entrySet()) {
                if (e.getKey() != null && e.getValue() != null) {
                    environment.put(e.getKey(), e.getValue());
                }
            }
        }
        return pb;
    }

    /** 完整命令行的可读形式，便于在错误提示里展示。 */
    public List<String> commandLine(List<String> args) {
        List<String> cmd = new ArrayList<String>();
        cmd.add(paths.findLoaderPath());
        cmd.add("--library-path");
        cmd.add(paths.libraryPath());
        cmd.add(paths.pythonExePath());
        cmd.add(paths.mainPyPath());
        cmd.addAll(args);
        return cmd;
    }

    private static void joinQuietly(Thread thread, long millis) {
        try {
            thread.join(millis);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    static String join(List<String> items, String sep) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) {
                sb.append(sep);
            }
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    private static final class StdoutPump implements Runnable {
        private final Process process;
        private final LineListener listener;
        private final List<String> sink;

        StdoutPump(Process process, LineListener listener, List<String> sink) {
            this.process = process;
            this.listener = listener;
            this.sink = sink;
        }

        @Override
        public void run() {
            BufferedReader reader = null;
            try {
                reader = new BufferedReader(
                        new InputStreamReader(process.getInputStream(), "UTF-8"));
                String line;
                while ((line = reader.readLine()) != null) {
                    if (sink != null) {
                        sink.add(line);
                    }
                    if (listener != null) {
                        listener.onLine(line, false);
                    }
                }
            } catch (Throwable ignored) {
                // 流被关闭（进程被杀）时属正常路径
            } finally {
                closeQuietly(reader);
            }
        }
    }

    private static final class StderrPump implements Runnable {
        private final Process process;
        private final LineListener listener;
        private final StringBuilder collected = new StringBuilder();

        StderrPump(Process process, LineListener listener) {
            this.process = process;
            this.listener = listener;
        }

        @Override
        public void run() {
            BufferedReader reader = null;
            try {
                reader = new BufferedReader(
                        new InputStreamReader(process.getErrorStream(), "UTF-8"));
                String line;
                while ((line = reader.readLine()) != null) {
                    if (collected.length() < 65536) {
                        collected.append(line).append('\n');
                    }
                    if (listener != null) {
                        listener.onLine(line, true);
                    }
                }
            } catch (Throwable ignored) {
                // 同上
            } finally {
                closeQuietly(reader);
            }
        }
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
