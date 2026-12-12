"""桌面端启动入口：GTK 窗口 + WebKitGTK 视图 + 本地原生桥服务。

为什么用本地 HTTP 服务而不是直接 ``WebView.evaluate_javascript``
--------------------------------------------------------------
Android 侧网页通过 ``window.Native.xxx()`` **同步**调用原生方法，界面代码
完全围绕这个同步语义写的（例如 ``inspect()`` 之后立刻用返回值渲染）。
WebKitGTK 的 ``run_javascript`` 是异步的，要改成 Promise 会牵动所有页面。

所以这里起一个只监听 127.0.0.1 的 HTTP 服务：

* ``GET /www/*``    → 读 assets/www 下的静态文件
* ``POST /api/<方法>`` → 调 NativeBridge 对应方法，把字符串原样回给网页

网页里注入一小段胶水（见 :data:`BRIDGE_SHIM`），用**同步 XHR**把
``window.Native`` 搭出来。同步 XHR 在 WebKit 里可用；因为请求打的是
本机回环、响应只有几 KB，卡顿可以忽略，而这正是让界面代码原样复用的关键。

安全：服务只绑 127.0.0.1，且带一个每次启动随机生成的 token，
页面必须带上正确的 ``X-NBS-Token`` 才能调 API，防止本机其他程序随意调用。
"""

from __future__ import annotations

import json
import mimetypes
import os
import secrets
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

# ---------------------------------------------------------------------------
# 定位资源
# ---------------------------------------------------------------------------

def find_www() -> str:
    """定位界面资源目录。

    两种发行形态：
      * 源码树：desktop/app.py + ../assets/www
      * 发布包：NBS2Droid Desktop/app.py + ./assets/www
    所以两个位置都要试，不能只按源码树的相对路径找。
    """
    env = os.environ.get("NBS2DROID_WWW", "").strip()
    if env and os.path.isdir(env):
        return os.path.abspath(env)
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(here, "assets", "www"),          # 发布包布局
        os.path.join(here, "..", "assets", "www"),    # 源码树布局
        os.path.join(here, "www"),
        os.path.join(here, "..", "www"),
    ]
    for path in candidates:
        path = os.path.abspath(path)
        if os.path.isfile(os.path.join(path, "index.html")):
            return path
    return ""


WWW_DIR = find_www()

# ---------------------------------------------------------------------------
# 注入到页面里的胶水脚本
# ---------------------------------------------------------------------------

BRIDGE_SHIM = r"""
(function () {
  'use strict';
  if (window.Native) { return; }

  var TOKEN = '__NBS_TOKEN__';
  var API = '/api/';

  function call(name, args) {
    var xhr = new XMLHttpRequest();
    // 同步请求：界面代码就是按「调用即返回」写的，改成 Promise 要动所有页面。
    xhr.open('POST', API + encodeURIComponent(name), false);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('X-NBS-Token', TOKEN);
    try {
      xhr.send(JSON.stringify(args || []));
    } catch (e) {
      return JSON.stringify({ ok: false, error: '调用 ' + name + ' 失败: ' + e.message });
    }
    if (xhr.status !== 200) {
      return JSON.stringify({ ok: false, error: '调用 ' + name + ' 失败: HTTP ' + xhr.status });
    }
    return xhr.responseText;
  }

  var native = {};

  // 与 Android NativeBridge 对齐的方法集合
  var methods = [
    'snapshot', 'versions', 'pickNbs', 'inspect', 'inspectWithNotes',
    'pickProject', 'saveProject', 'readProject', 'newProject', 'defaultProject',
    'readInstruments', 'saveInstruments', 'resetInstruments',
    'convert', 'progress', 'cancelConvert',
    'pickOutputDir', 'getOutputDir', 'outputInfo', 'openPath',
    'exportPack', 'extendedPresets', 'convertLogPath', 'exportConvertLog',
    'pickPlugin', 'listPlugins', 'readPlugin', 'writePlugin',
    'setPluginEnabled', 'deletePlugin', 'readPluginData', 'writePluginData',
    'pluginsDir'
  ];

  methods.forEach(function (name) {
    native[name] = function () { return call(name, Array.prototype.slice.call(arguments)); };
  });

  // version() 在 Android 上返回纯字符串而不是 JSON，保持一致
  native.version = function () {
    var raw = call('version', []);
    try {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.error) { return ''; }
    } catch (e) { /* 纯文本就是版本号本身 */ }
    return raw;
  };

  window.Native = native;
  window.__NBS_DESKTOP__ = true;
})();
"""

