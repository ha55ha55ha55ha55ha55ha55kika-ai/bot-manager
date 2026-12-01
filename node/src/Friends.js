// Our own clan/team friends list (not the server's built-in friend system).
// Shared by all bots in this manager and persisted to friends.json so it
// survives restarts.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRIENDS_FILE = path.resolve('./friends.json'); // cwd = папка данных приложения

function load() {
  try {
    const raw = fs.readFileSync(FRIENDS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function save(list) {
  fs.writeFileSync(FRIENDS_FILE, JSON.stringify(list, null, 2));
}

let friends = load();

// /friend add <ник> - returns false if already a friend.
export function addFriend(nickname) {
  const clean = (nickname || '').trim();
  if (!clean) throw new Error('Укажите ник: /friend add <ник>');
  if (isFriend(clean)) return false;
  friends.push(clean);
  save(friends);
  return true;
}

export function isFriend(nickname) {
  const lower = (nickname || '').toLowerCase();
  return friends.some((f) => f.toLowerCase() === lower);
}

export function listFriends() {
  return [...friends];
}
