const app = document.querySelector('#app');
const connection = document.querySelector('#connection');
const soundButton = document.querySelector('#sound');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const roomPath = /^\/(join|host)\/([A-F0-9]{12})\/?$/i.exec(location.pathname);
const byId = (id) => document.getElementById(id);

function showTemplate(id) {
  app.replaceChildren(byId(id).content.cloneNode(true));
}

function note(message) {
  const paragraph = document.createElement('p');
  paragraph.className = 'notice';
  paragraph.textContent = message;
  app.replaceChildren(paragraph);
}

async function json(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作を続けられませんでした。');
  return data;
}

function post(url, data, secret) {
  const headers = { 'Content-Type': 'application/json' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  return json(url, { method: 'POST', headers, body: JSON.stringify(data) });
}

function submit(form, callback) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    const errorBox = form.querySelector('.form-error');
    const fields = Object.fromEntries(new FormData(form));
    button.disabled = true;
    errorBox.hidden = true;
    try {
      await callback(fields);
    } catch (error) {
      errorBox.hidden = false;
      errorBox.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

function mountHome() {
  showTemplate('home');
  byId('title').value = 'クリスマス抽選会';
  json('/api/config').then(({ requiresCreateKey }) => {
    byId('create-key-field').hidden = !requiresCreateKey;
    byId('create-key').required = requiresCreateKey;
  }).catch(() => {});
  submit(byId('create-form'), async (fields) => {
    const { code, secret } = await post('/api/rooms', fields);
    location.assign(`/host/${code}#${secret}`);
  });
}

const phaseLabels = { lobby: '参加受付中', playing: '抽選中', finished: '終了' };

function row(main, detail, badge) {
  const item = document.createElement('li');
  if (badge) {
    const rank = document.createElement('span');
    rank.className = 'rank';
    rank.textContent = badge;
    item.append(rank);
  }
  const name = document.createElement('span');
  name.className = 'result-name';
  name.textContent = main;
  const info = document.createElement('span');
  info.className = 'result-detail';
  info.textContent = detail;
  item.append(name, info);
  return item;
}

function drawLabel(number) {
  return `${'BINGO'[Math.floor((number - 1) / 15)]}-${number}`;
}

const sounds = {
  start: [392, 523, 659, 784],
  draw: [220, 294, 392, 587],
  reach: [523, 659, 880],
  reel: [740],
  bingo: [523, 659, 784, 1047, 1319],
  finish: [784, 659, 523],
};
let audio;
soundButton.addEventListener('click', async () => {
  if (soundButton.getAttribute('aria-pressed') === 'true') {
    soundButton.setAttribute('aria-pressed', 'false');
    soundButton.textContent = '効果音 OFF';
    return;
  }
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    await audio.resume();
    soundButton.setAttribute('aria-pressed', 'true');
    soundButton.textContent = '効果音 ON';
    playEffect('draw');
  } catch {
    soundButton.textContent = '効果音を再生できません';
  }
});

function playEffect(kind) {
  if (audio?.state !== 'running' || soundButton.getAttribute('aria-pressed') !== 'true' || document.hidden) return;
  for (const [index, frequency] of sounds[kind].entries()) {
    const start = audio.currentTime + index * .075;
    const oscillator = audio.createOscillator();
    const volume = audio.createGain();
    oscillator.frequency.value = frequency;
    oscillator.type = 'triangle';
    volume.gain.setValueAtTime(.001, start);
    volume.gain.exponentialRampToValueAtTime(.13, start + .012);
    volume.gain.exponentialRampToValueAtTime(.001, start + .19);
    oscillator.connect(volume).connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + .2);
  }
}

let celebrationTimer;
let celebrationVersion = 0;

function clearCelebration() {
  clearTimeout(celebrationTimer);
  celebrationVersion++;
  const overlay = byId('celebration');
  if (overlay) overlay.hidden = true;
  byId('confetti')?.replaceChildren();
}