# ---------------------------------------------------------------------------
# HTTP 服务
# ---------------------------------------------------------------------------

MIME_OVERRIDES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
    ".ogg": "audio/ogg",
    ".mp3": "audio/mpeg",
}


class BridgeServer:
    def __init__(self, bridge, www_dir: str, port: int = 0):
        self.bridge = bridge
        self.www_dir = www_dir
        self.token = secrets.token_urlsafe(24)
        self._httpd: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.requested_port = port or 0
        self.port = 0

    def start(self) -> int:
        handler = _make_handler(self)
        # 端口 0 让系统挑一个空闲端口，避免和本机其他服务撞车
        self._httpd = ThreadingHTTPServer(("127.0.0.1", self.requested_port), handler)
        self._httpd.daemon_threads = True
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever,
                                        name="nbs-bridge", daemon=True)
        self._thread.start()
        return self.port

    def stop(self) -> None:
        if self._httpd is not None:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None

    @property
    def index_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/www/index.html"


def _make_handler(server: BridgeServer):
    class Handler(BaseHTTPRequestHandler):
        # 让 WebKit 的同步 XHR 不会因为 keep-alive 卡住
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # noqa: D401  - 静默默认访问日志
            return

        # -- 静态资源 -----------------------------------------------------
        def do_GET(self):
            parsed = urlparse(self.path)
            path = unquote(parsed.path)
            if path in ("/", "/index.html"):
                self._serve_file(os.path.join(server.www_dir, "index.html"))
                return
            if path.startswith("/www/"):
                rel = path[len("/www/"):]
                self._serve_www(rel)
                return
            if path == "/health":
                self._send_text(200, json.dumps({"ok": True, "port": server.port}))
                return
            self._send_text(404, "not found")

        def _serve_www(self, rel: str):
            if not rel or ".." in rel or rel.startswith("/"):
                self._send_text(403, "forbidden")
                return
            target = os.path.abspath(os.path.join(server.www_dir, rel))
            root = os.path.abspath(server.www_dir)
            if not target.startswith(root + os.sep) and target != root:
                self._send_text(403, "forbidden")
                return
            self._serve_file(target)

        def _serve_file(self, target: str):
            if not os.path.isfile(target):
                self._send_text(404, "not found")
                return
            ext = os.path.splitext(target)[1].lower()
            mime = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(target)[0] \
                or "application/octet-stream"
            try:
                with open(target, "rb") as handle:
                    body = handle.read()
            except OSError:
                self._send_text(500, "read failed")
                return
            # index.html 里注入桥胶水
            if ext == ".html":
                text = body.decode("utf-8", "replace")
                shim = BRIDGE_SHIM.replace("__NBS_TOKEN__", server.token)
                text = text.replace("<head>", "<head>\n<script>" + shim + "</script>", 1)
                body = text.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

        # -- API ----------------------------------------------------------
        def do_POST(self):
            parsed = urlparse(self.path)
            path = parsed.path
            if not path.startswith("/api/"):
                self._send_text(404, "not found")
                return
            if self.headers.get("X-NBS-Token") != server.token:
                self._send_text(403, json.dumps({"ok": False, "error": "token 无效"},
                                                ensure_ascii=False))
                return
            name = unquote(path[len("/api/"):])
            method = getattr(server.bridge, name, None)
            if method is None or not callable(method):
                self._send_text(200, json.dumps(
                    {"ok": False, "error": f"原生桥缺少方法 {name}()"}, ensure_ascii=False))
                return
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"[]"
            try:
                args = json.loads(raw.decode("utf-8") or "[]")
                if not isinstance(args, list):
                    args = [args]
            except ValueError:
                args = []
            try:
                result = method(*args)
            except TypeError:
                # 参数个数对不上时，退化成不带参数调用，尽量别让界面上报错
                try:
                    result = method()
                except Exception as exc:
                    result = json.dumps({"ok": False, "error": str(exc), }, ensure_ascii=False)
            except Exception as exc:
                result = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False)
            if not isinstance(result, str):
                result = json.dumps(result, ensure_ascii=False)
            self._send_text(200, result)

        def _send_text(self, code: int, text: str):
            body = text.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    return Handler


