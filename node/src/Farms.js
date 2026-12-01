// Автоматизация ферм. Бот сканирует блоки в радиусе вокруг точки, где стоял
// в момент запуска фермы (/ферма пуск), идёт к готовому урожаю через
// pathfinder, собирает и там, где нужно, сажает обратно семя/саженец.
//
// ВАЖНО: это не проверено на живом сервере (у меня нет доступа к живому
// майнкрафту для теста) - Mineflayer API здесь используется по документации
// и памяти, но конкретный сервер/версия может повести себя иначе. Скорее
// всего придётся донастраивать вместе по логам ошибок.
import { Vec3 } from 'vec3';
import { log } from './utils.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// В 1.13+ возраст растения читается через getProperties().age, в старых
// версиях (<1.13) он же лежит прямо в metadata блока.
function getAge(block) {
  const props = typeof block.getProperties === 'function' ? block.getProperties() : null;
  if (props && typeof props.age !== 'undefined') return Number(props.age);
  return block.metadata ?? 0;
}

export const FARM_TYPES = [
  { id: 1, name: 'Пшеница', kind: 'crop', cropBlock: 'wheat', maxAge: 7, seedItem: 'wheat_seeds' },
  { id: 2, name: 'Морковь', kind: 'crop', cropBlock: 'carrots', maxAge: 7, seedItem: 'carrot' },
  { id: 3, name: 'Картофель', kind: 'crop', cropBlock: 'potatoes', maxAge: 7, seedItem: 'potato' },
  { id: 4, name: 'Свёкла', kind: 'crop', cropBlock: 'beetroots', maxAge: 3, seedItem: 'beetroot_seeds' },
  { id: 5, name: 'Тыква', kind: 'fruit', fruitBlock: 'pumpkin' },
  { id: 6, name: 'Арбуз', kind: 'fruit', fruitBlock: 'melon' },
  { id: 7, name: 'Сахарный тростник', kind: 'cane', caneBlock: 'sugar_cane' },
  { id: 8, name: 'Бамбук', kind: 'cane', caneBlock: 'bamboo' },
  { id: 9, name: 'Какао-бобы', kind: 'cocoa', maxAge: 2, seedItem: 'cocoa_beans' },
  {
    id: 10,
    name: 'Яблоки (дубовая роща)',
    kind: 'tree',
    logBlock: 'oak_log',
    saplingItem: 'oak_sapling',
    note: 'на деле рубит дубы и сажает саженцы заново — яблоки лишь редкий побочный дроп с гниющей листвы, отдельно их не выбить'
  },
  {
    id: 11,
    name: 'Дерево на костной муке (1 блок земли)',
    kind: 'bonetree',
    note: 'в инвентаре: саженец, костная мука, топор, мотыга; рядом с ботом 1 блок земли. Сажает, ращивает, рубит топором, листву мотыгой, при нужде строит столб вверх и разбирает'
  }
];

// Что и сколько сдавать в сундук для данного типа фермы.
// keep - сколько штук оставить у бота (семена для пересадки).
export function getDepositSpec(ft) {
  const harvest = { wheat: 'wheat', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot' };
  switch (ft.kind) {
    case 'crop': {
      const items = [harvest[ft.cropBlock], ft.seedItem].filter(Boolean);
      if (ft.cropBlock === 'potatoes') items.push('poisonous_potato');
      return { items: [...new Set(items)], keep: { [ft.seedItem]: 64 } };
    }
    case 'fruit': return { items: [ft.fruitBlock === 'melon' ? 'melon_slice' : ft.fruitBlock, ft.fruitBlock], keep: {} };
    case 'cane': return { items: [ft.caneBlock], keep: {} };
    case 'cocoa': return { items: ['cocoa_beans'], keep: { cocoa_beans: 64 } };
    case 'tree': return { items: [ft.logBlock, 'apple', 'stick', ft.saplingItem], keep: { [ft.saplingItem]: 8 } };
    case 'bonetree': return { items: [ft.logBlock, 'apple', 'stick', ft.saplingItem].filter(Boolean), keep: { [ft.saplingItem]: 4, [ft.logBlock]: 16 } };
    default: return { items: [], keep: {} };
  }
}

function withTimeout(promise, ms, msg) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); })
  ]).finally(() => clearTimeout(t));
}

// Идёт к привязанному сундуку и кладёт туда урожай/семена.
async function depositToChest(botWrapper, state, goals) {
  const bot = botWrapper.bot;
  const nick = botWrapper.nickname;
  const c = botWrapper.farmChest;
  const spec = getDepositSpec(state.farmType);
  const pos = new Vec3(c.x, c.y, c.z);
  let container = null;
  try {
    let lastErr = null;
    for (let attempt = 1; attempt <= 3 && !container; attempt++) {
      try {
        await goNear(bot, goals, pos.x, pos.y, pos.z, 2.5, 15000, !state.noDirect);
        const block = bot.blockAt(pos);
        if (!block || !/chest|barrel/.test(block.name)) {
          throw new Error(`на ${c.x} ${c.y} ${c.z} нет сундука (там ${block ? block.name : 'не загружено'})`);
        }
        const center = pos.offset(0.5, 0.5, 0.5);
        if (bot.entity.position.distanceTo(center) > 4.5) throw new Error('не подошёл к сундуку');
        await bot.lookAt(center, true);
        await sleep(300);
        container = await withTimeout(bot.openContainer(block), 12000, 'сундук не открылся');
      } catch (err) {
        lastErr = err;
        if (/нет сундука/.test(err.message)) throw err; // повторять бессмысленно
        try { if (bot.currentWindow) bot.closeWindow(bot.currentWindow); } catch { /* ignore */ }
        await sleep(1000);
      }
    }
    if (!container) throw lastErr || new Error('сундук не открылся');
    let total = 0;
    for (const name of spec.items) {
      let left = bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0)
        - (spec.keep[name] || 0);
      for (const it of bot.inventory.items().filter((i) => i.name === name)) {
        if (left <= 0) break;
        const n = Math.min(it.count, left);
        await withTimeout(container.deposit(it.type, it.metadata, n, it.nbt), 5000, 'не удалось положить');
        left -= n;
        total += n;
        await sleep(150);
      }
    }
    farmLog(`${nick}: сдал в сундук ${total} шт. (${spec.items.join(', ')})`);
    return total;
  } finally {
    try { container?.close(); } catch { /* ignore */ }
  }
}

