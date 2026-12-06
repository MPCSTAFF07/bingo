import { createServer } from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import {
  BALL_COUNT, MAX_PLAYERS, ROOM_CODE, SECRET, makeSecret, hash, makeRoomCode,
  makeCard, drawBall, roomView,
} from './bingo.js';

const project = fileURLToPath(new URL('../', import.meta.url));
const assets = new Map([
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
].map(([url, [file, mime]]) => [url, { body: readFileSync(join(project, 'public', file)), mime }]));
const html = readFileSync(join(project, 'public', 'index.html'));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(response, status, data, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(data));
}

async function body(request) {
  if (request.headers['sec-fetch-site'] === 'cross-site'
    || request.headers['content-type']?.split(';', 1)[0] !== 'application/json') {
    throw new HttpError(415, 'この操作を受け付けられません。');
  }

  let length = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > 4096) {
      request.resume();
      throw new HttpError(413, '入力が長すぎます。');
    }
    chunks.push(chunk);
  }

  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '入力を確認してください。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, '入力を確認してください。');
  }
  return value;
}

function label(value, max, name) {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned || Array.from(cleaned).length > max || /[\p{Cc}\p{Bidi_Control}]/u.test(cleaned)) {
    throw new HttpError(400, `${name}は1〜${max}文字で入力してください。`);
  }
  return cleaned;
}

function seatSecret(request) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith('bingo_seat='));
  const secret = cookie?.slice('bingo_seat='.length);
  return SECRET.test(secret ?? '') ? secret : null;
}

function hostAuthorized(room, secret) {
  return typeof secret === 'string' && SECRET.test(secret) && hash(secret) === room.hostHash;
}

