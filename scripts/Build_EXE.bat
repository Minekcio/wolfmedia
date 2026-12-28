@echo off
setlocal
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
cd /d "%~dp0\.."

set "ROOT_DIR=%CD%"
set "TARGET_DIR=%~1"
if "%TARGET_DIR%"=="" set "TARGET_DIR=%ROOT_DIR%\WolfMedia"
if "%TARGET_DIR:~-1%"=="\" set "TARGET_DIR=%TARGET_DIR:~0,-1%"

set "BUILD_MODE=%~2"
set "UI_LANG=%~3"
set "NO_PAUSE=%~4"

if "%BUILD_MODE%"=="" set "BUILD_MODE=1"
if "%UI_LANG%"=="" set "UI_LANG=EN"

if /I "%UI_LANG%"=="PL" goto LANG_PL
goto LANG_EN

:LANG_PL
set "MSG_HEADER=WolfMedia - Kompilator aplikacji"
set "MSG_BUILD_UI=Budowanie interfejsu React + TypeScript..."
set "MSG_ERR_UI=BLAD: Brak backend\ui_dist\index.html i nie udalo sie zbudowac UI przez npm."
set "MSG_ERR_NO_PY=Nie znaleziono Pythona 3.10+! Zainstaluj Python z python.org i zaznacz Add Python to PATH."
set "MSG_ERR_LOCK=BLAD: Nie mozna nadpisac WolfMedia.exe - zamknij uruchomiony program i sprobuj ponownie."
set "MSG_VENV=Przygotowywanie czystego srodowiska budowania [.venv_wolfmedia]..."
set "MSG_NUITKA_PIP=[Nuitka] Instalacja pywebview, pillow i nuitka w czystym venv..."
set "MSG_NUITKA_BUILD=[Nuitka] Kompilacja natywnego WolfMedia.exe - przy 1. razie moze pobrac MinGW64..."
set "MSG_NUITKA_ERR=BLAD kompilacji Nuitka! Sprzatam pliki tymczasowe..."
set "MSG_PI_PIP=[PyInstaller] Instalacja pywebview, pillow i pyinstaller w czystym venv..."
set "MSG_PI_BUILD=[PyInstaller] Pakowanie WolfMedia.exe + Data\..."
set "MSG_PI_ERR=BLAD kompilacji PyInstaller! Sprzatam pliki tymczasowe..."
set "MSG_SUCCESS=SUKCES! Zbudowano czysty folder programu:"
goto START

:LANG_EN
set "MSG_HEADER=WolfMedia - Application Builder"
set "MSG_BUILD_UI=Building React + TypeScript UI..."
set "MSG_ERR_UI=ERROR: Missing backend\ui_dist\index.html and automatic npm build failed."
set "MSG_ERR_NO_PY=Python 3.10+ not found! Install Python from python.org and check Add Python to PATH."
set "MSG_ERR_LOCK=ERROR: Cannot overwrite WolfMedia.exe - close running WolfMedia and try again."
set "MSG_VENV=Preparing clean build environment [.venv_wolfmedia]..."
set "MSG_NUITKA_PIP=[Nuitka] Installing pywebview, pillow, and nuitka in clean venv..."
set "MSG_NUITKA_BUILD=[Nuitka] Compiling native WolfMedia.exe - may download MinGW64 on first run..."
set "MSG_NUITKA_ERR=Nuitka compilation ERROR! Cleaning up temporary files..."
set "MSG_PI_PIP=[PyInstaller] Installing pywebview, pillow, and pyinstaller in clean venv..."
set "MSG_PI_BUILD=[PyInstaller] Packaging WolfMedia.exe + Data\..."
set "MSG_PI_ERR=PyInstaller compilation ERROR! Cleaning up temporary files..."
set "MSG_SUCCESS=SUCCESS! Built clean application folder:"
goto START

:START
echo ========================================================================
echo   %MSG_HEADER%
echo ========================================================================
echo Target: %TARGET_DIR%
echo.

if not exist "%ROOT_DIR%\WolfMedia.py" (
    echo ERROR: WolfMedia.py not found in %ROOT_DIR%
    if not "%NO_PAUSE%"=="1" pause
    exit /b 1
)

REM Build React UI automatically if missing
if exist "%ROOT_DIR%\backend\ui_dist\index.html" goto UI_READY
if not exist "%ROOT_DIR%\frontend\package.json" goto UI_MISSING
where npm.cmd >nul 2>nul
if errorlevel 1 goto UI_MISSING

echo %MSG_BUILD_UI%
pushd "%ROOT_DIR%\frontend"
if not exist "node_modules" call npm.cmd install --no-audit --no-fund
call npm.cmd run build
popd

if exist "%ROOT_DIR%\backend\ui_dist\index.html" goto UI_READY

