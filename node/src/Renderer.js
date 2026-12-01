import { yawToDirection, heartsBar, foodBar, guiTypeName, timeAgo } from './utils.js';

function itemLabel(item) {
  if (!item) return '∅ пусто';
  return `${item.name} x${item.count}`;
}

function renderHotbar(bot) {
  const hotbar = bot.getHotbar();
  const lines = ['│ Хотбар (1-9):'];
  for (let i = 0; i < hotbar.length; i++) {
    const marker = bot.state.selectedSlot === i + 1 ? '✓' : ' ';
    lines.push(`│  [${i + 1}]${marker} ${itemLabel(hotbar[i])}`);
  }
  return lines;
}

function renderGuiSlots(bot) {
  const slots = bot.getGuiSlots();
  const lines = [`│ Слоты GUI (0-${Math.max(0, slots.length - 1)}):`];
  slots.forEach((slot, i) => {
    const marker = bot.state.guiSelectedSlot === i ? ' ← выбран' : '';
    lines.push(`│  [${i}] ${itemLabel(slot)}${marker}`);
  });
  return lines;
}

export function renderBotStatus(bot) {
  const lines = [];
  lines.push(`┌─ ${bot.nickname} ${'─'.repeat(Math.max(1, 50 - bot.nickname.length))}`);

  const statusIcon = bot.state.status === 'online' ? '🟢 online'
    : bot.state.status === 'offline' ? '🔴 offline'
    : `🟡 ${bot.state.status}`;
  lines.push(`│ Статус: ${statusIcon}`);

  if (bot.state.status !== 'online') {
    lines.push('└' + '─'.repeat(53));
    return lines.join('\n');
  }

  const pos = bot.getPosition();
  lines.push(`│ Режим: ${bot.state.guiOpen ? '📦 GUI (' + guiTypeName(bot.state.guiOpen) + ')' : '🌍 МИР'}`);
  if (pos) lines.push(`│ Позиция: X:${pos.x.toFixed(1)} Y:${pos.y.toFixed(1)} Z:${pos.z.toFixed(1)}`);
  lines.push(`│ Взгляд: Yaw ${bot.state.yaw.toFixed(0)}° (${yawToDirection(bot.state.yaw)}) | Pitch ${bot.state.pitch.toFixed(0)}°`);
  lines.push(`│ ❤ ${heartsBar(bot.getHealth())} [${bot.getHealth()}/20]`);
  lines.push(`│ 🍗 ${foodBar(bot.getFood())} [${bot.getFood()}/20]`);

  if (bot.state.guiOpen) {
    lines.push(...renderGuiSlots(bot));
  } else {
    lines.push(...renderHotbar(bot));
  }

  lines.push(`│ Автоклик: ${bot.autoClickerHandle ? '🟢 каждые ' + bot.autoClickerInterval + ' сек' : '⚫ выключен'}`);
  lines.push(`│ Удар по мобу в прицеле: ${bot.mobAttackHandle ? '🟢 включен' : '⚫ выключен'}`);
  lines.push(`│ Авто-еда: ${bot.autoEatHandle ? '🟢 вкл' : '⚫ выкл'}`);
  lines.push(`│ Авто-слот: ${bot.autoSlotHandle ? '🟢 вкл' : '⚫ выкл'}`);
  lines.push(`│ Шифт: ${bot.state.sneaking ? '🟢 зажат' : '⚫ отпущен'}`);
  lines.push(`│ Слежка: ${bot.followTarget ? '🟢 за ' + bot.followTarget : '⚫ выключена'}`);
  if (bot.lastCommand) {
    lines.push(`│ Последняя команда: ${bot.lastCommand} [${timeAgo(bot.lastCommandTime)}]`);
  }
  lines.push('└' + '─'.repeat(53));
  return lines.join('\n');
}

export function renderAllBots(manager) {
  const bots = manager.getAllBots();
  const lines = ['┌─ ИНФОРМАЦИЯ О БОТАХ ' + '─'.repeat(30)];

  if (bots.length === 0) {
    lines.push('│ Нет ботов. Создайте: /бот создать <ник>');
  } else {
    for (const bot of bots) {
      const marker = manager.activeBot === bot.nickname ? '>>>' : '   ';
      const icon = bot.state.status === 'online' ? '🟢' : bot.state.status === 'offline' ? '🔴' : '🟡';
      lines.push(`│ ${marker} ${bot.nickname} — ${icon} ${bot.state.status}`);
      const pos = bot.getPosition();
      if (pos) lines.push(`│     Позиция: X:${pos.x.toFixed(1)} Y:${pos.y.toFixed(1)} Z:${pos.z.toFixed(1)}`);
    }
  }
  lines.push('└' + '─'.repeat(53));
  return lines.join('\n');
}
