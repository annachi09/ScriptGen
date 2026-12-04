@echo off
REM ScriptGen - team launcher (RJ 2026-12-03). Double-click to start.
REM Checks GitHub for a new release, updates the code (your data folder is kept), sets up a portable
REM Python on the first run and starts the app. Details: tools\launcher\scriptgen_launcher.ps1, TEAM_SETUP.md.
REM Options: ScriptGen.bat -NoUpdate   |   ScriptGen.bat -ResetToken
REM Everything runs on ONE line so an update can never change this file while cmd is still reading it.
cd /d "%~dp0" & powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\launcher\scriptgen_launcher.ps1" %* & pause & exit /b
