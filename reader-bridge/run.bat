@echo off
rem Starts the Asha Reader Bridge. Keep this window open while using the RFID readers from the website.
setlocal
cd /d "%~dp0"
if not exist build\asha-reader-bridge.jar call build.bat || exit /b 1
title Asha Reader Bridge
java -Dbridge.home="%~dp0." -Djava.library.path="%~dp0natives" -cp "build\asha-reader-bridge.jar;lib\*" com.asha.bridge.BridgeMain
pause
