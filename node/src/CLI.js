import readline from 'readline';
import { BotManager } from './BotManager.js';
import { parseCommand } from './CommandParser.js';
import { renderBotStatus, renderAllBots } from './Renderer.js';
import { log } from './utils.js';
import { addFriend } from './Friends.js';
import { describeFarms } from './Farms.js';

// Commands that make sense to repeat for every bot via "/общ-<команда>".
// Manager-level commands (бот создать/переключить, инфо) are intentionally
// excluded — they don't have a meaningful per-bot broadcast form.
const BROADCASTABLE_COMMANDS = new Set([
  'пуск', 'стоп', 'слот', 'лкм', 'пкм', 'показ', 'взгляд', 'наклон',
  'гуи-слот', 'клик', 'пкм-гуи', 'переместить', 'закрыть', 'меню', 'гуи-список', 'чат',
  'удар', 'удар_выкл', 'выбросить', 'выбросить-все-все', 'еда', 'еда-авто', 'еда-авто-слот',
  'шифт', 'шифт_выкл', 'следуй', 'следуй_выкл',
  'удар-моб_вкл', 'удар-моб_выкл', 'добудь', 'friend',
  'вьювер', 'вьювер_выкл', 'инвентарь', 'инвентарь_выкл',
  'вперед', 'вперёд', 'назад', 'влево', 'вправо',
  'ферма_пуск', 'ферма_выкл', 'ферма_привязать', 'инвиз'
]);

export function startCli() {
  const manager = new BotManager();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '> ' });

  // Некоторые ошибки сокета (ECONNRESET и т.п.) minecraft-protocol роняет на
  // внутреннем стриме, который не проброшен в bot.on('error', ...) — такая
  // ошибка иначе убивала бы весь процесс. Ловим на уровне процесса, чтобы
  // остальные боты продолжали работать, и сразу сбрасываем статус тех, чей
  // сокет реально мёртв (иначе /показ будет врать "online").
  const handleStrayError = (err) => {
    const msg = err?.code ? `${err.code} (${err.syscall || '?'})` : (err?.message || String(err));
    log(`Пойманная ошибка соединения: ${err?.stack || err}`);
    let affected = 0;
    for (const bot of manager.getAllBots()) {
      const socket = bot.bot?._client?.socket;
      const dead = !bot.bot || socket?.destroyed || socket?.readyState === 'closed';
      if (dead && bot.state.status !== 'offline') {
        bot.disconnect();
        affected++;
      }
    }
    manager.persist();
    console.log(`\n⚠ Ошибка соединения поймана: ${msg}.${affected ? ` Сброшен статус у ${affected} бот(ов).` : ''} Менеджер продолжает работать.`);
    rl.prompt();
  };
  process.on('uncaughtException', handleStrayError);
  process.on('unhandledRejection', (reason) => {
    handleStrayError(reason instanceof Error ? reason : new Error(String(reason)));
  });

  console.log('🤖 Minecraft Bot Manager — введите /показ, /инфо, /бот создать <ник>, /вьювер, /инвентарь, /панель или /ферма список');
  rl.prompt();

  rl.on('line', async (line) => {
    const parsed = parseCommand(line);
    if (!parsed) {
      rl.prompt();
      return;
    }
    try {
      await handleCommand(manager, parsed);
    } catch (err) {
      console.log(`✗ Ошибка: ${err.message}`);
      log(`Ошибка команды "${line}": ${err.message}`);
    }
    rl.prompt();
  });

  rl.on('close', () => {
    for (const bot of manager.getAllBots()) bot.disconnect();
    manager.stopWebPanel();
    process.exit(0);
  });
}

