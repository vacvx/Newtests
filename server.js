'use strict';
// «Блиц-класс» — викторины в реальном времени. Только встроенные модули Node.js.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const GET_READY_MS = Number(process.env.GET_READY_MS ?? 3000);
const MAX_PLAYERS = 100;
const SESSION_MS = 7 * 24 * 3600 * 1000;

/* ---------- хранилище ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { teacherCode: null, teachers: [], quizzes: [] };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
function save() {
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db, null, 2));
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}
if (!db.teacherCode) db.teacherCode = String(crypto.randomInt(100000, 1000000));
const teacherCode = () => process.env.TEACHER_CODE || db.teacherCode;
save();

const demoQuiz = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-quiz.json'), 'utf8'));
const id = (n = 8) => crypto.randomBytes(n).toString('hex');

/* ---------- вспомогательное ---------- */
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const text = (v, max) => String(v ?? '').trim().slice(0, max);

function cleanQuiz(input) {
  const title = text(input?.title, 120) || fail(400, 'Введите название теста');
  const list = Array.isArray(input.questions) ? input.questions : [];
  if (!list.length) fail(400, 'Добавьте хотя бы один вопрос');
  if (list.length > 100) fail(400, 'Не больше 100 вопросов');
  const questions = list.map((q, i) => {
    const where = `Вопрос ${i + 1}: `;
    const type = q?.type === 'truefalse' ? 'truefalse' : 'quiz';
    const qText = text(q?.text, 300) || fail(400, where + 'введите текст вопроса');
    let answers = (Array.isArray(q.answers) ? q.answers : [])
      .slice(0, 4)
      .map(a => ({ text: text(a?.text, 150), correct: a?.correct === true }));
    if (type === 'truefalse') {
      const trueIsCorrect = answers[0]?.correct === true;
      answers = [{ text: 'Верно', correct: trueIsCorrect }, { text: 'Неверно', correct: !trueIsCorrect }];
    } else {
      if (answers.some(a => !a.text && a.correct)) fail(400, where + 'правильный вариант пустой');
      answers = answers.filter(a => a.text);
      if (answers.length < 2) fail(400, where + 'нужно минимум 2 варианта ответа');
      if (!answers.some(a => a.correct)) fail(400, where + 'отметьте правильный ответ');
    }
    const time = Math.min(240, Math.max(5, Math.round(Number(q.time)) || 20));
    const points = [0, 1, 2].includes(Number(q.points)) ? Number(q.points) : 1;
    const image = text(q.image, 600);
    return { type, text: qText, answers, time, points, image: /^https?:\/\//i.test(image) ? image : '' };
  });
  return { title, description: text(input.description, 300), shuffle: input.shuffle === true, questions };
}

function hashPassword(password, salt = id(16)) {
  return salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
}
function checkPassword(password, stored) {
  const salt = stored.split(':')[0];
  return crypto.timingSafeEqual(Buffer.from(hashPassword(password, salt)), Buffer.from(stored));
}

const sessions = new Map(); // token -> { teacherId, expires }
function startSession(teacher) {
  const token = id(24);
  sessions.set(token, { teacherId: teacher.id, expires: Date.now() + SESSION_MS });
  return { token, name: teacher.name };
}
function auth(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const s = sessions.get(token);
  if (!s || s.expires < Date.now()) fail(401, 'Войдите в аккаунт учителя');
  return db.teachers.find(t => t.id === s.teacherId) || fail(401, 'Аккаунт не найден');
}

// Ограничение частоты: защита от подбора пароля, кода учителя и PIN
const hits = new Map();
function limit(req, bucket, max, windowMs = 60000) {
  const forwarded = process.env.TRUST_PROXY || process.env.RENDER
    ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
  const key = bucket + '|' + (forwarded || req.socket.remoteAddress);
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset < now) hits.set(key, h = { n: 0, reset: now + windowMs });
  if (++h.n > max) fail(429, 'Слишком много попыток. Подождите минуту.');
}

/* ---------- игры ---------- */
const games = new Map(); // pin -> game

