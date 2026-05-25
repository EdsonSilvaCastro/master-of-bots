import { config } from 'dotenv';
import { z } from 'zod';
import path from 'path';
import fs from 'fs';

// Base schema — keys shared by ALL bots
const BaseEnvSchema = z.object({
  SUPABASE_URL: z.string().url(),
  SUPABASE_KEY: z.string().min(20),
  BYBIT_API_KEY: z.string().min(10),
  BYBIT_API_SECRET: z.string().min(10),
  BYBIT_TESTNET: z.enum(['true', 'false']).default('false'),
  PAPER_TRADING: z.enum(['true', 'false']).default('true'),
  TELEGRAM_TOKEN: z.string().min(10),
  TELEGRAM_CHAT_ID: z.string().min(5),
  NODE_ENV: z.enum(['development', 'production']).default('production'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  SIGNAL_AUDIT_ENABLED: z.string().transform(v => v === 'true').default('true'),
});

// Bot-specific extensions
export const OnChainEnvSchema = BaseEnvSchema.extend({
  ETHERSCAN_API_KEY: z.string().min(10),
  HELIUS_API_KEY: z.string().min(10),
  CRYPTOQUANT_API_KEY: z.string().optional(),
});

export type BaseEnv = z.infer<typeof BaseEnvSchema>;
export type OnChainEnv = z.infer<typeof OnChainEnvSchema>;

export function loadEnv<T extends z.ZodObject<z.ZodRawShape>>(
  botName?: string,
  schema?: T
): z.infer<T> {
  const rootDir = findMonorepoRoot();

  // Load root .env first
  config({ path: path.join(rootDir, '.env') });

  // Load bot-specific override if botName provided
  if (botName) {
    config({ path: path.join(rootDir, `.env.${botName}`), override: true });
  }

  const envSchema = (schema ?? BaseEnvSchema) as T;
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = result.error.issues
      .map(i => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(
      `\n❌ ENV VALIDATION FAILED for ${botName ?? 'shared'}:\n${missing}\n` +
      `Check .env and .env.${botName ?? ''} files.`
    );
  }

  return result.data as z.infer<T>;
}

function findMonorepoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as { workspaces?: unknown };
      if (pkg.workspaces) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}