:UI_MISSING
echo %MSG_ERR_UI%
if not "%NO_PAUSE%"=="1" pause
exit /b 1

:UI_READY
if exist "%TARGET_DIR%\.git" (
    echo Refusing to build over a Git checkout.
    exit /b 1
)
if not exist "%TARGET_DIR%" mkdir "%TARGET_DIR%" >nul 2>nul

REM Backup user data before rebuilding
set "BACKUP_DIR=%ROOT_DIR%\.wolfmedia_user_backup"
if exist "%BACKUP_DIR%" rmdir /S /Q "%BACKUP_DIR%" 2>nul
if not exist "%TARGET_DIR%\Data" goto AFTER_BACKUP

mkdir "%BACKUP_DIR%" >nul 2>nul
for %%D in (tools models) do (
    if exist "%TARGET_DIR%\Data\%%D" xcopy /E /I /Y /Q "%TARGET_DIR%\Data\%%D" "%BACKUP_DIR%\%%D\" >nul 2>nul
)
for %%F in (config.json presets.json) do (
    if exist "%TARGET_DIR%\Data\%%F" copy /Y "%TARGET_DIR%\Data\%%F" "%BACKUP_DIR%\%%F" >nul 2>nul
)

:AFTER_BACKUP
if exist "%TARGET_DIR%\WolfMedia.exe" del /F /Q "%TARGET_DIR%\WolfMedia.exe" >nul 2>nul
if exist "%TARGET_DIR%\WolfMedia.exe" (
    echo %MSG_ERR_LOCK%
    if not "%NO_PAUSE%"=="1" pause
    exit /b 1
)

rmdir /S /Q "%TARGET_DIR%" 2>nul
mkdir "%TARGET_DIR%" >nul 2>nul

call :CLEANUP_TEMP

set "PY_CMD="
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul && set "PY_CMD=python"
if not defined PY_CMD (
    py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul && set "PY_CMD=py -3"
)
if not defined PY_CMD (
    echo %MSG_ERR_NO_PY%
    if not "%NO_PAUSE%"=="1" pause
    exit /b 1
)

echo %MSG_VENV%
%PY_CMD% -m venv "%ROOT_DIR%\.venv_wolfmedia"
if errorlevel 1 goto BUILD_FAIL
set "BUILD_PY=%ROOT_DIR%\.venv_wolfmedia\Scripts\python.exe"

if "%BUILD_MODE%"=="2" goto BUILD_PYINSTALLER
goto BUILD_NUITKA

:BUILD_NUITKA
echo.
echo %MSG_NUITKA_PIP%
"%BUILD_PY%" -m pip install --disable-pip-version-check --no-warn-script-location pywebview pillow certifi numpy onnxruntime-directml nuitka ordered-set
if errorlevel 1 goto BUILD_FAIL

set "NUITKA_ICON="
if exist "%ROOT_DIR%\assets\wolfmedia_icon.ico" (
    set "NUITKA_ICON=--windows-icon-from-ico=assets/wolfmedia_icon.ico --include-data-file=assets/wolfmedia_icon.ico=Data/wolfmedia_icon.ico"
)
if exist "%ROOT_DIR%\assets\wolfmedia_crimson.ico" (
    set "NUITKA_ICON=%NUITKA_ICON% --include-data-file=assets/wolfmedia_crimson.ico=Data/wolfmedia_crimson.ico"
)
if exist "%ROOT_DIR%\assets\wolfmedia_amber.ico" (
    set "NUITKA_ICON=%NUITKA_ICON% --include-data-file=assets/wolfmedia_amber.ico=Data/wolfmedia_amber.ico"
)
if exist "%ROOT_DIR%\assets\wolfmedia_violet.ico" (
    set "NUITKA_ICON=%NUITKA_ICON% --include-data-file=assets/wolfmedia_violet.ico=Data/wolfmedia_violet.ico"
)

