import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cardProgress, drawBall, makeCard, roomView } from '../src/bingo.js';
import { makeServer } from '../src/server.js';

test('カードの列ごとの番号範囲とFREE、リーチとビンゴを判定する', () => {
  const card = makeCard();
  assert.equal(new Set(card).size, 25);
  assert.equal(card[12], 0);
  card.forEach((number, index) => {
    if (index !== 12) assert.equal(Math.floor((number - 1) / 15), index % 5);
  });

  const called = new Set([card[0], card[6], card[18]]);
  assert.deepEqual(cardProgress(card, called), { reach: true, winningCells: [] });
  called.add(card[24]);
  assert.deepEqual(cardProgress(card, called), { reach: false, winningCells: [0, 6, 12, 18, 24] });
});

test('同じ抽選回でのビンゴは同順位になる', () => {
  const room = {
    phase: 'playing',
    draws: [4, 18, 29, 39, 55, 71],
    players: [6, 5, 5].map((winningDraw, index) => ({
      name: String(index), card: makeCard(), winningDraw,
    })),
  };
  const state = roomView(room)({ host: false });
  assert.deepEqual(state.winners.map(({ name, rank, ball }) => [name, rank, ball]), [
    ['1', 1, 55], ['2', 1, 55], ['0', 3, 71],
  ]);
  assert.equal(state.players, undefined);
});

test('景品が1個のときは同時にビンゴしても1人だけに割り当てる', () => {
  const card = makeCard();
  const last = card[0];
  const room = {
    phase: 'playing',
    draws: Array.from({ length: 75 }, (_, index) => index + 1).filter((number) => number !== last),
    players: ['Aki', 'Yuki'].map((name) => ({ name, card, winningDraw: null })),
    prizes: [{ id: 'christmas', name: 'プレゼント', quantity: 1, remaining: 1 }],
  };
  drawBall(room);
  assert.deepEqual(room.players.map(({ winningDraw }) => winningDraw), [75, 75]);
  assert.equal(room.players.filter(({ prizeId }) => prizeId === 'christmas').length, 1);
  assert.equal(room.prizes[0].remaining, 0);
});

async function start(dataDir, options) {
  const server = makeServer({ dataDir, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close() {
      return new Promise((finish) => {
        server.close(finish);
        server.closeAllConnections();
      });
    },
  };
}

function post(url, body, headers = {}) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function nextEvent(stream) {
  const next = await stream.next();
  assert.equal(next.done, false);
  return next.value;
}

async function* events(response) {
  let pending = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk;
    let end = pending.indexOf('\n\n');
    while (end !== -1) {
      const frame = pending.slice(0, end);
      pending = pending.slice(end + 2);
      if (frame.startsWith('data: ')) yield JSON.parse(frame.slice(6));
      end = pending.indexOf('\n\n');
    }
  }
}