export function describeFarms() {
  return FARM_TYPES.map((f) => `${f.id}. ${f.name}${f.note ? ' — ' + f.note : ''}`).join('\n');
}

export function getFarmType(id) {
  return FARM_TYPES.find((f) => f.id === id) || null;
}

// Что считается "готовым к сбору" зависит от типа фермы.
function findTargets(bot, farmType, origin, radius) {
  switch (farmType.kind) {
    case 'crop':
      return bot.findBlocks({
        point: origin,
        maxDistance: radius,
        count: 32,
        matching: (b) => b.name === farmType.cropBlock && getAge(b) >= farmType.maxAge
      });
    case 'fruit':
      return bot.findBlocks({
        point: origin,
        maxDistance: radius,
        count: 32,
        matching: (b) => b.name === farmType.fruitBlock
      });
    case 'cocoa':
      return bot.findBlocks({
        point: origin,
        maxDistance: radius,
        count: 32,
        matching: (b) => b.name === 'cocoa' && getAge(b) >= farmType.maxAge
      });
    case 'cane': {
      // Берём только блоки ВЫШЕ самого нижнего в колонке - его нельзя
      // ломать, иначе тростник/бамбук перестанет расти на этом месте.
      const all = bot.findBlocks({
        point: origin,
        maxDistance: radius,
        count: 256,
        matching: (b) => b.name === farmType.caneBlock
      });
      const columnBase = new Map(); // "x,z" -> самый нижний y в колонке
      for (const pos of all) {
        const key = `${pos.x},${pos.z}`;
        if (!columnBase.has(key) || pos.y < columnBase.get(key)) columnBase.set(key, pos.y);
      }
      return all.filter((pos) => pos.y > columnBase.get(`${pos.x},${pos.z}`));
    }
    case 'tree':
      return bot.findBlocks({
        point: origin,
        maxDistance: radius,
        count: 16,
        matching: (b) => b.name === farmType.logBlock
      });
    default:
      return [];
  }
}

// Сажает семя/саженец обратно на верхнюю грань referenceBlock, если нужный
// предмет вообще есть в инвентаре. Тихо ничего не делает, если нет -
// ферма просто соберёт урожай без пересадки этого места.
async function replantOnTop(bot, seedItemName, referenceBlock) {
  if (!seedItemName || !referenceBlock) return false;
  const item = bot.inventory?.items().find((it) => it.name === seedItemName);
  if (!item) return false;
  try {
    await bot.equip(item, 'hand');
    await bot.placeBlock(referenceBlock, new Vec3(0, 1, 0));
    return true;
  } catch {
    return false;
  }
}

// Пишем и в bot.log, и в консоль - иначе ошибки фермы видны только в файле.
function farmLog(msg) {
  log(msg);
  console.log(msg);
}

function keyOf(p) {
  return `${p.x},${p.y},${p.z}`;
}

