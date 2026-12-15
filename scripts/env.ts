// .env.local을 읽어 process.env에 넣는다 (스크립트 전용, Next.js 서버는 스스로 읽는다)
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function loadEnv(root: string) {
  for (const f of [".env.local", ".env"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf-8").split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && m[2] && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}
