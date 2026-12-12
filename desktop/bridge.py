"""桌面端原生桥：把 Android 的 NativeBridge 语义用 Python 重实现一遍。

设计要点
--------
* 界面完全复用 ``assets/www``（同一份 HTML/CSS/JS），所以 PC 端和手机端
  长得一模一样、功能一致，不存在两套界面各自漂移的问题。
* 网页通过 ``window.Native.<方法>()`` 同步调用原生能力。桌面端没有
  JavascriptInterface，改为同源同步 XHR 打到本地 HTTP 服务（见
  :class:`ApiServer`），返回字符串，和 Android 侧行为一致。
* 文件选择器、目录选择器需要回到 GTK 主线程弹窗，这里用
  ``GLib.idle_add`` + Event 把工作线程的调用「借」到主线程执行。
* 引擎（``assets/py/main.py``）按子进程调用，逐行解析其 stdout 的 JSON
  事件，语汇与手机端 ``ConverterEngine`` 完全相同。

相对 Android 版的两处有意差异：
* 插件目录、配置、项目文件放在用户数据目录（XDG），不在应用私有目录；
* 导出目录默认 ``~/Downloads/DSH-Go``，也可在界面里自选。
"""

from __future__ import annotations

import json
import os
import queue
import shutil
import subprocess
import sys
import threading
import time
import traceback
import zipfile

# ---------------------------------------------------------------------------
# 路径
# ---------------------------------------------------------------------------

APP_VERSION = "1.0.0"
DEFAULT_VERSION = "JE_1_20_6"


def _xdg(env: str, fallback: str) -> str:
    value = os.environ.get(env, "").strip()
    return value or fallback


class AppPaths:
    """数据目录布局，刻意与手机端同构，便于两边互相同步配置。"""

    def __init__(self, root: str | None = None):
        home = os.path.expanduser("~")
        if root is None:
            root = _xdg("NBS2DROID_DATA",
                        os.path.join(_xdg("XDG_DATA_HOME",
                                          os.path.join(home, ".local", "share")),
                                     "nbs2droid"))
        self.root = os.path.abspath(os.path.expanduser(root))
        self.config_dir = os.path.join(self.root, "config")
        self.project_dir = os.path.join(self.root, "project")
        self.plugins_dir = os.path.join(self.root, "plugins")
        self.logs_dir = os.path.join(self.root, "logs")
        self.tmp_dir = os.path.join(self.root, "tmp")
        self.out_dir = os.path.join(self.root, "out")
        self.in_dir = os.path.join(self.root, "in")

        downloads = None
        try:
            # XDG user dirs：优先读 user-dirs.dirs 里的 XDG_DOWNLOAD_DIR
            config = os.path.join(home, ".config", "user-dirs.dirs")
            if os.path.isfile(config):
                with open(config, "r", encoding="utf-8") as handle:
                    for line in handle:
                        if line.startswith("XDG_DOWNLOAD_DIR"):
                            raw = line.split("=", 1)[1].strip().strip('"')
                            downloads = raw.replace("$HOME", home)
                            break
        except OSError:
            downloads = None
        if not downloads:
            downloads = os.path.join(home, "Downloads")
        self.export_dir = os.path.join(downloads, "DSH-Go")

    def ensure(self) -> None:
        for path in (self.root, self.config_dir, self.project_dir, self.plugins_dir,
                     self.logs_dir, self.tmp_dir, self.out_dir, self.in_dir,
                     self.export_dir):
            os.makedirs(path, exist_ok=True)

    # -- 具体文件 ---------------------------------------------------------
    @property
    def instruments_file(self) -> str:
        return os.path.join(self.config_dir, "instruments.json")

    @property
    def project_file(self) -> str:
        return os.path.join(self.project_dir, "current.json")

    @property
    def export_tree_file(self) -> str:
        return os.path.join(self.config_dir, "output_dir.txt")

    @property
    def log_file(self) -> str:
        return os.path.join(self.logs_dir, "last-convert.log")

    def plugin_dir(self, plugin_id: str) -> str:
        return os.path.join(self.plugins_dir, safe_plugin_id(plugin_id))


def safe_plugin_id(value) -> str:
    text = str(value or "").strip()
    out = []
    for ch in text:
        if ch.isalnum() or ch in "_-.":
            out.append(ch)
        if len(out) >= 64:
            break
    return "".join(out) or "plugin"


def safe_file_name(value) -> str:
    text = str(value or "").strip().replace("/", "_").replace("\\", "_")
    text = "".join(ch for ch in text if ch not in '<>:"|?*')
    return text or "file"


# ---------------------------------------------------------------------------
# 引擎定位
# ---------------------------------------------------------------------------

def find_engine() -> str:
    """找到 assets/py/main.py；允许用环境变量覆盖。"""
    env = os.environ.get("NBS2DROID_ENGINE", "").strip()
    if env and os.path.isfile(env):
        return os.path.abspath(env)
    here = os.path.dirname(os.path.abspath(__file__))
    # 发布包内是 ./assets/py，源码树里是 ../assets/py；两种都要认
    candidates = [
        os.path.join(here, "assets", "py", "main.py"),
        os.path.join(here, "..", "assets", "py", "main.py"),
        os.path.join(here, "py", "main.py"),
        os.path.join(here, "engine", "main.py"),
    ]
    for path in candidates:
        path = os.path.abspath(path)
        if os.path.isfile(path):
            return path
    return ""