// goto с таймаутом: pathfinder иногда зависает и не кидает ошибку.
async function safeGoto(bot, goal, ms = 12000) {
  let timer;
  try {
    await Promise.race([
      bot.pathfinder.goto(goal),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { bot.pathfinder.stop(); } catch { /* ignore */ }
          reject(new Error('pathfinder: таймаут'));
        }, ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Блоки, на/в которых бот "сходит с ума" (люки, котлы, вода и т.п.) -
// предметы рядом с ними не подбираем.
const BAD_SPOT = /trapdoor|cauldron|composter|water|lava|barrel|hopper|chest|fence|slab|stairs/;

// Если бот застрял на люке/котле - шаг в сторону центра фермы.
async function stepOffBadBlock(bot, state) {
  try {
    const p = bot.entity.position;
    const under = bot.blockAt(p.offset(0, -0.5, 0));
    const feet = bot.blockAt(p);
    const bad = (bl) => bl && BAD_SPOT.test(bl.name || '') && /trapdoor|cauldron|composter/.test(bl.name);
    if (!bad(under) && !bad(feet)) return;
    await bot.lookAt(state.origin.offset(0, 1.6, 0), true);
    bot.setControlState('forward', true);
    await sleep(700);
  } catch { /* ignore */ } finally {
    try { bot.clearControlStates(); } catch { /* ignore */ }
  }
}

// Прямая ходьба: смотрим на цель и идём вперёд. Работает по настоящей
// физике игры, поэтому люки, вода под люком и т.п. не путают бота (в отличие
// от pathfinder). Если бот упёрся/упал в воду - возвращаем false, и вызывающий
// код переходит на pathfinder. Без прыжков: прыжки по грядкам их вытаптывают.
async function walkDirect(bot, x, y, z, stopDist, ms) {
  const t0 = Date.now();
  let lastPos = bot.entity.position.clone();
  let lastMove = Date.now();
  try {
    while (Date.now() - t0 < ms) {
      const p = bot.entity.position;
      const dist = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
      if (dist <= stopDist && Math.abs(y - p.y) <= 2.5) return true;
      if (bot.entity.isInWater) return false;
      await bot.lookAt(new Vec3(x + 0.5, p.y + 1.62, z + 0.5), true);
      bot.setControlState('forward', true);
      if (p.distanceTo(lastPos) > 0.12) {
        lastPos = p.clone();
        lastMove = Date.now();
      } else if (Date.now() - lastMove > 800) {
        return false; // упёрлись
      }
      await sleep(60);
    }
    return false;
  } finally {
    try { bot.setControlState('forward', false); } catch { /* ignore */ }
  }
}

// Идём к точке: на ровном поле напрямую, иначе (или если не вышло) pathfinder.
async function goNear(bot, goals, x, y, z, range, ms, direct) {
  const p = bot.entity.position;
  const flat = Math.abs(y - p.y) <= 1.5 && Math.hypot(x - p.x, z - p.z) <= 40;
  if (direct && flat) {
    const ok = await walkDirect(bot, x, y, z, Math.max(0.8, range - 0.2), Math.min(ms || 8000, 8000));
    if (ok) return;
  }
  await safeGoto(bot, new goals.GoalNear(x, y, z, range), ms);
}

// Подбирает выпавшие предметы (семена/урожай) в радиусе фермы.
// Каждый предмет пробуем ОДИН раз (потом 60 сек игнор), и считаем
// подобранным только если он реально исчез - иначе цикл шёл бесконечно.
async function collectDrops(bot, state, goals) {
  const now = Date.now();
  state.itemTried = state.itemTried || new Map();
  for (const [id, exp] of state.itemTried) if (exp < now) state.itemTried.delete(id);
  const items = Object.values(bot.entities || {})
    .filter((e) => e.name === 'item' &&
      !state.itemTried.has(e.id) &&
      Math.abs(e.position.y - state.origin.y) <= 2 &&
      e.position.distanceTo(state.origin) <= state.radius + 2)
    .filter((e) => {
      const at = bot.blockAt(e.position.floored());
      const under = bot.blockAt(e.position.floored().offset(0, -1, 0));
      return !(at && BAD_SPOT.test(at.name)) && !(under && BAD_SPOT.test(under.name));
    })
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
    .slice(0, 24);
  let n = 0;
  for (const e of items) {
    if (!state.active || state.stopRequested) break;
    if (!bot.entities[e.id]) continue;
    state.itemTried.set(e.id, Date.now() + 60000);
    try {
      await goNear(bot, goals, e.position.x, e.position.y, e.position.z, 0.5, 6000, true);
      await sleep(250);
      if (!bot.entities[e.id]) n++; // реально подобран
    } catch {
      // не дошли до предмета - не страшно
    }
  }
  return n;
}

// Сажает семена на пустую вспаханную землю (после первого сбора семян в
// инвентаре ещё нет, поэтому сажаем отдельным проходом, когда они появились).
async function plantEmpty(bot, farmType, state, goals) {
  if (farmType.kind !== 'crop' || !farmType.seedItem) return 0;
  const hasSeed = () => bot.inventory.items().some((it) => it.name === farmType.seedItem);
  if (!hasSeed()) return 0;
  const soil = bot.findBlocks({
    point: state.origin,
    maxDistance: state.radius,
    count: 64,
    matching: (b) => b.name === 'farmland'
  });
  let planted = 0;
  for (const pos of soil) {
    if (!state.active || state.stopRequested) break;
    const above = bot.blockAt(pos.offset(0, 1, 0));
    if (!above || above.name !== 'air') continue;
    const seed = bot.inventory.items().find((it) => it.name === farmType.seedItem);
    if (!seed) break;
    try {
      await goNear(bot, goals, pos.x, pos.y + 1, pos.z, 3, 8000, true);
      await bot.equip(seed, 'hand');
      await bot.placeBlock(bot.blockAt(pos), new Vec3(0, 1, 0));
      planted++;
    } catch (err) {
      state.lastPlantError = err.message;
    }
    await sleep(150);
  }
  return planted;
}

// Что вокруг: помогает понять, почему ферма "ничего не делает".
function scanSummary(bot, farmType, origin, radius) {
  if (farmType.kind === 'crop') {
    const all = bot.findBlocks({
      point: origin,
      maxDistance: radius,
      count: 256,
      matching: (b) => b.name === farmType.cropBlock
    });
    const ages = {};
    for (const pos of all) {
      const b = bot.blockAt(pos);
      if (!b) continue;
      const a = getAge(b);
      ages[a] = (ages[a] || 0) + 1;
    }
    return `блоков "${farmType.cropBlock}" в радиусе: ${all.length}, возраст: ${JSON.stringify(ages)} (спелый = ${farmType.maxAge})`;
  }
  return 'подходящих блоков в радиусе не найдено';
}

async function harvestOne(bot, farmType, pos, goals) {
  try {
    await goNear(bot, goals, pos.x, pos.y, pos.z, 2, 12000, farmType.kind === 'crop');
  } catch (err) {
    const d = bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5));
    if (d > 4.5) throw new Error(`не дошёл (${err.message}), до блока ${d.toFixed(1)}`);
  }
  const block = bot.blockAt(pos);
  if (!block) return false;
  if (farmType.kind === 'crop') {
    // Защита: ломаем только спелую культуру. Если блок уже не она
    // (кэш устарел, уже собрано) - пропускаем, а не ломаем грядку.
    if (block.name !== farmType.cropBlock || getAge(block) < farmType.maxAge) return false;
    const below = bot.blockAt(pos.offset(0, -1, 0));
    await bot.dig(block);
    await replantOnTop(bot, farmType.seedItem, below);
    return true;
  }

  if (farmType.kind === 'fruit' || farmType.kind === 'cane') {
    await bot.dig(block);
    return true;
  }

  if (farmType.kind === 'cocoa') {
    // Боб висит сбоку от бревна - находим, с какой стороны, чтобы после
    // сбора посадить новый боб на ту же грань.
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let logSide = null;
    for (const [dx, dz] of sides) {
      const neighbour = bot.blockAt(pos.offset(dx, 0, dz));
      if (neighbour && neighbour.name.includes('log')) {
        logSide = { block: neighbour, face: new Vec3(dx, 0, dz) };
        break;
      }
    }
    await bot.dig(block);
    if (logSide) {
      const item = bot.inventory?.items().find((it) => it.name === 'cocoa_beans');
      if (item) {
        try {
          await bot.equip(item, 'hand');
          await bot.placeBlock(logSide.block, logSide.face);
        } catch {
          // грань могла измениться под ногами - не критично, попробуем в другой раз
        }
      }
    }
    return true;
  }

  if (farmType.kind === 'tree') {
    // Рубим весь ствол снизу вверх, пока это тот же тип бревна.
    let current = block;
    let cutPos = pos;
    while (current && current.name === farmType.logBlock) {
      await bot.dig(current);
      cutPos = cutPos.offset(0, 1, 0);
      current = bot.blockAt(cutPos);
    }
    const ground = bot.blockAt(pos.offset(0, -1, 0));
    if (ground && /dirt|grass/.test(ground.name)) {
      await replantOnTop(bot, farmType.saplingItem, ground);
    }
    return true;
  }

  return false;
}

// Основной цикл фермы: пока state.active и не запрошена остановка - ищем
// цели, идём и собираем один за другим. Когда спелого больше нет -
// подбираем семена, сажаем на пустую землю и ждём, пока вырастет.

// ======================================================================
// Режим "Дерево на костной муке": бот стоит с 1 блоком земли рядом,
// сажает саженец, ращивает костной мукой, рубит топором, листву -
// мотыгой. Если дерево высоко - строит столб из блоков вверх и потом
// разбирает его за собой.
// ======================================================================
const SOIL = /^(dirt|grass_block|podzol|coarse_dirt|rooted_dirt|moss_block)$/;
const PILLAR_PREF = [
  /^(cobblestone|stone|cobbled_deepslate|netherrack|andesite|diorite|granite|dirt|blackstone)$/,
  /_planks$/,
  /_log$/
];
const REACH = 4.3;

const inHotbar = (it) => !!it && it.slot >= 36 && it.slot <= 44;

// Сначала ищем предмет в хотбаре (его можно взять в руку без кликов по окну),
// потом по всему инвентарю.
function invItem(bot, re) {
  const items = bot.inventory.items();
  return items.find((it) => inHotbar(it) && re.test(it.name)) || items.find((it) => re.test(it.name)) || null;
}

// Берёт предмет в руку. Из хотбара - просто переключает слот. Из основного
// инвентаря нужен клик по окну, а некоторые серверы такие клики отклоняют
// ("Server rejected transaction") - тогда пробуем обмен на слот хотбара и,
// если и это не вышло, говорим, что предмет надо положить в хотбар.
async function safeEquip(bot, item) {
  if (inHotbar(item)) {
    if (bot.quickBarSlot !== item.slot - 36) bot.setQuickBarSlot(item.slot - 36);
    await sleep(80);
    return;
  }
  try {
    await bot.equip(item, 'hand');
    return;
  } catch { /* пробуем обмен */ }
  try {
    let idx = -1;
    for (let i = 0; i < 9; i++) if (!bot.inventory.slots[36 + i]) { idx = i; break; }
    if (idx < 0) idx = bot.quickBarSlot;
    await bot.clickWindow(item.slot, idx, 2);
    bot.setQuickBarSlot(idx);
    await sleep(200);
    const held = bot.heldItem;
    if (held && held.name === item.name) return;
  } catch { /* ниже ошибка */ }
  throw new Error(`${item.name} лежит не в хотбаре (слот ${item.slot}), а сервер не даёт боту его переложить - положи предмет в хотбар (слоты 1-9)`);
}

function inReach(bot, p) {
  return bot.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) <= REACH;
}