const slotSymbols = ['🎁', '🔔', '🎄', '❄️', '⭐'];

function prizeIcon(prize) {
  if (prize.imageUrl) {
    const image = document.createElement('img');
    image.src = prize.imageUrl;
    image.alt = '';
    image.decoding = 'async';
    return image;
  }
  const gift = document.createElement('span');
  gift.textContent = '🎁';
  gift.setAttribute('aria-hidden', 'true');
  return gift;
}

async function encodePrizePhoto(file) {
  if (file.size > 12 * 1024 * 1024) throw new Error('写真は12MB以下にしてください。');
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('JPG・PNG・WebP形式の写真を選んでください。');
  }
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [.82, .62, .4]) {
      const encoded = canvas.toDataURL('image/jpeg', quality).split(',')[1];
      if (encoded && encoded.length <= 273068) return encoded;
    }
  } finally {
    bitmap.close();
  }
  throw new Error('写真を圧縮できませんでした。別の写真を選んでください。');
}

function fillReels(reels, animate, version, award, available) {
  reels.replaceChildren();
  const options = available.length > 1 ? available : [...available, ...slotSymbols];
  const stops = [770, 1060, 1360];
  return Promise.allSettled(stops.map((duration, index) => {
    const reel = document.createElement('div');
    const strip = document.createElement('div');
    reel.className = 'bingo-reel';
    strip.className = 'bingo-reel-strip';
    reel.append(strip);
    reels.append(reel);
    const symbols = animate
      ? Array.from({ length: 16 + index * 4 }, (_, symbol) => options[(symbol + index + 1) % options.length])
      : [];
    symbols.push(award ?? slotSymbols[0]);
    for (const symbol of symbols) {
      const cell = document.createElement('span');
      cell.className = 'bingo-reel-cell';
      if (typeof symbol === 'string') cell.textContent = symbol;
      else cell.append(prizeIcon(symbol));
      strip.append(cell);
    }
    if (!animate) return;
    const distance = (1 - 1 / symbols.length) * 100;
    return strip.animate([
      { transform: 'translateY(0%)' },
      { transform: `translateY(-${distance}%)` },
    ], { duration, easing: 'cubic-bezier(.19,.56,.24,1)', fill: 'forwards' }).finished.then(() => {
      if (celebrationVersion !== version) return;
      reel.classList.add('stopped');
      playEffect('reel');
    });
  }));
}

async function celebrate(kind, title, detail = '', { award, available = [], showReels = true } = {}) {
  clearCelebration();
  const version = celebrationVersion;
  const overlay = byId('celebration');
  const confetti = byId('confetti');
  const reels = byId('bingo-reels');
  const titleNode = byId('celebration-title');
  const detailNode = byId('celebration-detail');
  const bingo = kind === 'bingo';
  const animate = !reducedMotion.matches && !document.hidden
    && typeof overlay.animate === 'function';
  overlay.hidden = false;
  overlay.dataset.kind = kind;
  const hasReels = bingo && showReels;
  reels.hidden = !hasReels;
  titleNode.textContent = hasReels && animate ? '' : title;
  detailNode.textContent = hasReels && animate ? '' : detail;
  if (hasReels) {
    await fillReels(reels, animate, version, award, available);
    if (version !== celebrationVersion || !overlay.isConnected) return;
    titleNode.textContent = title;
    detailNode.textContent = detail;
  }
  if (animate) {
    const message = overlay.querySelector('.celebration-message');
    message.getAnimations().forEach((animation) => animation.cancel());
    (bingo ? titleNode : message).animate([
      { opacity: 0, transform: 'translateY(32px) scale(.6) rotate(-8deg)' },
      { opacity: 1, transform: 'translateY(-7px) scale(1.06) rotate(1deg)', offset: .68 },
      { opacity: 1, transform: 'none' },
    ], { duration: 520, easing: 'cubic-bezier(.2,.8,.25,1)' });
    if (kind === 'bingo' || kind === 'start') {
      const count = kind === 'bingo' ? 48 : 24;
      for (let index = 0; index < count; index++) {
        const piece = document.createElement('i');
        confetti.append(piece);
        const x = (Math.random() - .5) * 155;
        const y = Math.random() * 44 + 40;
        piece.animate([
          { transform: 'translateY(0) scale(.35)', opacity: 1 },
          { transform: `translate(${x * .55}vw, ${-y * .46}vh) rotate(180deg)`, opacity: 1, offset: .42 },
          { transform: `translate(${x}vw, ${y}vh) rotate(${720 + index * 19}deg)`, opacity: 0 },
        ], { duration: 1000 + Math.random() * 850, fill: 'forwards', easing: 'cubic-bezier(.2,.55,.65,1)' });
      }
    }
  }
  playEffect(kind);
  celebrationTimer = setTimeout(() => {
    clearCelebration();
  }, kind === 'bingo' ? 3300 : 2150);
}

