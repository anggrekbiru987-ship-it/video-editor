@echo off
setlocal
echo ============================================
echo   Membuat Installer ^& Portable .EXE
echo   Kinemara Studio (Windows x64)
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js belum terpasang. Unduh dari https://nodejs.org lalu jalankan ulang file ini.
  pause
  exit /b 1
)

echo [1/4] Memasang dependensi proyek...
call npm install --legacy-peer-deps --no-audit --no-fund
if errorlevel 1 exit /b 1

echo [2/4] Memasang Electron ^& Electron Builder (dev)...
call npm install -D electron@^35.0.0 electron-builder@^25.1.8 --legacy-peer-deps --no-audit --no-fund
if errorlevel 1 exit /b 1

echo [3/4] Membangun aplikasi web (Vite) ^& server bundle...
call npm run build
if errorlevel 1 exit /b 1
call npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=electron/server.mjs
if errorlevel 1 exit /b 1

if not exist "electron\icon.ico" (
  if exist "public\favicon.ico" copy /Y "public\favicon.ico" "electron\icon.ico" >nul
)

echo [4/4] Memaketkan menjadi file .exe Windows...
set CSC_IDENTITY_AUTO_DISCOVERY=false
call npx electron-builder --win --x64 --config electron-builder.json --publish never
if errorlevel 1 exit /b 1

echo.
echo [SELESAI] File .exe tersedia di dalam folder: release\
echo   - Kinemara-Studio-Portable.exe (langsung jalankan tanpa install)
echo   - Kinemara-Studio-Setup-0.0.0-x64.exe (installer lengkap)
pause