function feetPos(bot) {
  const p = bot.entity.position;
  return new Vec3(Math.floor(p.x), Math.floor(p.y + 0.001), Math.floor(p.z));
}

// Ломает блок самым быстрым инструментом из топоров/мотыг/кирок/лопат/ножниц.
async function digWithBestTool(bot, block) {
  const allTools = bot.inventory.items().filter((i) => /_(axe|hoe|pickaxe|shovel)$|^shears$/.test(i.name));
  const hotTools = allTools.filter(inHotbar);
  const tools = hotTools.length ? hotTools : allTools;
  let best = null;
  let bt = Infinity;
  for (const it of tools) {
    let t;
    try {
      t = block.digTime(it.type, false, false, false, it.enchants || [], bot.entity.effects || {});
    } catch { continue; }
    if (t < bt) { bt = t; best = it; }
  }
  if (best && (!bot.heldItem || bot.heldItem.type !== best.type)) await safeEquip(bot, best);
  await bot.dig(block);
}

function findSoil(bot) {
  const feet = feetPos(bot);
  const found = [];
  for (let dx = -3; dx <= 3; dx++) {
    for (let dz = -3; dz <= 3; dz++) {
      if (dx === 0 && dz === 0) continue; // земля под самим ботом не подходит
      for (const dy of [-1, 0]) { // -1: земля в полу, 0: блок, который бот поставил сам
        const g = bot.blockAt(feet.offset(dx, dy, dz));
        const a = bot.blockAt(feet.offset(dx, dy + 1, dz));
        if (g && SOIL.test(g.name) && a && (a.name === 'air' || /_sapling$/.test(a.name))) found.push({ g, d: Math.hypot(dx, dz) - dy * 0.1 });
      }
    }
  }
  found.sort((a, b) => a.d - b.d);
  return found[0]?.g || null;
}

