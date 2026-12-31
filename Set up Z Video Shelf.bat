@echo off
title Z Video Shelf
if not exist "%~dp0z_video_shelf.py" (
  echo Please extract the whole zip first: right-click it and choose "Extract All".
  echo Then run this file from the extracted folder.
  pause
  exit /b
)
py -3 --version >nul 2>&1
if not errorlevel 1 (
  py -3 "%~dp0z_video_shelf.py" --setup
  goto done
)
python --version >nul 2>&1
if not errorlevel 1 (
  python "%~dp0z_video_shelf.py" --setup
  goto done
)
echo Python was not found. Install it from https://www.python.org/downloads/
echo and tick "Add python.exe to PATH" during setup. Then run this again.
pause
exit /b
:done
if errorlevel 1 pause
timeout /t 4 >nul