// Executes one already-parsed per-bot command against a specific bot.
// Shared by direct commands (via the active bot) and "/общ-" broadcasts
// (looped over every bot), so behaviour stays identical either way.
async function runOn(bot, command, args, manager) {
  switch (command) {
    case 'пуск': {
      console.log(`Подключение ${bot.nickname}...`);
      await bot.connect();
      console.log(`✓ ${bot.nickname} онлайн`);
      break;
    }
    case 'стоп': {
      bot.disconnect();
      console.log(`✓ ${bot.nickname} отключен`);
      break;
    }
    case 'слот': {
      const n = parseInt(args[0], 10);
      await bot.selectSlot(n);
      bot.recordCommand(`/слот ${n}`);
      console.log(`✓ Слот ${n} выбран`);
      break;
    }
    case 'лкм': {
      await bot.leftClick();
      bot.recordCommand('/лкм');
      console.log('✓ ЛКМ');
      break;
    }
    case 'пкм': {
      await bot.rightClick();
      bot.recordCommand('/пкм');
      console.log('✓ ПКМ');
      break;
    }
    case 'показ': {
      console.log(renderBotStatus(bot));
      break;
    }
    case 'взгляд': {
      const deg = parseFloat(args[0]);
      if (Number.isNaN(deg)) throw new Error('Укажите градус: /взгляд <0-360>');
      await bot.lookAt(deg);
      bot.recordCommand(`/взгляд ${deg}`);
      console.log(`✓ Бот смотрит: ${bot.getYawDirection()} (Yaw: ${deg}°)`);
      break;
    }
    case 'наклон': {
      const deg = parseFloat(args[0]);
      if (Number.isNaN(deg)) throw new Error('Укажите градус: /наклон <-90..90>');
      await bot.lookPitch(deg);
      bot.recordCommand(`/наклон ${deg}`);
      const label = deg < 0 ? 'вверх' : deg > 0 ? 'вниз' : 'ровно';
      console.log(`✓ Наклон головы: ${deg}° (${label})`);
      break;
    }
    case 'гуи-слот': {
      const n = parseInt(args[0], 10);
      bot.selectGuiSlot(n);
      bot.recordCommand(`/гуи-слот ${n}`);
      console.log(`✓ Слот GUI ${n} выбран`);
      break;
    }
    case 'клик': {
      const n = parseInt(args[0], 10);
      bot.selectGuiSlot(n);
      await bot.leftClick();
      bot.recordCommand(`/клик ${n}`);
      console.log(`✓ Клик по слоту ${n}`);
      break;
    }
    case 'пкм-гуи': {
      const n = parseInt(args[0], 10);
      bot.selectGuiSlot(n);
      await bot.rightClick();
      bot.recordCommand(`/пкм-гуи ${n}`);
      console.log(`✓ ПКМ по слоту ${n}`);
      break;
    }
    case 'переместить': {
      const from = parseInt(args[0], 10);
      const to = parseInt(args[1], 10);
      await bot.moveItem(from, to);
      bot.recordCommand(`/переместить ${from} ${to}`);
      console.log(`✓ Перемещено ${from} → ${to}`);
      break;
    }
    case 'меню': {
      // Шаги разделяются знаком |, чтобы в названии могли быть пробелы.
      const steps = args.join(' ').split('|').map((s) => s.trim()).filter(Boolean);
      const done = await bot.navigateMenu(steps);
      bot.recordCommand(`/меню ${steps.join(' | ')}`);
      console.log(`✓ Меню пройдено: ${done.join(' → ')}`);
      break;
    }
    case 'гуи-список': {
      const items = bot.listGui();
      if (items.length === 0) {
        console.log('GUI не открыт или пуст');
      } else {
        for (const it of items) console.log(`${it.slot}: ${it.label}${it.head ? ' (голова)' : ''}`);
      }
      break;
    }
    case 'закрыть': {
      bot.closeGui();
      bot.recordCommand('/закрыть');
      console.log('✓ GUI закрыт');
      break;
    }
    case 'чат': {
      const text = args[0] || '';
      bot.chatMessage(text);
      bot.recordCommand(`/чат ${text}`);
      console.log(`✓ Отправлено: ${text}`);
      break;
    }
    case 'удар': {
      const seconds = parseFloat(args[0]);
      if (Number.isNaN(seconds) || seconds <= 0) throw new Error('Укажите интервал: /удар <сек>');
      bot.startAutoClicker(seconds);
      bot.recordCommand(`/удар ${seconds}`);
      console.log(`✓ Автоклик каждые ${seconds} сек`);
      break;
    }
    case 'удар_выкл': {
      bot.stopAutoClicker();
      bot.recordCommand('/удар выкл');
      console.log('✓ Автоклик выключен');
      break;
    }
    case 'выбросить': {
      const arg = (args[0] || '').toLowerCase();
      if (arg === 'все' || arg === 'всё') {
        await bot.dropAllItems();
        bot.recordCommand('/выбросить все');
        console.log('✓ Весь инвентарь выброшен');
      } else {
        const n = parseInt(args[0], 10);
        if (Number.isNaN(n)) throw new Error('Укажите слот: /выбросить <1-9> или /выбросить все');
        await bot.dropSlot(n);
        bot.recordCommand(`/выбросить ${n}`);
        console.log(`✓ Слот ${n} выброшен`);
      }
      break;
    }
    case 'выбросить-все-все': {
      const result = await bot.dropAllItemsAndEnderChest();
      bot.recordCommand('/выбросить-все-все');
      console.log(`✓ Выброшено: инвентарь (${result.invDropped}) + эндер-сундук (${result.chestDropped})`);
      break;
    }
    case 'еда': {
      const result = await bot.eatOnce();
      bot.recordCommand('/еда');
      if (result.ate) console.log(`✓ ${bot.nickname} поел: ${result.item}`);
      break;
    }
    case 'еда-авто': {
      if (bot.autoEatHandle) {
        bot.stopAutoEat();
        bot.recordCommand('/еда-авто выкл');
        console.log('✓ Авто-еда выключена');
      } else {
        bot.startAutoEat();
        bot.recordCommand('/еда-авто вкл');
        console.log('✓ Авто-еда включена (ест, только если еда есть во 2 руке)');
      }
      break;
    }
    case 'еда-авто-слот': {
      if (bot.autoSlotHandle) {
        bot.stopAutoSlot();
        bot.recordCommand('/еда-авто-слот выкл');
        console.log('✓ Авто-слот выключен');
      } else {
        bot.startAutoSlot();
        bot.recordCommand('/еда-авто-слот вкл');
        console.log('✓ Авто-слот включен (пополняет еду во 2 руке из инвентаря)');
      }
      break;
    }
    case 'шифт': {
      bot.setShift(true);
      bot.recordCommand('/шифт');
      console.log('✓ Шифт зажат');
      break;
    }
    case 'шифт_выкл': {
      bot.setShift(false);
      bot.recordCommand('/шифт выкл');
      console.log('✓ Шифт отпущен');
      break;
    }
    case 'следуй': {
      const nickname = args[0];
      if (!nickname) throw new Error('Укажите ник: /следуй <ник>');
      bot.startFollow(nickname);
      bot.recordCommand(`/следуй ${nickname}`);
      console.log(`✓ ${bot.nickname} следует за ${nickname} (радиус ${bot.followRadius} блоков)`);
      break;
    }
    case 'следуй_выкл': {
      bot.stopFollow();
      bot.recordCommand('/следуй выкл');
      console.log('✓ Слежка выключена');
      break;
    }
    case 'удар-моб_вкл': {
      bot.startMobAttack();
      bot.recordCommand('/удар-моб вкл');
      console.log('✓ Авто-удар включен (бьёт, только если моб в прицеле)');
      break;
    }
    case 'удар-моб_выкл': {
      bot.stopMobAttack();
      bot.recordCommand('/удар-моб выкл');
      console.log('✓ Авто-удар по мобу в прицеле выключен');
      break;
    }
    case 'добудь': {
      if ((args[0] || '').toLowerCase() === 'стоп') {
        const stopped = bot.stopMining();
        bot.recordCommand('/добудь стоп');
        console.log(stopped ? '✓ Добыча остановлена' : 'Добыча и так не идёт');
        break;
      }
      // последнее слово - число (сколько добыть), всё до него - название блока.
      // Так работают и "железо 20", и "тёмный дуб 10". Без числа = 64.
      const last = args[args.length - 1];
      const hasCount = args.length > 1 && /^\d+$/.test(last);
      const count = hasCount ? parseInt(last, 10) : 64;
      const blockQuery = (hasCount ? args.slice(0, -1) : args).join(' ');
      if (!blockQuery || Number.isNaN(count) || count <= 0) {
        throw new Error('Формат: /добудь <блок> <количество>  или  /добудь стоп');
      }
      const result = await bot.startMining(blockQuery, count);
      bot.recordCommand(`/добудь ${blockQuery} ${count}`);
      console.log(
        `✓ ${bot.nickname} начал добывать ${result.targetName} x${count}. ` +
        `Нет блока рядом → /rtp (не чаще раза в 40 сек) + эндер-перл. ` +
        `Чужой игрок ближе ${bot.dangerRadius} блоков → /spawn на 1 минуту.`
      );
      break;
    }
    case 'вьювер': {
      const requestedPort = args[0] ? parseInt(args[0], 10) : null;
      if (args[0] && Number.isNaN(requestedPort)) {
        throw new Error('Формат: /вьювер [порт]  или  /вьювер выкл');
      }
      const port = manager.getFreeViewerPort(requestedPort);
      await bot.startViewer(port);
      bot.recordCommand(`/вьювер ${port}`);
      console.log(`✓ Вьювер ${bot.nickname} запущен: http://localhost:${port}`);
      break;
    }
    case 'вьювер_выкл': {
      const stopped = bot.stopViewer();
      console.log(stopped ? `✓ Вьювер ${bot.nickname} остановлен` : 'Вьювер и так не запущен');
      break;
    }
    case 'инвентарь': {
      const requestedPort = args[0] ? parseInt(args[0], 10) : null;
      if (args[0] && Number.isNaN(requestedPort)) {
        throw new Error('Формат: /инвентарь [порт]  или  /инвентарь выкл');
      }
      const port = manager.getFreeInventoryPort(requestedPort);
      await bot.startInventoryViewer(port);
      bot.recordCommand(`/инвентарь ${port}`);
      console.log(`✓ Инвентарь ${bot.nickname} запущен: http://localhost:${port}`);
      break;
    }
    case 'инвентарь_выкл': {
      const stopped = await bot.stopInventoryViewer();
      console.log(stopped ? `✓ Инвентарь ${bot.nickname} остановлен` : 'Инвентарь и так не запущен');
      break;
    }
    case 'вперед':
    case 'вперёд':
    case 'назад':
    case 'влево':
    case 'вправо': {
      const blocks = args[0] ? parseFloat(args[0]) : 1;
      if (Number.isNaN(blocks)) {
        throw new Error(`Формат: /${command} [блоков], например /${command} 0.5`);
      }
      await bot.walk(command, blocks);
      bot.recordCommand(`/${command} ${blocks}`);
      console.log(`✓ ${bot.nickname}: ${command} на ${blocks} блок(ов)`);
      break;
    }
    case 'ферма_пуск': {
      const typeId = parseInt(args[0], 10);
      if (Number.isNaN(typeId)) {
        throw new Error('Формат: /ферма пуск <номер> [радиус]. Список номеров: /ферма список');
      }
      const radius = args[1] ? parseInt(args[1], 10) : 12;
      const farmType = await bot.startFarm(typeId, Number.isNaN(radius) ? 12 : radius);
      bot.recordCommand(`/ферма пуск ${typeId}`);
      console.log(`✓ ${bot.nickname}: ферма "${farmType.name}" запущена (радиус ${radius})`);
      break;
    }
    case 'ферма_привязать': {
      const first = (args[0] || '').toLowerCase();
      if (['выкл', 'откл', 'off', 'стоп'].includes(first)) {
        console.log(bot.clearFarmChest() ? `✓ ${bot.nickname}: сундук отвязан` : 'Сундук и так не привязан');
        break;
      }
      if (args.length === 0) {
        const c = bot.farmChest;
        console.log(c
          ? `${bot.nickname}: сундук ${c.x} ${c.y} ${c.z}, сдача раз в ${c.minutes} мин`
          : 'Сундук не привязан. Формат: /ферма привязать <x> <y> <z> [минут]  или  /ферма привязать выкл');
        break;
      }
      const t = args.join(' ').split(/[\s,]+/).filter(Boolean);
      const nums = t.slice(0, 3).map((v) => parseInt(v, 10));
      const minutes = t[3] ? parseFloat(t[3]) : 5;
      if (t.length < 3 || nums.some(Number.isNaN) || Number.isNaN(minutes) || minutes <= 0) {
        throw new Error('Формат: /ферма привязать <x> <y> <z> [минут]  или  /ферма привязать выкл');
      }
      bot.setFarmChest(nums[0], nums[1], nums[2], minutes);
      bot.recordCommand('/ферма привязать');
      console.log(`✓ ${bot.nickname}: сундук ${nums.join(' ')} привязан, сдача раз в ${minutes} мин (и когда инвентарь почти полон)`);
      break;
    }
    case 'инвиз': {
      const sub = (args[0] || '').toLowerCase();
      if (sub === 'выпить') {
        const p = await bot.drinkInvis();
        bot.recordCommand('/инвиз выпить');
        console.log(`✓ ${bot.nickname} выпил зелье невидимости`);
      } else if (sub === 'авто') {
        if ((args[1] || '').toLowerCase() === 'выкл' || (!args[1] && bot.autoInvisHandle)) {
          bot.stopAutoInvis();
          bot.recordCommand('/инвиз авто выкл');
          console.log('✓ Авто-инвиз выключен');
        } else {
          bot.startAutoInvis();
          bot.recordCommand('/инвиз авто');
          console.log('✓ Авто-инвиз включён (пьёт зелье, когда пропадает невидимость)');
        }
      } else {
        throw new Error('Формат: /инвиз выпить  или  /инвиз авто  (повтор = выключить)');
      }
      break;
    }
    case 'ферма_выкл': {
      const stopped = bot.stopFarm();
      console.log(stopped ? `✓ Ферма ${bot.nickname} остановлена` : 'Ферма и так не запущена');
      break;
    }
    case 'friend': {
      if ((args[0] || '').toLowerCase() !== 'add' || !args[1]) {
        throw new Error('Формат: /friend add <ник>');
      }
      const nickname = args.slice(1).join(' ');
      const added = addFriend(nickname);
      console.log(added ? `✓ ${nickname} добавлен в друзья` : `${nickname} уже в друзьях`);
      break;
    }
    default:
      throw new Error(`Команда /${command} недоступна`);
  }
}