// Если рядом нет земли - ставим блок земли из инвентаря на пол рядом с ботом.
async function ensureSoil(bot) {
  const have = findSoil(bot);
  if (have) return have;
  const dirt = invItem(bot, SOIL);
  if (!dirt) return null;
  const feet = feetPos(bot);
  let best = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const floor = bot.blockAt(feet.offset(dx, -1, dz));
    if (!floor || floor.boundingBox !== 'block') continue;
    let free = 0;
    for (let dy = 0; dy <= 8; dy++) {
      const b = bot.blockAt(feet.offset(dx, dy, dz));
      if (b && b.boundingBox === 'empty') free++; else break;
    }
    if (free < 3) continue;
    if (!best || free > best.free) best = { floor, free, dx, dz };
  }
  if (!best) return null;
  await safeEquip(bot, dirt);
  try {
    await bot.lookAt(best.floor.position.offset(0.5, 1, 0.5), true);
    await bot.placeBlock(best.floor, new Vec3(0, 1, 0));
  } catch { /* проверим ниже */ }
  await sleep(400);
  const placed = bot.blockAt(feet.offset(best.dx, 0, best.dz));
  return placed && SOIL.test(placed.name) ? placed : null;
}

function scanTree(bot, base, skip, rad = 4, h = 18) {
  const logs = [];
  const leaves = [];
  for (let dy = 0; dy <= h; dy++) {
    for (let dx = -rad; dx <= rad; dx++) {
      for (let dz = -rad; dz <= rad; dz++) {
        const b = bot.blockAt(base.offset(dx, dy, dz));
        if (!b || skip(b)) continue;
        if (/_log$|_wood$/.test(b.name)) logs.push(b);
        else if (/_leaves$/.test(b.name)) leaves.push(b);
      }
    }
  }
  logs.sort((a, b) => a.position.y - b.position.y);
  return { logs, leaves };
}

function pickPillarItem(bot) {
  for (const re of PILLAR_PREF) {
    const items = bot.inventory.items();
    const it = items.find((i) => inHotbar(i) && re.test(i.name)) || items.find((i) => re.test(i.name));
    if (it) return it;
  }
  return null;
}

// Один блок вверх: прыжок + постановка блока под ноги.
async function pillarUp(bot, state) {
  const item = pickPillarItem(bot);
  if (!item) return false;
  if (state.pillar.length >= 14) return false;
  const feet = feetPos(bot);
  // освободить место над головой (листва/брёвна)
  for (const dy of [1, 2]) {
    const b = bot.blockAt(feet.offset(0, dy, 0));
    if (b && b.boundingBox !== 'empty') {
      try { await digWithBestTool(bot, b); } catch { return false; }
      await sleep(150);
    }
  }
  const below = bot.blockAt(feet.offset(0, -1, 0));
  if (!below || below.boundingBox === 'empty') return false;
  await safeEquip(bot, item);
  bot.setControlState('jump', true);
  const t0 = Date.now();
  try {
    while (Date.now() - t0 < 2500) {
      if (bot.entity.position.y > feet.y + 1.0) {
        try { await bot.placeBlock(below, new Vec3(0, 1, 0)); } catch { /* проверим ниже */ }
        break;
      }
      await sleep(25);
    }
  } finally {
    bot.setControlState('jump', false);
  }
  const t1 = Date.now();
  while (!bot.entity.onGround && Date.now() - t1 < 1500) await sleep(50);
  await sleep(150);
  const placed = bot.blockAt(feet);
  if (placed && placed.boundingBox !== 'empty') {
    state.pillar.push(feet.clone());
    state.pillarKeys.add(keyOf(feet));
    return true;
  }
  return false;
}

// Разбираем столб сверху вниз: ломаем блок под ногами, бот опускается.
async function pillarDown(bot, state) {
  while (state.pillar.length) {
    const pos = state.pillar.pop();
    state.pillarKeys.delete(keyOf(pos));
    const b = bot.blockAt(pos);
    if (b && b.boundingBox !== 'empty') {
      try { await digWithBestTool(bot, b); } catch { /* не страшно */ }
    }
    await sleep(350);
  }
}

