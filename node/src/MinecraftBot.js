import mineflayer from 'mineflayer';
import { Vec3 } from 'vec3';
import { log, yawToDirection } from './utils.js';
import { isFriend } from './Friends.js';
import { getFarmType, runFarmLoop } from './Farms.js';

// Русские названия -> id блока в Minecraft (1.13+ "flattened" ids, подходит
// для 1.16.5). Если названия нет в словаре, используем то, что ввели,
// как есть (для случаев, когда сразу пишут английский id).
const RU_BLOCK_ALIASES = {
  'уголь': 'coal_ore', 'уголёк': 'coal_ore',
  'железо': 'iron_ore', 'жд': 'iron_ore', 'айрон': 'iron_ore',
  'золото': 'gold_ore',
  'алмаз': 'diamond_ore', 'диамант': 'diamond_ore', 'даймонд': 'diamond_ore',
  'редстоун': 'redstone_ore', 'редстоан': 'redstone_ore',
  'лазурит': 'lapis_ore', 'лазурь': 'lapis_ore',
  'изумруд': 'emerald_ore',
  'незерит': 'ancient_debris', 'незеритовый лом': 'ancient_debris', 'лом': 'ancient_debris',
  'кварц': 'nether_quartz_ore',
  'камень': 'stone', 'булыжник': 'cobblestone', 'булык': 'cobblestone',
  'песок': 'sand', 'гравий': 'gravel', 'глина': 'clay',
  'дерево': 'oak_log', 'бревно': 'oak_log', 'лог': 'oak_log',
  'дуб': 'oak_log', 'берёза': 'birch_log', 'береза': 'birch_log',
  'ель': 'spruce_log', 'акация': 'acacia_log',
  'тёмный дуб': 'dark_oak_log', 'темный дуб': 'dark_oak_log', 'джунгли': 'jungle_log',
  'обсидиан': 'obsidian', 'нетеррак': 'netherrack', 'незеррак': 'netherrack',
  'глоустоун': 'glowstone', 'светокамень': 'glowstone',
  'эндстоун': 'end_stone', 'конец камня': 'end_stone',
  'андезит': 'andesite', 'диорит': 'diorite', 'гранит': 'granite'
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Достаёт читаемый текст из названия предмета: на 1.12 это строка с
// цветовыми кодами (§a), на 1.13+ - JSON-компонент {"text":..., "extra":[...]}.
function textFromChat(raw) {
  if (raw === null || raw === undefined) return '';
  let v = raw;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('{') || t.startsWith('[') || t.startsWith('"')) {
      try { v = JSON.parse(t); } catch { /* обычная строка */ }
    }
  }
  if (typeof v === 'string') return v.replace(/§./g, '');
  if (Array.isArray(v)) return v.map(textFromChat).join('');
  if (typeof v === 'object') return String(v.text ?? '').replace(/§./g, '') + textFromChat(v.extra);
  return String(v);
}

// Голова игрока: на 1.13+ это player_head, на 1.12 - skull с metadata 3.
function isPlayerHead(item) {
  if (!item) return false;
  if (item.name === 'player_head') return true;
  return (item.name === 'skull' || item.name === 'skull_item') &&
    (item.metadata === undefined || item.metadata === 3);
}

// Обычная скорость ходьбы в vanilla ~4.317 блока/сек (0.2158 блока за тик,
// 20 тиков/сек). Используется, чтобы прикинуть, сколько держать зажатой
// клавишу движения ради нужного расстояния - это оценка, а не телепорт:
// лаг, столкновения с блоками и т.п. могут сбить точность на доли блока.
const WALK_BLOCKS_PER_SEC = 4.317;
const DIRECTION_CONTROL = {
  'вперед': 'forward', 'вперёд': 'forward',
  'назад': 'back',
  'влево': 'left',
  'вправо': 'right'
};

// mineflayer-pathfinder is optional at the file level: /добудь needs it,
// everything else in this file works fine without it. Loaded lazily so a
// bot manager without the dependency installed doesn't crash on startup.
let pathfinderModule;
async function loadPathfinder() {
  if (pathfinderModule !== undefined) return pathfinderModule;
  try {
    const mod = await import('mineflayer-pathfinder');
    // CJS-пакет: в ESM именованные экспорты (goals, Movements) часто
    // не видны, они лежат в mod.default. Склеиваем оба варианта.
    pathfinderModule = { ...mod, ...(mod.default || {}) };
    if (!pathfinderModule.goals || !pathfinderModule.pathfinder) pathfinderModule = null;
  } catch {
    pathfinderModule = null;
  }
  return pathfinderModule;
}

// prismarine-viewer is optional too: only /вьювер needs it, loaded lazily
// so bot-manager still runs without it installed until the user opts in.
// The real error is kept (not swallowed) - "не установлен" is only one of
// several possible causes (missing package, failed native build of its
// "canvas" dependency, version mismatch, etc.), so /вьювер needs the actual
// message to be useful instead of always blaming "not installed".
let viewerModule;
let viewerLoadError = null;
async function loadViewer() {
  if (viewerModule !== undefined) return viewerModule;
  try {
    const mod = await import('prismarine-viewer');
    // Under Node's CJS/ESM interop the named export isn't always
    // synthesized correctly, so fall back to .default if needed.
    viewerModule = mod.mineflayer ? mod : (mod.default?.mineflayer ? mod.default : null);
    if (!viewerModule) {
      viewerLoadError = new Error('Модуль загрузился, но не содержит функцию mineflayer() - неожиданный формат пакета');
    }
  } catch (err) {
    viewerModule = null;
    viewerLoadError = err;
  }
  return viewerModule;
}

// mineflayer-web-inventory - тоже опциональный, тоже грузится лениво. В
// отличие от prismarine-viewer не тянет 'canvas', так что должен ставиться
// на Termux без танцев с бубном.
let inventoryViewerModule;
let inventoryViewerLoadError = null;
async function loadInventoryViewer() {
  if (inventoryViewerModule !== undefined) return inventoryViewerModule;
  try {
    const mod = await import('mineflayer-web-inventory');
    inventoryViewerModule = mod.default || mod;
  } catch (err) {
    inventoryViewerModule = null;
    inventoryViewerLoadError = err;
  }
  return inventoryViewerModule;
}