function shuffled(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function createGame(teacher, quiz) {
  let pin;
  do pin = String(crypto.randomInt(100000, 1000000)); while (games.has(pin));
  const copy = structuredClone(quiz);
  if (copy.shuffle) copy.questions = shuffled(copy.questions);
  const game = {
    pin, hostKey: id(24), teacherId: teacher.id, quiz: copy,
    phase: 'lobby', index: -1, players: new Map(), streams: new Set(),
    timer: null, endsAt: 0, startedAt: 0, touched: Date.now(),
  };
  games.set(pin, game);
  return game;
}

const ranking = game => [...game.players.values()]
  .sort((a, b) => b.score - a.score || a.joined - b.joined);

// Состояние для конкретного зрителя. Ученику правильный ответ не отправляется до конца вопроса.
function view(game, player) {
  const q = game.quiz.questions[game.index];
  const shown = ['question', 'reveal'].includes(game.phase);
  const revealed = game.phase === 'reveal';
  const ranked = ranking(game);
  const s = {
    phase: game.phase, pin: game.pin, title: game.quiz.title,
    index: game.index, total: game.quiz.questions.length,
    playerCount: game.players.size,
    remainingMs: Math.max(0, game.endsAt - Date.now()),
  };
  if (q && (shown || game.phase === 'ready')) {
    s.question = { type: q.type, time: q.time, points: q.points };
    if (shown) {
      s.question.text = q.text;
      s.question.image = q.image;
      s.question.multi = q.answers.filter(a => a.correct).length > 1;
      s.question.answers = q.answers.map(a =>
        (!player || revealed) ? { text: a.text, correct: a.correct } : { text: a.text });
    }
  }
  if (!player) {
    s.role = 'host';
    s.players = ranked.map(p => ({
      id: p.id, name: p.name, score: p.score, online: p.online > 0,
      answered: !!p.answers[game.index],
    }));
    s.answeredCount = ranked.filter(p => p.answers[game.index]).length;
    if (revealed) {
      s.distribution = q.answers.map((_, i) =>
        ranked.filter(p => p.answers[game.index]?.choices.includes(i)).length);
    }
  } else {
    s.role = 'player';
    const mine = player.answers[game.index];
    s.me = { name: player.name, score: player.score, streak: player.streak };
    s.answered = !!mine;
    if (mine) s.me.choices = mine.choices;
    if (revealed) s.result = mine ? { correct: mine.correct, gained: mine.gained } : { timeout: true, gained: 0 };
    if (['reveal', 'board', 'final'].includes(game.phase)) {
      s.me.rank = ranked.indexOf(player) + 1;
    }
    if (game.phase === 'final') {
      s.me.correctCount = Object.values(player.answers).filter(a => a.correct).length;
    }
  }
  if (game.phase === 'board' || game.phase === 'final') {
    s.top = ranked.slice(0, 5).map(p => ({ name: p.name, score: p.score }));
  }
  return s;
}

function send(stream, data) { stream.res.write(`data: ${JSON.stringify(data)}\n\n`); }
function broadcast(game) {
  game.touched = Date.now();
  for (const st of game.streams) send(st, view(game, st.player));
}

function nextQuestion(game) {
  clearTimeout(game.timer);
  if (game.index + 1 >= game.quiz.questions.length) {
    game.phase = 'final';
    return broadcast(game);
  }
  game.index++;
  game.phase = 'ready';
  game.endsAt = Date.now() + GET_READY_MS;
  broadcast(game);
  game.timer = setTimeout(() => openQuestion(game), GET_READY_MS);
}
function openQuestion(game) {
  const q = game.quiz.questions[game.index];
  game.phase = 'question';
  game.startedAt = Date.now();
  game.endsAt = game.startedAt + q.time * 1000;
  game.timer = setTimeout(() => reveal(game), q.time * 1000);
  broadcast(game);
}
function reveal(game) {
  if (game.phase !== 'question') return;
  clearTimeout(game.timer);
  for (const p of game.players.values()) if (!p.answers[game.index]) p.streak = 0;
  game.phase = 'reveal';
  broadcast(game);
}

function submitAnswer(game, player, choices) {
  if (game.phase !== 'question' || Date.now() > game.endsAt) fail(409, 'Время вышло');
  if (player.answers[game.index]) fail(409, 'Ответ уже принят');
  const q = game.quiz.questions[game.index];
  const picked = [...new Set(Array.isArray(choices) ? choices : [])]
    .filter(i => Number.isInteger(i) && i >= 0 && i < q.answers.length);
  const right = q.answers.map((a, i) => a.correct ? i : -1).filter(i => i >= 0);
  const multi = right.length > 1;
  if (!picked.length || (!multi && picked.length > 1)) fail(400, 'Выберите вариант ответа');
  // Если правильных несколько, нужно отметить их все и ничего лишнего
  const correct = picked.length === right.length && picked.every(i => right.includes(i));
  let gained = 0;
  if (correct) {
    player.streak++;
    if (q.points) {
      const part = Math.min(1, (Date.now() - game.startedAt) / (q.time * 1000));
      const bonus = Math.min(500, (player.streak - 1) * 100);
      gained = Math.round(1000 * (1 - part / 2)) * q.points + bonus;
    }
  } else player.streak = 0;
  player.score += gained;
  player.answers[game.index] = { choices: picked, correct, gained, ms: Date.now() - game.startedAt };
  const active = [...game.players.values()].filter(p => p.online > 0);
  if (active.every(p => p.answers[game.index])) reveal(game);
  else broadcast(game);
}

function report(game) {
  const cell = v => {
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // защита от формул в Excel
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const asked = game.quiz.questions.slice(0, game.index + 1);
  const rows = [['Место', 'Ученик', 'Баллы', 'Правильных', 'Всего вопросов', ...asked.map((q, i) => `${i + 1}. ${q.text}`)]];
  ranking(game).forEach((p, n) => {
    rows.push([n + 1, p.name, p.score, Object.values(p.answers).filter(a => a.correct).length, asked.length,
      ...asked.map((q, i) => {
        const a = p.answers[i];
        if (!a) return 'нет ответа';
        return (a.correct ? 'верно: ' : 'неверно: ') + a.choices.map(c => q.answers[c].text).join(', ');
      })]);
  });
  return '﻿' + rows.map(r => r.map(cell).join(';')).join('\r\n');
}

setInterval(() => {
  const now = Date.now();
  for (const [pin, g] of games) if (now - g.touched > 3 * 3600 * 1000) { clearTimeout(g.timer); games.delete(pin); }
  for (const [k, h] of hits) if (h.reset < now) hits.delete(k);
  for (const [k, s] of sessions) if (s.expires < now) sessions.delete(k);
}, 600000).unref();
setInterval(() => {
  for (const g of games.values()) for (const st of g.streams) st.res.write(': ping\n\n');
}, 20000).unref();

/* ---------- API ---------- */
const routes = [];
const route = (method, pattern, handler) =>
  routes.push({ method, re: new RegExp('^' + pattern.replace(/:\w+/g, '([\\w-]+)') + '$'), handler });

route('POST', '/api/register', ({ req, body }) => {
  limit(req, 'register', 10);
  if (text(body.code, 100) !== teacherCode()) fail(403, 'Неверный код учителя');
  const name = text(body.name, 60) || fail(400, 'Введите имя');
  const login = text(body.login, 40).toLowerCase();
  if (login.length < 3) fail(400, 'Логин — минимум 3 символа');
  const password = String(body.password ?? '');
  if (password.length < 6 || password.length > 100) fail(400, 'Пароль — от 6 до 100 символов');
  if (db.teachers.some(t => t.login === login)) fail(409, 'Такой логин уже занят');
  const teacher = { id: id(), name, login, password: hashPassword(password) };
  db.teachers.push(teacher);
  db.quizzes.push({ id: id(), teacherId: teacher.id, ...cleanQuiz(demoQuiz) });
  save();
  return startSession(teacher);
});
route('POST', '/api/login', ({ req, body }) => {
  limit(req, 'login', 15);
  const t = db.teachers.find(x => x.login === text(body.login, 40).toLowerCase());
  if (!t || !checkPassword(String(body.password ?? '').slice(0, 100), t.password)) fail(401, 'Неверный логин или пароль');
  return startSession(t);
});

const ownQuiz = (req, quizId) => {
  const t = auth(req);
  return db.quizzes.find(q => q.id === quizId && q.teacherId === t.id) || fail(404, 'Тест не найден');
};
route('GET', '/api/quizzes', ({ req }) => {
  const t = auth(req);
  return db.quizzes.filter(q => q.teacherId === t.id);
});
route('POST', '/api/quizzes', ({ req, body }) => {
  const t = auth(req);
  const quiz = { id: id(), teacherId: t.id, ...cleanQuiz(body) };
  db.quizzes.push(quiz); save();
  return quiz;
});
route('PUT', '/api/quizzes/:id', ({ req, body, params }) => {
  const quiz = ownQuiz(req, params[0]);
  Object.assign(quiz, cleanQuiz(body)); save();
  return quiz;
});
route('DELETE', '/api/quizzes/:id', ({ req, params }) => {
  const quiz = ownQuiz(req, params[0]);
  db.quizzes.splice(db.quizzes.indexOf(quiz), 1); save();
  return { ok: true };
});

route('POST', '/api/games', ({ req, body }) => {
  const t = auth(req);
  const quiz = ownQuiz(req, String(body.quizId));
  const g = createGame(t, quiz);
  return { pin: g.pin, hostKey: g.hostKey };
});

const findGame = pin => games.get(String(pin)) || fail(404, 'Игра с таким PIN не найдена');
const asHost = (pin, key) => {
  const g = findGame(pin);
  if (key !== g.hostKey) fail(403, 'Нет доступа к управлению игрой');
  return g;
};
const asPlayer = (game, token) =>
  [...game.players.values()].find(p => p.token === token) || fail(403, 'Вас нет в этой игре');

route('POST', '/api/join', ({ req, body }) => {
  // Весь класс часто выходит в сеть с одного адреса, поэтому лимит с запасом
  limit(req, 'join', 150);
  const g = findGame(text(body.pin, 10));
  const name = text(body.name, 24).replace(/\s+/g, ' ') || fail(400, 'Введите имя');
  if (g.phase === 'final') fail(409, 'Эта игра уже закончилась');
  if (g.players.size >= MAX_PLAYERS) fail(409, 'В игре нет свободных мест');
  if ([...g.players.values()].some(p => p.name.toLowerCase() === name.toLowerCase()))
    fail(409, 'Это имя уже занято');
  const p = { id: id(4), token: id(24), name, score: 0, streak: 0, answers: {}, online: 0, joined: g.players.size };
  g.players.set(p.id, p);
  broadcast(g);
  return { pin: g.pin, token: p.token };
});

route('POST', '/api/games/:pin/answer', ({ body, params }) => {
  const g = findGame(params[0]);
  submitAnswer(g, asPlayer(g, body.token), body.choices);
  return { ok: true };
});

route('POST', '/api/games/:pin/host', ({ body, params }) => {
  const g = asHost(params[0], body.hostKey);
  // phase и index защищают от двойного нажатия
  if (body.action === 'kick') {
    const p = g.players.get(String(body.playerId));
    if (p) {
      g.players.delete(p.id);
      for (const st of g.streams) if (st.player === p) { send(st, { phase: 'kicked' }); st.res.end(); g.streams.delete(st); }
    }
    broadcast(g);
  } else if (body.action === 'next') {
    if (body.phase !== g.phase || body.index !== g.index) return { ok: true };
    if (g.phase === 'lobby') {
      if (!g.players.size) fail(409, 'Пока никто не подключился');
      nextQuestion(g);
    } else if (g.phase === 'question') reveal(g);
    else if (g.phase === 'reveal') {
      if (g.index + 1 >= g.quiz.questions.length) { g.phase = 'final'; broadcast(g); }
      else { g.phase = 'board'; broadcast(g); }
    } else if (g.phase === 'board') nextQuestion(g);
  } else if (body.action === 'end') {
    clearTimeout(g.timer);
    for (const st of g.streams) { send(st, { phase: 'closed' }); st.res.end(); }
    games.delete(g.pin);
  } else fail(400, 'Неизвестное действие');
  return { ok: true };
});

// Проверка, жива ли игра и действует ли доступ (нужна для переподключения)
route('POST', '/api/games/:pin/check', ({ body, params }) => {
  if (body.hostKey) asHost(params[0], body.hostKey);
  else asPlayer(findGame(params[0]), body.token);
  return { ok: true };
});

route('POST', '/api/games/:pin/report', ({ body, params }) => ({ csv: report(asHost(params[0], body.hostKey)) }));

/* ---------- поток событий (Server-Sent Events) ---------- */
function openStream(req, res, pin, query) {
  const game = findGame(pin);
  let player = null;
  if (query.has('hostKey')) asHost(pin, query.get('hostKey'));
  else player = asPlayer(game, query.get('token'));
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive',
  });
  const stream = { res, player };
  game.streams.add(stream);
  if (player) player.online++;
  res.on('close', () => {
    game.streams.delete(stream);
    if (!player) return;
    player.online--;
    if (games.get(game.pin) === game && game.players.has(player.id)) broadcast(game);
  });
  broadcast(game);
}

