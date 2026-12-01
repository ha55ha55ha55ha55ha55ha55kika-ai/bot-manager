import { MinecraftBot } from './MinecraftBot.js';
import { loadConfig, saveConfig } from './utils.js';

export class BotManager {
  constructor() {
    this.bots = new Map();
    this.activeBot = null;
    this.config = loadConfig();
    // /панель - веб-панель управления (одна на весь менеджер, не на бота)
    this.webPanelPort = null;
    this._webPanelServer = null;

    for (const saved of this.config.bots || []) {
      this.bots.set(
        saved.nickname,
        new MinecraftBot(
          saved.nickname,
          this.config.server.host,
          this.config.server.port,
          this.config.server.version
        )
      );
    }
    if (this.config.activeBot && this.bots.has(this.config.activeBot)) {
      this.activeBot = this.config.activeBot;
    }
  }

  createBot(nickname) {
    if (this.bots.has(nickname)) return false;
    const bot = new MinecraftBot(
      nickname,
      this.config.server.host,
      this.config.server.port,
      this.config.server.version
    );
    this.bots.set(nickname, bot);
    if (!this.activeBot) this.activeBot = nickname;
    this.persist();
    return true;
  }

  switchBot(nickname) {
    if (!this.bots.has(nickname)) return false;
    this.activeBot = nickname;
    this.persist();
    return true;
  }

  getActiveBot() {
    if (!this.activeBot) return null;
    return this.bots.get(this.activeBot) || null;
  }

  getAllBots() {
    return Array.from(this.bots.values());
  }

  // Находит свободный порт для /вьювер, чтобы у каждого бота был свой веб-
  // сервер просмотра и они не конфликтовали друг с другом.
  getFreeViewerPort(preferred) {
    const used = new Set(
      this.getAllBots().map((b) => b.viewerPort).filter((p) => p !== null)
    );
    let port = preferred || 3000;
    while (used.has(port)) port++;
    return port;
  }

  // То же самое для /инвентарь - отдельный диапазон портов (с 4000), чтобы
  // не пересекаться с портами /вьювер, даже если оба запущены у всех ботов.
  getFreeInventoryPort(preferred) {
    const used = new Set(
      this.getAllBots().map((b) => b.inventoryPort).filter((p) => p !== null)
    );
    let port = preferred || 4000;
    while (used.has(port)) port++;
    return port;
  }

  async startActiveBot() {
    const bot = this.getActiveBot();
    if (!bot) throw new Error('Нет активного бота. Сначала: /бот создать <ник>');
    await bot.connect();
    this.persist();
    return bot;
  }

  stopActiveBot() {
    const bot = this.getActiveBot();
    if (!bot) throw new Error('Нет активного бота');
    bot.disconnect();
    this.persist();
    return bot;
  }

  // Ленивый импорт - WebPanel.js тянет express, который нужен только если
  // панель реально используется.
  async startWebPanel(port) {
    if (this._webPanelServer) this.stopWebPanel();
    const { startWebPanel } = await import('./WebPanel.js');
    this._webPanelServer = startWebPanel(this, port);
    this.webPanelPort = port;
  }

  stopWebPanel() {
    if (!this._webPanelServer) return false;
    this._webPanelServer.close();
    this._webPanelServer = null;
    this.webPanelPort = null;
    return true;
  }

  persist() {
    this.config.bots = this.getAllBots().map((b) => {
      const pos = b.getPosition();
      return {
        nickname: b.nickname,
        status: b.state.status,
        position: pos ? { x: pos.x, y: pos.y, z: pos.z } : null,
        yaw: b.state.yaw,
        pitch: b.state.pitch,
        health: b.getHealth(),
        hunger: b.getFood(),
        selectedSlot: b.state.selectedSlot,
        autoClickerEnabled: !!b.autoClickerHandle,
        autoClickerInterval: b.autoClickerInterval,
        autoEatEnabled: !!b.autoEatHandle,
        autoSlotEnabled: !!b.autoSlotHandle,
        guiOpen: b.state.guiOpen,
        guiSelectedSlot: b.state.guiSelectedSlot,
        viewerPort: b.viewerPort,
        inventoryPort: b.inventoryPort,
        lastCommand: b.lastCommand
      };
    });
    this.config.activeBot = this.activeBot;
    saveConfig(this.config);
  }
}
