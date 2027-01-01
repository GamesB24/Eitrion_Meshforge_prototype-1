@echo off
rem Ethri launcher for Windows.
setlocal
set "ETHRI_PY="
if exist "%~dp0Ethri_Engine\.venv\Scripts\python.exe" set "ETHRI_PY="%~dp0Ethri_Engine\.venv\Scripts\python.exe""
if defined ETHRI_PY goto launch
py -3.11 -c "import sys" >nul 2>nul
if not errorlevel 1 set "ETHRI_PY=py -3.11"
if defined ETHRI_PY goto launch
py -3.12 -c "import sys" >nul 2>nul
if not errorlevel 1 set "ETHRI_PY=py -3.12"
if defined ETHRI_PY goto launch
py -3.10 -c "import sys" >nul 2>nul
if not errorlevel 1 set "ETHRI_PY=py -3.10"
if defined ETHRI_PY goto launch
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" >nul 2>nul
if not errorlevel 1 set "ETHRI_PY=py -3"
if defined ETHRI_PY goto launch
python -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" >nul 2>nul
if not errorlevel 1 set "ETHRI_PY=python"
if defined ETHRI_PY goto launch
echo Python 3.10+ was not found. Install Python 3.11 from https://www.python.org/downloads/
echo and tick "Add python.exe to PATH". Then run this file again.
set "ETHRI_RC=1"
goto finish
:launch
%ETHRI_PY% "%~dp0Ethri_Engine\scripts\ethri_launcher.py" install %*
set "ETHRI_RC=%ERRORLEVEL%"
:finish
if not "%ETHRI_RC%"=="0" if not defined ETHRI_NO_PAUSE pause
exit /b %ETHRI_RC%
