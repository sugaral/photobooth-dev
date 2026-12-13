@echo off
netsh advfirewall firewall delete rule name="Photobooth Web 8000" >nul 2>&1
netsh advfirewall firewall add rule name="Photobooth Web 8000" dir=in action=allow protocol=TCP localport=8000 profile=private,public
