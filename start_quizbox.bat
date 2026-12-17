@echo off
setlocal
cd /d "%~dp0quizbox-mvp"

if not exist "requirements.txt" (
  echo ERROR: Cannot find quizbox-mvp\requirements.txt.
  echo Keep this BAT file in the QuizBox repository root.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo Python environment not found. Starting setup...
  call "%~dp0setup_quizbox.bat"
  if errorlevel 1 exit /b 1
  cd /d "%~dp0quizbox-mvp"
)

echo Starting QuizBox...
echo Organizer page: http://localhost:8000/organizer
echo Keep this window open while using the app. Press Ctrl+C to stop the server.
echo On phones, use the LAN address printed below and keep devices on the same Wi-Fi network.
echo.
".venv\Scripts\python.exe" -m uvicorn backend.main:app --host 0.0.0.0 --port 8000

if errorlevel 1 (
  echo.
  echo QuizBox stopped with an error. If dependencies are missing, run setup_quizbox.bat.
  pause
)