export function makeServer({
  dataDir = process.env.BINGO_DATA_DIR || join(project, 'data'),
  createKey = process.env.BINGO_CREATE_KEY || '',
  secureCookies = process.env.BINGO_SECURE_COOKIES === '1',
} = {}) {
  const directory = resolve(dataDir);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const streams = new Map();

  function seatCookie(code, secret) {
    const cookie = `bingo_seat=${secret}; Path=/api/rooms/${code}/; HttpOnly; SameSite=Strict; Max-Age=2592000`;
    return secureCookies ? `${cookie}; Secure` : cookie;
  }

  function readRoom(code) {
    if (!ROOM_CODE.test(code)) throw new HttpError(404, 'このルームは見つかりません。');
    try {
      return JSON.parse(readFileSync(join(directory, `${code}.json`), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(404, 'このルームは見つかりません。');
      throw error;
    }
  }

  function saveRoom(room, initial = false) {
    const file = join(directory, `${room.code}.json`);
    if (initial) {
      writeFileSync(file, JSON.stringify(room), { flag: 'wx', mode: 0o600 });
      return;
    }

    room.revision++;
    writeFileSync(`${file}.tmp`, JSON.stringify(room), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);

    const listeners = streams.get(room.code);
    if (listeners?.size) {
      const view = roomView(room);
      for (const { response, viewer } of listeners) {
        if (response.writableLength > 128 * 1024) {
          response.destroy();
        } else {
          response.write(`data: ${JSON.stringify(view(viewer))}\n\n`);
        }
      }
    }
  }

  const server = createServer((request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', [
      "default-src 'self'", "base-uri 'none'", "frame-ancestors 'none'",
      "object-src 'none'", "form-action 'self'",
    ].join('; '));

    route(request, response).catch((error) => {
      if (response.headersSent || response.destroyed) return;
      if (!(error instanceof HttpError)) console.error(error);
      json(response, error.status || 500, { error: error.status ? error.message : 'サーバーでエラーが発生しました。' });
    });
  });

  const heartbeat = setInterval(() => {
    for (const listeners of streams.values()) {
      for (const { response } of listeners) {
        if (response.writableLength > 128 * 1024) response.destroy();
        else response.write(': heartbeat\n\n');
      }
    }
  }, 15_000).unref();
  server.on('close', () => clearInterval(heartbeat));

  async function route(request, response) {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (request.method === 'GET') {
      const asset = assets.get(path);
      if (asset) {
        response.writeHead(200, { 'Content-Type': asset.mime, 'Cache-Control': 'no-cache' });
        response.end(asset.body);
        return;
      }
      if (path === '/' || /^\/(join|host)\/[A-F0-9]{12}\/?$/i.test(path)) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(html);
        return;
      }
      if (path === '/api/config') {
        return json(response, 200, { requiresCreateKey: Boolean(createKey) });
      }
    }

    if (request.method === 'POST' && path === '/api/rooms') {
      const input = await body(request);
      if (createKey && (typeof input.createKey !== 'string'
        || !timingSafeEqual(Buffer.from(hash(createKey)), Buffer.from(hash(input.createKey))))) {
        throw new HttpError(403, '主催者用の作成キーを確認してください。');
      }
      const title = label(input.title, 60, 'イベント名');
      const secret = makeSecret();
      const room = {
        code: makeRoomCode(), title, hostHash: hash(secret), phase: 'lobby',
        revision: 0, draws: [], players: [],
      };
      for (;;) {
        try {
          saveRoom(room, true);
          break;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          room.code = makeRoomCode();
        }
      }
      return json(response, 201, { code: room.code, secret });
    }

    const match = /^\/api\/rooms\/([A-F0-9]{12})\/(state|events|join|start|draw|finish)$/.exec(path);
    if (!match) throw new HttpError(404, 'ページが見つかりません。');
    const [, code, action] = match;
    const bearer = request.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    const seat = seatSecret(request);
    const viewer = { seat: seat ? hash(seat) : null, host: false };

    if (request.method === 'GET' && (action === 'state' || action === 'events')) {
      const room = readRoom(code);
      const host = action === 'events'
        ? new URL(request.url, 'http://localhost').searchParams.get('role') === 'host'
        : Boolean(bearer);
      if (host && !hostAuthorized(room, bearer)) {
        throw new HttpError(403, '主催者用リンクを開いてください。');
      }
      viewer.host = host;
      if (action === 'events' && !host && !seat) {
        const secret = makeSecret();
        viewer.seat = hash(secret);
        response.setHeader('Set-Cookie', seatCookie(code, secret));
      }
      const state = roomView(room)(viewer);
      if (action === 'state') return json(response, 200, state);
      return subscribe(code, response, viewer, state);
    }

    if (request.method !== 'POST' || action === 'state' || action === 'events') {
      throw new HttpError(405, 'この操作を受け付けられません。');
    }

    const input = await body(request);
    // Read after the asynchronous body parse so every mutation starts from the latest saved state.
    const room = readRoom(code);

    if (action === 'join') {
      if (room.players.some((player) => player.secretHash === viewer.seat)) {
        return json(response, 200, roomView(room)(viewer));
      }
      if (room.phase !== 'lobby') throw new HttpError(409, '参加受付は終了しました。');
      if (room.players.length >= MAX_PLAYERS) throw new HttpError(409, 'このルームは満員です。');

      const name = label(input.name, 24, 'ニックネーム');
      const nameKey = name.normalize('NFKC').toLowerCase().trim();
      if (room.players.some((player) => player.nameKey === nameKey)) {
        throw new HttpError(409, 'そのニックネームは使われています。');
      }

      const secret = seat ?? makeSecret();
      viewer.seat = hash(secret);
      room.players.push({ name, nameKey, secretHash: viewer.seat, card: makeCard(), winningDraw: null });
      saveRoom(room);
      return json(response, 201, roomView(room)(viewer), {
        'Set-Cookie': seatCookie(code, secret),
      });
    }

    if (!hostAuthorized(room, bearer)) throw new HttpError(403, '主催者用リンクを開いてください。');
    viewer.host = true;

    if (action === 'start') {
      if (room.phase === 'lobby') {
        if (!room.players.length) throw new HttpError(409, '参加者が入室してから開始できます。');
        room.phase = 'playing';
        saveRoom(room);
      } else if (room.phase !== 'playing') {
        throw new HttpError(409, 'このビンゴは終了しました。');
      }
    }

    if (action === 'draw') {
      if (!Number.isInteger(input.drawCount) || input.drawCount < 0 || input.drawCount >= BALL_COUNT) {
        throw new HttpError(400, '抽選回数を確認してください。');
      }
      if (input.drawCount > room.draws.length
        || (input.drawCount === room.draws.length && room.phase !== 'playing')) {
        throw new HttpError(409, '抽選できません。現在の進行状況を確認してください。');
      }
      if (input.drawCount === room.draws.length) {
        drawBall(room);
        saveRoom(room);
      }
    }

    if (action === 'finish') {
      if (room.phase === 'lobby') throw new HttpError(409, 'ビンゴを開始してください。');
      if (room.phase === 'playing') {
        room.phase = 'finished';
        saveRoom(room);
      }
    }

    return json(response, 200, roomView(room)(viewer));
  }

  function subscribe(code, response, viewer, state) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    response.write(`data: ${JSON.stringify(state)}\n\n`);

    const listeners = streams.get(code) ?? new Set();
    const subscription = { response, viewer };
    listeners.add(subscription);
    streams.set(code, listeners);
    response.on('close', () => {
      listeners.delete(subscription);
      if (!listeners.size) streams.delete(code);
    });
  }

  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  makeServer().listen(port, host, () => console.log(`Bingo is listening on ${host}:${port}`));
}