// Used as a fallback food check when the version's minecraft-data registry
// doesn't expose foodsByName for some reason. Covers the common cases.
const FALLBACK_FOOD_NAMES = new Set([
  'apple', 'baked_potato', 'beetroot', 'beetroot_soup', 'bread', 'cake',
  'carrot', 'chorus_fruit', 'cooked_beef', 'cooked_chicken', 'cooked_cod',
  'cooked_mutton', 'cooked_porkchop', 'cooked_rabbit', 'cooked_salmon',
  'cookie', 'dried_kelp', 'enchanted_golden_apple', 'glow_berries',
  'golden_apple', 'golden_carrot', 'honey_bottle', 'melon_slice',
  'mushroom_stew', 'poisonous_potato', 'potato', 'pufferfish',
  'pumpkin_pie', 'rabbit_stew', 'rotten_flesh', 'raw_beef', 'beef',
  'raw_chicken', 'chicken', 'raw_cod', 'cod', 'raw_mutton', 'mutton',
  'raw_porkchop', 'porkchop', 'raw_rabbit', 'rabbit', 'raw_salmon',
  'salmon', 'spider_eye', 'suspicious_stew', 'sweet_berries',
  'tropical_fish'
]);

export class MinecraftBot {
  constructor(nickname, host = 'localhost', port = 25565, version = '1.21.11') {
    this.nickname = nickname;
    this.host = host;
    this.port = port;
    this.version = version;
    this.bot = null;
    this.lastCommand = null;
    this.lastCommandTime = null;
    this.autoClickerHandle = null;
    this.autoClickerInterval = null;
    this.mobAttackHandle = null;
    this.autoEatHandle = null;
    this.autoSlotHandle = null;
    // Shared lock between auto-eat and auto-slot: both move items between
    // the main hand and the off-hand, so they must never run at the same
    // time or they end up fighting over the same slot mid-swap.
    this.autoFoodLock = false;
    // /следуй state
    this.followHandle = null;
    this.followTarget = null;
    this.followRadius = 40; // "радиус зрения" - how far away the target can be and still get chased
    this.followStopDistance = 3; // stop this close so the bot doesn't walk into the player
    // /добудь state
    this.mining = null; // { active, stopRequested, targetName, targetLabel, remaining, total, radius, failedPositions }
    this.lastRtpTime = 0;
    this.rtpCooldownMs = 40000; // не чаще раза в 40 сек
    this.dangerPausedUntil = 0; // Date.now() timestamp until which we're fleeing to /spawn
    this.dangerRadius = 40;
    this.playerWatchHandle = null;
    // /вьювер state - веб-просмотрщик мира глазами бота (prismarine-viewer)
    this.viewerPort = null;
    // /инвентарь state - веб-просмотрщик инвентаря и открытых GUI (mineflayer-web-inventory)
    this.inventoryPort = null;
    // /ферма state - см. Farms.js
    this.farm = null;
    this.farmChest = null; // { x, y, z, minutes } - куда сдавать урожай
    // /инвиз state
    this.autoInvisHandle = null;
    this.invisBusy = false;
    this.lastInvisNoPotionLog = 0;
    this.state = {
      status: 'offline',
      selectedSlot: 1,
      guiOpen: null,
      guiSelectedSlot: null,
      yaw: 0,
      pitch: 0,
      sneaking: false
    };
  }

  async connect() {
    const pf = await loadPathfinder();
    return new Promise((resolve, reject) => {
      this.bot = mineflayer.createBot({
        host: this.host,
        port: this.port,
        username: this.nickname,
        version: this.version
      });

      if (pf) this.bot.loadPlugin(pf.pathfinder);
      this._pathfinderLib = pf;

      this.setupHandlers();

      this.bot.once('spawn', () => {
        if (pf && this.bot.pathfinder) {
          try {
            const mv = new pf.Movements(this.bot, this.bot.registry);
            mv.canDig = false;        // pathfinder не ломает блоки по пути (ломал грядки)
            mv.allowParkour = false;  // без прыжков по грядкам (вытаптывает землю)
            mv.allow1by1towers = false;
            this._movements = mv;
            this.bot.pathfinder.setMovements(mv);
          } catch (err) {
            log(`${this.nickname}: не удалось настроить pathfinder - ${err.message}`);
          }
        }
        resolve();
      });
      this.bot.once('error', (err) => reject(err));
      this.bot.once('kicked', (reason) => reject(new Error(String(reason))));
    });
  }

  // Throws a clear, single message instead of letting a random internal
  // mineflayer call blow up with "Cannot read properties of undefined/null".
  ensureConnected() {
    if (!this.bot) throw new Error('Бот не подключён. Сначала /пуск');
  }

  // Stricter check for actions that touch bot.entity (position/rotation) —
  // right after login there's a window where the bot object exists but
  // hasn't spawned into the world yet, so entity is still undefined.
  ensureSpawned() {
    this.ensureConnected();
    if (!this.bot.entity) throw new Error('Бот ещё не заспавнился в мире, попробуйте через секунду');
  }

  setupHandlers() {
    this.bot.on('login', () => {
      this.state.status = 'online';
      log(`${this.nickname}: подключен`);
    });

    this.bot.on('spawn', () => {
      this.state.status = 'online';
    });

    this.bot.on('move', () => {
      if (!this.bot.entity) return;
      // mineflayer stores yaw/pitch in radians
      this.state.yaw = this.bot.entity.yaw * (180 / Math.PI);
      this.state.pitch = this.bot.entity.pitch * (180 / Math.PI);
    });

    this.bot.on('windowOpen', (window) => {
      this.state.guiOpen = window.type;
      this.state.guiSelectedSlot = null;
    });

    this.bot.on('windowClose', () => {
      this.state.guiOpen = null;
      this.state.guiSelectedSlot = null;
    });

    this.bot.on('error', (err) => {
      this.state.status = 'error';
      log(`${this.nickname}: ошибка - ${err.message}`);
    });

    this.bot.on('kicked', (reason) => {
      this.state.status = 'offline';
      log(`${this.nickname}: кикнут - ${reason}`);
    });

    this.bot.on('end', () => {
      this.state.status = 'offline';
      this.stopAutoClicker();
      this.stopAutoEat();
      this.stopAutoInvis();
      this.stopAutoSlot();
      this.stopFollow();
      this.stopMobAttack();
      this.stopMining();
      this.stopFarm();
      this.stopViewer();
      this.stopInventoryViewer();
    });
  }

  async selectSlot(slotNumber) {
    this.ensureConnected();
    if (slotNumber < 1 || slotNumber > 9) throw new Error('Слот должен быть от 1 до 9');
    await this.bot.setQuickBarSlot(slotNumber - 1);
    this.state.selectedSlot = slotNumber;
  }

  async lookAt(yawDegrees) {
    if (!this.bot?.entity) throw new Error('Нет данных о позиции бота от сервера — попробуйте ещё раз');
    const normalized = ((yawDegrees % 360) + 360) % 360;
    const yawRad = normalized * (Math.PI / 180);
    const pitchRad = this.state.pitch * (Math.PI / 180);
    try {
      await this.bot.look(yawRad, pitchRad, true);
    } catch (err) {
      throw new Error(`Не удалось повернуть голову (сервер шлёт битые данные?): ${err.message}`);
    }
    this.state.yaw = normalized;
  }

