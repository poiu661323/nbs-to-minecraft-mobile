package com.nbs2droid;

import android.annotation.SuppressLint;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * WebView JS 桥，暴露 {@code window.Native.*}。
 *
 * <p>约定：所有方法同步返回 JSON 字符串；任何异常都被转成
 * {@code {"ok":false,"error":"..."}}，绝不向 JS 抛 Java 异常。
 *
 * <p>数据模型（对齐桌面原版）：
 * <ul>
 *   <li>乐器映射：{@code config/instruments.json}，长期偏好；</li>
 *   <li>项目（轨道布局）：{@code project/current.json}，用户「打开/保存项目」管理。</li>
 * </ul>
 */
public final class NativeBridge {

    public static final String APP_VERSION = "1.0.0";

    private final MainActivity activity;
    private final AppPaths paths;
    private final ConverterEngine engine;
    private final ProjectStore store;
    private final PluginStore plugins;
    private final ProgressState progress = new ProgressState();
    private final AtomicBoolean convertRunning = new AtomicBoolean(false);

    NativeBridge(MainActivity activity, AppPaths paths, ConverterEngine engine) {
        this.activity = activity;
        this.paths = paths;
        this.engine = engine;
        this.store = new ProjectStore(paths, engine);
        this.plugins = new PluginStore(paths);
        // 日志落盘：转换失败时用户往往已经离开日志页，
        // 只在内存留日志等于查不了问题。
        try {
            progress.attachLogFile(new java.io.File(paths.logsDir, "last-convert.log"));
        } catch (Throwable ignored) {
        }
    }

    ProgressState progressState() {
        return progress;
    }

    // ------------------------------------------------------------------
    // 版本 / 快照
    // ------------------------------------------------------------------

    @JavascriptInterface
    public String version() {
        return APP_VERSION;
    }