def dep_search_paths() -> list:
    """第三方包可能装在非解释器默认位置时的候选目录。

    本机 python 是 /opt/python 下的独立构建，而系统级 GTK 绑定装在
    /usr/lib/python3/dist-packages。两边各缺一半，所以必须把候选目录
    同时补进 sys.path（供 importlib.util.find_spec 判断依赖是否就绪）
    和子进程 PYTHONPATH（供引擎真正 import）。
    """
    import sysconfig
    candidates = []
    version = f"python{sys.version_info.major}.{sys.version_info.minor}"
    candidates.extend([
        f"/opt/python/lib/{version}/site-packages",
        f"/usr/local/lib/{version}/dist-packages",
        f"/usr/local/lib/{version}/site-packages",
        f"/usr/lib/{version}/dist-packages",
        f"/usr/lib/{version}/site-packages",
    ])
    try:
        candidates.append(sysconfig.get_paths().get("purelib", ""))
        candidates.append(sysconfig.get_paths().get("platlib", ""))
    except Exception:
        pass
    out = []
    seen = set()
    for path in candidates:
        if path and os.path.isdir(path) and path not in seen:
            seen.add(path)
            out.append(path)
    return out


_DEP_PATHS_APPLIED = False


def ensure_dep_path() -> None:
    """把候选依赖目录补进当前解释器的 sys.path（只做一次）。"""
    global _DEP_PATHS_APPLIED
    if _DEP_PATHS_APPLIED:
        return
    _DEP_PATHS_APPLIED = True
    for path in dep_search_paths():
        if path not in sys.path:
            sys.path.append(path)


def engine_env() -> dict:
    """给引擎子进程补上第三方包路径（系统 python 默认看不到 pip 装的包）。"""
    env = dict(os.environ)
    extra = dep_search_paths()
    if extra:
        existing = env.get("PYTHONPATH", "")
        current = existing.split(os.pathsep) if existing else []
        merged = extra + [p for p in current if p not in extra]
        env["PYTHONPATH"] = os.pathsep.join(merged)
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUNBUFFERED"] = "1"
    env.setdefault("LC_ALL", "C.UTF-8")
    return env


# ---------------------------------------------------------------------------
# 进度状态（对齐 Android 的 ProgressState）
# ---------------------------------------------------------------------------

class ProgressState:
    def __init__(self, log_path: str):
        self._lock = threading.Lock()
        self.running = False
        self.finished = False
        self.value = 0
        self.message = ""
        self.logs: list[str] = []
        self.file = None
        self.size = 0
        self.blocks = 0
        self.error = None
        self.log_path = log_path
        self._writer = None

    def start(self) -> None:
        with self._lock:
            self.running = True
            self.finished = False
            self.value = 0
            self.message = ""
            self.logs = []
            self.file = None
            self.size = 0
            self.blocks = 0
            self.error = None
        self._open_log()

    def _open_log(self) -> None:
        try:
            os.makedirs(os.path.dirname(self.log_path), exist_ok=True)
            self._writer = open(self.log_path, "w", encoding="utf-8")
            stamp = time.strftime("%Y-%m-%d %H:%M:%S")
            self._writer.write(f"=== NBS2Droid 桌面版转换日志 {stamp} ===\n")
            self._writer.flush()
        except OSError:
            self._writer = None

    def _write(self, line: str) -> None:
        if self._writer is None:
            return
        try:
            self._writer.write(line + "\n")
            self._writer.flush()
        except OSError:
            pass

    def log(self, line: str) -> None:
        text = (line or "").strip()
        if not text:
            return
        with self._lock:
            self.message = text
            self.logs.append(text)
            if len(self.logs) > 2000:
                del self.logs[0]
        self._write(text)

    def set_value(self, value: int) -> None:
        with self._lock:
            self.value = max(self.value, max(0, min(100, int(value))))

    def done(self, file: str, size: int, blocks: int) -> None:
        with self._lock:
            self.running = False
            self.finished = True
            self.value = 100
            self.file = file
            self.size = size
            self.blocks = blocks
            self.error = None
            self.message = "转换完成"
            self.logs.append("转换完成")

    def fail(self, reason: str) -> None:
        text = (reason or "").strip() or "未知错误"
        with self._lock:
            self.running = False
            self.finished = True
            self.error = text
            self.message = text
            self.logs.append(text)

    def snapshot_and_drain(self) -> dict:
        with self._lock:
            out = {
                "running": self.running,
                "value": self.value,
                "message": self.message,
                "logs": list(self.logs),
            }
            if self.file:
                out["file"] = self.file
            if self.size:
                out["size"] = self.size
            if self.blocks:
                out["blocks"] = self.blocks
            if self.error:
                out["error"] = self.error
            self.logs = []
        return out

    def close(self) -> None:
        if self._writer is not None:
            try:
                self._writer.close()
            except OSError:
                pass
            self._writer = None


# ---------------------------------------------------------------------------
# 插件仓库（对齐 Android 的 PluginStore）
# ---------------------------------------------------------------------------

MAX_SCRIPT_BYTES = 2 * 1024 * 1024
DEFAULT_ENTRY = "plugin.js"