  // Идёт в одном из 4 направлений относительно текущего разворота бота
  // (вперёд/назад/влево/вправо - как WASD) на заданное расстояние в блоках.
  // Дробные значения (0.5, 1.5...) поддерживаются - время зажатия клавиши
  // просто масштабируется пропорционально.
  async walk(directionWord, blocks = 1) {
    this.ensureSpawned();
    const control = DIRECTION_CONTROL[directionWord.toLowerCase()];
    if (!control) throw new Error(`Неизвестное направление: ${directionWord}`);
    if (!(blocks > 0) || blocks > 50) {
      throw new Error('Расстояние должно быть больше 0 и не больше 50 блоков');
    }
    const durationMs = Math.max(50, Math.round((blocks / WALK_BLOCKS_PER_SEC) * 1000));
    this.bot.setControlState(control, true);
    try {
      await sleep(durationMs);
    } finally {
      try {
        this.bot?.setControlState(control, false);
      } catch {
        // бот мог отключиться прямо во время ходьбы - не страшно
      }
    }
  }

  async lookPitch(pitchDegrees) {
    if (pitchDegrees < -90 || pitchDegrees > 90) {
      throw new Error('Наклон должен быть от -90 (вверх) до 90 (вниз)');
    }
    if (!this.bot?.entity) throw new Error('Нет данных о позиции бота от сервера — попробуйте ещё раз');
    const yawRad = this.state.yaw * (Math.PI / 180);
    const pitchRad = pitchDegrees * (Math.PI / 180);
    try {
      await this.bot.look(yawRad, pitchRad, true);
    } catch (err) {
      throw new Error(`Не удалось повернуть голову (сервер шлёт битые данные?): ${err.message}`);
    }
    this.state.pitch = pitchDegrees;
  }

  async leftClick() {
    this.ensureConnected();
    if (this.state.guiOpen && this.bot.currentWindow && this.state.guiSelectedSlot !== null) {
      await this.clickSlot(this.state.guiSelectedSlot, 0, 0);
      return;
    }
    const block = typeof this.bot.blockAtCursor === 'function' ? this.bot.blockAtCursor(5) : null;
    if (block) {
      try {
        await this.bot.dig(block);
        return;
      } catch {
        // fall through to a plain swing
      }
    }
    this.bot.swingArm();
  }

  async rightClick() {
    this.ensureConnected();
    if (this.state.guiOpen && this.bot.currentWindow && this.state.guiSelectedSlot !== null) {
      await this.clickSlot(this.state.guiSelectedSlot, 1, 0);
      return;
    }
    const block = typeof this.bot.blockAtCursor === 'function' ? this.bot.blockAtCursor(5) : null;
    if (block) {
      try {
        await this.bot.placeBlock(block, new Vec3(0, 1, 0));
        return;
      } catch {
        // fall through to item activation
      }
    }
    await this.bot.activateItem();
  }

  // Discrete "tap" used by the autoclicker — a real click, not a held-down mine.
  autoClickTick() {
    if (this.state.guiOpen && this.bot.currentWindow && this.state.guiSelectedSlot !== null) {
      return this.clickSlot(this.state.guiSelectedSlot, 0, 0);
    }
    const nearest = this.findNearestEntity(4);
    if (nearest) {
      this.bot.attack(nearest);
    } else {
      this.bot.swingArm();
    }
    return Promise.resolve();
  }

  findNearestEntity(maxDistance) {
    if (!this.bot?.entity || !this.bot.entities) return null;
    const pos = this.bot.entity.position;
    let nearest = null;
    let nearestDist = maxDistance;
    for (const entity of Object.values(this.bot.entities)) {
      if (!entity || entity === this.bot.entity) continue;
      if (entity.type !== 'mob' && entity.type !== 'player') continue;
      const dist = entity.position.distanceTo(pos);
      if (dist < nearestDist) {
        nearest = entity;
        nearestDist = dist;
      }
    }
    return nearest;
  }

  selectGuiSlot(slotNumber) {
    this.ensureConnected();
    if (!this.bot.currentWindow) throw new Error('GUI не открыт');
    if (slotNumber < 0 || slotNumber >= this.bot.currentWindow.slots.length) {
      throw new Error(`Слот вне диапазона (0-${this.bot.currentWindow.slots.length - 1})`);
    }
    this.state.guiSelectedSlot = slotNumber;
  }

  async moveItem(fromSlot, toSlot) {
    this.ensureConnected();
    if (!this.bot.currentWindow) throw new Error('GUI не открыт');
    await this.clickSlot(fromSlot, 0, 0);
    await this.clickSlot(toSlot, 0, 0);
  }

  closeGui() {
    if (this.bot?.currentWindow) {
      this.bot.closeWindow(this.bot.currentWindow);
    }
  }

  // Обёртка над bot.clickWindow. Многие сервера (меню-плагины) не шлют
  // подтверждение транзакции: клик при этом РЕАЛЬНО доходит, а mineflayer
  // через 5 сек кидает "Server didn't respond to transaction". Для меню это
  // не ошибка, поэтому именно её глушим, остальные ошибки пробрасываем.
  async clickSlot(slot, button, mode) {
    try {
      await this.bot.clickWindow(slot, button, mode);
    } catch (err) {
      if (/didn't respond to transaction/i.test(err?.message || '')) {
        log(`${this.nickname}: сервер не подтвердил клик по слоту ${slot} (клик отправлен)`);
        return;
      }
      throw err;
    }
  }

  // ---- Меню-GUI серверов (компас -> голова -> выбор режима -> ...) ----

  itemLabel(item) {
    if (!item) return '';
    return textFromChat(item.customName ?? item.displayName ?? item.name).trim();
  }

  // Слоты именно меню (без 36 слотов инвентаря игрока внизу окна).
  menuPartSize(window) {
    return Math.max(0, window.slots.length - 36);
  }

  // /гуи-список: что лежит в открытом GUI - номер слота, название, голова ли это.
  listGui() {
    const window = this.bot?.currentWindow;
    if (!window) return [];
    const out = [];
    for (let i = 0; i < this.menuPartSize(window); i++) {
      const item = window.slots[i];
      if (!item) continue;
      out.push({ slot: i, label: this.itemLabel(item) || item.name, name: item.name, head: isPlayerHead(item) });
    }
    return out;
  }

