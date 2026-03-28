import axios from 'axios';

export class TelegramNotifier {
  private token: string;
  private chatId: string;
  private botName: string;

  constructor(token: string, chatId: string, botName: string) {
    this.token = token;
    this.chatId = chatId;
    this.botName = botName;
  }

  async send(message: string): Promise<void> {
    try {
      await axios.post(
        `https://api.telegram.org/bot${this.token}/sendMessage`,
        {
          chat_id: this.chatId,
          text: `[${this.botName.toUpperCase()}] ${message}`,
          parse_mode: 'HTML',
        },
        { timeout: 10000 }
      );
    } catch (err) {
      console.error(`Telegram send failed: ${(err as Error).message}`);
    }
  }

  async sendTradeOpened(trade: {
    symbol: string;
    direction: string;
    entryPrice: number;
    sl: number;
    tp: number;
    sizeUsdt: number;
    leverage: number;
  }): Promise<void> {
    const emoji = trade.direction === 'LONG' ? '🟢' : '🔴';
    await this.send(
      `${emoji} <b>TRADE OPENED</b>\n` +
      `${trade.symbol} ${trade.direction}\n` +
      `Entry: ${trade.entryPrice}\n` +
      `SL: ${trade.sl} | TP: ${trade.tp}\n` +
      `Size: $${trade.sizeUsdt.toFixed(2)} @ ${trade.leverage}x`
    );
  }

  async sendTradeClosed(trade: {
    symbol: string;
    direction: string;
    pnlUsdt: number;
    pnlPct: number;
    reason: string;
  }): Promise<void> {
    const emoji = trade.pnlUsdt >= 0 ? '✅' : '❌';
    await this.send(
      `${emoji} <b>TRADE CLOSED</b>\n` +
      `${trade.symbol} ${trade.direction}\n` +
      `P&L: $${trade.pnlUsdt.toFixed(2)} (${trade.pnlPct.toFixed(2)}%)\n` +
      `Reason: ${trade.reason}`
    );
  }

  async sendStartup(version: string): Promise<void> {
    const paperMode = process.env.PAPER_TRADING === 'true' ? '📝 PAPER' : '🔴 LIVE';
    await this.send(
      `🚀 <b>BOT STARTED</b>\n` +
      `Version: ${version}\n` +
      `Mode: ${paperMode}\n` +
      `Time: ${new Date().toISOString()}`
    );
  }

  async sendError(error: string): Promise<void> {
    await this.send(`🚨 <b>ERROR</b>\n${error}`);
  }
}
