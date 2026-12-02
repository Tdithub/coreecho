@echo off
cd /d "%~dp0"
if defined DSH_HOME set "COREECHO_EMBED_DISCOVERY=%DSH_HOME%\coreecho\embedding-service.json"
set "COREECHO_EMBED_PORT=18765"
set "COREECHO_EMBED_DEFAULT_MODEL=bge-m3"
node embedding-service.mjs > service.log 2>&1