function setWheel(draws, reveal = true) {
  const last = draws.at(-1);
  const called = new Set(draws.slice(0, -1));
  const remaining = Array.from({ length: 75 }, (_, index) => index + 1).filter((number) => !called.has(number));
  const step = 360 / remaining.length;
  const wheel = byId('wheel');
  const colors = ['#9c343e', '#194b37', '#b44948', '#286d50'];
  const segments = remaining.map((number, index) => {
    const color = reveal && number === last ? '#ebcc79' : colors[index % colors.length];
    return `${color} ${index * step}deg ${(index + 1) * step}deg`;
  });
  wheel.style.backgroundImage = `conic-gradient(${segments.join(', ')})`;
  const stride = Math.ceil(remaining.length / 20);
  wheel.replaceChildren(...remaining.flatMap((number, index) => {
    if (index % stride !== 0 && !(reveal && number === last)) return [];
    const angle = (index + .5) * step * Math.PI / 180;
    const label = document.createElement('span');
    label.classList.toggle('selected', reveal && number === last);
    label.textContent = number;
    label.style.left = `${50 + Math.sin(angle) * 36}%`;
    label.style.top = `${50 - Math.cos(angle) * 36}%`;
    return [label];
  }));
  return last ? 360 - (remaining.indexOf(last) + .5) * step : 0;
}

async function spinWheel(draws) {
  const wheel = byId('wheel');
  const stage = byId('roulette');
  const status = stage.querySelector('.roulette-spinning');
  const target = setWheel(draws, false);
  const rotation = 1080 + target;
  stage.classList.add('spinning');
  status.hidden = false;
  try {
    await wheel.animate([
      { transform: 'rotate(0deg)' },
      { transform: `rotate(${rotation}deg)` },
    ], { duration: 2100, easing: 'cubic-bezier(.12,.68,.16,1)' }).finished;
  } catch {
    // A canceled visual still reveals the server's result.
  } finally {
    stage.classList.remove('spinning');
    status.hidden = true;
  }
}

function animateDraw() {
  if (reducedMotion.matches) return;
  const ball = byId('ball');
  ball.getAnimations().forEach((animation) => animation.cancel());
  ball.animate([
    { opacity: .05, transform: 'translateY(30%) scale(.25) rotate(-36deg)' },
    { opacity: 1, transform: 'translateY(-8%) scale(1.16) rotate(7deg)', offset: .58 },
    { opacity: 1, transform: 'none' },
  ], { duration: 570, easing: 'cubic-bezier(.18,.65,.3,1)' });
}

