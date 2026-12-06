import { createHash, randomBytes, randomInt } from 'node:crypto';

export const BALL_COUNT = 75;
export const MAX_PLAYERS = 250;
export const ROOM_CODE = /^[A-F0-9]{12}$/;
export const SECRET = /^[A-Za-z0-9_-]{43}$/;

export const makeSecret = () => randomBytes(32).toString('base64url');
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const makeRoomCode = () => randomBytes(6).toString('hex').toUpperCase();

const lines = Array.from({ length: 5 }, (_, index) => [
  Array.from({ length: 5 }, (_, column) => 5 * index + column),
  Array.from({ length: 5 }, (_, row) => 5 * row + index),
]).flat();
lines.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);

export function makeCard() {
  const card = Array(25);
  for (let column = 0; column < 5; column++) {
    const numbers = Array.from({ length: 15 }, (_, index) => 15 * column + index + 1);
    for (let row = 0; row < 5; row++) {
      const cell = row * 5 + column;
      card[cell] = cell === 12 ? 0 : numbers.splice(randomInt(numbers.length), 1)[0];
    }
  }
  return card;
}

export function cardProgress(card, called) {
  let reach = false;
  const winningCells = new Set();
  for (const line of lines) {
    const missing = line.filter((index) => card[index] !== 0 && !called.has(card[index])).length;
    if (missing === 0) line.forEach((index) => winningCells.add(index));
    if (missing === 1) reach = true;
  }
  return { winningCells: [...winningCells], reach: reach && winningCells.size === 0 };
}

export function drawBall(room) {
  const called = new Set(room.draws);
  const available = Array.from({ length: BALL_COUNT }, (_, index) => index + 1)
    .filter((number) => !called.has(number));
  const number = available[randomInt(available.length)];
  room.draws.push(number);
  called.add(number);

  const newWinners = room.players.filter((player) =>
    player.winningDraw === null && cardProgress(player.card, called).winningCells.length > 0);
  for (const player of newWinners) player.winningDraw = room.draws.length;

  const prizes = room.prizes ?? [];
  let stock = prizes.reduce((total, prize) => total + prize.remaining, 0);
  while (stock > 0 && newWinners.length > 0) {
    const [winner] = newWinners.splice(randomInt(newWinners.length), 1);
    let ticket = randomInt(stock);
    const prize = prizes.find(({ remaining }) => {
      ticket -= remaining;
      return ticket < 0;
    });
    winner.prizeId = prize.id;
    prize.remaining--;
    stock--;
  }
  if (room.draws.length === BALL_COUNT) room.phase = 'finished';
}

export function roomView(room) {
  const called = new Set(room.draws);
  const players = room.players.map((player) => ({
    name: player.name,
    winningDraw: player.winningDraw,
    prizeId: player.prizeId ?? null,
    ...cardProgress(player.card, called),
  }));
  const winners = players.filter((player) => player.winningDraw !== null)
    .sort((first, second) => first.winningDraw - second.winningDraw);
  let rank = 0;
  const standings = winners.map((winner, index) => {
    if (winner.winningDraw !== winners[index - 1]?.winningDraw) rank = index + 1;
    return {
      name: winner.name,
      rank,
      draw: winner.winningDraw,
      ball: room.draws[winner.winningDraw - 1],
      prizeId: winner.prizeId,
    };
  });

  const publicState = {
    code: room.code,
    title: room.title,
    phase: room.phase,
    revision: room.revision,
    draws: room.draws,
    playerCount: players.length,
    reachCount: players.filter((player) => player.reach).length,
    winners: standings,
    prizes: (room.prizes ?? []).map(({ id, name, quantity, remaining, photo }) => ({
      id, name, quantity, remaining,
      imageUrl: photo ? `/api/rooms/${room.code}/photos/${photo}` : null,
    })),
  };
  const hostState = {
    ...publicState,
    players: players.map(({ name, reach, winningDraw }) => ({ name, reach, winningDraw })),
  };
  const seats = new Map(room.players.map((player, index) => [player.secretHash, {
    name: player.name,
    card: player.card,
    ...players[index],
  }]));

  return (viewer) => viewer.host
    ? hostState
    : { ...publicState, me: seats.get(viewer.seat) ?? null };
}
