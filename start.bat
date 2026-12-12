@echo off
chcp 65001 >nul
echo ========================================
echo   Запуск сервера PC Build
echo ========================================
echo.

REM Переход в папку server относительно самого bat-файла
cd /d "%~dp0server"

echo Текущая папка: %cd%
echo.

REM Проверяем и устанавливаем зависимости
if exist requirements.txt (
    echo Проверка зависимостей...
    pip install -r requirements.txt --quiet
) else (
    echo ОШИБКА: Файл requirements.txt не найден!
    pause
    exit /b
)

echo.
echo Запуск сервера...
echo ========================================
py main.py

REM Если сервер упал, ждем нажатия клавиши, чтобы прочитать ошибку
if %errorlevel% neq 0 (
    echo.
    echo ПРОИЗОШЛА ОШИБКА! См. сообщение выше.
    pause
) else (
    echo.
    echo Сервер успешно остановлен. Нажмите любую клавишу...
    pause >nul
)