function renderCard(state) {
  const { me, phase } = state;
  byId('card-name').textContent = me.name;
  const status = byId('card-status');
  status.hidden = !me.winningDraw && !me.reach && phase !== 'lobby';
  status.dataset.kind = me.winningDraw ? 'bingo' : me.reach ? 'reach' : 'waiting';
  status.textContent = me.winningDraw ? 'BINGO!' : me.reach ? 'リーチ' : '開始待ち';
  const called = new Set(state.draws);
  const winning = new Set(me.winningCells);
  const rows = Array.from({ length: 5 }, (_, index) => {
    const row = document.createElement('tr');
    for (let column = 0; column < 5; column++) {
      const cell = index * 5 + column;
      const number = me.card[cell];
      const square = document.createElement('td');
      square.textContent = number === 0 ? 'FREE' : number;
      const marked = number === 0 || called.has(number);
      square.classList.toggle('marked', marked);
      square.classList.toggle('free', number === 0);
      square.classList.toggle('winning', winning.has(cell));
      square.classList.toggle('latest-mark', marked && number === state.draws.at(-1));
      square.setAttribute('aria-label', `${square.textContent}${marked ? '、マーク済み' : ''}${winning.has(cell) ? '、ビンゴ成立' : ''}`);
      row.append(square);
    }
    return row;
  });
  byId('card-grid').replaceChildren(...rows);
}

function renderAwards(state, host, concealed) {
  const prizes = new Map(state.prizes.map((prize) => [prize.id, prize]));
  byId('winner-count').textContent = `${state.winners.length} 人`;
  byId('winners-empty').hidden = state.winners.length > 0;
  byId('winner-list').replaceChildren(...state.winners.map((winner) => {
    const item = row(winner.name, `${winner.draw}球目 · ${drawLabel(winner.ball)}`, `${winner.rank}位`);
    const prize = concealed.has(winner.name) ? null : prizes.get(winner.prizeId);
    if (prize) {
      const award = document.createElement('small');
      award.textContent = prize.name;
      item.querySelector('.result-name').append(award);
      if (host) {
        const gift = document.createElement('button');
        gift.type = 'button';
        gift.className = 'button secondary winner-gift';
        gift.dataset.winner = winner.name;
        gift.textContent = '景品リンク';
        item.append(gift);
      }
    }
    return item;
  }));
  if (!host) {
    const prize = concealed.has(state.me.name) ? null : prizes.get(state.me.prizeId);
    const personal = byId('personal-prize');
    personal.hidden = !prize;
    personal.replaceChildren();
    if (prize) {
      const label = document.createElement('strong');
      label.textContent = `当選した景品　${prize.name}`;
      personal.append(prizeIcon(prize), label);
    }
  }
}

function renderGame(state, host, concealed) {
  const { phase, draws } = state;
  const last = draws.at(-1);
  byId('draw-count').textContent = `${draws.length} / 75 球`;
  byId('ball').dataset.letter = last ? drawLabel(last)[0] : '';
  byId('latest').textContent = last ? String(last).padStart(2, '0') : '—';
  byId('ball-letter').textContent = last ? drawLabel(last)[0] : '';
  byId('ball-letter').hidden = !last;

  const message = phase === 'lobby'
    ? host ? '開始すると参加受付が締め切られます。' : '主催者が開始するまでお待ちください。'
    : phase === 'finished' ? '抽選は終了しました。' : '';
  byId('draw-message').textContent = message;
  byId('draw-message').hidden = !message;

  byId('history-empty').hidden = Boolean(last);
  byId('history').replaceChildren(...[...draws].reverse().map((number) => {
    const item = document.createElement('li');
    item.textContent = drawLabel(number);
    return item;
  }));

  renderAwards(state, host, concealed);

  if (host) {
    byId('reach-count').textContent = `リーチ ${state.reachCount} 人`;
    byId('roster-empty').hidden = state.players.length > 0;
    byId('player-list').replaceChildren(...state.players.map((player) => row(
      player.name, player.winningDraw ? 'BINGO' : player.reach ? 'リーチ' : '参加中',
    )));
  } else {
    renderCard(state);
  }
}