// Подбор предметов только безопасным путём (pathfinder не шагнёт в пустоту)
// и только тех, что лежат на твёрдой земле.
async function collectNearbySafe(bot, state, goals) {
  const now = Date.now();
  state.itemTried = state.itemTried || new Map();
  for (const [id, exp] of state.itemTried) if (exp < now) state.itemTried.delete(id);
  const solid = (p) => {
    for (let dy = 1; dy <= 3; dy++) {
      const b = bot.blockAt(p.floored().offset(0, -dy, 0));
      if (b && b.boundingBox === 'block') return true;
    }
    return false;
  };
  const items = Object.values(bot.entities || {})
    .filter((e) => e.name === 'item' && !state.itemTried.has(e.id) &&
      e.position.distanceTo(state.origin) <= 8 && Math.abs(e.position.y - state.origin.y) <= 3 && solid(e.position))
    .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))
    .slice(0, 16);
  let n = 0;
  for (const e of items) {
    if (!state.active || state.stopRequested) break;
    state.itemTried.set(e.id, Date.now() + 30000);
    try {
      await safeGoto(bot, new goals.GoalNear(e.position.x, e.position.y, e.position.z, 0.8), 6000);
      await sleep(250);
      if (!bot.entities[e.id]) n++;
    } catch { /* не дошли - пропускаем */ }
  }
  return n;
}

async function plantSapling(bot, base) {
  const sap = invItem(bot, /_sapling$/);
  if (!sap) return false;
  const soil = bot.blockAt(base.offset(0, -1, 0));
  if (!soil) return false;
  await safeEquip(bot, sap);
  try { await bot.lookAt(base.offset(0.5, 0, 0.5), true); } catch { /* ignore */ }
  try { await bot.placeBlock(soil, new Vec3(0, 1, 0)); } catch { /* проверим */ }
  await sleep(300);
  const b = bot.blockAt(base);
  return !!b && /_sapling$/.test(b.name);
}

// Сколько свободных блоков над саженцем (включая его клетку).
function headroom(bot, base) {
  let n = 0;
  for (let dy = 0; dy <= 12; dy++) {
    const b = bot.blockAt(base.offset(0, dy, 0));
    if (!b) break;
    if (b.boundingBox === 'empty' || /_sapling$/.test(b.name)) n++; else break;
  }
  return n;
}

const countBone = (bot) => bot.inventory.items().filter((i) => i.name === 'bone_meal').reduce((n, i) => n + i.count, 0);

// Костная мука на саженец, пока не вырастет дерево.
// Считаем РЕАЛЬНО потраченную муку (по инвентарю), а не число попыток.
async function growTree(bot, state, base) {
  const c0 = countBone(bot);
  state.lastSpent = 0;
  state.clickIgnored = false;
  let attempts = 0;
  for (let i = 0; i < 25; i++) {
    if (!state.active || state.stopRequested) break;
    const cur = bot.blockAt(base);
    if (!cur) break;
    if (/_log$|_wood$/.test(cur.name)) { state.lastSpent = c0 - countBone(bot); return true; }
    if (!/_sapling$/.test(cur.name)) break;
    const bm = invItem(bot, /^bone_meal$/);
    if (!bm) { state.noBoneMeal = true; break; }
    await safeEquip(bot, bm);
    try {
      await bot.lookAt(base.offset(0.5, 0.5, 0.5), true);
      await bot.activateBlock(cur);
    } catch { /* пробуем дальше */ }
    attempts++;
    await sleep(450);
    state.lastSpent = c0 - countBone(bot);
    if (attempts >= 3 && state.lastSpent === 0) { state.clickIgnored = true; break; }
  }
  state.lastSpent = c0 - countBone(bot);
  const fin = bot.blockAt(base);
  return !!fin && /_log$|_wood$/.test(fin.name);
}

async function harvestTree(bot, state, base) {
  let total = 0;
  const skip = (b) => state.pillarKeys.has(keyOf(b.position));
  for (let pass = 0; pass < 3 && state.active && !state.stopRequested; pass++) {
    const failed = new Set();
    let dug = 0;
    for (let guard = 0; guard < 300 && state.active && !state.stopRequested; guard++) {
      const { logs, leaves } = scanTree(bot, base, (b) => skip(b) || failed.has(keyOf(b.position)));
      if (!logs.length && !leaves.length) break;
      const p = bot.entity.position;
      const near = (a, b) => a.position.distanceTo(p) - b.position.distanceTo(p);
      let target = null;
      let far = null;
      const reachLogs = logs.filter((b) => inReach(bot, b.position));
      if (reachLogs.length) target = reachLogs[0];
      else if (logs.length) far = logs[0];
      else {
        const rl = leaves.filter((b) => inReach(bot, b.position)).sort(near);
        if (rl.length) target = rl[0];
        else far = leaves.sort(near)[0];
      }
      if (target) {
        try {
          await digWithBestTool(bot, target);
          dug++;
          total++;
        } catch {
          failed.add(keyOf(target.position));
        }
        await sleep(100);
      } else {
        const eyeY = p.y + 1.62;
        if (far.position.y + 0.5 > eyeY && await pillarUp(bot, state)) continue;
        failed.add(keyOf(far.position));
      }
    }
    await pillarDown(bot, state);
    await collectNearbySafe(bot, state, goals_ref(state));
    if (dug === 0) break;
  }
  return total;
}

function goals_ref(state) { return state.goals; }

