@echo off
rem Compiles the Asha Reader Bridge into build\asha-reader-bridge.jar (needs JDK 17+ on PATH).
setlocal
cd /d "%~dp0"
if exist build rmdir /s /q build
mkdir build\classes
dir /s /b src\*.java > build\sources.txt
javac -encoding UTF-8 --release 17 -cp "lib\*" -d build\classes @build\sources.txt
if errorlevel 1 (
  echo Build FAILED
  exit /b 1
)
jar --create --file build\asha-reader-bridge.jar -C build\classes .
echo Built build\asha-reader-bridge.jar
