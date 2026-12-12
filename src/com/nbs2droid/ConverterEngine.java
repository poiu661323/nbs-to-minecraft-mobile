package com.nbs2droid;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * 转换业务编排：inspect / convert / 默认配置 / 默认项目 / 项目规整。
 * 不直接接触 Android UI；由 NativeBridge 在后台线程调用。
 *
 * <p>项目（轨道布局）与乐器映射现在是两份独立数据：
 * 项目内容可能只存在于界面内存里，所以 convert 接收的是 JSON 字符串，
 * 由这里写到 {@code tmp/project.json} / {@code tmp/instruments.json} 再交给引擎。
 */
public final class ConverterEngine {

    public static final String MODE_SCHEMATIC = "schematic";
    public static final String MODE_MCFUNCTION = "mcfunction";

    /** 与 nbs2save.core.constants._RELEASES 顺序保持一致，最新在前。 */
    /** 兜底版本表；实际以引擎 versions 子命令为准（见 {@link #versions()}）。 */
    public static final List<String> FALLBACK_VERSIONS = Collections.unmodifiableList(Arrays.asList(
"JE_26_3", "JE_26_2", "JE_26_1_2", "JE_1_21_11",
            "JE_1_21_10", "JE_1_21_9", "JE_1_21_8", "JE_1_21_6",
            "JE_1_21_5", "JE_1_21_4", "JE_1_21_3", "JE_1_21_2",
            "JE_1_21_1", "JE_1_21", "JE_1_20_6", "JE_1_20_5",
            "JE_1_20_4", "JE_1_20_3", "JE_1_20_2", "JE_1_20_1",
            "JE_1_20", "JE_1_19_4", "JE_1_19_3", "JE_1_19_2",
            "JE_1_19_1", "JE_1_19", "JE_1_18_2", "JE_1_18_1",
            "JE_1_18", "JE_1_17_1", "JE_1_17", "JE_1_16_5",
            "JE_1_16_4", "JE_1_16_3", "JE_1_16_2", "JE_1_16_1",
            "JE_1_16", "JE_1_15_2", "JE_1_15_1", "JE_1_15",
            "JE_1_14_4", "JE_1_14_3", "JE_1_14_2", "JE_1_14_1",
            "JE_1_14", "JE_1_13_2", "JE_1_13_1", "JE_1_13",
            "JE_1_12_2", "JE_1_12_1", "JE_1_12", "JE_1_11_2",
            "JE_1_11_1", "JE_1_11", "JE_1_10_2", "JE_1_10_1",
            "JE_1_10", "JE_1_9_4", "JE_1_9_3", "JE_1_9_2",
            "JE_1_9_1", "JE_1_9", "JE_1_8_9", "JE_1_7_10",
            "JE_1_6_4", "JE_1_5_2", "JE_1_4_7", "JE_1_3_2",
            "JE_1_2_5", "JE_1_1", "JE_1_0"
    ));

    public static final String DEFAULT_VERSION = "JE_1_20_6";

    private final AppPaths paths;
    private final PythonRunner runner;
    private final Context appContext;

    public ConverterEngine(Context context, AppPaths paths) {
        this.appContext = context == null ? null : context.getApplicationContext();
        this.paths = paths;
        this.runner = new PythonRunner(paths);
    }

    public PythonRunner runner() {
        return runner;
    }

    /** 引擎上报的版本表缓存；null 表示还没问过引擎。 */
    private volatile List<String> engineVersions;

    /**
     * 版本列表以引擎的 {@code versions} 子命令为准，这样引擎升级后界面自动跟上。
     * 只有运行时没就绪或解析失败时才退回 {@link #FALLBACK_VERSIONS}。
     */
    public List<String> versions() {
        List<String> cached = engineVersions;
        if (cached != null) {
            return cached;
        }
        List<String> fromEngine = readEngineVersions();
        if (fromEngine != null) {
            engineVersions = fromEngine;
            return fromEngine;
        }
        return FALLBACK_VERSIONS;
    }

