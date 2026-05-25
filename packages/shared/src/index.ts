// Clients
export { createSupabaseClient, validateSupabaseConnection } from './clients/supabase.js';
export { TelegramNotifier } from './clients/telegram.js';

// Logging
export { TradeLogger } from './logging/tradeLogger.js';
export { HeartbeatReporter } from './logging/heartbeat.js';
export { SignalAuditor } from './logging/signalAudit.js';
export type { SignalAuditEvent, SignalAuditorOptions, BotName } from './logging/signalAudit.js';

// Risk
export { calculatePositionSize } from './risk/positionSizer.js';
export type { PositionSizeParams } from './risk/positionSizer.js';

// Commands
export { CommandPoller } from './commands/commandPoller.js';
export type { CommandType, CommandHandler } from './commands/commandPoller.js';

// Types
export type * from './types/trade.js';

// Utils
export { loadEnv, OnChainEnvSchema } from './utils/envLoader.js';
export type { BaseEnv, OnChainEnv } from './utils/envLoader.js';
export { getCurrentKillzone, isInKillzone } from './utils/killzones.js';
export { ema, sma, atr, standardDeviation } from './utils/math.js';
