@echo off
setlocal
cd /d "%~dp0planner\app" || exit /b 1
if not exist node_modules\.bin\vite.cmd (
  call npm.cmd ci
  if errorlevel 1 exit /b 1
)
call npm.cmd run dev -- --open --strictPort