# ---------------------------------------------------------------------------
# GTK 应用
# ---------------------------------------------------------------------------

class DesktopApp:
    """主窗口。

    支持两种外壳：

    * ``gtk``（Linux/macOS）：GTK 窗口 + 内嵌 WebKitGTK，像个原生程序；
    * ``browser``（Windows 首选，也可作通用兜底）：起本地服务，用系统默认
      浏览器打开页面。好处是完全不需要 GTK/WebKit 的 Python 绑定——
      Windows 上装 GTK 极麻烦，而浏览器人人都有。

    两种模式跑的是**同一份界面和同一个原生桥**，功能没有区别。

    文件 / 目录对话框必须回到 UI 主线程：桥接方法运行在 HTTP 工作线程里。
    GTK 模式用 ``GLib.idle_add``，浏览器模式用主线程任务队列，
    两者都通过 :meth:`_on_main` 统一封装。
    """

    def __init__(self, bridge_module, paths, mode="gtk", port=0, open_browser=True):
        self.bridge_module = bridge_module
        self.paths = paths
        self.mode = mode
        self.port = port
        self.open_browser = open_browser
        self.window = None
        self.webview = None
        self.server = None
        self.bridge = None
        self._tasks = None
        self._tk_root = None

    # -- 主线程对话框 -----------------------------------------------------
    def _on_main(self, fn, *args):
        """把 fn 投递到 UI 主线程执行并阻塞等待结果。"""
        box = {}
        done = threading.Event()

        def run():
            try:
                box["value"] = fn(*args)
            except Exception as exc:
                box["error"] = exc
                box["value"] = None
            finally:
                done.set()

        if self.mode == "gtk":
            import gi
            from gi.repository import GLib
            GLib.idle_add(lambda: (run(), False)[1])
        else:
            # 浏览器模式：主线程轮询这个队列（见 run() 的循环）
            if self._tasks is None:
                import queue as _queue
                self._tasks = _queue.Queue()
            self._tasks.put(run)

        done.wait(timeout=180)   # 用户可能要慢慢找文件
        if "error" in box:
            return None
        return box.get("value")

    def ask_open_file(self, title: str, patterns) -> str:
        def run():
            from gi.repository import Gtk
            dialog = Gtk.FileChooserDialog(title=title, parent=self.window,
                                           action=Gtk.FileChooserAction.OPEN)
            dialog.add_buttons("取消", Gtk.ResponseType.CANCEL,
                               "打开", Gtk.ResponseType.OK)
            for label, pattern in patterns:
                filt = Gtk.FileFilter()
                filt.set_name(label)
                filt.add_pattern(pattern)
                dialog.add_filter(filt)
            try:
                response = dialog.run()
                if response == Gtk.ResponseType.OK:
                    return dialog.get_filename()
                return None
            finally:
                dialog.destroy()
        return self._on_main(run) or ""

    def ask_directory(self, title: str, current: str) -> str:
        def run():
            from gi.repository import Gtk
            dialog = Gtk.FileChooserDialog(title=title, parent=self.window,
                                           action=Gtk.FileChooserAction.SELECT_FOLDER)
            dialog.add_buttons("取消", Gtk.ResponseType.CANCEL,
                               "选择", Gtk.ResponseType.OK)
            if current and os.path.isdir(current):
                try:
                    dialog.set_current_folder(current)
                except Exception:
                    pass
            try:
                response = dialog.run()
                if response == Gtk.ResponseType.OK:
                    return dialog.get_filename()
                return None
            finally:
                dialog.destroy()
        return self._on_main(run) or ""

    # -- 启动 -------------------------------------------------------------
    def run(self) -> int:
        if self.mode == "browser":
            return self._run_browser()
        return self._run_gtk()

    # -- 浏览器模式 -------------------------------------------------------
    def _run_browser(self) -> int:
        """起本地服务并用系统浏览器打开；靠一个隐藏 tk 窗口维持主线程。

        tkinter 几乎是所有桌面 Python 的标准配置（Windows 官方安装包自带），
        比 GTK 好装得多。拿它只为：主线程跑事件循环 + 原生文件对话框。
        """
        self.paths.ensure()
        self.bridge = self.bridge_module.NativeBridge(self)

        resolved = self.port
        if not resolved:
            resolved = 0
        self.server = BridgeServer(self.bridge, WWW_DIR, port=resolved)
        try:
            self.server.start()
        except OSError as exc:
            print(f"启动本地服务失败: {exc}", file=sys.stderr)
            return 1

        url = self.server.index_url
        print("NBS2Droid 桌面版已启动")
        print(f"  页面地址: {url}")
        print(f"  数据目录: {self.paths.root}")
        print("  关闭这个窗口即可退出。")

        try:
            import tkinter as tk
            from tkinter import messagebox
        except ImportError:
            print("", file=sys.stderr)
            print("提示: 缺少 tkinter，文件选择框不可用（可以直接把路径填进界面输入框）。",
                  file=sys.stderr)
            print("Ubuntu/Debian: sudo apt install python3-tk", file=sys.stderr)
            return self._run_browser_no_tk(url)

        self._tk_root = tk.Tk()
        self._tk_root.title("NBS2Droid · 桌面版")
        self._tk_root.geometry("520x300")
        self._tk_root.configure(bg="#111418")
        self._tk_root.protocol("WM_DELETE_WINDOW", self._close_browser)

        frame = tk.Frame(self._tk_root, bg="#111418", padx=22, pady=18)
        frame.pack(fill="both", expand=True)

        tk.Label(frame, text="NBS2Droid 桌面版", bg="#111418", fg="#3ddc97",
                 font=("Microsoft YaHei", 18, "bold")).pack(anchor="w")
        tk.Label(frame, text="界面已在浏览器中打开", bg="#111418", fg="#e8edf3",
                 font=("Microsoft YaHei", 11)).pack(anchor="w", pady=(10, 2))
        tk.Label(frame, text=url, bg="#111418", fg="#9aa7b6",
                 font=("Consolas", 9), wraplength=460, justify="left").pack(anchor="w")
        tk.Label(frame, text=f"数据目录：{self.paths.root}", bg="#111418", fg="#6c7a8a",
                 font=("Microsoft YaHei", 9), wraplength=460,
                 justify="left").pack(anchor="w", pady=(8, 0))

        btns = tk.Frame(frame, bg="#111418")
        btns.pack(anchor="w", pady=(16, 0))

        def open_again():
            self._open_browser(url)

        import tkinter as _tk
        _tk.Button(btns, text="重新打开页面", command=open_again,
                   bg="#3ddc97", fg="#111418", relief="flat",
                   font=("Microsoft YaHei", 10), padx=14, pady=5).pack(side="left")
        _tk.Button(btns, text="退出", command=self._close_browser,
                   bg="#212830", fg="#e8edf3", relief="flat",
                   font=("Microsoft YaHei", 10), padx=14, pady=5).pack(side="left", padx=(8, 0))

        # 主线程任务泵：桥工作线程要靠它弹文件对话框
        def pump():
            if self._tasks is not None:
                while True:
                    try:
                        task = self._tasks.get_nowait()
                    except Exception:
                        break
                    try:
                        task()
                    except Exception:
                        pass
            try:
                self._tk_root.after(60, pump)
            except Exception:
                pass

        self._tk_root.after(60, pump)
        if self.open_browser:
            self._tk_root.after(350, open_again)
        try:
            self._tk_root.mainloop()
        except KeyboardInterrupt:
            pass
        self.server.stop()
        return 0

    def _run_browser_no_tk(self, url: str) -> int:
        """没有 tkinter 时退化：纯控制台，Ctrl+C 退出。"""
        if self.open_browser:
            self._open_browser(url)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            pass
        finally:
            self.server.stop()
        return 0

    def _open_browser(self, url: str) -> None:
        import webbrowser
        try:
            webbrowser.open(url)
        except Exception:
            pass

    def _close_browser(self) -> None:
        if self.server is not None:
            self.server.stop()
        if self._tk_root is not None:
            try:
                self._tk_root.destroy()
            except Exception:
                pass

    # -- GTK 模式 ---------------------------------------------------------
    def _run_gtk(self) -> int:
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, WebKit2, GLib

        self.paths.ensure()

        self.bridge = self.bridge_module.NativeBridge(self)
        self.server = BridgeServer(self.bridge, WWW_DIR)
        self.server.start()

        self.window = Gtk.Window(title="NBS2Droid · 桌面版")
        self.window.set_default_size(1280, 760)
        self.window.set_size_request(900, 560)
        self.window.connect("destroy", Gtk.main_quit)

        self.webview = WebKit2.WebView()
        settings = self.webview.get_settings()
        # 允许页面用同步 XHR 打本机回环（默认是允许的，这里显式打开以防策略变化）
        for prop, value in (
            ("enable-developer-extras", True),
            ("allow-file-access-from-file-urls", False),
            ("allow-universal-access-from-file-urls", False),
            ("enable-write-console-messages-to-stdout", True),
        ):
            try:
                settings.set_property(prop, value)
            except Exception:
                pass

        self.window.add(self.webview)
        self.window.show_all()

        self.webview.load_uri(self.server.index_url)

        def on_close(*_):
            if self.server:
                self.server.stop()
            Gtk.main_quit()

        self.window.connect("delete-event", lambda w, e: (on_close(), False)[1])
        Gtk.main()
        if self.server:
            self.server.stop()
        return 0