async function runBoneTreeLoop(botWrapper, state, goals) {
  const bot = botWrapper.bot;
  const nick = botWrapper.nickname;
  state.goals = goals;
  state.noDirect = true;
  state.pillar = [];
  state.pillarKeys = new Set();
  state.radius = 6;
  state.origin = feetPos(bot).offset(0.5, 0, 0.5);

  const missing = () => {
    const m = [];
    if (!invItem(bot, /_sapling$/)) m.push('саженец');
    if (!invItem(bot, /^bone_meal$/)) m.push('костная мука');
    if (!invItem(bot, /_axe$/)) m.push('топор');
    if (!invItem(bot, /_hoe$/)) m.push('мотыга');
    return m;
  };
  const m0 = missing();
  if (m0.length) {
    farmLog(`${nick}: ферма деревьев - в инвентаре не хватает: ${m0.join(', ')}`);
    return;
  }
  const notHot = [['саженец', /_sapling$/], ['костная мука', /^bone_meal$/], ['топор', /_axe$/], ['мотыга', /_hoe$/]]
    .filter(([, re]) => !inHotbar(invItem(bot, re)))
    .map(([n]) => n);
  if (notHot.length) {
    farmLog(`${nick}: эти предметы лежат не в хотбаре (слоты 1-9): ${notHot.join(', ')}. Положи их в хотбар - сервер может не давать боту перекладывать вещи из инвентаря. Пробую всё равно`);
  }
  if (invItem(bot, /^dark_oak_sapling$/)) {
    farmLog(`${nick}: тёмный дуб растёт только из 4 саженцев 2x2 - с одним блоком земли не вырастет`);
  }
  let base = null;
  const soil0 = await ensureSoil(bot);
  if (!soil0) {
    farmLog(`${nick}: нет земли: рядом её нет, а поставить нечего/негде. Положи боту в инвентарь 1 блок земли (dirt/grass_block/podzol) и встань так, чтобы рядом был свободный пол с воздухом над ним`);
    return;
  }
  base = soil0.position.offset(0, 1, 0);
  farmLog(`${nick}: ферма деревьев: земля ${soil0.position.x},${soil0.position.y},${soil0.position.z}, саженец встанет на ${base.x},${base.y},${base.z}`);

  try {
    while (state.active && !state.stopRequested) {
      // обновляем данные для сундука под текущий вид саженца
      const sap0 = invItem(bot, /_sapling$/);
      if (sap0) {
        state.farmType = { ...state.farmType, saplingItem: sap0.name, logBlock: sap0.name.replace('_sapling', '_log') };
      }
      // сдача в сундук
      const chest = botWrapper.farmChest;
      const nowT = Date.now();
      if (chest) {
        state.lastDeposit = state.lastDeposit || nowT;
        const full = bot.inventory.emptySlotCount() <= 2 && nowT > (state.depositCooldownUntil || 0);
        if (nowT - state.lastDeposit >= chest.minutes * 60000 || full) {
          let failedDep = false;
          try { await depositToChest(botWrapper, state, goals); } catch (err) {
            failedDep = true;
            farmLog(`${nick}: сдача в сундук не вышла - ${err.message}`);
          }
          state.lastDeposit = Date.now();
          state.depositCooldownUntil = Date.now() + 120000;
          if (failedDep) state.lastDeposit = Date.now() - chest.minutes * 60000 + 30000;
          try { await safeGoto(bot, new goals.GoalNear(state.origin.x, state.origin.y, state.origin.z, 0.6), 20000); } catch { /* ignore */ }
          continue;
        }
      }

      const cur = bot.blockAt(base);
      if (!cur) { farmLog(`${nick}: место для дерева не загружено`); await sleep(2000); continue; }

      if (cur.name === 'air' || /_sapling$/.test(cur.name)) {
        const hr = headroom(bot, base);
        const lit = Math.max(cur.light || 0, cur.skyLight || 0);
        if (hr < 5) {
          farmLog(`${nick}: над местом саженца свободно только ${hr} блок(ов). Дереву нужно минимум 5, лучше 8+. Перенеси бота туда, где над головой высокий потолок или открытое небо, и запусти заново. Костную муку не трачу`);
          return;
        }
        if (hr < 7) farmLog(`${nick}: свободного места над саженцем ${hr} блоков - дерево может расти не с первого раза`);
        if (cur.light !== undefined && lit < 9) farmLog(`${nick}: у саженца освещённость ${lit}, для роста нужно 9+ (поставь факел рядом)`);
      }

      if (!/_sapling$|_log$|_wood$|_leaves$/.test(cur.name)) {
        if (cur.name !== 'air') {
          farmLog(`${nick}: на месте саженца стоит ${cur.name} - остановка`);
          return;
        }
        if (!invItem(bot, /_sapling$/)) {
          farmLog(`${nick}: саженцев нет, жду выпадения (до 90 сек)`);
          const t0 = Date.now();
          while (state.active && !state.stopRequested && !invItem(bot, /_sapling$/) && Date.now() - t0 < 90000) {
            await collectNearbySafe(bot, state, goals);
            await sleep(3000);
          }
          if (!invItem(bot, /_sapling$/)) { farmLog(`${nick}: саженцев так и нет - остановка`); return; }
        }
        if (!(await plantSapling(bot, base))) {
          farmLog(`${nick}: не удалось посадить саженец (нет места/света над землёй?) - остановка`);
          return;
        }
      }

      const now2 = bot.blockAt(base);
      if (now2 && /_sapling$/.test(now2.name)) {
        if (!invItem(bot, /^bone_meal$/)) { farmLog(`${nick}: костная мука закончилась - остановка`); return; }
        const ok = await growTree(bot, state, base);
        farmLog(`${nick}: костной муки реально потрачено: ${state.lastSpent}, дерево ${ok ? 'выросло' : 'не выросло'}`);
        if (!ok) {
          if (state.clickIgnored) {
            farmLog(`${nick}: костная мука не тратится - сервер не принимает применение на саженец (проверь, что мука в хотбаре и это обычная костная мука). Остановка`);
            return;
          }
          if (state.noBoneMeal) { farmLog(`${nick}: костная мука закончилась - остановка`); return; }
          if (state.stopRequested) break;
          farmLog(`${nick}: дерево не растёт - проверь свободное место над саженцем (дереву нужно ~7 блоков воздуха вверх) и свет. Остановка`);
          return;
        }
      }

      const cut = await harvestTree(bot, state, base);
      state.harvested++;
      await collectNearbySafe(bot, state, goals);
      farmLog(`${nick}: дерево №${state.harvested}: сломано блоков ${cut}, костной муки осталось ${bot.inventory.items().filter((i) => i.name === 'bone_meal').reduce((n, i) => n + i.count, 0)}`);

      const mm = missing().filter((x) => x !== 'саженец');
      if (mm.length) { farmLog(`${nick}: не хватает: ${mm.join(', ')} - остановка`); return; }
      await sleep(500);
    }
  } finally {
    try { await pillarDown(bot, state); } catch { /* ignore */ }
  }
}

