@echo off
rem ==========================================================================
rem  NBS2Droid 桌面版 —— Windows 启动脚本
rem
rem  做三件事：
rem    1. 找到可用的 Python（没装就帮忙打开下载页 / 尝试用 winget 装）
rem    2. 自动补齐缺失的依赖（pynbs / mcschematic / numpy）
rem    3. 按合适的外壳启动（有 GTK 绑定就开原生窗口，否则用浏览器）
rem
rem  双击就能用；也可以加参数：check / selftest / --port 8765
rem ==========================================================================

setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul 2>&1
cd /d "%~dp0"

set "APP_TITLE=NBS2Droid 桌面版"
set "PYTHON_EXE="
set "MODE=%NBS2DROID_MODE%"
if not defined MODE set "MODE=auto"

echo.
echo ==========================================
echo   %APP_TITLE%
echo ==========================================
echo.

rem -------------------------------------------------------------------------
rem 1. 找 Python
rem -------------------------------------------------------------------------
rem 优先用 py 启动器（Windows 官方安装包的标配，能挑到最新版本），
rem 其次试 python / python3。要求 3.10 以上。
call :find_python
if not defined PYTHON_EXE goto :no_python

echo [1/3] Python: %PYTHON_EXE%
"%PYTHON_EXE%" -c "import sys; sys.exit(0 if sys.version_info>=(3,10) else 1)" >nul 2>&1
if errorlevel 1 (
    echo.
    echo   需要 Python 3.10 或更高版本。
    echo   检测到的版本：
    "%PYTHON_EXE%" --version
    echo.
    echo   请安装新版 Python：https://www.python.org/downloads/
    echo   安装时记得勾选 "Add Python to PATH"。
    echo.
    pause
    exit /b 1
)

rem -------------------------------------------------------------------------
rem 2. 补齐依赖
REM   逐个 import 检查，只装缺的；这样重复运行也很快。
rem -------------------------------------------------------------------------
echo [2/3] 检查运行依赖...
set "NEED_PIP="
call :check_dep pynbs
call :check_dep mcschematic
call :check_dep numpy

if defined NEED_PIP (
    echo.
    echo   缺少依赖: %NEED_PIP%
    echo   正在安装，请稍候（首次可能需要一两分钟）...
    echo.
    "%PYTHON_EXE%" -m pip install --upgrade pip --quiet --disable-pip-version-check 2>nul
    "%PYTHON_EXE%" -m pip install %NEED_PIP% --disable-pip-version-check
    if errorlevel 1 (
        echo.
        echo   自动安装失败，试试手动执行：
        echo     "%PYTHON_EXE%" -m pip install %NEED_PIP%
        echo.
        echo   如果是网络问题，可以换国内镜像：
        echo     "%PYTHON_EXE%" -m pip install %NEED_PIP% -i https://pypi.tuna.tsinghua.edu.cn/simple
        echo.
        pause
        exit /b 1
    )
    rem 装完再验一遍
    set "STILL_MISSING="
    set "NEED_PIP="
    call :check_dep pynbs
    call :check_dep mcschematic
    call :check_dep numpy
    if defined NEED_PIP (
        echo.
        echo   依赖仍然缺失: %NEED_PIP%
        echo   请手动安装后重试。
        pause
        exit /b 1
    )
    echo   依赖安装完成。
) else (
    echo   依赖齐全。
)

rem -------------------------------------------------------------------------
rem 3. 启动
rem -------------------------------------------------------------------------
echo [3/3] 启动应用...
echo.

"%PYTHON_EXE%" app.py %*
set "EXIT_CODE=%ERRORLEVEL%"

if not "%EXIT_CODE%"=="0" (
    echo.
    echo 应用退出，代码 %EXIT_CODE%
    echo 如果窗口一闪而过，多半是缺少依赖或端口被占用。
    echo 可以先跑环境检查看看：
    echo   "%PYTHON_EXE%" app.py --check
    echo.
    pause
)
exit /b %EXIT_CODE%


rem ==========================================================================
rem  子程序
rem ==========================================================================

:find_python
rem py 启动器：用 -3 明确要 Python 3
where py >nul 2>&1
if not errorlevel 1 (
    py -3 -c "import sys" >nul 2>&1
    if not errorlevel 1 (
        rem 拿到真实的 exe 路径，避免后面混用
        for /f "delims=" %%p in ('py -3 -c "import sys; print(sys.executable)"') do set "PYTHON_EXE=%%p"
        if defined PYTHON_EXE exit /b 0
    )
)
where python >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%p in ('python -c "import sys; print(sys.executable)"') do set "PYTHON_EXE=%%p"
    if defined PYTHON_EXE exit /b 0
)
where python3 >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%p in ('python3 -c "import sys; print(sys.executable)"') do set "PYTHON_EXE=%%p"
)
exit /b 0

:check_dep
rem 参数：模块名。缺失就追加到 NEED_PIP
"%PYTHON_EXE%" -c "import %~1" >nul 2>&1
if errorlevel 1 (
    if defined NEED_PIP (
        set "NEED_PIP=%NEED_PIP% %~1"
    ) else (
        set "NEED_PIP=%~1"
    )
)
exit /b 0

:no_python
echo   没有找到 Python。
echo.
echo   正在尝试用 winget 自动安装...
where winget >nul 2>&1
if errorlevel 1 goto :manual_install
winget install --id Python.Python.3.12 --source winget --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto :manual_install
echo.
echo   安装完成。请关闭这个窗口后重新双击运行（PATH 需要刷新一次）。
echo.
pause
exit /b 0

:manual_install
echo   请手动安装 Python 3.10+ :
echo     https://www.python.org/downloads/
echo.
echo   重要：安装向导第一页勾选 "Add Python to PATH"
echo.
start "" "https://www.python.org/downloads/"
pause
exit /b 1
