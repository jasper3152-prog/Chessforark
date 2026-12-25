// src/server/http.ts — HTTP plumbing: JSON, static files, settings validation.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import type { Difficulty } from '../engine.ts';
import { DIFFICULTIES, HttpError } from './context.ts';
import type { Ctx } from './context.ts';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, relative, resolve, sep } from 'node:path';

export function installHttp(ctx: Ctx): void {
  const { webDir } = ctx;
  // ---- HTTP plumbing ----
  ctx.sendJson = function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }
  ctx.readJson = async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64 * 1024) throw new HttpError(413, 'too_large', '請求太大');
      chunks.push(chunk as Buffer);
    }
    if (chunks.length === 0) return {};
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
      return parsed as Record<string, unknown>;
    } catch {
      throw new HttpError(400, 'bad_json', 'JSON 格式錯誤');
    }
  }

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8',
  };
  ctx.serveStatic = function serveStatic(res: ServerResponse, pathname: string): boolean {
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { return false; }
    if (decoded.includes('\0')) return false;
    const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const root = resolve(webDir);
    const filePath = resolve(root, rel);
    // path.relative containment check (a startsWith prefix check would let
    // a sibling like web-evil/ slip through).
    const relToRoot = relative(root, filePath);
    if (!relToRoot || relToRoot.startsWith('..' + sep) || relToRoot === '..'
      || relToRoot.startsWith('/') || !existsSync(filePath) || !statSync(filePath).isFile()) return false;
    // Symlinks inside web/ must not escape the root either.
    const realRel = relative(realpathSync(root), realpathSync(filePath));
    if (!realRel || realRel.startsWith('..' + sep) || realRel === '..') return false;
    const body = readFileSync(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
    return true;
  }

  /** Settings whitelist: unknown keys / wrong types are rejected, never stored. */
  ctx.validateSettings = function validateSettings(raw: unknown): Record<string, unknown> {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(400, 'bad_settings', '設定格式錯誤');
    }
    const boolKeys = ['hints', 'lines', 'anim', 'sound'];
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (boolKeys.includes(key)) {
        if (typeof value !== 'boolean') throw new HttpError(400, 'bad_settings', '設定 ' + key + ' 必須是布林值');
        out[key] = value;
      } else if (key === 'difficulty') {
        if (!DIFFICULTIES.includes(value as Difficulty)) {
          throw new HttpError(400, 'bad_settings', '設定 difficulty 不合法');
        }
        out[key] = value;
      } else if (key === 'volume') {
        if (typeof value !== 'number' || value < 0 || value > 1) {
          throw new HttpError(400, 'bad_settings', '設定 volume 必須介於 0 與 1');
        }
        out[key] = value;
      } else {
        throw new HttpError(400, 'bad_settings', '未知設定：' + key);
      }
    }
    return out;
  }
}