/* ---------- HTTP ---------- */
const files = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 500000) { reject(new HttpError(413, 'Слишком большой запрос')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(v && typeof v === 'object' ? v : {});
      } catch { reject(new HttpError(400, 'Неверный формат данных')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && Object.hasOwn(files, url.pathname)) {
      const [file, type] = files[url.pathname];
      res.writeHead(200, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
    }
    const ev = url.pathname.match(/^\/api\/games\/(\d+)\/events$/);
    if (req.method === 'GET' && ev) return openStream(req, res, ev[1], url.searchParams);
    for (const r of routes) {
      const m = r.method === req.method && url.pathname.match(r.re);
      if (!m) continue;
      const body = req.method === 'GET' ? {} : await readBody(req);
      return json(200, r.handler({ req, body, params: m.slice(1) }));
    }
    json(404, { error: 'Не найдено' });
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (!res.headersSent) json(e.status || 500, { error: e.status ? e.message : 'Ошибка сервера' });
  }
});

server.listen(PORT, () => {
  console.log('\n  Блиц-класс запущен\n');
  console.log(`  На этом компьютере:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const n of list || [])
      if (n.family === 'IPv4' && !n.internal) console.log(`  Для учеников (Wi-Fi): http://${n.address}:${PORT}`);
  console.log(`\n  Код для регистрации учителя: ${teacherCode()}\n`);
});
