# Боты — APK

Менеджер Mineflayer-ботов в виде Android-приложения: внутри APK работает Node.js 18 (nodejs-mobile),
а экран приложения — твоя веб-панель (порт 5000).

## Сборка (Termux + GitHub)

```bash
cd ~/BotManager
git init && git add . && git commit -m "apk"
git branch -M main
git remote add origin https://github.com/<ник>/<репо>.git
git push -u origin main
```

Через 5–8 минут APK будет здесь:
`https://github.com/<ник>/<репо>/releases/download/latest/BotManager.apk`

Скачать в Termux: `curl -L -o ~/storage/downloads/BotManager.apk <ссылка>`

## Что где
- `node/` — твой бот (src/, config.default.json). Править код ботов нужно здесь.
- `app/` — Android-оболочка (WebView + сервис, который держит Node живым).
- `.github/workflows/build.yml` — сборка.

Данные (config.json, friends.json, bot.log) лежат в памяти приложения и не стираются при обновлении APK.
Не работают в APK: `/вьювер` и `/инвентарь` (тяжёлые пакеты с текстурами на ~400 МБ). Остальное — как в Termux.