class PluginStore:
    def __init__(self, paths: AppPaths):
        self.paths = paths

    # -- 列表 -------------------------------------------------------------
    def list(self) -> dict:
        items = []
        root = self.paths.plugins_dir
        if os.path.isdir(root):
            for name in sorted(os.listdir(root)):
                directory = os.path.join(root, name)
                if not os.path.isdir(directory):
                    continue
                meta = self._read_meta(directory)
                if meta is None:
                    continue
                items.append(meta)
        items.sort(key=lambda m: (not m.get("enabled", True),
                                  str(m.get("name", "")).lower()))
        return {"ok": True, "dir": root, "plugins": items}

    def read(self, plugin_id: str) -> dict:
        directory = self.paths.plugin_dir(plugin_id)
        meta = self._read_meta(directory)
        if meta is None:
            return err(f"插件不存在: {plugin_id}")
        entry = meta.get("entry") or DEFAULT_ENTRY
        script = os.path.join(directory, entry)
        if not os.path.isfile(script):
            script = os.path.join(directory, DEFAULT_ENTRY)
        code = ""
        if os.path.isfile(script):
            try:
                with open(script, "r", encoding="utf-8", errors="replace") as handle:
                    code = handle.read()
            except OSError:
                code = ""
        return {"ok": True, "meta": meta, "code": code}

    def write_script(self, plugin_id: str, code: str) -> dict:
        directory = self.paths.plugin_dir(plugin_id)
        meta = self._read_meta(directory)
        if meta is None:
            return err(f"插件不存在: {plugin_id}")
        entry = meta.get("entry") or DEFAULT_ENTRY
        try:
            with open(os.path.join(directory, entry), "w", encoding="utf-8") as handle:
                handle.write(code or "")
        except OSError as exc:
            return err(f"保存插件失败: {exc}")
        return {"ok": True, "id": plugin_id}

    def set_enabled(self, plugin_id: str, enabled: bool) -> dict:
        directory = self.paths.plugin_dir(plugin_id)
        meta = self._read_meta(directory)
        if meta is None:
            return err(f"插件不存在: {plugin_id}")
        meta["enabled"] = bool(enabled)
        try:
            self._write_meta(directory, meta)
        except OSError as exc:
            return err(f"切换插件状态失败: {exc}")
        return {"ok": True, "id": plugin_id, "enabled": bool(enabled)}

    def delete(self, plugin_id: str) -> dict:
        directory = os.path.abspath(self.paths.plugin_dir(plugin_id))
        root = os.path.abspath(self.paths.plugins_dir)
        if not directory.startswith(root + os.sep) or not os.path.isdir(directory):
            return err("插件路径非法")
        shutil.rmtree(directory, ignore_errors=True)
        return {"ok": True, "id": plugin_id}

    def read_data(self, plugin_id: str) -> dict:
        path = os.path.join(self.paths.plugin_dir(plugin_id), "data.json")
        try:
            with open(path, "r", encoding="utf-8") as handle:
                return {"ok": True, "data": json.load(handle)}
        except (OSError, ValueError):
            return {"ok": True, "data": {}}

    def write_data(self, plugin_id: str, json_text: str) -> dict:
        directory = self.paths.plugin_dir(plugin_id)
        if not os.path.isdir(directory):
            return err(f"插件不存在: {plugin_id}")
        try:
            parsed = json.loads(json_text or "{}")
        except ValueError:
            return err("插件数据不是合法 JSON")
        try:
            with open(os.path.join(directory, "data.json"), "w", encoding="utf-8") as handle:
                json.dump(parsed, handle, ensure_ascii=False, indent=2)
        except OSError as exc:
            return err(f"保存插件数据失败: {exc}")
        return {"ok": True}

    # -- 安装 -------------------------------------------------------------
    def install(self, source: str, display_name: str = "") -> dict:
        if not source or not os.path.isfile(source):
            return err("文件不存在")
        lower = source.lower()
        if lower.endswith(".zip"):
            return self._install_zip(source, display_name)
        if lower.endswith(".js"):
            return self._install_script(source, display_name)
        return err("只支持 .zip 插件包或 .js 插件脚本")

    def _install_script(self, source: str, display_name: str) -> dict:
        if os.path.getsize(source) > MAX_SCRIPT_BYTES:
            return err("插件脚本超过 2MB")
        try:
            with open(source, "r", encoding="utf-8", errors="replace") as handle:
                code = handle.read()
        except OSError as exc:
            return err(f"读取脚本失败: {exc}")
        if not code.strip():
            return err("插件脚本是空的")
        plugin_id = safe_plugin_id(os.path.splitext(os.path.basename(source))[0])
        directory = self.paths.plugin_dir(plugin_id)
        os.makedirs(directory, exist_ok=True)
        with open(os.path.join(directory, DEFAULT_ENTRY), "w", encoding="utf-8") as handle:
            handle.write(code)
        meta = build_meta({}, plugin_id, display_name or os.path.basename(source), DEFAULT_ENTRY)
        self._write_meta(directory, meta)
        return {"ok": True, "id": plugin_id, "name": meta["name"], "version": meta["version"]}

    def _install_zip(self, source: str, display_name: str) -> dict:
        meta_raw = None
        script = None
        script_name = DEFAULT_ENTRY
        try:
            with zipfile.ZipFile(source) as archive:
                for info in archive.infolist():
                    if info.is_dir():
                        continue
                    path = normalize_zip_path(info.filename)
                    if path is None:
                        continue
                    base = os.path.basename(path)
                    if base == "plugin.json" and meta_raw is None:
                        meta_raw = archive.read(info)[:256 * 1024].decode("utf-8", "replace")
                    elif base == "plugin.js" and script is None:
                        script = archive.read(info)[:MAX_SCRIPT_BYTES].decode("utf-8", "replace")
                        script_name = base
        except (zipfile.BadZipFile, OSError) as exc:
            return err(f"读取插件包失败: {exc}")

        if script is None or not script.strip():
            return err("插件包缺少 plugin.js")

        meta = {}
        if meta_raw:
            try:
                meta = json.loads(meta_raw)
            except ValueError:
                return err("plugin.json 不是合法 JSON")
            if not isinstance(meta, dict):
                meta = {}

        plugin_id = safe_plugin_id(meta.get("id") or os.path.splitext(os.path.basename(source))[0])
        directory = self.paths.plugin_dir(plugin_id)
        os.makedirs(directory, exist_ok=True)
        with open(os.path.join(directory, script_name), "w", encoding="utf-8") as handle:
            handle.write(script)
        final = build_meta(meta, plugin_id, display_name, script_name)
        self._write_meta(directory, final)
        return {"ok": True, "id": plugin_id, "name": final["name"], "version": final["version"]}

    # -- 元信息 -----------------------------------------------------------
    def _read_meta(self, directory: str):
        if not os.path.isdir(directory):
            return None
        path = os.path.join(directory, "plugin.json")
        meta = None
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8", errors="replace") as handle:
                    meta = json.load(handle)
            except (OSError, ValueError):
                meta = None
        if not isinstance(meta, dict):
            if not os.path.isfile(os.path.join(directory, DEFAULT_ENTRY)):
                return None
            meta = {}
        name = os.path.basename(directory)
        meta.setdefault("id", name)
        meta.setdefault("name", name)
        meta.setdefault("version", "1.0.0")
        meta.setdefault("entry", DEFAULT_ENTRY)
        meta.setdefault("enabled", True)
        meta.setdefault("author", "")
        meta.setdefault("description", "")
        meta["dir"] = directory
        return meta

    def _write_meta(self, directory: str, meta: dict) -> None:
        payload = {k: v for k, v in meta.items() if k != "dir"}
        with open(os.path.join(directory, "plugin.json"), "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)


def build_meta(raw: dict, plugin_id: str, display_name: str, entry: str) -> dict:
    name = str(raw.get("name") or "").strip()
    if not name:
        name = (display_name or "").strip() or plugin_id
    return {
        "id": plugin_id,
        "name": name,
        "version": str(raw.get("version") or "1.0.0"),
        "author": str(raw.get("author") or ""),
        "description": str(raw.get("description") or ""),
        "entry": str(raw.get("entry") or entry),
        "enabled": bool(raw.get("enabled", True)),
        "installedAt": int(time.time() * 1000),
    }


def normalize_zip_path(raw: str):
    if not raw:
        return None
    path = raw.replace("\\", "/").strip()
    while path.startswith("./"):
        path = path[2:]
    if path.startswith("/") or ".." in path:
        return None
    if path.startswith("__MACOSX/") or path.startswith("."):
        return None
    return path


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------

def err(message: str) -> str:
    return json.dumps({"ok": False, "error": message or "未知错误"}, ensure_ascii=False)


def canceled() -> str:
    return json.dumps({"ok": False, "canceled": True}, ensure_ascii=False)


def read_text(path: str):
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return None


def write_text(path: str, text: str) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


def describe_exit(code: int) -> str:
    if 128 < code < 160:
        import signal as _signal
        sig = code - 128
        try:
            name = _signal.Signals(sig).name
        except ValueError:
            name = f"信号 {sig}"
        return f"{name}"
    return "非正常退出"


# ---------------------------------------------------------------------------
# 原生桥：方法名与返回值必须和 Android 的 NativeBridge 完全一致
# ---------------------------------------------------------------------------

class NativeBridge:
    """对应 Android 的 ``NativeBridge``。

    每个方法都同步返回 JSON 字符串（少数如 ``version`` 返回纯文本），
    异常一律转成 ``{"ok": false, "error": "..."}``，绝不把异常抛给 JS。
    """

    def __init__(self, app):
        self.app = app                    # 主窗口，提供文件对话框与主线程调度
        self.paths: AppPaths = app.paths
        self.plugins = PluginStore(self.paths)
        # 注意：progress 既是桥方法名又要存状态，Python 里同名字段会覆盖方法，
        # 所以状态放 progress_state，方法 progress() 转发快照。
        self.progress_state = ProgressState(self.paths.log_file)
        self._convert_lock = threading.Lock()
        self._convert_running = False
        self._engine_versions = None

    # -- 版本 / 快照 ------------------------------------------------------
    def version(self) -> str:
        return APP_VERSION

    def snapshot(self) -> str:
        try:
            ready = self._engine_ready()
            instruments = self._read_instruments_object()
            return json.dumps({
                "ok": True,
                "version": APP_VERSION,
                "runtimeReady": ready,
                "pythonReady": ready,
                "filesDir": self.paths.root,
                "runtimeDir": self.paths.root,
                "outDir": self.paths.out_dir,
                "projectPath": self.paths.project_file,
                "instrumentsPath": self.paths.instruments_file,
                "exportDir": self._export_dir(),
                "exportDisplay": self._export_dir(),
                "versions": self._versions(),
                "defaultVersion": DEFAULT_VERSION,
                "instruments": instruments,
                # 过渡期兼容字段（旧界面读这两个）
                "mappings": instruments,
                "configPath": self.paths.instruments_file,
            }, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取初始化信息失败: {exc}")

    def versions(self) -> str:
        try:
            return json.dumps({"ok": True, "versions": self._versions()}, ensure_ascii=False)
        except Exception as exc:
            return err(f"获取版本列表失败: {exc}")

    def _versions(self) -> list:
        if self._engine_versions is not None:
            return self._engine_versions
        fallback = ["JE_1_21_1", "JE_1_20_6", "JE_1_20_1", "JE_1_20_4", "JE_1_19_2"]
        versions = None
        try:
            code, out = self._run_engine(["versions"], capture=True, timeout=120)
            if code == 0:
                for line in reversed(out):
                    line = line.strip()
                    if line.startswith("{"):
                        payload = json.loads(line)
                        if isinstance(payload.get("versions"), list):
                            versions = payload["versions"]
                            break
        except Exception:
            versions = None
        self._engine_versions = versions or fallback
        return self._engine_versions

    # -- NBS --------------------------------------------------------------
    def pickNbs(self) -> str:
        try:
            path = self.app.ask_open_file("选择 NBS 乐曲",
                                          [("Note Block Studio", "*.nbs"),
                                           ("所有文件", "*")])
            if not path:
                return canceled()
            inbox = os.path.join(self.paths.in_dir, "NBS")
            os.makedirs(inbox, exist_ok=True)
            target = os.path.join(inbox, safe_file_name(os.path.basename(path)))
            if os.path.abspath(path) != os.path.abspath(target):
                shutil.copy2(path, target)
            return json.dumps({
                "ok": True,
                "path": target,
                "name": os.path.basename(target),
                "size": os.path.getsize(target),
                "uri": "file://" + target,
            }, ensure_ascii=False)
        except Exception as exc:
            return err(f"选择文件失败: {exc}")

    def inspect(self, nbs_path: str) -> str:
        return self._inspect(nbs_path, False)

    def inspectWithNotes(self, nbs_path: str) -> str:
        return self._inspect(nbs_path, True)

    def _inspect(self, nbs_path: str, with_notes: bool) -> str:
        try:
            if not nbs_path or not str(nbs_path).strip():
                return err("缺少 NBS 路径")
            args = ["inspect", "--nbs", str(nbs_path).strip()]
            if with_notes:
                args.append("--with-notes")
            code, out = self._run_engine(args, capture=True, timeout=180)
            payload = last_json(out)
            if payload is None:
                return err("读取 NBS 信息失败：引擎没有返回结果")
            # 引擎出错时输出的是 {"type":"error","message":...}，不是 {"ok":false}
            if payload.get("type") == "error":
                return err(str(payload.get("message") or "读取 NBS 失败"))
            if payload.get("ok") is False:
                return err(str(payload.get("error") or "读取 NBS 失败"))
            return json.dumps(payload, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取 NBS 信息失败: {exc}")

    # -- 项目 -------------------------------------------------------------
    def pickProject(self) -> str:
        try:
            path = self.app.ask_open_file("打开项目",
                                          [("项目文件", "*.json"), ("所有文件", "*")])
            if not path:
                return canceled()
            raw = read_text(path)
            if raw is None:
                return err("无法读取文件")
            try:
                data = json.loads(raw)
            except ValueError as exc:
                return err(f"项目文件不是合法 JSON: {exc}")
            normalized = self._normalize_project(data)
            write_text(self.paths.project_file, json.dumps(normalized, ensure_ascii=False, indent=1))
            return json.dumps({
                "ok": True,
                "path": self.paths.project_file,
                "name": os.path.basename(path),
                "project": normalized,
            }, ensure_ascii=False)
        except Exception as exc:
            return err(f"打开项目失败: {exc}")

    def saveProject(self, project_json: str) -> str:
        try:
            data = json.loads(project_json or "{}")
            normalized = self._normalize_project(data)
            write_text(self.paths.project_file,
                       json.dumps(normalized, ensure_ascii=False, indent=1))
            return json.dumps({"ok": True, "path": self.paths.project_file}, ensure_ascii=False)
        except Exception as exc:
            return err(f"保存项目失败: {exc}")

    def readProject(self) -> str:
        try:
            raw = read_text(self.paths.project_file)
            if raw is None:
                self._generate_default_project()
                raw = read_text(self.paths.project_file)
            if raw is None:
                return err("项目文件不存在")
            try:
                data = json.loads(raw)
            except ValueError:
                data = self._normalize_project({})
            return json.dumps({"ok": True, "path": self.paths.project_file,
                               "project": self._normalize_project(data)}, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取项目失败: {exc}")

    def newProject(self) -> str:
        try:
            self._generate_default_project()
            raw = read_text(self.paths.project_file)
            data = json.loads(raw) if raw else self._normalize_project({})
            return json.dumps({"ok": True, "path": self.paths.project_file,
                               "project": self._normalize_project(data)}, ensure_ascii=False)
        except Exception as exc:
            return err(f"新建项目失败: {exc}")

    def defaultProject(self) -> str:
        try:
            code, out = self._run_engine(["defaultproject"], capture=True, timeout=120)
            payload = last_json(out)
            if payload and isinstance(payload.get("project"), dict):
                return json.dumps({"ok": True, "project": payload["project"]}, ensure_ascii=False)
        except Exception:
            pass
        return json.dumps({"ok": True, "project": self._normalize_project({})}, ensure_ascii=False)

    # -- 乐器 -------------------------------------------------------------
    def readInstruments(self) -> str:
        try:
            raw = read_text(self.paths.instruments_file)
            if raw is None:
                self._generate_default_instruments()
                raw = read_text(self.paths.instruments_file)
            if raw is None:
                return err("乐器配置文件不存在")
            data = json.loads(raw)
            return json.dumps({"ok": True, "path": self.paths.instruments_file,
                               "instruments": data}, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取乐器配置失败: {exc}")

    def saveInstruments(self, instruments_json: str) -> str:
        try:
            data = json.loads(instruments_json or "{}")
            write_text(self.paths.instruments_file,
                       json.dumps(data, ensure_ascii=False, indent=1))
            return json.dumps({"ok": True, "path": self.paths.instruments_file}, ensure_ascii=False)
        except Exception as exc:
            return err(f"保存乐器配置失败: {exc}")

    def resetInstruments(self) -> str:
        try:
            self._generate_default_instruments()
            raw = read_text(self.paths.instruments_file)
            data = json.loads(raw) if raw else {}
            return json.dumps({"ok": True, "instruments": data}, ensure_ascii=False)
        except Exception as exc:
            return err(f"重置乐器配置失败: {exc}")

    # -- 转换 -------------------------------------------------------------
    def convert(self, opts_json: str) -> str:
        try:
            if not self._engine_ready():
                return err("运行时未就绪：找不到 main.py 或 Python 依赖缺失")
            with self._convert_lock:
                if self._convert_running:
                    return err("已有转换任务在进行中")
                self._convert_running = True
            opts = json.loads(opts_json or "{}")
            thread = threading.Thread(target=self._run_convert, args=(opts,), daemon=True)
            thread.start()
            return json.dumps({"ok": True, "started": True, "async": True}, ensure_ascii=False)
        except Exception as exc:
            self._convert_running = False
            return err(f"启动转换失败: {exc}")

    def progress(self) -> str:
        try:
            return json.dumps(self.progress_state.snapshot_and_drain(), ensure_ascii=False)
        except Exception as exc:
            return err(f"读取进度失败: {exc}")

    def cancelConvert(self) -> str:
        try:
            proc = self._convert_process
            if proc and proc.poll() is None:
                proc.terminate()
                self.progress_state.fail("用户取消了转换")
                return json.dumps({"ok": True, "canceled": True}, ensure_ascii=False)
            return json.dumps({"ok": True, "running": False}, ensure_ascii=False)
        except Exception as exc:
            return err(f"取消转换失败: {exc}")

    _convert_process = None

    # -- 输出目录 ---------------------------------------------------------
    def pickOutputDir(self) -> str:
        try:
            current = self._export_dir()
            path = self.app.ask_directory("选择输出目录", current)
            if not path:
                return canceled()
            write_text(self.paths.export_tree_file, path)
            return json.dumps({"ok": True, "path": path, "display": path}, ensure_ascii=False)
        except Exception as exc:
            return err(f"选择目录失败: {exc}")

    def getOutputDir(self) -> str:
        try:
            return json.dumps({"ok": True, "path": self._export_dir()}, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取输出目录失败: {exc}")

    def outputInfo(self) -> str:
        try:
            return json.dumps({
                "ok": True,
                "filesOutDir": self.paths.out_dir,
                "publicExportDir": self._export_dir(),
                "exportDir": self._export_dir(),
                "publicWritable": os.access(self._export_dir(), os.W_OK),
            }, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取输出信息失败: {exc}")

    def openPath(self, path: str) -> str:
        try:
            target = path or self._export_dir()
            if not os.path.exists(target):
                return err("路径不存在")
            subprocess.Popen(["xdg-open", target], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
            return json.dumps({"ok": True, "path": target}, ensure_ascii=False)
        except Exception as exc:
            return err(f"打开路径失败: {exc}")

    # -- 音色包 / 日志 -----------------------------------------------------
    def exportPack(self, opts_json: str) -> str:
        try:
            opts = json.loads(opts_json or "{}")
            instruments_json = opts.get("instrumentsJson", "{}")
            version = opts.get("version", "")
            tmp = os.path.join(self.paths.tmp_dir, "instruments.json")
            write_text(tmp, instruments_json)
            name = "nbs2droid-instruments.json"
            target = os.path.join(self.paths.tmp_dir, name)
            args = ["exportinstruments", "--instruments", tmp, "--out", target]
            if version:
                args += ["--version", version]
            code, out = self._run_engine(args, capture=True, timeout=180)
            if code != 0:
                payload = last_json(out)
                return err(str((payload or {}).get("error") or "导出音色失败"))
            if not os.path.isfile(target):
                return err("导出音色失败：没有生成文件")
            exported = self._export_file(target)
            return json.dumps({"ok": True, "file": exported,
                               "name": os.path.basename(exported)}, ensure_ascii=False)
        except Exception as exc:
            return err(f"导出音色失败: {exc}")

    def extendedPresets(self, version: str) -> str:
        try:
            args = ["presets"]
            if version:
                args += ["--version", version]
            code, out = self._run_engine(args, capture=True, timeout=120)
            payload = last_json(out)
            if payload is None:
                return err("读取拓展音符盒乐器表失败")
            return json.dumps(payload, ensure_ascii=False)
        except Exception as exc:
            return err(f"读取拓展音符盒乐器表失败: {exc}")

    def convertLogPath(self) -> str:
        try:
            path = self.paths.log_file
            exists = os.path.isfile(path)
            return json.dumps({"ok": True, "path": path, "exists": exists,
                               "size": os.path.getsize(path) if exists else 0},
                              ensure_ascii=False)
        except Exception as exc:
            return err(f"读取日志路径失败: {exc}")

    def exportConvertLog(self) -> str:
        try:
            path = self.paths.log_file
            if not os.path.isfile(path):
                return err("还没有转换日志")
            exported = self._export_file(path)
            return json.dumps({"ok": True, "file": exported,
                               "name": os.path.basename(exported)}, ensure_ascii=False)
        except Exception as exc:
            return err(f"导出日志失败: {exc}")

    # -- 插件 -------------------------------------------------------------
    def pickPlugin(self) -> str:
        try:
            path = self.app.ask_open_file("安装插件",
                                          [("插件包", "*.zip"), ("插件脚本", "*.js"),
                                           ("所有文件", "*")])
            if not path:
                return canceled()
            return json.dumps(self.plugins.install(path, os.path.basename(path)),
                              ensure_ascii=False)
        except Exception as exc:
            return err(f"安装插件失败: {exc}")

    def listPlugins(self) -> str:
        try:
            return json.dumps(self.plugins.list(), ensure_ascii=False)
        except Exception as exc:
            return err(f"读取插件列表失败: {exc}")

    def readPlugin(self, plugin_id: str) -> str:
        try:
            return json.dumps(self.plugins.read(plugin_id), ensure_ascii=False)
        except Exception as exc:
            return err(f"读取插件失败: {exc}")

    def writePlugin(self, plugin_id: str, code: str) -> str:
        try:
            return json.dumps(self.plugins.write_script(plugin_id, code), ensure_ascii=False)
        except Exception as exc:
            return err(f"保存插件失败: {exc}")

    def setPluginEnabled(self, plugin_id: str, enabled) -> str:
        try:
            return json.dumps(self.plugins.set_enabled(plugin_id, bool(enabled)),
                              ensure_ascii=False)
        except Exception as exc:
            return err(f"切换插件状态失败: {exc}")

    def deletePlugin(self, plugin_id: str) -> str:
        try:
            return json.dumps(self.plugins.delete(plugin_id), ensure_ascii=False)
        except Exception as exc:
            return err(f"删除插件失败: {exc}")

    def readPluginData(self, plugin_id: str) -> str:
        try:
            return json.dumps(self.plugins.read_data(plugin_id), ensure_ascii=False)
        except Exception as exc:
            return err(f"读取插件数据失败: {exc}")

    def writePluginData(self, plugin_id: str, json_text: str) -> str:
        try:
            return json.dumps(self.plugins.write_data(plugin_id, json_text),
                              ensure_ascii=False)
        except Exception as exc:
            return err(f"保存插件数据失败: {exc}")

    def pluginsDir(self) -> str:
        return json.dumps({"ok": True, "dir": self.paths.plugins_dir}, ensure_ascii=False)

    # ------------------------------------------------------------------
    # 转换实现
    # ------------------------------------------------------------------

    def _run_convert(self, opts: dict) -> None:
        self.progress_state.start()
        try:
            nbs_path = str(opts.get("nbs") or "").strip()
            if not nbs_path or not os.path.isfile(nbs_path):
                self.progress_state.fail("没有选择 NBS 文件")
                return

            project_json = opts.get("projectJson") or "{}"
            instruments_json = opts.get("instrumentsJson") or "{}"
            out_name = str(opts.get("outName") or "").strip()
            mode = str(opts.get("mode") or "").strip()
            version = str(opts.get("version") or "").strip()

            tmp_project = os.path.join(self.paths.tmp_dir, "project.json")
            tmp_instruments = os.path.join(self.paths.tmp_dir, "instruments.json")
            write_text(tmp_project, project_json)
            write_text(tmp_instruments, instruments_json)

            if not out_name:
                out_name = os.path.splitext(os.path.basename(nbs_path))[0]
            out_name = sanitize_out_name(out_name)
            export_dir = self._export_dir()
            os.makedirs(export_dir, exist_ok=True)
            out_base = os.path.join(export_dir, out_name)

            args = ["convert", "--nbs", nbs_path,
                    "--project", tmp_project,
                    "--instruments", tmp_instruments,
                    "--out", out_base]
            if mode:
                args += ["--mode", mode]
            if version:
                args += ["--version", version]

            self.progress_state.log(f"启动转换：{os.path.basename(nbs_path)} → {out_name}")
            self.progress_state.log(f"[诊断] 输出基名: {out_base}")
            self.progress_state.log(f"[诊断] 引擎: {find_engine() or '(未找到)'}")
            self.progress_state.log(f"[诊断] 输出目录: {export_dir}")

            engine_file = None
            engine_blocks = 0
            engine_error = None
            last_stage = None

            cmd = [sys.executable, find_engine()] + args
            process = subprocess.Popen(
                cmd, cwd=self.paths.tmp_dir, env=engine_env(),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding="utf-8", errors="replace", bufsize=1)
            self._convert_process = process
            lines: queue.Queue = queue.Queue()

            def pump(stream, is_error):
                try:
                    for line in stream:
                        lines.put((line.rstrip("\n"), is_error))
                finally:
                    lines.put((None, is_error))

            threads = [
                threading.Thread(target=pump, args=(process.stdout, False), daemon=True),
                threading.Thread(target=pump, args=(process.stderr, True), daemon=True),
            ]
            for t in threads:
                t.start()

            done_streams = 0
            while done_streams < 2:
                try:
                    line, is_error = lines.get(timeout=0.5)
                except queue.Empty:
                    if process.poll() is not None and lines.empty():
                        # 进程退了但还没收到哨兵，再等一小会儿
                        time.sleep(0.1)
                        if lines.empty():
                            break
                    continue
                if line is None:
                    done_streams += 1
                    continue
                text = line.strip()
                if not text:
                    continue
                if "[stage]" in text:
                    stage = text.split("[stage]", 1)[1].strip()
                    if stage:
                        last_stage = stage
                        self.progress_state.log(f"[引擎阶段] {stage}")
                    continue
                if text.startswith("{"):
                    try:
                        event = json.loads(text)
                    except ValueError:
                        self.progress_state.log(text)
                        continue
                    kind = event.get("type")
                    if kind == "progress":
                        self.progress_state.set_value(int(event.get("value") or 0))
                    elif kind == "log":
                        self.progress_state.log(str(event.get("message") or ""))
                    elif kind == "error":
                        engine_error = str(event.get("message") or "引擎报错")
                        self.progress_state.log(engine_error)
                    elif kind == "done":
                        engine_file = event.get("file")
                        engine_blocks = int(event.get("blocks") or 0)
                        self.progress_state.log(f"引擎完成：{engine_file} ({event.get('size')} 字节)")
                    continue
                self.progress_state.log(text)

            code = process.wait()
            self._convert_process = None

            if engine_error:
                self.progress_state.fail(engine_error)
                return
            if code != 0:
                hint = describe_exit(code)
                stage_text = ("引擎在启动阶段就被终止" if last_stage is None
                              else f"最后到达阶段：{last_stage}")
                self.progress_state.fail(f"转换进程退出码 {code}（{hint}）；{stage_text}")
                return

            produced = engine_file
            if not produced:
                for ext in (".schem", ".mcfunction"):
                    candidate = out_base + ext
                    if os.path.isfile(candidate):
                        produced = candidate
                        break
            if not produced or not os.path.isfile(produced):
                self.progress_state.log(f"[诊断] 引擎报告的产物: {engine_file}")
                if os.path.isdir(export_dir):
                    names = ", ".join(sorted(os.listdir(export_dir))[:20])
                    self.progress_state.log(f"[诊断] 输出目录实际内容: {names or '(空)'}")
                self.progress_state.fail("转换结束但没有找到输出文件")
                return

            size = os.path.getsize(produced)
            self.progress_state.log(f"[诊断] 引擎产物实际路径: {produced}")
            self.progress_state.log(f"转换完成，输出 {os.path.basename(produced)}（{size} 字节）")
            self.progress_state.done(produced, size, engine_blocks)
        except Exception as exc:
            self.progress_state.log("[诊断] 转换异常堆栈:")
            for line in traceback.format_exc().splitlines():
                self.progress_state.log(line)
            self.progress_state.fail(f"转换异常: {exc}")
        finally:
            self._convert_running = False
            self._convert_process = None

    # ------------------------------------------------------------------
    # 引擎调用
    # ------------------------------------------------------------------

    def _engine_ready(self) -> bool:
        """引擎是否可用：main.py 在 + 依赖能导入。

        依赖判断要先补 sys.path：本机解释器和第三方包的安装位置可能不同
        （见 dep_search_paths），否则会误报「运行时未就绪」。
        """
        if self._engine_ready_cache is not None:
            return self._engine_ready_cache
        engine = find_engine()
        if not engine:
            self._engine_ready_cache = False
            return False
        ensure_dep_path()
        try:
            import importlib.util
            for module in ("pynbs", "mcschematic"):
                if importlib.util.find_spec(module) is None:
                    self._engine_ready_cache = False
                    return False
        except Exception:
            self._engine_ready_cache = False
            return False
        self._engine_ready_cache = True
        return True

    _engine_ready_cache = None

    def _run_engine(self, args, capture=False, timeout=120):
        engine = find_engine()
        if not engine:
            return 1, []
        cmd = [sys.executable, engine] + list(args)
        proc = subprocess.run(cmd, cwd=self.paths.tmp_dir, env=engine_env(),
                              capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=timeout)
        out = [line for line in (proc.stdout or "").splitlines() if line.strip()]
        return proc.returncode, out

    def _generate_default_project(self) -> None:
        try:
            self._run_engine(["defaultproject", "--out", self.paths.project_file],
                             timeout=120)
        except Exception:
            pass
        if not os.path.isfile(self.paths.project_file):
            write_text(self.paths.project_file,
                       json.dumps(self._normalize_project({}), ensure_ascii=False, indent=1))

    def _generate_default_instruments(self) -> None:
        try:
            self._run_engine(["defaultconfig", "--out", self.paths.instruments_file],
                             timeout=120)
        except Exception:
            pass
        if not os.path.isfile(self.paths.instruments_file):
            write_text(self.paths.instruments_file,
                       json.dumps({"version": 2, "instruments": {}}, ensure_ascii=False, indent=1))

    def _normalize_project(self, data) -> dict:
        """和引擎的 normalize_project 对齐（字段名、类型、兜底值）。"""
        if not isinstance(data, dict):
            data = {}
        app = data.get("app_config") if isinstance(data.get("app_config"), dict) else {}
        project = {
            "app_config": {
                "data_version": str(app.get("data_version") or DEFAULT_VERSION),
                "input_file": str(app.get("input_file") or ""),
                "type": str(app.get("type") or "schematic"),
                "output_file": str(app.get("output_file") or "output"),
                "custom_instruments": app.get("custom_instruments")
                if isinstance(app.get("custom_instruments"), list) else [],
            },
            "group_config": {},
        }
        groups = data.get("group_config")
        if isinstance(groups, dict):
            for index, (key, value) in enumerate(groups.items()):
                gid = index
                try:
                    gid = int(key)
                except (TypeError, ValueError):
                    pass
                project["group_config"][str(gid)] = normalize_group(value, gid)
        if not project["group_config"]:
            project["group_config"]["0"] = normalize_group({}, 0)
        project["group_config"] = {
            key: project["group_config"][key]
            for key in sorted(project["group_config"], key=lambda k: int(k))
        }
        return project

    def _read_instruments_object(self) -> dict:
        raw = read_text(self.paths.instruments_file)
        if raw is None:
            return {}
        try:
            data = json.loads(raw)
            return data if isinstance(data, dict) else {}
        except ValueError:
            return {}

    # ------------------------------------------------------------------
    # 输出目录 / 导出
    # ------------------------------------------------------------------

    def _export_dir(self) -> str:
        chosen = read_text(self.paths.export_tree_file)
        if chosen:
            chosen = chosen.strip()
            if chosen and os.path.isdir(chosen):
                return chosen
        return self.paths.export_dir

    def _export_file(self, source: str) -> str:
        """把产物复制到用户可见的输出目录，返回最终路径。"""
        try:
            target_dir = self._export_dir()
            os.makedirs(target_dir, exist_ok=True)
            same = os.path.abspath(os.path.dirname(source)) == os.path.abspath(target_dir)
            if same:
                return source
            target = os.path.join(target_dir, os.path.basename(source))
            shutil.copy2(source, target)
            return target
        except OSError:
            return source


# ---------------------------------------------------------------------------
# 独立函数
# ---------------------------------------------------------------------------

def last_json(lines):
    """从一批输出行里取最后一个 JSON 对象。"""
    for line in reversed(lines or []):
        text = line.strip()
        if text.startswith("{"):
            try:
                payload = json.loads(text)
            except ValueError:
                continue
            if isinstance(payload, dict):
                return payload
    return None


def sanitize_out_name(raw: str) -> str:
    text = safe_file_name(raw)
    if text.endswith(".schem"):
        text = text[:-6]
    if text.endswith(".mcfunction"):
        text = text[:-11]
    return text or "output"


GEN_MODES = ("default", "staircase", "staircase_up")
OFFSET_MODES = ("pan", "volume")
DEFAULT_GROUP_BLOCK = {"base": "minecraft:iron_block", "cover": "minecraft:iron_block"}


def _as_str_coords(raw) -> list:
    if isinstance(raw, (list, tuple)) and len(raw) == 3:
        try:
            return [str(int(raw[0])), str(int(raw[1])), str(int(raw[2]))]
        except (TypeError, ValueError):
            pass
    return ["0", "0", "0"]


def _as_layer_list(raw) -> list:
    if isinstance(raw, str):
        parts = [p.strip() for p in raw.replace("，", ",").split(",") if p.strip()]
        out = []
        for part in parts:
            try:
                value = int(part)
            except ValueError:
                continue
            if value >= 0:
                out.append(value)
        return out
    if isinstance(raw, (list, tuple)):
        out = []
        for item in raw:
            try:
                value = int(item)
            except (TypeError, ValueError):
                continue
            if value >= 0:
                out.append(value)
        return out
    return []


def _normalize_block(value, fallback: str) -> str:
    if not isinstance(value, str) or not value.strip():
        return fallback
    text = value.strip()
    return text if ":" in text else "minecraft:" + text


def normalize_group(raw, index: int) -> dict:
    if not isinstance(raw, dict):
        raw = {}
    block = raw.get("block") if isinstance(raw.get("block"), dict) else {}
    gen = raw.get("generation_mode")
    if gen not in GEN_MODES:
        gen = "default"
    offset = raw.get("offset_mode")
    if offset not in OFFSET_MODES:
        offset = "pan"
    return {
        "base_coords": _as_str_coords(raw.get("base_coords")),
        "layers": _as_layer_list(raw.get("layers")) or [index],
        "block": {
            "base": _normalize_block(block.get("base"), DEFAULT_GROUP_BLOCK["base"]),
            "cover": _normalize_block(block.get("cover"), DEFAULT_GROUP_BLOCK["cover"]),
        },
        "generation_mode": gen,
        "offset_mode": offset,
    }
