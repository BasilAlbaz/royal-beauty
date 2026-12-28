@echo off
setlocal
title ROYAL BEAUTY - Install Node.js LTS

echo ==========================================
echo   ROYAL BEAUTY - تجهيز متطلبات التشغيل
echo ==========================================
echo.

where.exe winget >nul 2>nul
if errorlevel 1 goto no_winget

echo سيتم تثبيت Node.js LTS الرسمي عبر Windows Package Manager (winget).
echo قد يعرض مثبت Windows طلب موافقة UAC لإتمام التثبيت.
echo.
winget install --id OpenJS.NodeJS.LTS --exact --source winget --accept-source-agreements --accept-package-agreements
if errorlevel 1 goto install_failed

echo.
echo اكتمل طلب تثبيت Node.js LTS.
echo أغلق هذه النافذة وافتح PowerShell جديدة لتحديث PATH.
echo تحقق بالأمرين: node --version  ثم  npm --version
echo ثم انتقل إلى مجلد المشروع وشغّل: npm start
echo لم يتم تشغيل التطبيق أو تثبيت حزم npm تلقائيا.
goto finish

:no_winget
echo لم يتم العثور على winget في هذا الجهاز.
echo افتح صفحة التنزيل الرسمية لـ Node.js واختر إصدار LTS:
echo https://nodejs.org/en/download
start "" "https://nodejs.org/en/download"
echo بعد التثبيت، افتح PowerShell جديدة ثم تحقق من node و npm.
echo شغّل المشروع يدويا من مجلده باستخدام: npm start
goto finish

:install_failed
echo.
echo تعذر تثبيت Node.js بواسطة winget.
echo يمكنك تنزيل إصدار LTS من المصدر الرسمي:
echo https://nodejs.org/en/download
start "" "https://nodejs.org/en/download"
echo بعد التثبيت، افتح PowerShell جديدة ثم تحقق من node و npm.

:finish
echo.
pause
endlocal
