@echo off
chcp 65001 > nul
title VOLA STORE PAYMENT BOT
if not exist node_modules (
  echo Installing the bot files, please wait...
  call npm install
)
:top
cls
node index.js
echo.
echo The bot stopped. Press any key to start it again...
pause > nul
goto top