export async function handleCommand(manager, { command, args }) {
  const active = () => {
    const bot = manager.getActiveBot();
    if (!bot) throw new Error('Нет активного бота. /бот создать <ник>');
    return bot;
  };

  switch (command) {
    case 'бот_создать': {
      const nickname = args[0];
      if (!nickname) throw new Error('Укажите ник: /бот создать <ник>');
      const created = manager.createBot(nickname);
      console.log(created ? `✓ Бот ${nickname} создан` : `✗ Бот ${nickname} уже существует`);
      break;
    }
    case 'бот_переключить': {
      const nickname = args[0];
      if (!nickname) throw new Error('Укажите ник: /бот <ник>');
      const ok = manager.switchBot(nickname);
      console.log(ok ? `✓ Активный бот: ${nickname}` : `✗ Бот ${nickname} не найден`);
      break;
    }
    case 'инфо': {
      console.log(renderAllBots(manager));
      break;
    }
    case 'ферма_список': {
      console.log(describeFarms());
      console.log('Запуск: /ферма пуск <номер> [радиус]  (радиус по умолчанию 12)');
      console.log('Сундук: /ферма привязать <x> <y> <z> [минут]  |  /ферма привязать выкл');
      break;
    }
    case 'панель': {
      const requestedPort = args[0] ? parseInt(args[0], 10) : null;
      if (args[0] && Number.isNaN(requestedPort)) {
        throw new Error('Формат: /панель [порт]  или  /панель выкл');
      }
      const port = requestedPort || 5000;
      await manager.startWebPanel(port);
      console.log(`✓ Веб-панель запущена: http://localhost:${port}`);
      break;
    }
    case 'панель_выкл': {
      const stopped = manager.stopWebPanel();
      console.log(stopped ? '✓ Веб-панель остановлена' : 'Панель и так не запущена');
      break;
    }
    case 'общ': {
      const subParsed = args[0];
      if (!subParsed) throw new Error('Не удалось разобрать команду для /общ-');
      if (!BROADCASTABLE_COMMANDS.has(subParsed.command)) {
        throw new Error(`Команда /${subParsed.command} недоступна для /общ-`);
      }
      const bots = manager.getAllBots();
      if (bots.length === 0) throw new Error('Нет ни одного бота. /бот создать <ник>');
      for (const bot of bots) {
        console.log(`— ${bot.nickname} —`);
        try {
          await runOn(bot, subParsed.command, subParsed.args, manager);
        } catch (err) {
          console.log(`✗ ${bot.nickname}: ${err.message}`);
        }
      }
      break;
    }
    default: {
      if (!BROADCASTABLE_COMMANDS.has(command)) {
        console.log(`✗ Неизвестная команда: /${command}`);
        break;
      }
      await runOn(active(), command, args, manager);
      break;
    }
  }

  manager.persist();
}