export async function runFarmLoop(botWrapper) {
  const state = botWrapper.farm;
  const nick = botWrapper.nickname;
  const goals = botWrapper._pathfinderLib?.goals;
  const bad = new Map(); // позиции, где сбор не вышел - не трогаем 30 сек
  let lastIdleLog = 0;
  if (!goals) {
    farmLog(`${nick}: ферма - pathfinder не загружен, остановка`);
    state.active = false;
    botWrapper.stopDangerWatch();
    return;
  }
  if (state.farmType.kind === 'bonetree') {
    try {
      await runBoneTreeLoop(botWrapper, state, goals);
    } catch (err) {
      farmLog(`${nick}: ферма деревьев - ошибка: ${err.message}`);
    }
    state.active = false;
    botWrapper.stopDangerWatch();
    farmLog(`${nick}: ферма "${state.farmType.name}" остановлена (деревьев: ${state.harvested})`);
    return;
  }
  const o = state.origin;
  farmLog(`${nick}: ферма "${state.farmType.name}" старт: центр ${o.x.toFixed(0)},${o.y.toFixed(0)},${o.z.toFixed(0)}, радиус ${state.radius}`);
  if (botWrapper.bot?.entity) {
    farmLog(`${nick}: ${scanSummary(botWrapper.bot, state.farmType, o, state.radius)}`);
  }
  while (state.active && !state.stopRequested) {
    if (!botWrapper.bot?.entity) {
      await sleep(1000);
      continue;
    }
    const bot = botWrapper.bot;
    const now = Date.now();
    for (const [k, t] of bad) if (t < now) bad.delete(k);
    // Привязанный сундук: раз в N минут или когда инвентарь почти полон.
    const chest = botWrapper.farmChest;
    if (chest) {
      state.lastDeposit = state.lastDeposit || now;
      const full = bot.inventory.emptySlotCount() <= 2 && now > (state.depositCooldownUntil || 0);
      if (now - state.lastDeposit >= chest.minutes * 60000 || full) {
        let depositFailed = false;
        try {
          await depositToChest(botWrapper, state, goals);
        } catch (err) {
          depositFailed = true;
          farmLog(`${nick}: сдача в сундук не вышла - ${err.message}`);
        }
        state.lastDeposit = Date.now();
        state.depositCooldownUntil = Date.now() + 120000;
        if (depositFailed) state.lastDeposit = Date.now() - chest.minutes * 60000 + 30000; // повтор через 30 сек
        continue;
      }
    }
    const targets = findTargets(bot, state.farmType, state.origin, state.radius)
      .filter((p) => !bad.has(keyOf(p)));

    if (targets.length === 0) {
      let did = false;
      if (state.farmType.kind === 'crop') {
        const got = await collectDrops(bot, state, goals);
        const planted = await plantEmpty(bot, state.farmType, state, goals);
        if (got || planted) {
          farmLog(`${nick}: подобрал предметов: ${got}, посажено: ${planted}`);
          did = true;
        } else if (state.lastPlantError) {
          farmLog(`${nick}: ферма - посадка не вышла: ${state.lastPlantError}`);
          state.lastPlantError = null;
        }
      }
      if (!did && Date.now() - lastIdleLog > 20000) {
        lastIdleLog = Date.now();
        const seeds = state.farmType.seedItem
          ? bot.inventory.items().filter((it) => it.name === state.farmType.seedItem).reduce((n, it) => n + it.count, 0)
          : 0;
        farmLog(`${nick}: ферма ждёт урожай. ${scanSummary(bot, state.farmType, state.origin, state.radius)}; семян в инвентаре: ${seeds}`);
      }
      await sleep(did ? 500 : 3000);
      continue;
    }

    for (const pos of targets) {
      if (!state.active || state.stopRequested) break;
      try {
        const ok = await harvestOne(bot, state.farmType, pos, goals);
        if (ok) {
          state.harvested++;
          log(`${nick}: ферма "${state.farmType.name}" — собрано ${state.harvested}`);
          if (state.harvested % 10 === 0) console.log(`${nick}: ферма — собрано ${state.harvested}`);
        }
      } catch (err) {
        bad.set(keyOf(pos), Date.now() + 30000);
        await stepOffBadBlock(bot, state);
        farmLog(`${nick}: ферма — не смог собрать блок на ${pos.x},${pos.y},${pos.z}: ${err.message}`);
      }
      await sleep(300);
    }
  }
  state.active = false;
  botWrapper.stopDangerWatch();
  farmLog(`${nick}: ферма "${state.farmType.name}" остановлена (собрано ${state.harvested})`);
}
