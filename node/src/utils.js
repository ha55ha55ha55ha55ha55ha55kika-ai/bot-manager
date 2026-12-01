import fs from 'fs';
import path from 'path';

const CONFIG_PATH = path.resolve('./config.json');
const LOG_PATH = path.resolve('./bot.log');

export function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const defaultConfig = {
      server: { host: 'localhost', port: 25565, version: '1.21.11' },
      bots: [],
      activeBot: null
    };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaultConfig, null, 2));
    return defaultConfig;
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
}

export function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

export function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  try {
    fs.appendFileSync(LOG_PATH, line);
  } catch {
    // logging must never crash the CLI
  }
}

const DIRECTIONS = [
  { max: 22.5, name: 'Север' },
  { max: 67.5, name: 'Северо-запад' },
  { max: 112.5, name: 'Запад' },
  { max: 157.5, name: 'Юго-запад' },
  { max: 202.5, name: 'Юг' },
  { max: 247.5, name: 'Юго-восток' },
  { max: 292.5, name: 'Восток' },
  { max: 337.5, name: 'Северо-восток' },
  { max: 360.01, name: 'Север' }
];

// Matches the project's own convention: 0=Север, 90=Запад, 180=Юг, 270=Восток
export function yawToDirection(yaw) {
  const normalized = ((yaw % 360) + 360) % 360;
  for (const dir of DIRECTIONS) {
    if (normalized < dir.max) return dir.name;
  }
  return 'Север';
}

export function heartsBar(value, max = 20, icon = '❤') {
  const filled = Math.round((value / max) * 10);
  return icon.repeat(Math.max(0, filled)) + '·'.repeat(Math.max(0, 10 - filled));
}

export function foodBar(value, max = 20) {
  return heartsBar(value, max, '🍗');
}

export function timeAgo(timestampMs) {
  if (!timestampMs) return '—';
  const seconds = ((Date.now() - timestampMs) / 1000).toFixed(1);
  return `${seconds} сек назад`;
}

export function progressBar(percent, width = 25) {
  const filled = Math.round((percent / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled));
}

export function guiTypeName(type) {
  if (!type) return 'Неизвестно';
  const t = type.replace('minecraft:', '');
  if (t.startsWith('generic_9x')) return 'Сундук';
  if (t === 'furnace' || t === 'blast_furnace' || t === 'smoker') return 'Печь';
  if (t === 'crafting') return 'Верстак';
  if (t === 'merchant') return 'Торговец';
  if (t === 'hopper') return 'Воронка';
  if (t === 'enchantment') return 'Стол зачарований';
  if (t === 'beacon') return 'Маяк';
  if (t === 'brewing_stand') return 'Варочная стойка';
  if (t === 'anvil') return 'Наковальня';
  if (t === 'shulker_box') return 'Шалкер-ящик';
  return t;
}
