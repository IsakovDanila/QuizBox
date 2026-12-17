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
  echo Creating Python virtual environment...
  py -3.11 -m venv .venv
  if errorlevel 1 (
    echo ERROR: Python 3.11 was not found. Install Python 3.11 and enable the Python Launcher.
    pause
    exit /b 1
  )
)

echo Installing QuizBox dependencies...
".venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 goto :failed
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 goto :failed

echo.
echo Setup complete. Run start_quizbox.bat from the repository root to launch QuizBox.
pause
exit /b 0

:failed
echo.
echo ERROR: Setup failed. Check your internet connection and try again.
pause
exit /b 1
