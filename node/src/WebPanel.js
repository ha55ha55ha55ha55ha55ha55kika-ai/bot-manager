import http from 'http';
import express from 'express';
import { parseCommand } from './CommandParser.js';
import { handleCommand } from './CLI.js';

// Перехватывает всё, что команда пишет через console.log, пока выполняется
// fn, и возвращает это как массив строк - так панель показывает ровно то
// же самое, что видно в терминале, не дублируя логику вывода.
async function captureOutput(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  };
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines;
}

async function runLine(manager, rawLine) {
  const line = rawLine.trim();
  if (!line) return { ok: false, output: ['Пустая команда'] };
  const withSlash = line.startsWith('/') ? line : `/${line}`;
  const parsed = parseCommand(withSlash);
  if (!parsed) return { ok: false, output: [`Не удалось разобрать: ${line}`] };
  const output = await captureOutput(async () => {
    try {
      await handleCommand(manager, parsed);
    } catch (err) {
      console.log(`✗ Ошибка: ${err.message}`);
    }
  });
  return { ok: true, output };
}

function botToJson(bot, manager) {
  const pos = bot.getPosition();
  return {
    nickname: bot.nickname,
    active: bot.nickname === manager.activeBot,
    status: bot.state.status,
    health: bot.getHealth(),
    food: bot.getFood(),
    selectedSlot: bot.state.selectedSlot,
    yaw: Math.round(bot.state.yaw),
    guiOpen: bot.state.guiOpen,
    position: pos ? { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) } : null,
    viewerPort: bot.viewerPort,
    inventoryPort: bot.inventoryPort,
    lastCommand: bot.lastCommand
  };
}

export function startWebPanel(manager, port) {
  const app = express();
  app.use(express.json());

  app.get('/', (req, res) => {
    res.type('html').send(PAGE_HTML);
  });

  app.get('/api/status', (req, res) => {
    res.json({
      activeBot: manager.activeBot,
      bots: manager.getAllBots().map((b) => botToJson(b, manager))
    });
  });

  app.post('/api/command', async (req, res) => {
    const command = String(req.body?.command || '');
    const result = await runLine(manager, command);
    res.json(result);
  });

  const server = http.createServer(app);
  server.listen(port);
  return server;
}

// Один самодостаточный HTML-файл: тёмная тема в тон термуксовому терминалу,
// крупные кнопки под палец, без сборки и внешних зависимостей - открывается
// из телефонного браузера как обычная страница.
const PAGE_HTML = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>Bot Manager</title>
<style>
  :root {
    --bg: #0b0f0d;
    --panel: #131a17;
    --line: #22302a;
    --text: #d7e4de;
    --dim: #7c9088;
    --accent: #4fd68c;
    --accent-dim: #2a5a42;
    --danger: #e2685a;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, Roboto, 'Segoe UI', sans-serif;
    padding: 12px 12px 32px;
  }
  h1 {
    font-size: 17px;
    font-weight: 600;
    margin: 4px 0 14px;
    letter-spacing: 0.2px;
  }
  h2 {
    font-size: 12px;
    font-weight: 600;
    color: var(--dim);
    margin: 20px 0 8px;
  }
  .bots {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding-bottom: 4px;
  }
  .bot-pill {
    flex: none;
    border: 1px solid var(--line);
    background: var(--panel);
    color: var(--text);
    border-radius: 999px;
    padding: 8px 14px;
    font-size: 13px;
    white-space: nowrap;
  }
  .bot-pill.active {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--accent-dim);
  }
  .card {
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 12px;
    margin-top: 10px;
  }
  .stat-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 13px;
    color: var(--dim);
  }
  .stat-row b { color: var(--text); font-weight: 600; }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
    gap: 8px;
    margin-top: 8px;
  }
  button {
    font-family: inherit;
    border: 1px solid var(--line);
    background: #1a221d;
    color: var(--text);
    border-radius: 8px;
    padding: 12px 6px;
    font-size: 13px;
    min-height: 44px;
  }
  button:active { background: var(--accent-dim); border-color: var(--accent); }
  button.wide { grid-column: span 2; }
  button.danger { color: var(--danger); }
  .row {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }
  .row input {
    flex: 1;
  }
  input, select {
    font-family: inherit;
    background: #0e1512;
    border: 1px solid var(--line);
    color: var(--text);
    border-radius: 8px;
    padding: 10px;
    font-size: 14px;
    min-width: 0;
  }
  a { color: var(--accent); }
  #log {
    background: #050806;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 8px;
    font-family: ui-monospace, Menlo, monospace;
    font-size: 12px;
    line-height: 1.5;
    height: 160px;
    overflow-y: auto;
    white-space: pre-wrap;
    margin-top: 8px;
  }
  #newBotForm { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
  .broadcast-card { padding: 10px 12px; }
  .switch-row {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13px;
    color: var(--text);
  }
  .switch-row input { width: 20px; height: 20px; accent-color: var(--accent); }
