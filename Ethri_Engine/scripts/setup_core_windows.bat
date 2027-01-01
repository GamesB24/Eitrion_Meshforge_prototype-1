@echo off
rem Lightweight MeshForge / Ethri setup for Windows: editor, projects, Play, Agent Link.
rem Skips the ~8 GB image-to-3D stack (PyTorch, TripoSR). Run setup_windows.bat instead if you need generation.
setlocal
cd /d "%~dp0.."
set "PY="
where py >nul 2>nul && set "PY=py -3"
if not defined PY where python >nul 2>nul && set "PY=python"
if not defined PY (
  echo Python 3 was not found. Install Python 3.11 or newer from https://www.python.org/downloads/ and tick "Add python.exe to PATH".
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" %PY% -m venv .venv
if errorlevel 1 ( echo Could not create .venv & pause & exit /b 1 )
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements-core.txt
if errorlevel 1 ( echo Install failed. Check your internet connection and run this again. & pause & exit /b 1 )
".venv\Scripts\python.exe" -c "import fastapi, uvicorn, websockets; print('Core packages OK')"
if errorlevel 1 ( pause & exit /b 1 )
echo core> ".venv\meshforge_setup_ok.txt"
echo.
echo Setup finished. Start MeshForge with:  run_windows.bat
echo Or from a terminal:  .venv\Scripts\python -m meshforge.server --project data\scenes\farm-arena\farm-arena-character.mfproj --open
pause