function mountRoom(host, code) {
  const storageKey = `bingo:host:${code}`;
  const fragment = location.hash.slice(1);
  let secret = '';
  if (host) {
    const hasFragment = /^[A-Za-z0-9_-]{43}$/.test(fragment);
    try {
      if (hasFragment) sessionStorage.setItem(storageKey, fragment);
      secret = sessionStorage.getItem(storageKey) || '';
      if (hasFragment && secret === fragment) history.replaceState(null, '', location.pathname);
    } catch {
      secret = hasFragment ? fragment : '';
    }
    if (!secret) return note('ルーム作成時に発行された主催者用リンクを開いてください。');
  }

  const root = `/api/rooms/${code}`;
  showTemplate('room');
  byId('room-role').textContent = host ? '主催者画面' : '参加者画面';
  byId('room-title').textContent = '読み込み中…';
  byId('share').hidden = !host;
  byId('controls').hidden = !host;
  byId('roster').hidden = !host;
  byId('card-panel').hidden = host;
  byId('game').classList.toggle('player-layout', !host);
  connection.hidden = false;
  soundButton.hidden = false;

  let state;
  let busy = false;
  let pending;
  let bingoReveal;
  let editedPrize;
  const concealedAwards = new Set();

  function renderPrizes() {
    const editable = state.phase === 'lobby';
    const prizes = state.prizes;
    byId('prize-section').hidden = false;
    byId('prize-form').hidden = !editable;
    byId('prize-empty').hidden = prizes.length > 0;
    byId('prize-stock').textContent = `残り ${prizes.reduce((total, prize) => total + prize.remaining, 0)} 個`;
    const entries = prizes.map((prize) => {
      const entry = document.createElement('li');
      const icon = document.createElement('span');
      icon.className = 'prize-thumb';
      icon.append(prizeIcon(prize));
      const name = document.createElement('strong');
      name.textContent = prize.name;
      const remaining = document.createElement('span');
      remaining.className = 'count';
      remaining.textContent = `${prize.remaining} / ${prize.quantity} 個`;
      entry.append(icon, name, remaining);
      if (editable) {
        const controls = document.createElement('div');
        controls.className = 'prize-controls';
        for (const [action, label] of [['edit', '編集'], ['remove', '削除']]) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'button secondary';
          button.dataset.action = action;
          button.dataset.id = prize.id;
          button.textContent = label;
          button.setAttribute('aria-label', `${prize.name}を${label}`);
          controls.append(button);
        }
        entry.append(controls);
      }
      return entry;
    });
    byId('prize-list').replaceChildren(...entries);
  }

  function actions() {
    if (!host || !state) return;
    const { phase, playerCount } = state;
    byId('start').hidden = phase !== 'lobby';
    byId('start').disabled = busy || !playerCount;
    byId('draw').hidden = phase !== 'playing';
    byId('draw').disabled = busy || Boolean(pending || bingoReveal);
    byId('finish').hidden = phase !== 'playing';
    byId('finish').disabled = busy || Boolean(pending || bingoReveal);
  }

  function announceBingo(detail, awardedTo, previous) {
    const award = state.prizes.find(({ id }) => id === awardedTo.prizeId);
    if (award) detail += `｜景品　${award.name}`;
    else if (state.prizes.length > 0) detail += '｜景品は配布終了';
    const available = award ? previous.prizes.filter(({ remaining }) => remaining > 0) : [];
    const reveal = celebrate('bingo', 'BINGO!', detail, {
      award, available, showReels: Boolean(award) || state.prizes.length === 0,
    });
    bingoReveal = reveal;
    reveal.then(() => {
      if (bingoReveal !== reveal) return;
      bingoReveal = undefined;
      concealedAwards.clear();
      if (byId('game')) {
        renderAwards(state, host, concealedAwards);
        if (host) renderPrizes();
        actions();
      }
    });
  }

  function render(next) {
    if (state && next.revision < state.revision) return;
    if (pending) {
      if (next.revision >= pending.revision) pending = next;
      return;
    }
    const playsHere = state && (host || state.me);
    if (playsHere && next.draws.length === state.draws.length + 1
      && !reducedMotion.matches && !document.hidden && typeof byId('wheel').animate === 'function') {
      const newWinners = next.winners.slice(state.winners.length);
      const prizeId = newWinners.find((winner) => winner.name === next.me?.name)?.prizeId
        ?? newWinners.find((winner) => winner.prizeId)?.prizeId;
      const art = next.prizes.find((prize) => prize.id === prizeId && prize.imageUrl);
      if (art) new Image().src = art.imageUrl;
      pending = next;
      actions();
      clearCelebration();
      spinWheel(next.draws).then(() => {
        const revealed = pending;
        pending = undefined;
        if (byId('wheel')) present(revealed);
      });
      return;
    }
    present(next);
  }

  function present(next) {
    const previous = state;
    state = next;
    byId('room-title').textContent = state.title;
    document.title = `${state.title} | クリスマスビンゴ`;
    byId('phase').textContent = phaseLabels[state.phase];
    byId('phase').dataset.phase = state.phase;
    byId('player-count').textContent = `${state.playerCount} 人参加`;
    const joined = host || Boolean(state.me);
    byId('game').hidden = !joined;
    byId('join-section').hidden = joined;
    byId('join-form').hidden = state.phase !== 'lobby';
    byId('join-heading').textContent = state.phase === 'lobby' ? 'ビンゴに参加' : '参加受付は終了しました';
    byId('join-message').hidden = state.phase !== 'lobby';
    if (joined && (!previous || next.revision !== previous.revision || Boolean(next.me) !== Boolean(previous.me))) {
      const newWinners = previous && (host || previous.me) ? next.winners.slice(previous.winners.length) : [];
      for (const winner of newWinners) concealedAwards.add(winner.name);
      renderGame(state, host, concealedAwards);
      if (host && concealedAwards.size === 0) renderPrizes();
      if (previous?.draws.length !== next.draws.length || (!host && !previous?.me)) {
        const angle = setWheel(next.draws);
        byId('wheel').style.transform = `rotate(${angle}deg)`;
        for (const label of byId('wheel').children) label.style.rotate = `${-angle}deg`;
      }
      if (previous && (host || previous.me)) {
        const drew = next.draws.length > previous.draws.length;
        if (drew) animateDraw();
        if (next.me?.winningDraw && !previous.me?.winningDraw) {
          announceBingo(`${next.me.name} さん、ビンゴ達成！`, next.me, previous);
        } else if (newWinners.length) {
          const featured = newWinners.find((winner) => winner.prizeId) ?? newWinners[0];
          const extra = newWinners.length > 1 ? ` ほか${newWinners.length - 1}人` : '';
          announceBingo(`${featured.name} さん${extra}、ビンゴ達成！`, featured, previous);
        } else if (next.phase === 'playing' && previous.phase === 'lobby') {
          celebrate('start', 'START!', 'ビンゴ抽選を開始');
        } else if (next.phase === 'finished' && previous.phase === 'playing') {
          celebrate('finish', 'FINISH!', `ビンゴ達成者 ${next.winners.length} 人`);
        } else if (next.me?.reach && !previous.me?.reach) {
          celebrate('reach', 'リーチ！', 'あと1マスでビンゴ');
        } else if (drew) {
          playEffect('draw');
        }
      }
    }
    actions();
  }

  let controller;
  let retry;
  let stopped = false;

  function setConnection(label, live = false) {
    connection.textContent = label;
    connection.classList.toggle('live', live);
  }

  async function connect() {
    if (stopped) return;
    setConnection(state ? '再接続中' : '接続中');
    const attempt = new AbortController();
    controller = attempt;
    let received = false;
    const timeout = setTimeout(() => attempt.abort(), 12_000);
    try {
      const headers = secret ? { Authorization: `Bearer ${secret}` } : {};
      const response = await fetch(`${root}/events${host ? '?role=host' : ''}`, {
        headers, signal: attempt.signal,
      });
      if ([403, 404].includes(response.status)) {
        const data = await response.json();
        connection.hidden = true;
        soundButton.hidden = true;
        note(data.error);
        return;
      }
      if (!response.ok) throw new Error('接続エラー');

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let pending = '';
      let watchdog;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (stopped || controller !== attempt) return;
          clearTimeout(watchdog);
          watchdog = setTimeout(() => attempt.abort(), 35_000);
          pending += value;
          let boundary = pending.indexOf('\n\n');
          while (boundary !== -1) {
            const event = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            if (event.startsWith('data: ')) {
              render(JSON.parse(event.slice(6)));
              if (!received) {
                received = true;
                clearTimeout(timeout);
                setConnection('接続済み', true);
              }
            }
            boundary = pending.indexOf('\n\n');
          }
        }
      } finally {
        clearTimeout(watchdog);
        reader.releaseLock();
      }
    } catch {
      attempt.abort();
    } finally {
      clearTimeout(timeout);
    }

    if (!stopped && controller === attempt) {
      setConnection('再接続中');
      retry = setTimeout(connect, 1800);
    }
  }

  function stopStream() {
    stopped = true;
    clearTimeout(retry);
    controller?.abort();
  }

  window.addEventListener('pagehide', stopStream);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && stopped) {
      stopped = false;
      connect();
    }
  });
  connect();

  submit(byId('join-form'), async (fields) => {
    render(await post(`${root}/join`, fields));
    // Reconnect with the confirmed seat cookie.
    stopStream();
    stopped = false;
    connect();
  });

  if (!host) return;

  const giftDialog = byId('gift-dialog');
  const giftInput = byId('gift-link');
  const giftStatus = byId('gift-status');
  const giftCopy = byId('gift-copy');
  const giftSave = byId('gift-save');
  let giftOperation;

  function refreshGiftControls() {
    const ready = giftOperation?.ready === true;
    giftInput.disabled = !ready;
    giftSave.disabled = !ready || giftInput.value === giftOperation?.saved;
    giftCopy.disabled = !ready || !giftOperation?.saved || giftInput.value !== giftOperation.saved;
  }

  byId('winner-list').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-winner]');
    if (!button || giftDialog.open) return;
    const winner = state.winners.find(({ name }) => name === button.dataset.winner);
    const prize = state.prizes.find(({ id }) => id === winner?.prizeId);
    if (!prize) return;
    const operation = { name: winner.name, ready: false, saved: '' };
    giftOperation = operation;
    byId('gift-winner').textContent = `${winner.name} さん｜${prize.name}`;
    giftInput.value = '';
    giftStatus.textContent = '読み込み中…';
    refreshGiftControls();
    giftDialog.showModal();
    try {
      const result = await post(`${root}/gift-link`, { name: operation.name }, secret);
      if (giftOperation !== operation) return;
      giftInput.value = operation.saved = result.url;
      operation.ready = true;
      giftStatus.textContent = result.url ? 'コピーして当選者のDMに貼り付けられます。' : '受け取りURLを登録してください。';
      refreshGiftControls();
    } catch (error) {
      if (giftOperation === operation) giftStatus.textContent = error.message;
    }
  });
  byId('gift-close').addEventListener('click', () => giftDialog.close());
  giftDialog.addEventListener('close', () => {
    if (giftDialog.open) return;
    giftOperation = undefined;
    giftInput.value = '';
  });
  giftInput.addEventListener('input', refreshGiftControls);
  byId('gift-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const operation = giftOperation;
    if (!operation?.ready || giftSave.disabled) return;
    const value = giftInput.value;
    operation.ready = false;
    refreshGiftControls();
    try {
      const result = await post(`${root}/gift-link`, { name: operation.name, url: value }, secret);
      if (giftOperation !== operation) return;
      giftInput.value = operation.saved = result.url;
      giftStatus.textContent = result.url ? '保存しました。リンクをコピーできます。' : 'リンクの登録を解除しました。';
    } catch (error) {
      if (giftOperation === operation) giftStatus.textContent = error.message;
    } finally {
      if (giftOperation === operation) {
        operation.ready = true;
        refreshGiftControls();
      }
    }
  });
  giftCopy.addEventListener('click', async () => {
    const operation = giftOperation;
    if (giftCopy.disabled || !operation?.saved) return;
    try {
      await navigator.clipboard.writeText(operation.saved);
      if (giftOperation === operation) giftStatus.textContent = 'リンクをコピーしました。';
    } catch {
      if (giftOperation !== operation) return;
      giftInput.select();
      giftStatus.textContent = '選択したURLをコピーしてください。';
    }
  });

  const prizeForm = byId('prize-form');
  function editPrize(prize) {
    editedPrize = prize?.id;
    prizeForm.reset();
    if (prize) {
      byId('prize-name').value = prize.name;
      byId('prize-quantity').value = prize.quantity;
      byId('prize-name').focus();
    }
    byId('prize-save').textContent = prize ? '変更を保存' : '景品を追加';
    byId('prize-cancel').hidden = !prize;
    prizeForm.querySelector('.form-error').hidden = true;
  }
  byId('prize-cancel').addEventListener('click', () => {
    if (!busy) editPrize();
  });
  byId('prize-list').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || busy) return;
    const prize = state.prizes.find(({ id }) => id === button.dataset.id);
    if (!prize) return;
    if (button.dataset.action === 'edit') editPrize(prize);
    else if (await run('remove-prize', { id: prize.id }) && editedPrize === prize.id) editPrize();
  });
  submit(prizeForm, async (fields) => {
    if (busy || state?.phase !== 'lobby') throw new Error('景品はビンゴ開始前に設定できます。');
    busy = true;
    actions();
    try {
      const input = { id: editedPrize, name: fields.name, quantity: Number(fields.quantity) };
      if (fields.photo?.size) input.photo = await encodePrizePhoto(fields.photo);
      render(await post(`${root}/save-prize`, input, secret));
      editPrize();
    } finally {
      busy = false;
      actions();
    }
  });

  const invitation = new URL(`/join/${code}`, location.origin).href;
  const hostLink = new URL(`/host/${code}#${secret}`, location.origin).href;
  byId('invite-link').value = invitation;

  async function copy(link, message) {
    const status = byId('copy-status');
    const fallback = byId('copy-fallback');
    fallback.hidden = true;
    status.hidden = false;
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = message;
    } catch {
      status.textContent = '表示されたリンクを選択してコピーしてください。';
      fallback.value = link;
      fallback.hidden = false;
      fallback.select();
    }
  }

  byId('copy-invite').addEventListener('click', () => copy(invitation, '参加リンクをコピーしました。'));
  byId('copy-host').addEventListener('click', () => copy(hostLink, '主催者用リンクをコピーしました。ご自身の控えとして保存してください。'));
  byId('invite-link').addEventListener('click', (event) => event.target.select());

  async function run(action, data = {}) {
    if (busy || pending || bingoReveal) return;
    const errorBox = byId('room-error');
    busy = true;
    errorBox.hidden = true;
    actions();
    try {
      render(await post(`${root}/${action}`, data, secret));
      return true;
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
    } finally {
      busy = false;
      actions();
    }
  }

  const dialog = byId('confirm');
  let pendingAction;
  function confirm(action, label, message) {
    if (busy || dialog.open) return;
    pendingAction = action;
    byId('confirm-title').textContent = label;
    byId('confirm-action').textContent = label;
    byId('confirm-message').textContent = message;
    dialog.returnValue = '';
    dialog.showModal();
  }
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'confirm') run(pendingAction);
  });
  byId('start').addEventListener('click', () => confirm('start', 'ビンゴを開始', '参加受付を締め切り、抽選を開始します。'));
  byId('draw').addEventListener('click', () => run('draw', { drawCount: state.draws.length }));
  byId('finish').addEventListener('click', () => confirm('finish', '抽選を終了', '抽選を終了して、現在のビンゴ達成者を表示します。'));
}

if (roomPath) {
  mountRoom(roomPath[1].toLowerCase() === 'host', roomPath[2].toUpperCase());
} else {
  mountHome();
}
