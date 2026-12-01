// Точка входа для APK: то же, что startCli(), но без терминала.
// Поднимает BotManager и веб-панель на 127.0.0.1:5000, а WebView в приложении её открывает.
import fs from 'fs';
import path from 'path';

const dataDir = process.argv[2] || process.cwd();
const port = Number(process.argv[3] || 5000);
fs.mkdirSync(dataDir, { recursive: true });
process.chdir(dataDir); // config.json, friends.json, bot.log лежат здесь и переживают обновления APK

const defaultConfig = path.join(path.dirname(new URL(import.meta.url).pathname), 'config.default.json');
if (!fs.existsSync('config.json') && fs.existsSync(defaultConfig)) {
  fs.copyFileSync(defaultConfig, 'config.json');
}
const defaultFriends = path.join(path.dirname(new URL(import.meta.url).pathname), 'friends.default.json');
if (!fs.existsSync('friends.json')) {
  if (fs.existsSync(defaultFriends)) fs.copyFileSync(defaultFriends, 'friends.json');
  else fs.writeFileSync('friends.json', '[]');
}

const { BotManager } = await import('./src/BotManager.js');
const { log } = await import('./src/utils.js');

// Как и в CLI: сетевые ошибки не должны ронять весь процесс.
process.on('uncaughtException', (e) => log(`uncaughtException: ${e?.stack || e}`));
process.on('unhandledRejection', (e) => log(`unhandledRejection: ${e?.stack || e}`));

const manager = new BotManager();
await manager.startWebPanel(port);
console.log(`PANEL_READY ${port}`);
