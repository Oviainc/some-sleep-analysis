@echo off
REM Nemuno — build Nemuno.exe on Windows (Alienware / any Win 10/11 PC)
REM Double-click, or run from a terminal in this folder.
setlocal
where python >nul 2>nul || (echo Python 3.11+ not found. Install from python.org and tick "Add to PATH". & pause & exit /b 1)
python -m venv .venv
call .venv\Scripts\activate.bat
python -m pip install --upgrade pip
pip install -r requirements.txt
pyinstaller --noconfirm --onefile --windowed --name Nemuno run_nemuno.py
echo.
echo Built: dist\Nemuno.exe
echo Copy Nemuno.exe anywhere and double-click to run. Data lives in %%APPDATA%%\Nemuno
pause
