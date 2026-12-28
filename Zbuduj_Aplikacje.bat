@echo off
setlocal
cd /d "%~dp0"

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"

set "APP_OUT=%ROOT_DIR%\WolfMedia"

echo ========================================================================
echo   WolfMedia - Quick Installer / Build From Source
echo ========================================================================
echo.
echo Choose language / Wybierz jezyk:
echo   [1] English - default / domyslny
echo   [2] Polski
echo.
set "LANG_CHOICE=1"
set /p "LANG_CHOICE=Choice / Wybor [1]: "
if "%LANG_CHOICE%"=="2" (
    set "UI_LANG=PL"
    goto LANG_PL
)
set "UI_LANG=EN"
goto LANG_EN

:LANG_PL
set "MSG_DIR=Katalog"
set "MSG_TARGET=Folder docelowy"
set "MSG_MODE_TITLE=Wybierz tryb kompilacji:"
set "MSG_MODE_1=  [1] Nuitka [domyslny] - natywny C/C++, ok. 2-4 min, czyste EXE + Data\"
set "MSG_MODE_2=  [2] PyInstaller - szybki build ~25 s - czyste EXE + Data\"
set "MSG_MODE_PROMPT=Wybierz 1 lub 2 [domyslnie 1]: "
set "MSG_INVALID=Nieprawidlowy wybor."
set "MSG_ERR_SCRIPT=BLAD: Brak pliku scripts\Build_EXE.bat!"
set "MSG_CLEAN_PROMPT=Usunac pliki zrodlowe po zbudowaniu i zostawic tylko folder WolfMedia? [T/N, domyslnie T]: "
set "MSG_GIT_KEEP=[Git] Wykryto folder .git - pomijam pytanie o usuwanie i zachowuje pliki zrodlowe."
set "MSG_CLEANING=Sprzatanie plikow zrodlowych - zostaje tylko gotowy folder WolfMedia..."
set "MSG_DONE=GOTOWE! Zbudowano czysta aplikacje WolfMedia:"
goto SHOW_MENU

:LANG_EN
set "MSG_DIR=Directory"
set "MSG_TARGET=Target folder"
set "MSG_MODE_TITLE=Choose build mode:"
set "MSG_MODE_1=  [1] Nuitka [default] - native C/C++, ~2-4 min, clean EXE + Data\"
set "MSG_MODE_2=  [2] PyInstaller - fast build ~25 s - clean EXE + Data\"
set "MSG_MODE_PROMPT=Choose 1 or 2 [default 1]: "
set "MSG_INVALID=Invalid choice."
set "MSG_ERR_SCRIPT=ERROR: Missing scripts\Build_EXE.bat!"
set "MSG_CLEAN_PROMPT=Clean up source files after build and keep only the WolfMedia folder? [Y/N, default Y]: "
set "MSG_GIT_KEEP=[Git] Detected .git repository - skipping cleanup prompt and keeping source files."
set "MSG_CLEANING=Cleaning up source files - keeping only the ready WolfMedia folder..."
set "MSG_DONE=DONE! Built clean WolfMedia application:"
goto SHOW_MENU

:SHOW_MENU
echo.
echo %MSG_DIR%: %ROOT_DIR%
echo %MSG_TARGET%: %APP_OUT%
echo.
echo %MSG_MODE_TITLE%
echo %MSG_MODE_1%
echo %MSG_MODE_2%
echo.
set "BUILD_MODE=1"
set /p "BUILD_MODE=%MSG_MODE_PROMPT%"
if "%BUILD_MODE%"=="" set "BUILD_MODE=1"
if not "%BUILD_MODE%"=="1" if not "%BUILD_MODE%"=="2" (
    echo %MSG_INVALID%
    pause
    exit /b 1
)
echo.

set "CLEAN_AFTER_BUILD=0"
if exist "%ROOT_DIR%\.git" (
    echo %MSG_GIT_KEEP%
    echo.
    goto AFTER_CLEAN_PROMPT
)

set "CLEAN_AFTER_BUILD=1"
set "CLEAN_CHOICE=Y"
set /p "CLEAN_CHOICE=%MSG_CLEAN_PROMPT%"
if /I "%CLEAN_CHOICE%"=="N" set "CLEAN_AFTER_BUILD=0"
if /I "%CLEAN_CHOICE%"=="NO" set "CLEAN_AFTER_BUILD=0"
if /I "%CLEAN_CHOICE%"=="NIE" set "CLEAN_AFTER_BUILD=0"
echo.

:AFTER_CLEAN_PROMPT
if not exist "%ROOT_DIR%\scripts\Build_EXE.bat" (
    echo %MSG_ERR_SCRIPT%
    pause
    exit /b 1
)

call "%ROOT_DIR%\scripts\Build_EXE.bat" "%APP_OUT%" "%BUILD_MODE%" "%UI_LANG%" 1
if errorlevel 1 (
    echo.
    pause
    exit /b 1
)

call :COPY_LEGAL_TO_DATA "%APP_OUT%\Data"

echo.
echo ========================================================================
echo %MSG_DONE%
echo   %APP_OUT%\WolfMedia.exe
echo ========================================================================
start "" "%APP_OUT%\WolfMedia.exe"

if "%CLEAN_AFTER_BUILD%"=="1" (
    call :CLEAN_EXTRACTED_SOURCES
    (goto) 2>nul & del "%~f0"
)
exit /b 0

:COPY_LEGAL_TO_DATA
if not exist "%~1" exit /b 0
if exist "%ROOT_DIR%\LICENSE" copy /Y "%ROOT_DIR%\LICENSE" "%~1\LICENSE" >nul 2>nul
if exist "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" copy /Y "%ROOT_DIR%\THIRD-PARTY-LICENSES.md" "%~1\THIRD-PARTY-LICENSES.md" >nul 2>nul
exit /b 0

:CLEAN_EXTRACTED_SOURCES
if exist "%ROOT_DIR%\.git" exit /b 0
echo %MSG_CLEANING%
for %%D in (backend frontend extension assets scripts tests docs .github .venv_wolfmedia .pytest_cache .ruff_cache build dist) do (
    if exist "%ROOT_DIR%\%%D" rmdir /S /Q "%ROOT_DIR%\%%D" 2>nul
)
for %%F in (.gitignore .gitattributes README.md ROADMAP.md LICENSE THIRD-PARTY-LICENSES.md pyproject.toml WolfMedia.py) do (
    if exist "%ROOT_DIR%\%%F" del /F /Q "%ROOT_DIR%\%%F" >nul 2>nul
)
exit /b 0