    /** 真去跑一次 versions 子命令；拿不到就返回 null。 */
    private List<String> readEngineVersions() {
        if (!runner.isReady()) {
            return null;
        }
        List<String> out = new ArrayList<String>();
        try {
            int exit = runner.runSync(Collections.singletonList("versions"), null,
                    new PythonRunner.LineListener() {
                        @Override
                        public void onLine(String line, boolean isError) {
                        }
                    }, out);
            if (exit != 0) {
                return null;
            }
            String json = lastJsonLine(out);
            if (json == null) {
                return null;
            }
            JSONArray array = new JSONObject(json).optJSONArray("versions");
            if (array == null || array.length() == 0) {
                return null;
            }
            List<String> list = new ArrayList<String>();
            for (int i = 0; i < array.length(); i++) {
                String name = array.optString(i, "").trim();
                if (name.length() > 0) {
                    list.add(name);
                }
            }
            return list.isEmpty() ? null : Collections.unmodifiableList(list);
        } catch (Throwable e) {
            return null;
        }
    }

    // ------------------------------------------------------------------
    // inspect
    // ------------------------------------------------------------------

    /** 同步执行 inspect，返回引擎给的单行 JSON（或构造好的错误 JSON）。 */
    public String inspect(String nbsPath) {
        return inspect(nbsPath, false);
    }