</style>
</head>
<body>
  <h1>🤖 Bot Manager</h1>

  <div id="bots" class="bots"></div>
  <div id="newBotForm">
    <input id="newBotName" placeholder="ник нового бота">
    <button onclick="createBot()">+ Создать</button>
    <button onclick="postCommand('/инфо')">Инфо</button>
  </div>

  <div class="card" id="statusCard">—</div>

  <div class="card broadcast-card">
    <label class="switch-row">
      <input type="checkbox" id="broadcastToggle">
      <span>🔁 Слать на всех ботов (/общ-)</span>
    </label>
  </div>

  <h2>Основное</h2>
  <div class="grid">
    <button onclick="send('/пуск')">Пуск</button>
    <button onclick="send('/стоп')">Стоп</button>
    <button onclick="send('/показ')">Обновить</button>
  </div>

  <h2>Движение (WASD)</h2>
  <div class="row">
    <input id="walkDist" type="number" step="0.5" min="0.5" value="1" placeholder="блоков">
  </div>
  <div class="grid">
    <button onclick="walk('вперед')">↑ Вперёд</button>
    <button onclick="walk('назад')">↓ Назад</button>
    <button onclick="walk('влево')">← Влево</button>
    <button onclick="walk('вправо')">→ Вправо</button>
  </div>

  <h2>Слот хотбара</h2>
  <div class="grid" id="slots"></div>

  <h2>Взгляд</h2>
  <div class="grid">
    <button onclick="send('/взгляд 0')">Север</button>
    <button onclick="send('/взгляд 90')">Запад</button>
    <button onclick="send('/взгляд 180')">Юг</button>
    <button onclick="send('/взгляд 270')">Восток</button>
    <button onclick="send('/наклон -90')">Вверх</button>
    <button onclick="send('/наклон 0')">Прямо</button>
    <button onclick="send('/наклон 90')">Вниз</button>
  </div>

  <h2>Действия</h2>
  <div class="grid">
    <button onclick="send('/лкм')">ЛКМ</button>
    <button onclick="send('/пкм')">ПКМ</button>
    <button onclick="send('/еда')">Еда</button>
    <button onclick="send('/шифт')">Шифт вкл</button>
    <button onclick="send('/шифт выкл')">Шифт выкл</button>
    <button onclick="send('/удар 1')">Удар вкл</button>
    <button onclick="send('/удар выкл')">Удар выкл</button>
    <button onclick="send('/удар-моб вкл')">Удар-моб вкл</button>
    <button onclick="send('/удар-моб выкл')">Удар-моб выкл</button>
    <button onclick="send('/еда-авто')">Еда-авто</button>
    <button onclick="send('/еда-авто-слот')">Еда-авто-слот</button>
    <button class="wide" onclick="send('/выбросить все')">Дроп всё (инвентарь+броня)</button>
    <button class="wide danger" onclick="send('/выбросить-все-все')">Дроп всё + эндер-сундук</button>
  </div>

  <h2>Выбросить слот</h2>
  <div class="row">
    <input id="dropSlot" type="number" min="1" max="9" placeholder="слот 1-9">
    <button onclick="dropSlot()">Выбросить</button>
  </div>

  <h2>GUI (сундук / печь / верстак)</h2>
  <div class="row">
    <input id="guiSlot" type="number" min="0" placeholder="номер слота GUI">
  </div>
  <div class="grid">
    <button onclick="send('/гуи-слот ' + val('guiSlot'))">Выбрать слот</button>
    <button onclick="send('/клик ' + val('guiSlot'))">ЛКМ по слоту</button>
    <button onclick="send('/пкм-гуи ' + val('guiSlot'))">ПКМ по слоту</button>
    <button class="wide" onclick="send('/закрыть')">Закрыть GUI</button>
  </div>
  <div class="row">
    <input id="moveFrom" type="number" min="0" placeholder="откуда">
    <input id="moveTo" type="number" min="0" placeholder="куда">
    <button onclick="send('/переместить ' + val('moveFrom') + ' ' + val('moveTo'))">Переместить</button>
  </div>

  <h2>Добыча</h2>
  <div class="row">
    <input id="mineBlock" placeholder="блок (напр. камень)">
    <input id="mineCount" type="number" min="1" placeholder="кол-во" style="max-width:90px">
  </div>
  <div class="grid">
    <button class="wide" onclick="send('/добудь ' + val('mineBlock') + ' ' + val('mineCount'))">Копать</button>
    <button class="wide danger" onclick="send('/добудь стоп')">Стоп добычи</button>
  </div>

  <h2>Фермы</h2>
  <div class="row">
    <button onclick="postCommand('/ферма список')">Список типов</button>
  </div>
  <div class="row">
    <input id="farmType" type="number" min="1" max="10" placeholder="номер фермы">
    <input id="farmRadius" type="number" min="1" value="12" placeholder="радиус" style="max-width:90px">
  </div>
  <div class="grid">
    <button class="wide" onclick="send('/ферма пуск ' + val('farmType') + ' ' + val('farmRadius'))">Запустить ферму</button>
    <button class="wide danger" onclick="send('/ферма выкл')">Остановить ферму</button>
  </div>

  <h2>Чат</h2>
  <div class="row">
    <input id="chatText" placeholder="сообщение">
    <button onclick="sendChat()">➤</button>
  </div>

  <h2>Следовать</h2>
  <div class="row">
    <input id="followName" placeholder="ник игрока">
    <button onclick="sendFollow()">Идти</button>
    <button onclick="send('/следуй выкл')">Стоп</button>
  </div>

  <h2>Друзья</h2>
  <div class="row">
    <input id="friendName" placeholder="ник">
    <button onclick="addFriend()">Добавить</button>
  </div>

  <h2>Просмотр</h2>
  <div class="grid">
    <button class="wide" onclick="send('/вьювер')">Открыть вьювер</button>
    <button class="wide" onclick="send('/вьювер выкл')">Вьювер выкл</button>
    <button class="wide" onclick="send('/инвентарь')">Открыть инвентарь</button>
    <button class="wide" onclick="send('/инвентарь выкл')">Инвентарь выкл</button>
  </div>

  <h2>Своя команда</h2>
  <div class="row">
    <input id="rawCmd" placeholder="/добудь камень 10">
    <button onclick="sendRaw()">➤</button>
  </div>

  <div id="log"></div>