  // Сервер шлёт содержимое окна отдельным пакетом уже ПОСЛЕ открытия окна,
  // поэтому сразу после 'windowOpen' слоты ещё могут быть пустыми.
  async waitForWindowItems(window, timeoutMs = 3000) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const size = this.menuPartSize(window);
      for (let i = 0; i < size; i++) if (window.slots[i]) return;
      await sleep(100);
    }
  }

  // Шаг может быть: число (номер слота, с 0), "голова 2" / "г2" (вторая голова
  // по порядку слотов) или кусок названия предмета ("2 игрока", "lite anarchy 12").
  resolveMenuSlot(window, step) {
    const size = this.menuPartSize(window);
    const text = String(step).trim();
    if (/^\d+$/.test(text)) {
      const n = parseInt(text, 10);
      if (n >= size) throw new Error(`Слот ${n} вне меню (0-${size - 1})`);
      return n;
    }
    const headMatch = text.match(/^(?:голова|head|г)[:\s]*(\d+)$/i);
    if (headMatch) {
      const want = parseInt(headMatch[1], 10);
      let seen = 0;
      for (let i = 0; i < size; i++) {
        if (isPlayerHead(window.slots[i]) && ++seen === want) return i;
      }
      throw new Error(`В меню нет головы №${want} (всего голов: ${seen}). Смотри /гуи-список`);
    }
    const needle = text.toLowerCase();
    for (let i = 0; i < size; i++) {
      const item = window.slots[i];
      if (item && this.itemLabel(item).toLowerCase().includes(needle)) return i;
    }
    throw new Error(`В меню нет предмета с названием "${text}". Смотри /гуи-список`);
  }

  // /меню <шаг> | <шаг> | ...: если GUI ещё не открыт - берёт в руку openItem
  // (компас) и жмёт ПКМ, затем по очереди кликает шаги, каждый раз дожидаясь
  // нового окна. Возвращает названия кликнутых предметов.
  async navigateMenu(steps, { openItem = 'compass', timeoutMs = 4000, pauseMs = 400 } = {}) {
    this.ensureSpawned();
    if (!Array.isArray(steps) || steps.length === 0) {
      throw new Error('Укажите шаги: /меню г2 | 2 игрока | lite anarchy 12');
    }
    let window = this.bot.currentWindow;
    if (!window) {
      if (openItem) {
        const item = this.bot.inventory.items().find((it) => it.name === openItem);
        if (!item) throw new Error(`В инвентаре нет предмета "${openItem}", которым открывается меню`);
        await this.bot.equip(item, 'hand');
      } else if (!this.bot.heldItem) {
        throw new Error('В руке ничего нет - нечем открыть меню');
      }
      const opened = this.waitForWindowOpen(timeoutMs, 'ПКМ предметом не открыл меню (сервер не ответил)');
      opened.catch(() => {});
      this.bot.activateItem();
      window = await opened;
    }

    const clicked = [];
    for (let i = 0; i < steps.length; i++) {
      await this.waitForWindowItems(window);
      const slot = this.resolveMenuSlot(window, steps[i]);
      const label = this.itemLabel(window.slots[slot]) || window.slots[slot]?.name || `слот ${slot}`;
      const isLast = i === steps.length - 1;
      let next = null;
      if (!isLast) {
        next = this.waitForWindowOpen(timeoutMs, 'new-window-timeout');
        next.catch(() => {});
      }
      // clickWindow может не дождаться подтверждения, если сервер сразу
      // заменил/закрыл окно - это нормально для меню, поэтому ошибку глушим.
      this.clickSlot(slot, 0, 0).catch((err) => {
        log(`${this.nickname}: клик по "${label}" без подтверждения - ${err.message}`);
      });
      clicked.push(label);
      if (!isLast) {
        try {
          window = await next;
        } catch {
          // Нового окна нет: сервер мог просто обновить это же меню.
          const cur = this.bot.currentWindow;
          if (!cur) throw new Error(`После клика по "${label}" меню не открылось и не обновилось`);
          window = cur;
          await sleep(600);
        }
        await sleep(pauseMs);
      }
    }
    return clicked;
  }

  chatMessage(text) {
    this.ensureConnected();
    this.bot.chat(text);
  }

  startAutoClicker(intervalSeconds) {
    this.stopAutoClicker();
    this.autoClickerInterval = intervalSeconds;
    this.autoClickerHandle = setInterval(() => {
      Promise.resolve(this.autoClickTick()).catch((err) => log(`${this.nickname}: автоклик - ${err.message}`));
    }, intervalSeconds * 1000);
  }

  stopAutoClicker() {
    if (this.autoClickerHandle) {
      clearInterval(this.autoClickerHandle);
      this.autoClickerHandle = null;
      this.autoClickerInterval = null;
    }
  }

  // /удар-моб вкл: находит ближайшего моба в радиусе и атакует его.
  //
  // Раньше атака срабатывала только если моб уже оказывался в узком
  // конусе вокруг ТЕКУЩЕГО yaw/pitch бота, а сам бот при этом никогда не
  // доворачивался. Из-за этого: если взгляд был выставлен один раз
  // (например, до запуска цикла), а моба потом сносило из этого конуса -
  // отдачей от удара, течением воды, или он изначально стоял чуть в
  // стороне - тик молча ничего не находил, и так до бесконечности,
  // потому что заново проверить угол было нечем. Восстанавливалось это
  // только случайно, если что-то другое (ручной удар) заново совмещало
  // взгляд с мобом. Теперь на каждом тике бот сам поворачивается на
  // ближайшего моба перед атакой, поэтому удар не пропадает независимо от
  // того, сколько времени моб (или сам бот) простоял на месте/застрял.
  findNearestMob(maxDistance = 4) {
    if (!this.bot?.entity || !this.bot.entities) return null;
    const pos = this.bot.entity.position;
    let nearest = null;
    let nearestDist = maxDistance;
    for (const entity of Object.values(this.bot.entities)) {
      if (!entity || entity.type !== 'mob') continue;
      const dist = entity.position.distanceTo(pos);
      if (dist < nearestDist) {
        nearest = entity;
        nearestDist = dist;
      }
    }
    return nearest;
  }

  async mobAttackTick() {
    if (!this.bot?.entity) return;
    const entity = this.findNearestMob(4);
    if (!entity) return; // моба в радиусе нет
    await this.lookAtEntity(entity);
    this.bot.attack(entity);
  }

  startMobAttack(intervalMs = 500) {
    this.stopMobAttack();
    this.mobAttackHandle = setInterval(() => {
      this.mobAttackTick().catch((err) => log(`${this.nickname}: удар-моб - ${err.message}`));
    }, intervalMs);
  }

  stopMobAttack() {
    if (this.mobAttackHandle) {
      clearInterval(this.mobAttackHandle);
      this.mobAttackHandle = null;
    }
  }

  // Drops the whole stack sitting in hotbar slot 1-9.
  async dropSlot(slotNumber) {
    this.ensureConnected();
    if (slotNumber < 1 || slotNumber > 9) throw new Error('Слот должен быть от 1 до 9');
    const item = this.bot.inventory.slots[35 + slotNumber];
    if (!item) throw new Error(`Слот ${slotNumber} пуст`);
    await this.bot.tossStack(item);
  }

  // Drops everything in worn armor, the main inventory, hotbar and off-hand.
  // Slots 5-8 are armor (head/chest/legs/feet), 9-35 main inv, 36-44 hotbar,
  // 45 off-hand - all contiguous, so one range covers the whole loadout.
  async dropAllItems() {
    this.ensureConnected();
    const dropped = await this.tossInventorySlots(5, 45);
    if (dropped === 0) throw new Error('Инвентарь пуст');
    return dropped;
  }

  // Shared helper: tosses every non-empty slot in [start, end] of the
  // player inventory. Returns how many stacks were actually dropped.
  async tossInventorySlots(start, end) {
    const inv = this.bot.inventory;
    const items = [];
    for (let i = start; i <= end; i++) {
      const item = inv.slots[i];
      if (item) items.push(item);
    }
    for (const item of items) {
      try {
        await this.bot.tossStack(item);
      } catch (err) {
        log(`${this.nickname}: не удалось выбросить ${item.name} - ${err.message}`);
      }
    }
    return items.length;
  }

  // Waits for the next 'windowOpen' event and resolves with that window,
  // or rejects if nothing opens within timeoutMs.
  waitForWindowOpen(timeoutMs, errorMessage) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.bot.removeListener('windowOpen', onOpen);
        reject(new Error(errorMessage));
      }, timeoutMs);
      const onOpen = (window) => {
        clearTimeout(timer);
        resolve(window);
      };
      this.bot.once('windowOpen', onOpen);
    });
  }

  // Opens a container by sending a chat command (e.g. "/ec" for an
  // ender-chest plugin) and drops (Ctrl+Q) everything found in the
  // container portion of the resulting window - not the player's own
  // inventory slots that Minecraft mirrors at the bottom of the GUI.
  //
  // Some servers don't open the ender chest directly: "/ec" opens a menu
  // GUI first, decorated with glass panes and one or more player-head
  // "buttons" (one opens the real chest, another might upgrade it). We
  // look specifically for a player_head item (ignoring glass panes and
  // other decoration) and left-click the first one we find, then wait
  // for a new window to open. If no head is found (or nothing opens
  // after clicking), we fall back to treating the first window as the
  // real chest, for direct-open servers.
  async openAndEmptyContainer(chatCommand, { timeoutMs = 5000 } = {}) {
    this.ensureConnected();
    const menuPromise = this.waitForWindowOpen(
      timeoutMs,
      `Не удалось открыть сундук командой "${chatCommand}" (сервер не ответил)`
    );
    this.bot.chat(chatCommand);
    let window = await menuPromise;

    const menuContainerPart = Math.max(0, window.slots.length - 36);
    let headSlot = -1;
    for (let i = 0; i < menuContainerPart; i++) {
      const item = window.slots[i];
      if (item && item.name === 'player_head') { headSlot = i; break; }
    }

    if (headSlot !== -1) {
      try {
        const realChestPromise = this.waitForWindowOpen(
          timeoutMs,
          `После клика по голове в слоте ${headSlot} эндер-сундук не открылся`
        );
        await this.clickSlot(headSlot, 0, 0); // plain left click
        window = await realChestPromise;
      } catch (err) {
        // No second window opened in time - treat the first window as the
        // real chest after all (direct-open servers, or a purely cosmetic
        // head).
        log(`${this.nickname}: ${err.message} - работаю с первым окном как есть`);
      }
    }

    // The player's own inventory (27 main + 9 hotbar) is always mirrored
    // as the last 36 slots of any container window - only drop what's
    // above that, i.e. the actual container contents.
    const containerSize = Math.max(0, window.slots.length - 36);
    let dropped = 0;
    for (let slot = 0; slot < containerSize; slot++) {
      if (!window.slots[slot]) continue;
      try {
        await this.clickSlot(slot, 1, 4); // mode 4 = drop, button 1 = whole stack (Ctrl+Q)
        dropped++;
      } catch (err) {
        log(`${this.nickname}: не удалось выбросить из сундука слот ${slot} - ${err.message}`);
      }
    }
    this.closeGui();
    return dropped;
  }

  // /выбросить-все-все: drops the whole inventory (armor included), then
  // opens the ender chest via the server's "/ec" command and drops
  // everything sitting inside that too.
  async dropAllItemsAndEnderChest(enderChestCommand = '/ec') {
    this.ensureConnected();
    const invDropped = await this.tossInventorySlots(5, 45);
    const chestDropped = await this.openAndEmptyContainer(enderChestCommand);
    if (invDropped === 0 && chestDropped === 0) {
      throw new Error('Инвентарь и эндер-сундук пусты');
    }
    return { invDropped, chestDropped };
  }

  isFood(item) {
    if (!item) return false;
    const registry = this.bot?.registry;
    if (registry?.foodsByName && registry.foodsByName[item.name]) return true;
    return FALLBACK_FOOD_NAMES.has(item.name);
  }

  // Scans main inventory + hotbar (and off-hand unless excluded) for the first food item.
  findFoodInInventory({ excludeOffhand = false } = {}) {
    if (!this.bot?.inventory) return null;
    const end = excludeOffhand ? 44 : 45;
    for (let i = 9; i <= end; i++) {
      const item = this.bot.inventory.slots[i];
      if (this.isFood(item)) return item;
    }
    return null;
  }

  async eatItem(item, destination = 'hand') {
    await this.bot.equip(item, destination);
    await this.bot.consume();
  }

  // One-shot /еда: eats any food from the inventory, or reports being full.
  async eatOnce() {
    this.ensureConnected();
    if (this.getFood() >= 20) {
      console.log(`${this.nickname}: я не могу поесть я сыт`);
      return { ate: false, reason: 'full' };
    }
    const food = this.findFoodInInventory();
    if (!food) throw new Error('Еда не найдена в инвентаре');
    await this.eatItem(food, 'hand');
    return { ate: true, item: food.name };
  }

  // Eats whatever food item is currently sitting in the off-hand slot,
  // temporarily swapping it into the main hand to use bot.consume(),
  // then restoring whatever was previously held.
  async eatFromOffhand(offhandItem) {
    const previousHeld = this.bot.heldItem;
    await this.bot.equip(offhandItem, 'hand');
    try {
      await this.bot.consume();
    } finally {
      if (previousHeld && previousHeld.type !== offhandItem.type) {
        try {
          await this.bot.equip(previousHeld, 'hand');
        } catch {
          // best effort - don't crash the auto-eat loop over this
        }
      }
    }
  }

  async autoEatTick() {
    if (this.autoFoodLock) return; // auto-slot is mid-swap, wait for the next tick
    if (this.getFood() >= 20) return;
    const offhandItem = this.bot?.inventory?.slots?.[45];
    if (!this.isFood(offhandItem)) return; // only eats when food is in the 2nd hand
    this.autoFoodLock = true;
    try {
      await this.eatFromOffhand(offhandItem);
    } finally {
      this.autoFoodLock = false;
    }
  }

  // /еда-авто: eats continuously, but only while there is food in the off-hand.
  startAutoEat(intervalMs = 1000) {
    this.stopAutoEat();
    this.autoEatHandle = setInterval(() => {
      this.autoEatTick().catch((err) => log(`${this.nickname}: авто-еда - ${err.message}`));
    }, intervalMs);
  }

  stopAutoEat() {
    if (this.autoEatHandle) {
      clearInterval(this.autoEatHandle);
      this.autoEatHandle = null;
    }
  }

  async autoSlotTick() {
    if (this.autoFoodLock) return; // auto-eat is mid-swap, wait for the next tick
    const offhandItem = this.bot?.inventory?.slots?.[45];
    if (this.isFood(offhandItem)) return; // still has food, nothing to refill
    const food = this.findFoodInInventory({ excludeOffhand: true });
    if (!food) return; // no food left anywhere in the inventory
    this.autoFoodLock = true;
    try {
      await this.bot.equip(food, 'off-hand');
    } finally {
      this.autoFoodLock = false;
    }
  }

  // /еда-авто-слот: as soon as the off-hand runs out of food, grabs any food
  // from the inventory and puts it into the off-hand.
  startAutoSlot(intervalMs = 1000) {
    this.stopAutoSlot();
    this.autoSlotHandle = setInterval(() => {
      this.autoSlotTick().catch((err) => log(`${this.nickname}: авто-слот - ${err.message}`));
    }, intervalMs);
  }

  stopAutoSlot() {
    if (this.autoSlotHandle) {
      clearInterval(this.autoSlotHandle);
      this.autoSlotHandle = null;
    }
  }

  // /шифт — holds sneak until /шифт выкл releases it.
  // Needs the bot to have actually spawned: sneak sends an entity-action
  // packet keyed by bot.entity.id, which doesn't exist yet right after
  // login but before the world has handed the bot its entity.
  setShift(state) {
    this.ensureSpawned();
    this.bot.setControlState('sneak', state);
    this.state.sneaking = state;
  }

  haltMovement() {
    if (!this.bot) return;
    this.bot.setControlState('forward', false);
    this.bot.setControlState('sprint', false);
    this.bot.setControlState('jump', false);
  }

  async lookAtEntity(entity) {
    const headPos = entity.position.offset(0, entity.height ?? 1.62, 0);
    await this.bot.lookAt(headPos, true);
  }

  async followTick() {
    if (!this.bot?.entity || !this.followTarget) return;
    const target = this.bot.players[this.followTarget]?.entity;
    if (!target) {
      this.haltMovement(); // target not visible/loaded right now - stand still and keep waiting
      return;
    }
    const dist = target.position.distanceTo(this.bot.entity.position);
    if (dist > this.followRadius) {
      this.haltMovement(); // outside the "vision" radius - don't chase blindly
      return;
    }
    await this.lookAtEntity(target);
    if (dist > this.followStopDistance) {
      this.bot.setControlState('forward', true);
      this.bot.setControlState('sprint', true);
      // No pathfinder available, so a light constant jump lets the bot
      // bunny-hop over single-block ledges instead of getting stuck.
      this.bot.setControlState('jump', true);
    } else {
      this.haltMovement();
    }
  }

  // /следуй <ник>: chases the named player whenever they're within followRadius.
  startFollow(username, { radius = 40, stopDistance = 3, intervalMs = 200 } = {}) {
    this.followTarget = username;
    this.followRadius = radius;
    this.followStopDistance = stopDistance;
    if (this.followHandle) clearInterval(this.followHandle);
    this.followHandle = setInterval(() => {
      this.followTick().catch((err) => log(`${this.nickname}: следуй - ${err.message}`));
    }, intervalMs);
  }

  // /следуй выкл
  stopFollow() {
    if (this.followHandle) {
      clearInterval(this.followHandle);
      this.followHandle = null;
    }
    this.followTarget = null;
    this.haltMovement();
  }

  // Resolves a русское/английское block name into a real registry block
  // name, e.g. "железо" -> "iron_ore", or "iron_ore" -> "iron_ore" as-is.
  resolveBlockName(query) {
    const key = (query || '').trim().toLowerCase();
    if (!key) throw new Error('Укажите блок: /добудь <блок> <количество>');
    const mapped = RU_BLOCK_ALIASES[key] || key.replace(/[\s-]+/g, '_');
    const known = this.bot.registry?.blocksByName?.[mapped];
    if (!known) {
      throw new Error(`Не знаю блок "${query}" - используй русское название (железо, алмаз, дерево...) или английский id (iron_ore).`);
    }
    return known.name;
  }

  // /добудь <блок> <количество>: finds the nearest matching block, walks
  // to it with pathfinder and mines it, repeating until "количество" is
  // reached or /добудь стоп is used. If no block is found nearby, sends
  // /rtp (at most once every rtpCooldownMs, so it doesn't spam chat) and
  // throws an ender pearl to help the teleport along. While mining, also
  // watches for non-friend players within dangerRadius blocks and flees
  // to /spawn for a minute if one shows up.
  async startMining(blockQuery, count) {
    this.ensureSpawned();
    if (!this.bot.pathfinder) {
      throw new Error('Для /добудь нужен плагин mineflayer-pathfinder. Установите его (npm install mineflayer-pathfinder в папке проекта) и перезапустите бота (/стоп затем /пуск).');
    }
    if (!Number.isInteger(count) || count <= 0) {
      throw new Error('Укажите количество: /добудь <блок> <количество>');
    }
    if (this.mining?.active) {
      throw new Error('Добыча уже идёт. Сначала "/добудь стоп"');
    }
    const targetName = this.resolveBlockName(blockQuery);
    // для добычи pathfinder ДОЛЖЕН уметь копать (руда под землёй)
    if (this._movements) { this._movements.canDig = true; this._movements.exclusionAreasStep = []; }
    // руда может быть и глубинной (deepslate_iron_ore и т.д., 1.17+)
    const targetNames = [targetName];
    const deep = this.bot.registry?.blocksByName?.[`deepslate_${targetName}`];
    if (deep) targetNames.push(deep.name);
    this.mining = {
      targetNames,
      active: true,
      stopRequested: false,
      targetName,
      targetLabel: blockQuery,
      remaining: count,
      total: count,
      radius: 64,
      failedPositions: new Map() // "x,y,z" -> Date.now() expiry, skip unreachable blocks for a while
    };
    this.startDangerWatch();
    this.miningLoop().catch((err) => log(`${this.nickname}: добудь - ${err.message}`));
    return { targetName, count };
  }

  // Берёт в руку инструмент, которым данный блок ломается быстрее всего
  // (и с дропом: руда требует нужную кирку). Если ничего не подходит -
  // бьёт тем, что в руке.
  async equipBestTool(block) {
    const items = this.bot.inventory.items();
    const effects = this.bot.entity?.effects || {};
    const needs = block.harvestTools ? Object.keys(block.harvestTools).map(Number) : null;
    let best = null;
    let bestTime = Infinity;
    let canHarvest = !needs; // блок не требует особого инструмента
    for (const it of items) {
      const okHarvest = !needs || needs.includes(it.type);
      if (needs && !okHarvest) continue;
      let t;
      try {
        t = block.digTime(it.type, false, false, false, it.enchants || [], effects);
      } catch { continue; }
      if (t < bestTime) { bestTime = t; best = it; canHarvest = true; }
    }
    if (needs && !best) {
      log(`${this.nickname}: нет подходящего инструмента для ${block.name} - блок сломается без дропа`);
      // лучше хотя бы самый быстрый из имеющихся
      for (const it of items) {
        let t;
        try { t = block.digTime(it.type, false, false, false, it.enchants || [], effects); } catch { continue; }
        if (t < bestTime) { bestTime = t; best = it; }
      }
    }
    if (best) {
      const held = this.bot.heldItem;
      if (!held || held.type !== best.type) await this.bot.equip(best, 'hand');
    }
    return canHarvest;
  }

  // ---------- /инвиз ----------
  // Зелье невидимости: name === 'potion' (не splash/lingering) и в NBT есть
  // invisibility (или в названии "невидим" - на кастомных серверах).
  isInvisPotion(item) {
    if (!item || item.name !== 'potion') return false;
    let s = '';
    try { s = JSON.stringify(item.nbt || {}) + ' ' + (item.displayName || ''); } catch { /* ignore */ }
    return /invisib|невидим/i.test(s);
  }

  findInvisPotion() {
    return this.bot.inventory.items().find((it) => this.isInvisPotion(it)) || null;
  }

  hasInvisEffect() {
    const id = this.bot.registry?.effectsByName?.invisibility?.id ?? 14;
    return Object.values(this.bot.entity?.effects || {}).some((e) => e.id === id);
  }

  async drinkInvis() {
    this.ensureSpawned();
    const potion = this.findInvisPotion();
    if (!potion) throw new Error('Зелье невидимости не найдено в инвентаре');
    if (this.invisBusy) throw new Error('Бот уже пьёт зелье');
    this.invisBusy = true;
    try {
      await this.bot.equip(potion, 'hand');
      await this.bot.consume();
    } finally {
      this.invisBusy = false;
    }
    return potion;
  }

  startAutoInvis(intervalMs = 3000) {
    this.stopAutoInvis();
    this.autoInvisHandle = setInterval(() => {
      this.autoInvisTick().catch((err) => log(`${this.nickname}: инвиз-авто - ${err.message}`));
    }, intervalMs);
  }

  stopAutoInvis() {
    if (this.autoInvisHandle) {
      clearInterval(this.autoInvisHandle);
      this.autoInvisHandle = null;
      return true;
    }
    return false;
  }

  async autoInvisTick() {
    if (!this.bot?.entity || this.invisBusy || this.hasInvisEffect()) return;
    if (!this.findInvisPotion()) {
      if (Date.now() - this.lastInvisNoPotionLog > 60000) {
        this.lastInvisNoPotionLog = Date.now();
        console.log(`${this.nickname}: невидимость кончилась, а зелий в инвентаре нет`);
      }
      return;
    }
    await this.drinkInvis();
    log(`${this.nickname}: выпил зелье невидимости (авто)`);
  }

  // ---------- /ферма привязать ----------
  setFarmChest(x, y, z, minutes = 5) {
    this.farmChest = { x, y, z, minutes };
  }

  clearFarmChest() {
    const had = !!this.farmChest;
    this.farmChest = null;
    return had;
  }

  // /добудь стоп
  stopMining() {
    if (!this.mining?.active) {
      this.stopDangerWatch();
      return false;
    }
    this.mining.stopRequested = true;
    this.stopDangerWatch();
    return true;
  }

  async miningLoop() {
    const state = this.mining;
    const goals = this._pathfinderLib?.goals;
    while (state.active && !state.stopRequested && state.remaining > 0) {
      if (Date.now() < this.dangerPausedUntil) {
        await sleep(1000);
        continue;
      }
      if (!this.bot?.entity) {
        await sleep(1000);
        continue;
      }
      const now = Date.now();
      const block = this.bot.findBlock({
        matching: (b) => {
          if (!state.targetNames.includes(b.name)) return false;
          const key = `${b.position.x},${b.position.y},${b.position.z}`;
          const expiry = state.failedPositions.get(key);
          return !expiry || expiry < now;
        },
        maxDistance: state.radius
      });
      if (block) {
        const key = `${block.position.x},${block.position.y},${block.position.z}`;
        try {
          await this.bot.pathfinder.goto(new goals.GoalGetToBlock(block.position.x, block.position.y, block.position.z));
          const fresh = this.bot.blockAt(block.position);
          if (!fresh || !state.targetNames.includes(fresh.name)) continue; // уже сломан/устарел кэш
          await this.equipBestTool(fresh);
          await this.bot.dig(fresh);
          state.remaining--;
          log(`${this.nickname}: добыл ${state.targetLabel} (осталось ${state.remaining}/${state.total})`);
        } catch (err) {
          state.failedPositions.set(key, now + 30000); // don't retry the same stuck block for 30s
          log(`${this.nickname}: не смог добыть блок - ${err.message}`);
          await sleep(1000);
        }
      } else {
        await this.tryRtpEscape();
        await sleep(1500);
      }
    }
    const finished = !state.stopRequested && state.remaining <= 0;
    state.active = false;
    this.stopDangerWatch();
    if (finished) log(`${this.nickname}: добыча "${state.targetLabel}" завершена (${state.total})`);
    else if (state.stopRequested) log(`${this.nickname}: добыча "${state.targetLabel}" остановлена (осталось ${state.remaining})`);
  }

  // /ферма пуск <N> [радиус]: запускает автосбор фермы типа N (см.
  // Farms.FARM_TYPES) вокруг той точки, где бот стоит прямо сейчас.
  async startFarm(typeId, radius = 12) {
    this.ensureSpawned();
    if (!this.bot.pathfinder) {
      throw new Error('Для /ферма нужен плагин mineflayer-pathfinder. Установите его (npm install mineflayer-pathfinder в папке проекта) и перезапустите бота (/стоп затем /пуск).');
    }
    if (this.mining?.active) {
      throw new Error('Сначала останови добычу: /добудь стоп');
    }
    if (this.farm?.active) {
      throw new Error('Ферма уже запущена. Сначала "/ферма выкл"');
    }
    const farmType = getFarmType(typeId);
    if (!farmType) {
      throw new Error(`Нет фермы №${typeId}. Список: /ферма список`);
    }
    if (this._movements) {
      this._movements.canDig = false;
      const BAD = /trapdoor|cauldron|composter|water|lava|barrel|hopper/;
      // большой штраф за шаг на/в такие блоки: бот обходит люки
      this._movements.exclusionAreasStep = [
        (b) => {
          try {
            if (!b || !b.position || typeof b.position.offset !== 'function') return 0;
            if (BAD.test(b.name || '')) return 200;
            const under = this.bot.blockAt(b.position.offset(0, -1, 0));
            return under && BAD.test(under.name || '') ? 200 : 0;
          } catch {
            return 0;
          }
        }
      ];
    }
    this.farm = {
      active: true,
      stopRequested: false,
      farmType,
      origin: this.bot.entity.position.clone(),
      radius,
      harvested: 0
    };
    this.startDangerWatch();
    runFarmLoop(this).catch((err) => log(`${this.nickname}: ферма - ${err.message}`));
    return farmType;
  }

  // /ферма выкл
  stopFarm() {
    if (!this.farm?.active) return false;
    this.farm.stopRequested = true;
    this.stopDangerWatch();
    return true;
  }

  // Nothing nearby to mine - poke /rtp (respecting the cooldown so we
  // don't spam it) and throw an ender pearl to help move along.
  async tryRtpEscape() {
    const now = Date.now();
    if (now - this.lastRtpTime < this.rtpCooldownMs) return;
    this.lastRtpTime = now;
    this.bot.chat('/rtp');
    log(`${this.nickname}: рядом нет нужного блока, отправил /rtp`);
    await sleep(700);
    const pearl = this.bot.inventory?.slots?.find((it) => it && it.name === 'ender_pearl');
    if (pearl) {
      try {
        await this.bot.equip(pearl, 'hand');
        await this.bot.activateItem();
      } catch (err) {
        log(`${this.nickname}: не удалось бросить эндер перл - ${err.message}`);
      }
    }
  }

  // Watches for non-friend players within dangerRadius while mining is
  // active. On sighting: /spawn, then stand down for a minute before
  // resuming the block search.
  startDangerWatch(intervalMs = 2000) {
    this.stopDangerWatch();
    this.playerWatchHandle = setInterval(() => {
      try {
        this.dangerWatchTick();
      } catch (err) {
        log(`${this.nickname}: слежка за игроками - ${err.message}`);
      }
    }, intervalMs);
  }

  stopDangerWatch() {
    if (this.playerWatchHandle) {
      clearInterval(this.playerWatchHandle);
      this.playerWatchHandle = null;
    }
  }

  dangerWatchTick() {
    if (!this.bot?.entity || Date.now() < this.dangerPausedUntil) return;
    const myPos = this.bot.entity.position;
    for (const [username, info] of Object.entries(this.bot.players || {})) {
      if (username === this.bot.username) continue;
      const entity = info.entity;
      if (!entity) continue;
      if (isFriend(username)) continue;
      const dist = entity.position.distanceTo(myPos);
      if (dist <= this.dangerRadius) {
        this.bot.chat('/spawn');
        this.dangerPausedUntil = Date.now() + 60000;
        log(`${this.nickname}: рядом чужой игрок ${username} (${dist.toFixed(1)} блоков) - /spawn на 1 минуту`);
        return;
      }
    }
  }

  getHotbar() {
    if (!this.bot?.inventory) return [];
    return this.bot.inventory.slots.slice(36, 45);
  }

  getMainInventory() {
    if (!this.bot?.inventory) return [];
    return this.bot.inventory.slots.slice(9, 36);
  }

  getGuiSlots() {
    return this.bot?.currentWindow?.slots || [];
  }

  getHealth() {
    return this.bot?.health ?? 0;
  }

  getFood() {
    return this.bot?.food ?? 0;
  }

  getPosition() {
    return this.bot?.entity?.position || null;
  }

  getYawDirection() {
    return yawToDirection(this.state.yaw);
  }

  recordCommand(cmd) {
    this.lastCommand = cmd;
    this.lastCommandTime = Date.now();
  }

  // Запускает веб-вьювер (prismarine-viewer) на указанном порту - можно
  // открыть в браузере и увидеть мир глазами бота (от третьего или первого
  // лица). Один вьювер на бота; повторный вызов сначала останавливает
  // старый, чтобы не плодить незакрытые http-серверы на разных портах.
  async startViewer(port, { firstPerson = true, viewDistance = 6 } = {}) {
    this.ensureSpawned();
    const mod = await loadViewer();
    if (!mod) {
      const reason = viewerLoadError?.message || 'неизвестная ошибка';
      throw new Error(
        `Не удалось загрузить prismarine-viewer (${reason}). ` +
        `Если пакет уже стоит (npm install прошёл без ошибок) - выполните ` +
        `в папке проекта: node -e "require('prismarine-viewer')" ` +
        `и пришлите, что выведет - там будет настоящая причина.`
      );
    }
    if (this.viewerPort !== null) this.stopViewer();
    mod.mineflayer(this.bot, { port, firstPerson, viewDistance });
    this.viewerPort = port;
  }

  stopViewer() {
    if (this.viewerPort === null) return false;
    try {
      this.bot?.viewer?.close();
    } catch (err) {
      log(`${this.nickname}: ошибка закрытия вьювера - ${err.message}`);
    }
    this.viewerPort = null;
    return true;
  }

  // Запускает веб-просмотрщик инвентаря (mineflayer-web-inventory) - хотбар,
  // инвентарь, броня, вторая рука и содержимое открытого GUI (сундук/печка/
  // верстак) в реальном времени в браузере. Один на бота, как и /вьювер.
  async startInventoryViewer(port) {
    this.ensureConnected();
    const mod = await loadInventoryViewer();
    if (!mod) {
      const reason = inventoryViewerLoadError?.message || 'неизвестная ошибка';
      throw new Error(
        `Не удалось загрузить mineflayer-web-inventory (${reason}). ` +
        `Установите: npm install mineflayer-web-inventory`
      );
    }
    if (this.inventoryPort !== null) await this.stopInventoryViewer();
    mod(this.bot, { port });
    this.inventoryPort = port;
  }

  async stopInventoryViewer() {
    if (this.inventoryPort === null) return false;
    try {
      await this.bot?.webInventory?.stop();
    } catch (err) {
      log(`${this.nickname}: ошибка закрытия вьювера инвентаря - ${err.message}`);
    }
    this.inventoryPort = null;
    return true;
  }

  disconnect() {
    this.stopAutoClicker();
    this.stopAutoEat();
    this.stopAutoInvis();
    this.stopAutoSlot();
    this.stopFollow();
    this.stopMobAttack();
    this.stopMining();
    this.stopFarm();
    this.stopViewer();
    this.stopInventoryViewer();
    this.bot?.end();
    this.state.status = 'offline';
  }
}