    /**
     * inspect 的完整版。
     *
     * @param withNotes true 时附带全部音符（整首试听用）。
     *                  音符多时 JSON 会很大，只在需要试听时打开。
     */
    public String inspect(String nbsPath, boolean withNotes) {
        if (!runner.isReady()) {
            return error("运行时未就绪: " + runner.describeMissing());
        }
        File nbs = new File(nbsPath);
        if (!nbs.isFile()) {
            return error("NBS 文件不存在: " + nbsPath);
        }
        List<String> args = new ArrayList<String>();
        args.add("inspect");
        args.add("--nbs");
        args.add(nbs.getAbsolutePath());
        if (withNotes) {
            args.add("--with-notes");
        }

        List<String> stdout = new ArrayList<String>();
        final StringBuilder stderr = new StringBuilder();
        try {
            int exit = runner.runSync(args, null, new PythonRunner.LineListener() {
                @Override
                public void onLine(String line, boolean isError) {
                    if (isError && stderr.length() < 8192) {
                        stderr.append(line).append('\n');
                    }
                }
            }, stdout);
            String lastJson = lastJsonLine(stdout);
            if (lastJson != null) {
                return lastJson;
            }
            String tail = stderr.length() > 0 ? stderr.toString().trim() : "退出码 " + exit;
            return error("inspect 失败: " + tail);
        } catch (Throwable e) {
            return error("inspect 异常: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // convert
    // ------------------------------------------------------------------

    public static final class ConvertRequest {
        public final File nbs;
        public final String outBasePath;
        public final String mode;
        public final String version;
        public final File projectFile;
        public final File instrumentsFile;

        ConvertRequest(File nbs, String outBasePath, String mode, String version,
                       File projectFile, File instrumentsFile) {
            this.nbs = nbs;
            this.outBasePath = outBasePath;
            this.mode = mode;
            this.version = version;
            this.projectFile = projectFile;
            this.instrumentsFile = instrumentsFile;
        }
    }

    /**
     * 解析 opts JSON 为请求对象。失败时抛 IllegalArgumentException（信息面向用户）。
     *
     * <p>opts 结构：
     * <pre>
     * {nbs, projectJson, instrumentsJson, outName, mode, version}
     * </pre>
     * projectJson / instrumentsJson 是 JSON **内容**（可能还没落盘）；为空时回退到
     * 磁盘上的 current.json / instruments.json。mode / version 允许为空，此时由
     * 引擎从项目 app_config 里取。
     */
    public ConvertRequest parseConvertOptions(JSONObject opts) throws IOException {
        String nbsPath = opts.optString("nbs", "").trim();
        if (nbsPath.length() == 0) {
            throw new IllegalArgumentException("缺少 nbs 路径");
        }
        File nbs = new File(nbsPath);
        if (!nbs.isFile()) {
            throw new IllegalArgumentException("NBS 文件不存在: " + nbsPath);
        }

        String mode = opts.optString("mode", "").trim();
        if (mode.length() > 0
                && !MODE_SCHEMATIC.equals(mode) && !MODE_MCFUNCTION.equals(mode)) {
            throw new IllegalArgumentException("不支持的输出格式: " + mode);
        }

        String version = opts.optString("version", "").trim();
        if (version.length() > 0 && !versions().contains(version)) {
            throw new IllegalArgumentException("不支持的版本: " + version);
        }

        String outName = sanitizeOutName(opts.optString("outName", "").trim(), nbs);
        String base = new File(paths.outDir, outName).getAbsolutePath();

        File projectFile = writeTemp(opts.optString("projectJson", "").trim(),
                paths.tmpProjectFile(), paths.projectFile());
        File instrumentsFile = writeTemp(opts.optString("instrumentsJson", "").trim(),
                paths.tmpInstrumentsFile(), paths.instrumentsFile());

        return new ConvertRequest(nbs, base, mode, version, projectFile, instrumentsFile);
    }

    /**
     * 把内联 JSON 写到 tmp 文件；内容为空时回退到已落盘的文件。
     * 回退文件也不存在时抛错，避免引擎静默用默认值。
     */
    private static File writeTemp(String json, File tmp, File fallback) throws IOException {
        if (json != null && json.length() > 0) {
            try {
                new JSONObject(json); // 语法校验，坏 JSON 直接报错
            } catch (org.json.JSONException e) {
                throw new IllegalArgumentException("项目/乐器配置不是合法 JSON: " + describe(e));
            }
            writeText(tmp, json);
            return tmp;
        }
        if (fallback != null && fallback.isFile()) {
            return fallback;
        }
        throw new IllegalArgumentException("缺少项目配置，且没有已保存的项目文件");
    }

    /** 清洗输出名：去扩展名、去路径分隔符和非法字符。 */
    public static String sanitizeOutName(String raw, File nbs) {
        String name = raw == null ? "" : raw.trim();
        if (name.length() == 0) {
            name = nbs.getName();
            int dot = name.lastIndexOf('.');
            if (dot > 0) {
                name = name.substring(0, dot);
            }
        }
        // 去掉用户可能带上的扩展名，扩展名由引擎决定
        String lower = name.toLowerCase();
        for (String ext : new String[]{".schem", ".schematic", ".litematic", ".mcfunction", ".nbs"}) {
            if (lower.endsWith(ext)) {
                name = name.substring(0, name.length() - ext.length());
                break;
            }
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
            clean = "output";
        }
        if (clean.length() > 80) {
            clean = clean.substring(0, 80);
        }
        return clean;
    }

    /**
     * 后台线程执行 convert。逐行解析 stdout JSON 事件写入 progress。
     * 返回最终 Result 对象（失败信息在 progress 里也能拿到）。
     */
    public ProgressState.Result runConvert(ConvertRequest req, ProgressState progress) {
        List<String> args = new ArrayList<String>();
        args.add("convert");
        args.add("--nbs");
        args.add(req.nbs.getAbsolutePath());
        args.add("--project");
        args.add(req.projectFile.getAbsolutePath());
        args.add("--instruments");
        args.add(req.instrumentsFile.getAbsolutePath());
        args.add("--out");
        args.add(req.outBasePath);
        if (req.mode != null && req.mode.length() > 0) {
            args.add("--mode");
            args.add(req.mode);
        }
        if (req.version != null && req.version.length() > 0) {
            args.add("--version");
            args.add(req.version);
        }

        progress.log("启动转换：" + req.nbs.getName() + " → " + new File(req.outBasePath).getName());
        // 诊断信息：出「没找到输出文件」这类问题时，这几行能直接定位是路径错了
        // 还是引擎真的没写文件。
        progress.log("[诊断] 输出基名: " + req.outBasePath);
        progress.log("[诊断] NBS: " + req.nbs.getAbsolutePath()
                + " (存在=" + req.nbs.isFile() + ", " + req.nbs.length() + " 字节)");
        progress.log("[诊断] 项目文件: " + req.projectFile.getAbsolutePath()
                + " (存在=" + req.projectFile.isFile() + ")");
        progress.log("[诊断] 乐器文件: " + req.instrumentsFile.getAbsolutePath()
                + " (存在=" + req.instrumentsFile.isFile() + ")");
        progress.log("[诊断] 输出目录: " + new File(req.outBasePath).getParent()
                + " (存在=" + new File(req.outBasePath).getParentFile().isDirectory() + ")");
        progress.log("模式 " + (req.mode == null || req.mode.length() == 0
                ? "(项目设置)" : req.mode)
                + "，版本 " + (req.version == null || req.version.length() == 0
                ? "(项目设置)" : req.version));

        final String[] engineFile = new String[]{null};
        final long[] engineSize = new long[]{0L};
        final int[] engineBlocks = new int[]{0};
        final String[] engineError = new String[]{null};
        // 记录引擎最后到达的阶段：进程被信号杀掉时不会有任何 JSON 输出，
        // 靠这个标记能判断是卡在 import 原生扩展、还是在生成方块的中途。
        final String[] lastStage = new String[]{null};

        List<String> stdout = new ArrayList<String>();
        try {
            int exit = runner.runSync(args, null, new PythonRunner.LineListener() {
                @Override
                public void onLine(String line, boolean isError) {
                    String stage = parseStage(line);
                    if (stage != null) {
                        lastStage[0] = stage;
                        progress.log("[引擎阶段] " + stage);
                        return;
                    }
                    handleEvent(line, isError, progress, engineFile, engineSize, engineBlocks, engineError);
                }
            }, stdout);

            if (engineError[0] != null) {
                progress.fail(engineError[0]);
                return null;
            }
            if (exit != 0) {
                String hint = describeExit(exit);
                String stageText = lastStage[0] == null
                        ? "引擎在启动阶段就被终止，没有任何输出"
                        : "最后到达阶段：" + lastStage[0];
                progress.fail("转换进程退出码 " + exit + "（" + hint + "）；" + stageText);
                return null;
            }
            String file = engineFile[0];
            if (file == null) {
                file = guessOutput(req);
            }
            File produced = file == null ? null : new File(file);
            if (produced == null || !produced.isFile()) {
                // 把引擎报告的路径和磁盘上实际存在的候选都列出来，
                // 下次再出这个问题就能一眼看出是路径不一致还是根本没写。
                progress.log("[诊断] 引擎报告的产物: " + (file == null ? "(null)" : file));
                File parent = new File(req.outBasePath).getParentFile();
                if (parent != null && parent.isDirectory()) {
                    String[] names = parent.list();
                    StringBuilder listing = new StringBuilder();
                    if (names != null) {
                        for (String name : names) {
                            if (listing.length() > 0) { listing.append(", "); }
                            listing.append(name);
                        }
                    }
                    progress.log("[诊断] 输出目录实际内容: "
                            + (listing.length() == 0 ? "(空)" : listing.toString()));
                } else {
                    progress.log("[诊断] 输出目录不存在: " + parent);
                }
                progress.log("[诊断] guessOutput 候选: " + req.outBasePath + ".schem");
                progress.fail("转换结束但没有找到输出文件");
                return null;
            }
            long size = produced.length();
            int blocks = engineBlocks[0];

            progress.log("[诊断] 引擎产物实际路径: " + produced.getAbsolutePath());
            progress.log("转换完成，输出 " + produced.getName() + " (" + size + " 字节)");
            String exported = Exporter.export(appContext, produced, progress);
            progress.done(exported == null ? produced.getAbsolutePath() : exported, size, blocks);
            return progress.resultOrNull();
        } catch (Throwable e) {
            progress.log("[诊断] 转换异常堆栈:");
            for (StackTraceElement element : e.getStackTrace()) {
                progress.log("    at " + element);
            }
            progress.fail("转换异常: " + describe(e));
            return null;
        }
    }

    /**
     * 从 stderr 里识别引擎的阶段标记（main.py 输出的 "[stage] xxx"）。
     * 引擎崩溃时这是唯一能说明"死在哪一步"的线索。
     */
    private static String parseStage(String line) {
        if (line == null) {
            return null;
        }
        String text = line.trim();
        int index = text.indexOf("[stage]");
        if (index < 0) {
            return null;
        }
        String value = text.substring(index + "[stage]".length()).trim();
        return value.isEmpty() ? null : value;
    }

    /**
     * 把退出码翻译成人话。
     * 128+n 表示进程被第 n 号信号杀死，Android 上最常见的是 31(SIGSYS，被 seccomp
     * 拦截) 和 9(SIGKILL，通常是内存超限被 OOM killer 干掉)。
     */
    private static String describeExit(int exit) {
        if (exit > 128 && exit < 160) {
            int sig = exit - 128;
            switch (sig) {
                case 31:
                    return "SIGSYS 系统调用被系统拦截，通常是原生库初始化问题";
                case 9:
                    return "SIGKILL 进程被强制结束，可能是内存不足";
                case 11:
                    return "SIGSEGV 段错误，原生库与设备不兼容";
                case 6:
                    return "SIGABRT 进程中止";
                case 15:
                    return "SIGTERM 进程被终止";
                default:
                    return "被信号 " + sig + " 终止";
            }
        }
        return "非正常退出";
    }

    private static void handleEvent(String line, boolean isError, ProgressState progress,
                                    String[] engineFile, long[] engineSize,
                                    int[] engineBlocks, String[] engineError) {
        String trimmed = line == null ? "" : line.trim();
        if (trimmed.length() == 0) {
            return;
        }
        if (trimmed.charAt(0) != '{') {
            // 非 JSON 输出（通常是 stderr 的 warning/traceback）直接当日志
            progress.log(trimmed);
            return;
        }
        try {
            JSONObject event = new JSONObject(trimmed);
            String type = event.optString("type", "");
            if ("progress".equals(type)) {
                progress.setValue(event.optInt("value", 0));
                return;
            }
            if ("log".equals(type)) {
                progress.log(event.optString("message", ""));
                return;
            }
            if ("done".equals(type)) {
                engineFile[0] = event.optString("file", null);
                engineSize[0] = event.optLong("size", 0L);
                engineBlocks[0] = event.optInt("blocks", 0);
                progress.setValue(99);
                progress.log("引擎完成，输出 " + (engineFile[0] == null ? "?" : engineFile[0]));
                return;
            }
            if ("error".equals(type)) {
                engineError[0] = event.optString("message", "引擎报错");
                progress.log("错误: " + engineError[0]);
                return;
            }
            // 未知事件：原样记录，方便调试
            progress.log(trimmed);
        } catch (Throwable e) {
            progress.log(trimmed);
        }
    }

    private String guessOutput(ConvertRequest req) {
        // 引擎产物后缀：schematic 模式落 .schem（mcschematic 要求），mcfunction 落 .mcfunction
        String[] candidates = MODE_MCFUNCTION.equals(req.mode)
                ? new String[]{".mcfunction"}
                : new String[]{".schem", ".schematic"};
        for (String ext : candidates) {
            File f = new File(req.outBasePath + ext);
            if (f.isFile()) {
                return f.getAbsolutePath();
            }
        }
        return null;
    }

    // ------------------------------------------------------------------
    // 默认配置 / 默认项目 / 项目规整（都走引擎，保证与桌面版一致）
    // ------------------------------------------------------------------

    /** 生成默认乐器配置到 filesDir/config/instruments.json。成功返回 null，失败返回错误信息。 */
    public String generateDefaultInstruments() {
        if (!runner.isReady()) {
            return "运行时未就绪: " + runner.describeMissing();
        }
        return runSimpleCommand(new String[]{"defaultconfig", "--out",
                paths.instrumentsFile().getAbsolutePath()}, "生成默认乐器配置");
    }

    /** 生成默认项目到 filesDir/project/current.json。成功返回 null。 */
    public String generateDefaultProject() {
        if (!runner.isReady()) {
            return "运行时未就绪: " + runner.describeMissing();
        }
        return runSimpleCommand(new String[]{"defaultproject", "--out",
                paths.projectFile().getAbsolutePath()}, "生成默认项目");
    }

    /** 把默认项目生成到指定文件（不覆盖 current.json），成功返回 null。 */
    public String generateDefaultProjectTo(File target) {
        if (!runner.isReady()) {
            return "运行时未就绪: " + runner.describeMissing();
        }
        return runSimpleCommand(new String[]{"defaultproject", "--out",
                target.getAbsolutePath()}, "生成默认项目");
    }

    // ------------------------------------------------------------------
    // 拓展音符盒 / 音色包
    // ------------------------------------------------------------------

    /** 读取引擎内置的 GM 乐器表（拓展音符盒用）；失败返回 null。 */
    public String extendedPresets(String version) {
        if (!runner.isReady()) {
            return null;
        }
        List<String> out = new ArrayList<String>();
        try {
            List<String> args = new ArrayList<String>();
            args.add("presets");
            if (version != null && version.trim().length() > 0) {
                args.add("--version");
                args.add(version.trim());
            }
            int exit = runner.runSync(args, null, new PythonRunner.LineListener() {
                @Override
                public void onLine(String line, boolean isError) {
                }
            }, out);
            return exit == 0 ? lastJsonLine(out) : null;
        } catch (Throwable e) {
            return null;
        }
    }

    /**
     * 导出音色清单到用户可见目录。
     *
     * <p>拓展音符盒模式写 GM 映射表 JSON，普通模式写乐器映射备份 JSON。
     * 返回 {@code {ok,file,name}} 或错误 JSON；永远不抛异常。
     */
    public String exportInstrumentPackage(String instrumentsJson, String version) {
        if (!runner.isReady()) {
            return error("运行时未就绪: " + runner.describeMissing());
        }
        File tmpInstruments = paths.tmpInstrumentsFile();
        try {
            writeText(tmpInstruments, instrumentsJson == null ? "{}" : instrumentsJson);
        } catch (Throwable e) {
            return error("写入音色配置失败: " + describe(e));
        }
        String name = "nbs2droid-instruments.json";
        File target = new File(paths.outDir, name);
        if (target.isFile() && !target.delete()) {
            return error("无法覆盖旧文件: " + target.getName());
        }
        List<String> args = new ArrayList<String>();
        args.add("exportinstruments");
        args.add("--instruments");
        args.add(tmpInstruments.getAbsolutePath());
        args.add("--out");
        args.add(target.getAbsolutePath());

        final StringBuilder stderr = new StringBuilder();
        int exit;
        try {
            exit = runner.runSync(args, null, new PythonRunner.LineListener() {
                @Override
                public void onLine(String line, boolean isError) {
                    if (isError && stderr.length() < 4096) {
                        stderr.append(line).append('\n');
                    }
                }
            }, new ArrayList<String>());
        } catch (Throwable e) {
            return error("导出异常: " + describe(e));
        }
        if (exit != 0 || !target.isFile()) {
            return error("导出失败" + (stderr.length() > 0 ? ": " + stderr.toString().trim() : ""));
        }
        String exported = Exporter.export(appContext, target, null);
        JSONObject ok = new JSONObject();
        try {
            ok.put("ok", true);
            ok.put("file", exported != null ? exported : target.getAbsolutePath());
            ok.put("name", target.getName());
        } catch (Throwable ignored) {
        }
        return ok.toString();
    }

    /** 把任意来源的项目文件规整成桌面版兼容格式；成功返回 null。 */
    public String normalizeProjectFile(File src, File dst) {
        if (!runner.isReady()) {
            return "运行时未就绪: " + runner.describeMissing();
        }
        return runSimpleCommand(new String[]{"normalizeproject",
                "--in", src.getAbsolutePath(),
                "--out", dst.getAbsolutePath()}, "规整项目文件");
    }

    /** 跑一个只输出单行 JSON 的简单子命令；退出码非 0 时返回错误信息。 */
    private String runSimpleCommand(String[] argv, String what) {
        List<String> args = new ArrayList<String>();
        Collections.addAll(args, argv);
        final StringBuilder stderr = new StringBuilder();
        try {
            int exit = runner.runSync(args, null, new PythonRunner.LineListener() {
                @Override
                public void onLine(String line, boolean isError) {
                    if (isError && stderr.length() < 8192) {
                        stderr.append(line).append('\n');
                    }
                }
            }, new ArrayList<String>());
            if (exit != 0) {
                return what + "失败（退出码 " + exit + "）"
                        + (stderr.length() > 0 ? ": " + stderr.toString().trim() : "");
            }
            return null;
        } catch (Throwable e) {
            return what + "异常: " + describe(e);
        }
    }

    // ------------------------------------------------------------------
    // 工具
    // ------------------------------------------------------------------

    static String lastJsonLine(List<String> lines) {
        for (int i = lines.size() - 1; i >= 0; i--) {
            String line = lines.get(i).trim();
            if (line.startsWith("{") && line.endsWith("}")) {
                return line;
            }
        }
        return null;
    }

    static String error(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("error", message);
        } catch (Throwable ignored) {
        }
        return obj.toString();
    }

    static String describe(Throwable e) {
        String msg = e.getMessage();
        if (msg == null || msg.trim().length() == 0) {
            msg = e.getClass().getSimpleName();
        }
        return msg;
    }

    static void writeText(File file, String text) throws IOException {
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
            if (out != null) {
                try {
                    out.close();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    /** JSON 字符串数组（versions 用）。 */
    public static String versionsJson(List<String> versions) {
        JSONArray array = new JSONArray();
        for (String v : versions) {
            array.put(v);
        }
        return array.toString();
    }
}