<script>
let state = { bots: [], activeBot: null };

function log(lines) {
  const el = document.getElementById('log');
  for (const line of lines) el.textContent += line + '\\n';
  el.scrollTop = el.scrollHeight;
}

// Читает значение поля по id (используется, чтобы не плодить отдельную
// функцию на каждую кнопку с одним и тем же полем ввода).
function val(id) {
  return document.getElementById(id).value.trim();
}

// Отправляет команду как есть, без учёта переключателя "на всех ботов" -
// им пользуются кнопки, которые не привязаны к конкретному активному боту
// (создать бота, переключиться, /инфо).
async function postCommand(command) {
  const res = await fetch('/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command })
  });
  const data = await res.json();
  log(['> ' + command, ...data.output]);
  refresh();
  return data;
}

// Обычная отправка команды активному боту. Если включён переключатель
// "на всех ботов", команда вида "/чат привет" превращается в "/общ-чат
// привет" - сервер сам скажет, если конкретная команда не рассылается.
async function send(command) {
  const broadcast = document.getElementById('broadcastToggle').checked;
  const finalCommand = broadcast ? command.replace(/^\//, '/общ-') : command;
  return postCommand(finalCommand);
}

function sendChat() {
  const el = document.getElementById('chatText');
  if (!el.value.trim()) return;
  send('/чат ' + el.value);
  el.value = '';
}

function sendFollow() {
  const el = document.getElementById('followName');
  if (!el.value.trim()) return;
  send('/следуй ' + el.value);
}

function sendRaw() {
  const el = document.getElementById('rawCmd');
  if (!el.value.trim()) return;
  send(el.value);
  el.value = '';
}

function walk(direction) {
  const distEl = document.getElementById('walkDist');
  const blocks = parseFloat(distEl.value) || 1;
  send('/' + direction + ' ' + blocks);
}

function dropSlot() {
  const slot = val('dropSlot');
  if (!slot) return;
  send('/выбросить ' + slot);
}

function addFriend() {
  const el = document.getElementById('friendName');
  if (!el.value.trim()) return;
  send('/friend add ' + el.value);
  el.value = '';
}

function createBot() {
  const el = document.getElementById('newBotName');
  if (!el.value.trim()) return;
  postCommand('/бот создать ' + el.value);
  el.value = '';
}

function switchBot(nickname) {
  postCommand('/бот ' + nickname);
}

function renderSlots() {
  const el = document.getElementById('slots');
  el.innerHTML = '';
  for (let i = 1; i <= 9; i++) {
    const b = document.createElement('button');
    b.textContent = i;
    b.onclick = () => send('/слот ' + i);
    el.appendChild(b);
  }
}

function render() {
  const botsEl = document.getElementById('bots');
  botsEl.innerHTML = '';
  for (const b of state.bots) {
    const pill = document.createElement('button');
    pill.className = 'bot-pill' + (b.active ? ' active' : '');
    pill.textContent = b.nickname + ' · ' + b.status;
    pill.onclick = () => switchBot(b.nickname);
    botsEl.appendChild(pill);
  }

  const active = state.bots.find((b) => b.active);
  const card = document.getElementById('statusCard');
  if (!active) {
    card.innerHTML = 'Нет ботов. Создай через форму выше.';
    return;
  }
  const pos = active.position ? active.position.x + ', ' + active.position.y + ', ' + active.position.z : '—';
  const viewerLink = active.viewerPort
    ? '<a href="http://localhost:' + active.viewerPort + '" target="_blank">вьювер :' + active.viewerPort + '</a>'
    : 'вьювер выкл';
  const invLink = active.inventoryPort
    ? '<a href="http://localhost:' + active.inventoryPort + '" target="_blank">инвентарь :' + active.inventoryPort + '</a>'
    : 'инвентарь выкл';
  card.innerHTML =
    '<div class="stat-row">' +
    '<span>Бот: <b>' + active.nickname + '</b></span>' +
    '<span>Статус: <b>' + active.status + '</b></span>' +
    '<span>HP: <b>' + active.health + '</b></span>' +
    '<span>Голод: <b>' + active.food + '</b></span>' +
    '<span>Слот: <b>' + active.selectedSlot + '</b></span>' +
    '<span>Взгляд: <b>' + active.yaw + '°</b></span>' +
    '<span>Позиция: <b>' + pos + '</b></span>' +
    '<span>GUI: <b>' + (active.guiOpen || '—') + '</b></span>' +
    '<span>' + viewerLink + '</span>' +
    '<span>' + invLink + '</span>' +
    '</div>';
}

async function refresh() {
  try {
    const res = await fetch('/api/status');
    state = await res.json();
    render();
  } catch (err) {
    // сеть моргнула - подождём следующего опроса
  }
}

renderSlots();
refresh();
setInterval(refresh, 2500);
</script>
</body>
</html>`;