    /** 初始化快照。mappings 字段已改名 instruments。 */
    @JavascriptInterface
    public String snapshot() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("version", APP_VERSION);
            boolean ready = engine.runner().isReady();
            obj.put("runtimeReady", ready);
            obj.put("pythonReady", ready);
            obj.put("filesDir", paths.filesDir.getAbsolutePath());
            obj.put("runtimeDir", paths.runtimeDir.getAbsolutePath());
            obj.put("outDir", paths.outDir.getAbsolutePath());
            obj.put("projectPath", paths.projectFile().getAbsolutePath());
            obj.put("instrumentsPath", paths.instrumentsFile().getAbsolutePath());
            obj.put("exportDir", Exporter.outputDirPath(activity));
            obj.put("exportDisplay", Exporter.describeOutputDir(activity));
            obj.put("versions", new JSONArray(engine.versions()));
            obj.put("defaultVersion", ConverterEngine.DEFAULT_VERSION);
            JSONObject instruments = readInstrumentsObject();
            obj.put("instruments", instruments);
            // 过渡期兼容：旧界面读 mappings / configPath，值分别等同 instruments / instrumentsPath
            obj.put("mappings", instruments);
            obj.put("configPath", paths.instrumentsFile().getAbsolutePath());
            return obj.toString();
        } catch (Throwable e) {
            return err("读取初始化信息失败: " + describe(e));
        }
    }

    @JavascriptInterface
    public String versions() {
        try {
            return ConverterEngine.versionsJson(engine.versions());
        } catch (Throwable e) {
            return err("获取版本列表失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // NBS 选择 / inspect
    // ------------------------------------------------------------------

    /**
     * 拉起系统选择器并阻塞等待结果（本方法运行在 WebView 的 JS 桥线程，
     * 不会卡 UI 线程）。用户取消时返回 {"ok":false,"canceled":true}。
     */
    @JavascriptInterface
    public String pickNbs() {
        try {
            return activity.pickNbsBlocking();
        } catch (Throwable e) {
            return err("选择文件失败: " + describe(e));
        }
    }

    @JavascriptInterface
    public String inspect(String nbsPath) {
        try {
            if (nbsPath == null || nbsPath.trim().length() == 0) {
                return err("缺少 NBS 路径");
            }
            return engine.inspect(nbsPath.trim());
        } catch (Throwable e) {
            return err("读取 NBS 信息失败: " + describe(e));
        }
    }

    /**
     * 带全部音符的 inspect，供音色页「整首试听」使用。
     * 返回的 JSON 里多出 note_list（每个音符的 tick/key/instrument/velocity）
     * 和 total_ticks，界面据此把整首歌排在真实时间轴上播放。
     */
    @JavascriptInterface
    public String inspectWithNotes(String nbsPath) {
        try {
            if (nbsPath == null || nbsPath.trim().length() == 0) {
                return err("缺少 NBS 路径");
            }
            return engine.inspect(nbsPath.trim(), true);
        } catch (Throwable e) {
            return err("读取 NBS 音符失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 项目
    // ------------------------------------------------------------------

    /**
     * 选一个 .json 项目文件，复制进 project/ 目录并规整成桌面版格式。
     * 返回 {ok, path, name, project}。
     */
    @JavascriptInterface
    public String pickProject() {
        try {
            String picked = activity.pickProjectBlocking();
            JSONObject result = new JSONObject(picked);
            if (!result.optBoolean("ok", false)) {
                // 取消或选择失败：原样返回（含 canceled 标记）
                return picked;
            }
            File source = new File(result.getString("path"));
            String name = result.optString("name", source.getName());
            File saved = store.importProject(source, name);
            JSONObject project = new JSONObject(ProjectStore.readText(saved));

            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("path", saved.getAbsolutePath());
            out.put("name", name);
            out.put("project", project);
            return out.toString();
        } catch (Throwable e) {
            return err("打开项目失败: " + describe(e));
        }
    }

    /** 保存项目 JSON 字符串到 project/current.json，返回 {ok,path}。 */
    @JavascriptInterface
    public String saveProject(String json) {
        try {
            if (json == null || json.trim().length() == 0) {
                return err("项目内容为空");
            }
            File file = store.saveProject(json);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("path", file.getAbsolutePath());
            return out.toString();
        } catch (org.json.JSONException e) {
            return err("项目不是合法 JSON: " + describe(e));
        } catch (Throwable e) {
            return err("保存项目失败: " + describe(e));
        }
    }

    /** 读 current.json，返回 {ok,project,path}。 */
    @JavascriptInterface
    public String readProject() {
        try {
            JSONObject project = store.readProject();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("project", project);
            out.put("path", paths.projectFile().getAbsolutePath());
            return out.toString();
        } catch (Throwable e) {
            return err("读取项目失败: " + describe(e));
        }
    }

    /** 重置为默认项目并落盘，返回 {ok,project}。 */
    @JavascriptInterface
    public String newProject() {
        try {
            JSONObject project = store.newProject();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("project", project);
            out.put("path", paths.projectFile().getAbsolutePath());
            return out.toString();
        } catch (Throwable e) {
            return err("新建项目失败: " + describe(e));
        }
    }

    /** 返回默认项目对象（不落盘），{ok,project}。 */
    @JavascriptInterface
    public String defaultProject() {
        try {
            JSONObject project = store.defaultProject();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("project", project);
            return out.toString();
        } catch (Throwable e) {
            return err("生成默认项目失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 乐器映射
    // ------------------------------------------------------------------

    /** 读乐器配置，返回 {ok,instruments:{...}}。 */
    @JavascriptInterface
    public String readInstruments() {
        try {
            JSONObject instruments = store.readInstruments();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("instruments", instruments);
            out.put("path", paths.instrumentsFile().getAbsolutePath());
            return out.toString();
        } catch (Throwable e) {
            return err("读取乐器配置失败: " + describe(e));
        }
    }

    /** 保存乐器配置 JSON 字符串，返回 {ok,path}。 */
    @JavascriptInterface
    public String saveInstruments(String json) {
        try {
            if (json == null || json.trim().length() == 0) {
                return err("乐器配置内容为空");
            }
            File file = store.saveInstruments(json);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("path", file.getAbsolutePath());
            return out.toString();
        } catch (org.json.JSONException e) {
            return err("乐器配置不是合法 JSON: " + describe(e));
        } catch (Throwable e) {
            return err("保存乐器配置失败: " + describe(e));
        }
    }

    /** 重置乐器配置为默认，返回 {ok,instruments,path}。 */
    @JavascriptInterface
    public String resetInstruments() {
        try {
            JSONObject instruments = store.resetInstruments();
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("instruments", instruments);
            out.put("path", paths.instrumentsFile().getAbsolutePath());
            return out.toString();
        } catch (Throwable e) {
            return err("重置乐器配置失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // convert / progress
    // ------------------------------------------------------------------

    /**
     * 启动异步转换，立即返回 {"ok":true,"started":true}；进度用 progress() 轮询。
     *
     * <p>opts: {@code {nbs, projectJson, instrumentsJson, outName, mode, version}}，
     * 其中 projectJson / instrumentsJson 是 JSON 内容而不是路径。
     */
    @JavascriptInterface
    public String convert(String optsJson) {
        try {
            if (!engine.runner().isReady()) {
                return err("运行时未就绪: " + engine.runner().describeMissing());
            }
            if (!convertRunning.compareAndSet(false, true)) {
                return err("已有转换任务在进行中");
            }
            final ConverterEngine.ConvertRequest request;
            try {
                JSONObject opts = new JSONObject(optsJson == null ? "{}" : optsJson);
                request = engine.parseConvertOptions(opts);
            } catch (Throwable e) {
                convertRunning.set(false);
                return err(describe(e));
            }
            progress.start();
            Thread worker = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        engine.runConvert(request, progress);
                    } catch (Throwable e) {
                        progress.fail("转换异常: " + describe(e));
                    } finally {
                        convertRunning.set(false);
                    }
                }
            }, "nbs-convert");
            worker.setDaemon(true);
            worker.start();

            JSONObject ok = new JSONObject();
            ok.put("ok", true);
            ok.put("started", true);
            ok.put("async", true);
            return ok.toString();
        } catch (Throwable e) {
            convertRunning.set(false);
            return err("启动转换失败: " + describe(e));
        }
    }

    /** 轮询进度；logs 为自上次轮询以来新增的日志行。 */
    @JavascriptInterface
    public String progress() {
        try {
            return progress.snapshotAndDrain().toString();
        } catch (Throwable e) {
            return err("读取进度失败: " + describe(e));
        }
    }

    /** 取消当前转换（可选能力，界面不要求）。 */
    @JavascriptInterface
    public String cancelConvert() {
        try {
            boolean running = convertRunning.get();
            activity.cancelRunningConvert();
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("wasRunning", running);
            return obj.toString();
        } catch (Throwable e) {
            return err("取消转换失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 输出目录
    // ------------------------------------------------------------------

    /**
     * 选输出目录（ACTION_OPEN_DOCUMENT_TREE），持久化权限与 URI。
     * 返回 {ok,path,display}；用户取消返回 {ok:false,canceled:true}。
     */
    @JavascriptInterface
    public String pickOutputDir() {
        try {
            return activity.pickOutputDirBlocking();
        } catch (Throwable e) {
            return err("选择输出目录失败: " + describe(e));
        }
    }

    /** 返回当前输出目录 {ok,path,display,persisted}。 */
    @JavascriptInterface
    public String getOutputDir() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("path", Exporter.outputDirPath(activity));
            obj.put("display", Exporter.describeOutputDir(activity));
            obj.put("persisted", Exporter.outputTreeUri(activity) != null);
            obj.put("defaultPath", Exporter.defaultDownloadDir().getAbsolutePath());
            return obj.toString();
        } catch (Throwable e) {
            return err("读取输出目录失败: " + describe(e));
        }
    }

    /** 输出目录信息（兼容旧界面调用）。 */
    @JavascriptInterface
    public String outputInfo() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("filesOutDir", paths.outDir.getAbsolutePath());
            obj.put("publicExportDir", Exporter.defaultDownloadDir().getAbsolutePath());
            obj.put("exportDir", Exporter.outputDirPath(activity));
            obj.put("publicWritable", Exporter.canWritePublicDownloads());
            return obj.toString();
        } catch (Throwable e) {
            return err("读取输出信息失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 音色包 / 拓展音符盒
    // ------------------------------------------------------------------

    /**
     * 导出音色清单到下载目录。
     *
     * <p>opts: {@code {instrumentsJson, version}}，返回 {@code {ok,file,name}}。
     */
    @JavascriptInterface
    public String exportPack(String optsJson) {
        try {
            JSONObject opts = new JSONObject(optsJson == null ? "{}" : optsJson);
            return engine.exportInstrumentPackage(
                    opts.optString("instrumentsJson", "{}"),
                    opts.optString("version", ""));
        } catch (Throwable e) {
            return err("导出音色失败: " + describe(e));
        }
    }

    /** 拓展音符盒的 GM 乐器表 {ok,minVersion,idStart,presets:[...]}。 */
    @JavascriptInterface
    public String extendedPresets(String version) {
        try {
            String json = engine.extendedPresets(version);
            if (json == null) {
                return err("读取拓展音符盒乐器表失败");
            }
            return json;
        } catch (Throwable e) {
            return err("读取拓展音符盒乐器表失败: " + describe(e));
        }
    }

    /** 转换日志文件路径 {ok,path,exists,size}。 */
    @JavascriptInterface
    public String convertLogPath() {
        try {
            String path = progress.logFilePath();
            java.io.File file = path == null ? null : new java.io.File(path);
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("path", path == null ? "" : path);
            obj.put("exists", file != null && file.isFile());
            obj.put("size", file != null && file.isFile() ? file.length() : 0);
            return obj.toString();
        } catch (Throwable e) {
            return err("读取日志路径失败: " + describe(e));
        }
    }

    /** 把转换日志复制到下载目录，方便用户直接发出来。 */
    @JavascriptInterface
    public String exportConvertLog() {
        try {
            String path = progress.logFilePath();
            java.io.File file = path == null ? null : new java.io.File(path);
            if (file == null || !file.isFile()) {
                return err("还没有转换日志");
            }
            String exported = Exporter.export(activity, file, null);
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("file", exported == null ? file.getAbsolutePath() : exported);
            obj.put("name", file.getName());
            return obj.toString();
        } catch (Throwable e) {
            return err("导出日志失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 插件
    // ------------------------------------------------------------------

    /**
     * 拉起系统选择器安装插件（zip 包或单个 .js）。
     * 返回 {@code {ok,id,name,version}}；用户取消时 {@code {ok:false,canceled:true}}。
     */
    @JavascriptInterface
    public String pickPlugin() {
        try {
            return activity.pickPluginBlocking();
        } catch (Throwable e) {
            return err("安装插件失败: " + describe(e));
        }
    }

    /** 已安装插件列表 {@code {ok,dir,plugins:[{id,name,version,enabled,...}]}}。 */
    @JavascriptInterface
    public String listPlugins() {
        return plugins.list();
    }

    /** 读单个插件的元信息与脚本源码 {@code {ok,meta,code}}。 */
    @JavascriptInterface
    public String readPlugin(String id) {
        return plugins.read(id);
    }

    /** 覆盖插件脚本源码 {@code {ok,id}}。 */
    @JavascriptInterface
    public String writePlugin(String id, String code) {
        return plugins.writeScript(id, code);
    }

    /** 启用 / 停用插件 {@code {ok,id,enabled}}。 */
    @JavascriptInterface
    public String setPluginEnabled(String id, boolean enabled) {
        return plugins.setEnabled(id, enabled);
    }

    /** 删除插件 {@code {ok,id}}。 */
    @JavascriptInterface
    public String deletePlugin(String id) {
        return plugins.delete(id);
    }

    /** 读插件私有数据 {@code {ok,data}}。 */
    @JavascriptInterface
    public String readPluginData(String id) {
        return plugins.readData(id);
    }

    /** 写插件私有数据 {@code {ok}}。 */
    @JavascriptInterface
    public String writePluginData(String id, String json) {
        return plugins.writeData(id, json);
    }

    /** 插件根目录路径，供界面「打开目录」提示用 {@code {ok,dir}}。 */
    @JavascriptInterface
    public String pluginsDir() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("dir", paths.pluginsDir.getAbsolutePath());
            return obj.toString();
        } catch (Throwable e) {
            return err("读取插件目录失败: " + describe(e));
        }
    }

    // ------------------------------------------------------------------
    // 内部
    // ------------------------------------------------------------------

    private JSONObject readInstrumentsObject() {
        try {
            return store.readInstruments();
        } catch (Throwable e) {
            return new JSONObject();
        }
    }

    static String err(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("error", message == null ? "未知错误" : message);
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