set "NUITKA_CC="
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" goto CHECK_CL
for /f "usebackq delims=" %%V in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2^>nul`) do (
    if not "%%V"=="" set "NUITKA_CC=--msvc=latest"
)
:CHECK_CL
if "%NUITKA_CC%"=="" (
    where cl.exe >nul 2>nul && set "NUITKA_CC=--msvc=latest"
)
if not "%NUITKA_CC%"=="" (
    echo [Nuitka] Detected MSVC Build Tools - using --msvc=latest.
) else (
    echo [Nuitka] MSVC not found - using MinGW64 compiler.
)

set "NUITKA_SLIM=--nofollow-import-to=pydoc --nofollow-import-to=doctest --nofollow-import-to=pdb --nofollow-import-to=test --nofollow-import-to=unittest --nofollow-import-to=tkinter --nofollow-import-to=xmlrpc --nofollow-import-to=ftplib --nofollow-import-to=smtplib --nofollow-import-to=imaplib --nofollow-import-to=poplib --nofollow-import-to=telnetlib --nofollow-import-to=sympy --nofollow-import-to=mpmath --nofollow-import-to=scipy --nofollow-import-to=matplotlib --nofollow-import-to=numpy.testing --nofollow-import-to=numpy.f2py --nofollow-import-to=numpy.distutils --nofollow-import-to=onnxruntime.transformers --nofollow-import-to=onnxruntime.quantization --nofollow-import-to=onnxruntime.tools --nofollow-import-to=onnxruntime.training --nofollow-import-to=webview.platforms.gtk --nofollow-import-to=webview.platforms.cocoa --nofollow-import-to=webview.platforms.qt --nofollow-import-to=webview.platforms.android --nofollow-import-to=distutils --nofollow-import-to=setuptools --nofollow-import-to=pkg_resources --nofollow-import-to=pip --nofollow-import-to=ensurepip --nofollow-import-to=lib2to3 --nofollow-import-to=curses --nofollow-import-to=idlelib --nofollow-import-to=turtle --nofollow-import-to=venv"
set "PYTHONPATH=%ROOT_DIR%\backend"
set "NUITKA_OUT=%TEMP%\wolfmedia_nuitka_out"
if exist "%NUITKA_OUT%" rmdir /S /Q "%NUITKA_OUT%" 2>nul
mkdir "%NUITKA_OUT%" >nul 2>nul

echo.
echo %MSG_NUITKA_BUILD%
"%BUILD_PY%" -m nuitka --standalone --jobs=%NUMBER_OF_PROCESSORS% %NUITKA_CC% --windows-console-mode=disable --assume-yes-for-downloads %NUITKA_SLIM% --output-dir="%NUITKA_OUT%" --include-package=wolfmedia_app --include-module=onnxruntime --include-package=onnxruntime.capi --include-package-data=onnxruntime.capi --include-data-dir=backend/ui_dist=Data/ui_dist %NUITKA_ICON% --company-name="Minekcio" --product-name="WolfMedia" --file-description="WolfMedia - Local Media Suite" --copyright="Copyright 2026 Minekcio" --file-version=1.1.0.1 --product-version=1.1.0.0 --output-filename=WolfMedia.exe WolfMedia.py
if errorlevel 1 (
    echo %MSG_NUITKA_ERR%
    goto BUILD_FAIL
)

if not exist "%NUITKA_OUT%\WolfMedia.dist\WolfMedia.exe" goto BUILD_FAIL

if not exist "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" (
    if exist "%NUITKA_OUT%\WolfMedia.dist\webview\lib\runtimes\win-x64\native\WebView2Loader.dll" (
        copy /Y "%NUITKA_OUT%\WolfMedia.dist\webview\lib\runtimes\win-x64\native\WebView2Loader.dll" "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" >nul
    )
)
if not exist "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" (
    if exist "%ROOT_DIR%\.venv_wolfmedia\Lib\site-packages\webview\lib\runtimes\win-x64\native\WebView2Loader.dll" (
        copy /Y "%ROOT_DIR%\.venv_wolfmedia\Lib\site-packages\webview\lib\runtimes\win-x64\native\WebView2Loader.dll" "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" >nul
    )
)
if not exist "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" (
    if exist "%ROOT_DIR%\.venv_wolfmedia\Lib\site-packages\webview\lib\x64\WebView2Loader.dll" (
        copy /Y "%ROOT_DIR%\.venv_wolfmedia\Lib\site-packages\webview\lib\x64\WebView2Loader.dll" "%NUITKA_OUT%\WolfMedia.dist\WebView2Loader.dll" >nul
    )
)

xcopy /E /I /Y /Q "%NUITKA_OUT%\WolfMedia.dist\*" "%TARGET_DIR%\" >nul
if not exist "%TARGET_DIR%\Data" mkdir "%TARGET_DIR%\Data" >nul 2>nul
if exist "%ROOT_DIR%\scripts\WolfMedia.exe.config" copy /Y "%ROOT_DIR%\scripts\WolfMedia.exe.config" "%TARGET_DIR%\WolfMedia.exe.config" >nul 2>nul
if exist "%ROOT_DIR%\extension\manifest.json" xcopy /E /I /Y /Q "%ROOT_DIR%\extension" "%TARGET_DIR%\extension\" >nul 2>nul
if exist "%ROOT_DIR%\LICENSE" copy /Y "%ROOT_DIR%\LICENSE" "%TARGET_DIR%\Data\LICENSE" >nul 2>nul
if exist "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" copy /Y "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" "%TARGET_DIR%\Data\THIRD-PARTY-LICENSES.md" >nul 2>nul
goto RESTORE_AND_FINISH

:BUILD_PYINSTALLER
echo.
echo %MSG_PI_PIP%
"%BUILD_PY%" -m pip install --disable-pip-version-check --no-warn-script-location pywebview pillow certifi numpy onnxruntime-directml pyinstaller
if errorlevel 1 goto BUILD_FAIL

set "EXTRA_ARGS="
if exist "%ROOT_DIR%\assets\wolfmedia_icon.ico" (
    set "EXTRA_ARGS=%EXTRA_ARGS% --icon assets/wolfmedia_icon.ico --add-data assets/wolfmedia_icon.ico;."
)
if exist "%ROOT_DIR%\assets\wolfmedia_crimson.ico" (
    set "EXTRA_ARGS=%EXTRA_ARGS% --add-data assets/wolfmedia_crimson.ico;."
)
if exist "%ROOT_DIR%\assets\wolfmedia_amber.ico" (
    set "EXTRA_ARGS=%EXTRA_ARGS% --add-data assets/wolfmedia_amber.ico;."
)
if exist "%ROOT_DIR%\assets\wolfmedia_violet.ico" (
    set "EXTRA_ARGS=%EXTRA_ARGS% --add-data assets/wolfmedia_violet.ico;."
)
if exist "%ROOT_DIR%\scripts\version_info.txt" (
    set "EXTRA_ARGS=%EXTRA_ARGS% --version-file scripts/version_info.txt"
)

echo %MSG_PI_BUILD%
"%BUILD_PY%" -m PyInstaller --onedir --contents-directory Data --noconsole --noupx --clean --name WolfMedia --paths backend %EXTRA_ARGS% --add-data "backend/ui_dist;ui_dist" --collect-all webview --collect-all onnxruntime --collect-submodules wolfmedia_app WolfMedia.py
if errorlevel 1 (
    echo %MSG_PI_ERR%
    goto BUILD_FAIL
)

if not exist "%ROOT_DIR%\dist\WolfMedia\WolfMedia.exe" goto BUILD_FAIL
xcopy /E /I /Y /Q "%ROOT_DIR%\dist\WolfMedia\*" "%TARGET_DIR%\" >nul
if not exist "%TARGET_DIR%\Data" mkdir "%TARGET_DIR%\Data" >nul 2>nul
if exist "%ROOT_DIR%\scripts\WolfMedia.exe.config" copy /Y "%ROOT_DIR%\scripts\WolfMedia.exe.config" "%TARGET_DIR%\WolfMedia.exe.config" >nul 2>nul
if exist "%ROOT_DIR%\extension\manifest.json" xcopy /E /I /Y /Q "%ROOT_DIR%\extension" "%TARGET_DIR%\extension\" >nul 2>nul
if exist "%ROOT_DIR%\LICENSE" copy /Y "%ROOT_DIR%\LICENSE" "%TARGET_DIR%\Data\LICENSE" >nul 2>nul
if exist "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" copy /Y "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" "%TARGET_DIR%\Data\THIRD-PARTY-LICENSES.md" >nul 2>nul
goto RESTORE_AND_FINISH

:RESTORE_AND_FINISH
if not exist "%BACKUP_DIR%" goto AFTER_RESTORE
for %%D in (tools models) do (
    if exist "%BACKUP_DIR%\%%D" xcopy /E /I /Y /Q "%BACKUP_DIR%\%%D" "%TARGET_DIR%\Data\%%D\" >nul 2>nul
)
for %%F in (config.json presets.json) do (
    if exist "%BACKUP_DIR%\%%F" copy /Y "%BACKUP_DIR%\%%F" "%TARGET_DIR%\Data\%%F" >nul 2>nul
)
rmdir /S /Q "%BACKUP_DIR%" 2>nul

:AFTER_RESTORE
call :CLEANUP_TEMP
echo.
echo %MSG_SUCCESS%
echo   %TARGET_DIR%\WolfMedia.exe
if not "%NO_PAUSE%"=="1" pause
exit /b 0

:BUILD_FAIL
call :CLEANUP_TEMP
if not "%NO_PAUSE%"=="1" pause
exit /b 1

:CLEANUP_TEMP
for %%D in (.venv_wolfmedia WolfMedia.build WolfMedia.dist WolfMedia.onefile-build build dist) do (
    if exist "%ROOT_DIR%\%%D" rmdir /S /Q "%ROOT_DIR%\%%D" 2>nul
)
if exist "%TEMP%\wolfmedia_nuitka_out" rmdir /S /Q "%TEMP%\wolfmedia_nuitka_out" 2>nul
if exist "%ROOT_DIR%\WolfMedia.spec" del /F /Q "%ROOT_DIR%\WolfMedia.spec" >nul 2>nul
if exist "%ROOT_DIR%\nuitka-crash-report.xml" del /F /Q "%ROOT_DIR%\nuitka-crash-report.xml" >nul 2>nul
exit /b 0
