@echo off
rem 环境检查：只看不装。出问题时先跑这个，把结果发出来。
rem ==========================================================================
chcp 65001 >nul 2>&1
cd /d "%~dp0"

set "PYTHON_EXE="
where py >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%p in ('py -3 -c "import sys; print(sys.executable)" 2^>nul') do set "PYTHON_EXE=%%p"
)
if not defined PYTHON_EXE (
    where python >nul 2>&1
    if not errorlevel 1 (
        for /f "delims=" %%p in ('python -c "import sys; print(sys.executable)" 2^>nul') do set "PYTHON_EXE=%%p"
    )
)

if not defined PYTHON_EXE (
    echo 没有找到 Python。请先安装 Python 3.10+:
    echo   https://www.python.org/downloads/
    pause
    exit /b 1
)

"%PYTHON_EXE%" app.py --check
echo.
pause