def main() -> int:
    import argparse
    parser = argparse.ArgumentParser(
        description="NBS2Droid 桌面版",
        epilog="不带 --mode 时自动选：有 GTK/WebKit 就用原生窗口，否则用浏览器。")
    parser.add_argument("--data-dir", default="", help="覆盖数据目录")
    parser.add_argument("--www", default="", help="覆盖界面资源目录")
    parser.add_argument("--mode", choices=("auto", "gtk", "browser"), default="auto",
                        help="界面外壳：gtk=原生窗口，browser=系统浏览器（默认 auto）")
    parser.add_argument("--port", type=int, default=0, help="固定桥服务端口（默认自动挑）")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--selftest", action="store_true",
                        help="不打开窗口，检查桥方法与引擎")
    parser.add_argument("--check", action="store_true",
                        help="只检查运行环境（Python/GUI 后端/引擎依赖）")
    args = parser.parse_args()

    global WWW_DIR
    if args.www:
        WWW_DIR = os.path.abspath(args.www)
    if not WWW_DIR:
        print("找不到界面资源目录 assets/www，请用 --www 指定。", file=sys.stderr)
        return 2

    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)

    import bridge as bridge_module
    paths = bridge_module.AppPaths(args.data_dir or None)
    paths.ensure()

    if args.check:
        return run_check(bridge_module)

    if args.selftest:
        return run_selftest(bridge_module, paths)

    mode = resolve_mode(args.mode)
    if mode == "browser" and args.mode == "auto":
        print("未检测到 GTK/WebKit 绑定，使用浏览器模式。")

    app = DesktopApp(bridge_module, paths, mode=mode, port=args.port,
                     open_browser=not args.no_browser)
    return app.run()