test('招待から抽選完了までを別々のブラウザセッションで同期し、再起動後に復元する', { timeout: 15_000 }, async (context) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'present-bingo-'));
  const server = await start(dataDir, { createKey: 'test-key' });
  context.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  const rooms = `${server.url}/api/rooms`;
  const rejected = await post(rooms, { title: '抽選会' });
  assert.equal(rejected.status, 403);
  const creation = await post(rooms, { title: '抽選会', createKey: 'test-key' });
  assert.equal(creation.status, 201);
  const { code, secret } = await creation.json();
  const room = `${rooms}/${code}`;
  const host = { Authorization: `Bearer ${secret}` };
  const startEarly = await post(`${room}/start`, {}, host);
  assert.equal(startEarly.status, 409);

  const photo = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/'
    + '2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/'
    + 'xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCLAGVxf//Z';
  const prizeInput = { name: 'ギフト', quantity: 1, photo };
  assert.equal((await post(`${room}/save-prize`, prizeInput)).status, 403);
  assert.equal((await post(`${room}/save-prize`, { ...prizeInput, photo: 'aGVsbG8=' }, host)).status, 400);
  const saved = await post(`${room}/save-prize`, prizeInput, host);
  assert.equal(saved.status, 200);
  const [prize] = (await saved.json()).prizes;
  const image = await fetch(server.url + prize.imageUrl);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), photo);
  const renamed = await post(`${room}/save-prize`, { id: prize.id, name: '赤いギフト', quantity: 1 }, host);
  assert.equal((await renamed.json()).prizes[0].imageUrl, prize.imageUrl);
  const extra = await post(`${room}/save-prize`, { name: '予備', quantity: 1, photo }, host);
  const removed = (await extra.json()).prizes[1];
  assert.equal((await post(`${room}/remove-prize`, { id: removed.id }, host)).status, 200);
  assert.equal((await fetch(server.url + removed.imageUrl)).status, 404);

  const subscription = await fetch(`${room}/events`);
  const fromInvite = { Cookie: subscription.headers.get('Set-Cookie').split(';')[0] };
  const stream = events(subscription);
  assert.equal((await nextEvent(stream)).phase, 'lobby');

  const first = await post(`${room}/join`, { name: 'Aki' }, fromInvite);
  assert.equal(first.status, 201);
  const firstState = await first.json();
  assert.equal(firstState.me.name, 'Aki');
  assert.deepEqual((await nextEvent(stream)).me.card, firstState.me.card);
  const repeat = await post(`${room}/join`, { name: 'Aki' }, fromInvite);
  assert.equal(repeat.status, 200);
  assert.deepEqual((await repeat.json()).me.card, firstState.me.card);

  const duplicate = await post(`${room}/join`, { name: 'ＡＫＩ' });
  assert.equal(duplicate.status, 409);
  const second = await post(`${room}/join`, { name: 'Yuki' });
  assert.equal(second.status, 201);
  const otherCookie = { Cookie: second.headers.get('Set-Cookie').split(';')[0] };
  const secondState = await second.json();
  assert.equal(secondState.me.name, 'Yuki');
  assert.equal(secondState.players, undefined);
  assert.equal((await nextEvent(stream)).playerCount, 2);

  const hostState = await fetch(`${room}/state`, { headers: host }).then((response) => response.json());
  assert.equal(hostState.players.length, 2);
  assert.equal(hostState.players[0].card, undefined);
  assert.equal((await post(`${room}/start`, {})).status, 403);
  assert.equal((await post(`${room}/start`, {}, host)).status, 200);
  assert.equal((await nextEvent(stream)).phase, 'playing');
  assert.equal((await post(`${room}/join`, { name: 'Late' })).status, 409);
  assert.equal((await post(`${room}/save-prize`, prizeInput, host)).status, 409);

  const simultaneous = await Promise.all([
    post(`${room}/draw`, { drawCount: 0 }, host),
    post(`${room}/draw`, { drawCount: 0 }, host),
  ]);
  assert.deepEqual(simultaneous.map((response) => response.status), [200, 200]);
  const draw = await nextEvent(stream);
  assert.equal(draw.draws.length, 1);
  const otherView = await fetch(`${room}/state`, { headers: otherCookie }).then((response) => response.json());
  assert.deepEqual(otherView.draws, draw.draws);
  assert.deepEqual(otherView.me.card, secondState.me.card);

  let result;
  for (let index = 1; index < 75; index++) {
    const response = await post(`${room}/draw`, { drawCount: index }, host);
    assert.equal(response.status, 200);
    result = await response.json();
  }
  assert.equal(result.draws.length, 75);
  assert.equal(new Set(result.draws).size, 75);
  assert.equal(result.phase, 'finished');
  assert.equal(result.winners.length, 2);
  assert.equal(result.winners.filter(({ prizeId }) => prizeId === prize.id).length, 1);
  assert.equal(result.prizes[0].remaining, 0);
  const awarded = result.winners.find(({ prizeId }) => prizeId === prize.id);
  const giftUrl = 'https://example.com/gift/private-123?key=one';
  const request = { name: awarded.name, url: giftUrl };
  assert.equal((await post(`${room}/gift-link`, request, fromInvite)).status, 403);
  assert.equal((await post(`${room}/gift-link`, { ...request, url: 'javascript:alert(1)' }, host)).status, 400);
  const attached = await post(`${room}/gift-link`, request, host);
  assert.equal(attached.status, 200);
  assert.equal(attached.headers.get('cache-control'), 'no-store');
  assert.equal((await attached.json()).url, giftUrl);
  const publicState = await fetch(`${room}/state`, { headers: fromInvite }).then((response) => response.text());
  assert.equal(publicState.includes('private-123'), false);
  assert.equal((await post(`${room}/gift-link`, { name: awarded.name }, fromInvite)).status, 403);
  for (const winner of result.winners) {
    const card = winner.name === firstState.me.name ? firstState.me.card : secondState.me.card;
    assert.equal(cardProgress(card, new Set(result.draws.slice(0, winner.draw - 1))).winningCells.length, 0);
    assert.ok(cardProgress(card, new Set(result.draws.slice(0, winner.draw))).winningCells.length);
  }

  await stream.return();
  await server.close();
  const reopened = await start(dataDir);
  context.after(() => reopened.close());
  const restored = await fetch(`${reopened.url}/api/rooms/${code}/state`, { headers: fromInvite })
    .then((response) => response.json());
  assert.deepEqual(restored.draws, result.draws);
  assert.deepEqual(restored.winners, result.winners);
  assert.deepEqual(restored.me.card, firstState.me.card);
  const restoredLink = await post(`${reopened.url}/api/rooms/${code}/gift-link`, { name: awarded.name }, host);
  assert.equal((await restoredLink.json()).url, giftUrl);
  assert.equal(restored.me.prizeId, result.winners.find(({ name }) => name === restored.me.name).prizeId);
  const restoredImage = await fetch(reopened.url + prize.imageUrl);
  assert.equal(Buffer.from(await restoredImage.arrayBuffer()).toString('base64'), photo);
});
