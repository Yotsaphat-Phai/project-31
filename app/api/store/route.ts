// ที่เก็บข้อมูลกลาง (mock backend) — ทุกเครื่องใช้ข้อมูลชุดเดียวกัน รูปแบบ { [key]: string } เหมือน localStorage
// GET  /api/store            → ข้อมูลทั้งหมด
// POST /api/store {key,value} → ตั้งค่า (value = null คือลบ)
//
// เก็บที่ไหน:
// - มี env ของ Redis (Upstash / Vercel KV) → เก็บใน Redis  ← ใช้บน Vercel (ไฟล์บน Vercel เขียนไม่ได้)
//     KV_REST_API_URL + KV_REST_API_TOKEN  หรือ  UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// - ไม่มี env → เก็บเป็นไฟล์ .data/store.json (ตอนรัน dev ในเครื่อง)

import { promises as fs } from "fs";
import path from "path";

export const dynamic = "force-dynamic";

// หา env ของ Upstash ไม่ว่า Vercel จะเติม prefix อะไรไว้ข้างหน้า (เช่น STORAGE_KV_REST_API_URL)
function envEndingWith(...suffixes: string[]): string | undefined {
  for (const suffix of suffixes) {
    const key = Object.keys(process.env).find((k) => k === suffix || k.endsWith(`_${suffix}`));
    if (key && process.env[key]) return process.env[key];
  }
  return undefined;
}
const REDIS_URL = envEndingWith("KV_REST_API_URL", "UPSTASH_REDIS_REST_URL", "REDIS_REST_URL");
const REDIS_TOKEN = envEndingWith("KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_TOKEN", "REDIS_REST_TOKEN");
const HASH = "p31-store"; // เก็บทุก key ใน Redis hash เดียว

// ===== Redis (REST API ของ Upstash — ไม่ต้องลง package เพิ่ม) =====
async function redis(command: (string | number)[]) {
  const res = await fetch(REDIS_URL!, {
    method: "POST",
    headers: { Authorization: `Bearer ${REDIS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Redis ${res.status}`);
  return (await res.json()) as { result: unknown };
}

const redisStore = {
  async all(): Promise<Record<string, string>> {
    const { result } = await redis(["HGETALL", HASH]);
    const flat = (result as string[]) ?? [];
    const out: Record<string, string> = {};
    for (let i = 0; i < flat.length; i += 2) out[flat[i]] = flat[i + 1];
    return out;
  },
  async set(key: string, value: string | null) {
    await redis(value === null ? ["HDEL", HASH, key] : ["HSET", HASH, key, value]);
  },
};

// ===== ไฟล์ในเครื่อง (dev) =====
const FILE = path.join(process.cwd(), ".data", "store.json");
let cache: Record<string, string> | null = null;

const fileStore = {
  async all(): Promise<Record<string, string>> {
    if (cache) return cache;
    try {
      cache = JSON.parse(await fs.readFile(FILE, "utf8"));
    } catch {
      cache = {};
    }
    return cache!;
  },
  async set(key: string, value: string | null) {
    const data = { ...(await fileStore.all()) };
    if (value === null) delete data[key];
    else data[key] = value;
    cache = data;
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE, JSON.stringify(data));
  },
};

const store = REDIS_URL && REDIS_TOKEN ? redisStore : fileStore;

export async function GET() {
  try {
    return Response.json(await store.all(), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const body = (await request.json()) as { key?: unknown; value?: unknown };
  if (typeof body.key !== "string" || !body.key) {
    return Response.json({ error: "key required" }, { status: 400 });
  }
  try {
    await store.set(body.key, typeof body.value === "string" ? body.value : null);
    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