def gtk_available() -> bool:
    """GTK + WebKitGTK 的 Python 绑定是否都可用。"""
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, WebKit2  # noqa: F401
        return True
    except Exception:
        return False


def tk_available() -> bool:
    try:
        import tkinter  # noqa: F401
        return True
    except Exception:
        return False


def resolve_mode(requested: str) -> str:
    if requested == "gtk":
        if not gtk_available():
            print("警告: 指定了 --mode gtk 但 GTK/WebKit 绑定不可用，退回浏览器模式。",
                  file=sys.stderr)
            return "browser"
        return "gtk"
    if requested == "browser":
        return "browser"
    # auto：优先原生窗口
    return "gtk" if gtk_available() else "browser"


def run_check(bridge_module) -> int:
    """环境检查：告诉用户缺什么、该装什么。"""
    print("=== NBS2Droid 桌面版 环境检查 ===\n")
    print(f"Python      : {sys.version.split()[0]}  ({sys.executable})")

    gtk = gtk_available()
    tk = tk_available()
    print(f"GTK/WebKit  : {'可用（原生窗口）' if gtk else '不可用'}")
    print(f"tkinter     : {'可用（文件对话框）' if tk else '不可用'}")

    engine = bridge_module.find_engine()
    print(f"转换引擎    : {engine or '(未找到)'}")

    bridge_module.ensure_dep_path()
    import importlib.util
    deps = {}
    for module in ("pynbs", "mcschematic", "numpy"):
        deps[module] = importlib.util.find_spec(module) is not None
    for module, found in deps.items():
        print(f"依赖 {module:<12}: {'可用' if found else '缺失'}")

    print()
    missing = [m for m, f in deps.items() if not f]
    if missing:
        print(f"请安装缺失的依赖：pip install {' '.join(missing)}")
    if not gtk and not tk:
        print("建议安装 tkinter 以便使用文件对话框：")
        print("  Ubuntu/Debian: sudo apt install python3-tk")
        print("  Windows      : 官方 Python 安装包默认自带 tkinter")
    if not missing and (gtk or tk):
        print("环境就绪，可以启动。")
    print()
    mode = resolve_mode("auto")
    print(f"将使用界面外壳：{'GTK 原生窗口' if mode == 'gtk' else '系统浏览器'}")
    return 0 if not missing else 1


