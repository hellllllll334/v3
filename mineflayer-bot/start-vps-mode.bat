@echo off
title Sky Builder Panel (VPS mode)
cd /d "%~dp0"
rem For a Windows VPS: other devices can open https://THIS-VPS-IP:4040 and log in with the password shown below.
rem Open port 4040 in Windows Firewall once:
netsh advfirewall firewall show rule name="Sky Builder Panel" >nul 2>nul || netsh advfirewall firewall add rule name="Sky Builder Panel" dir=in action=allow protocol=TCP localport=4040 >nul 2>nul
Sky-Builder-Panel.exe --vps
pause