def run_selftest(bridge_module, paths) -> int:
    """无窗口自检：逐个调桥方法，确认返回都是合法 JSON。"""
    print("数据目录:", paths.root)
    print("界面目录:", WWW_DIR)
    print("引擎:", bridge_module.find_engine() or "(未找到)")

    class _Stub:
        paths = None

        def ask_open_file(self, *_a, **_k):
            return ""

        def ask_directory(self, *_a, **_k):
            return ""

    stub = _Stub()
    stub.paths = paths
    bridge = bridge_module.NativeBridge(stub)

    ok = 0
    bad = 0
    for name, args in [
        ("version", ()),
        ("snapshot", ()),
        ("versions", ()),
        ("readProject", ()),
        ("readInstruments", ()),
        ("listPlugins", ()),
        ("pluginsDir", ()),
        ("outputInfo", ()),
        ("getOutputDir", ()),
        ("convertLogPath", ()),
        ("progress", ()),
        ("extendedPresets", ("",)),
    ]:
        try:
            result = getattr(bridge, name)(*args)
        except Exception as exc:
            print(f"  ✗ {name}: 抛异常 {exc}")
            bad += 1
            continue
        if name == "version":
            print(f"  ✓ version -> {result}")
            ok += 1
            continue
        try:
            payload = json.loads(result)
        except ValueError:
            print(f"  ✗ {name}: 返回不是 JSON -> {result[:80]}")
            bad += 1
            continue
        if isinstance(payload, dict) and payload.get("ok") is False:
            print(f"  ! {name}: ok=false -> {payload.get('error')}")
        else:
            print(f"  ✓ {name}")
        ok += 1

    print(f"\n通过 {ok}，异常 {bad}")
    return 0 if bad == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
