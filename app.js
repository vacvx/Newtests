'use strict';
const app = document.getElementById('app');
const LETTERS = ['А', 'Б', 'В', 'Г'];

/* ---------- мелкие помощники ---------- */
// h() создаёт элементы без innerHTML: текст учеников не может выполниться как код
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter(c => c != null && c !== false));
  return el;
}
const store = {
  get(area, key) { try { return JSON.parse(window[area].getItem(key)); } catch { return null; } },
  set(area, key, v) { try { v == null ? window[area].removeItem(key) : window[area].setItem(key, JSON.stringify(v)); } catch {} },
};
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}
async function api(method, url, body) {
  const headers = { 'Content-Type': 'application/json' };
  const t = store.get('localStorage', 'teacher');
  if (t) headers.Authorization = 'Bearer ' + t.token;
  let res;
  try { res = await fetch(url, { method, headers, body: body && JSON.stringify(body) }); }
  catch { throw new Error('Нет связи с сервером'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && t) { store.set('localStorage', 'teacher', null); go('teacher'); }
    throw new Error(data.error || 'Ошибка сервера');
  }
  return data;
}
const guard = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function screen(cls, ...children) {
  app.className = cls;
  app.replaceChildren(...children.flat(Infinity).filter(Boolean));
}

/* ---------- навигация ---------- */
let stream = null, ticker = null, draft = null, dirty = false, lastHash = '';
function go(hash) {
  if (location.hash === '#' + hash) router(); else location.hash = hash;
}
function stopLive() {
  stream?.close(); stream = null;
  clearInterval(ticker); ticker = null;
}
function router() {
  const hash = location.hash.slice(1);
  if (dirty && lastHash.startsWith('edit') && hash !== lastHash) {
    if (!confirm('Изменения не сохранены. Выйти без сохранения?')) { location.hash = lastHash; return; }
    dirty = false;
  } else if (dirty && hash === lastHash) return;
  lastHash = hash;
  stopLive();
  window.scrollTo(0, 0);
  const [page, arg] = hash.split('/');
  const teacher = store.get('localStorage', 'teacher');
  if (page === 'play') return playerGame();
  if (page === 'teacher') return teacher ? dashboard() : authPage('login');
  if (page === 'edit') return teacher ? editor(arg) : go('teacher');
  if (page === 'host') return hostGame();
  home();
}
window.addEventListener('hashchange', router);
window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });

/* ---------- главная: вход ученика ---------- */
function home() {
  const params = new URLSearchParams(location.search);
  const pin = h('input', { class: 'big', inputMode: 'numeric', maxLength: 6, placeholder: 'PIN игры', value: params.get('pin') || '', 'aria-label': 'PIN игры' });
  const name = h('input', { class: 'big', maxLength: 24, placeholder: 'Имя и фамилия', autocomplete: 'name', 'aria-label': 'Имя и фамилия' });
  const saved = store.get('sessionStorage', 'player');
  const join = guard(async e => {
    e.preventDefault();
    const r = await api('POST', '/api/join', { pin: pin.value.trim(), name: name.value });
    store.set('sessionStorage', 'player', r);
    go('play');
  });
  screen('center',
    h('h1', { class: 'logo' }, 'Блиц', h('span', null, 'класс')),
    h('form', { class: 'card narrow', onsubmit: join },
      h('h2', null, 'Я ученик'),
      pin, name,
      h('button', { class: 'btn primary big', type: 'submit' }, 'Войти в игру'),
      saved && h('button', { class: 'btn link', type: 'button', onclick: () => go('play') }, `Вернуться в игру ${saved.pin}`),
    ),
    h('button', { class: 'btn ghost', onclick: () => go('teacher') }, 'Я учитель →'),
  );
}

/* ---------- вход учителя ---------- */
function authPage(mode) {
  const reg = mode === 'register';
  const field = (label, props) => {
    const input = h('input', { required: true, ...props });
    return [h('label', null, label, input), input];
  };
  const [nameL, name] = field('Ваше имя', { maxLength: 60 });
  const [loginL, login] = field('Логин', { maxLength: 40, autocomplete: 'username', autocapitalize: 'none' });
  const [passL, pass] = field('Пароль', { type: 'password', maxLength: 100, autocomplete: reg ? 'new-password' : 'current-password' });
  const [codeL, code] = field('Код учителя', { maxLength: 100 });
  const submit = guard(async e => {
    e.preventDefault();
    const r = await api('POST', reg ? '/api/register' : '/api/login',
      { name: name.value, login: login.value, password: pass.value, code: code.value });
    store.set('localStorage', 'teacher', r);
    go('teacher');
  });
  screen('center',
    h('h1', { class: 'logo' }, 'Блиц', h('span', null, 'класс')),
    h('form', { class: 'card narrow', onsubmit: submit },
      h('h2', null, reg ? 'Регистрация учителя' : 'Вход для учителя'),
      reg && nameL, loginL, passL, reg && codeL,
      reg && h('p', { class: 'hint' }, 'Код учителя показан в окне сервера при запуске. Ученикам его не сообщайте.'),
      h('button', { class: 'btn primary big', type: 'submit' }, reg ? 'Создать аккаунт' : 'Войти'),
      h('button', { class: 'btn link', type: 'button', onclick: () => authPage(reg ? 'login' : 'register') },
        reg ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться'),
    ),
    h('button', { class: 'btn ghost', onclick: () => go('') }, '← Я ученик'),
  );
}

/* ---------- кабинет учителя ---------- */
const dashboard = guard(async () => {
  const quizzes = await api('GET', '/api/quizzes');
  if (location.hash !== '#teacher') return;
  const teacher = store.get('localStorage', 'teacher');
  const active = store.get('sessionStorage', 'host');
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: guard(async () => {
    let data;
    try { data = JSON.parse(await file.files[0].text()); } catch { throw new Error('Это не файл теста (.json)'); }
    await api('POST', '/api/quizzes', data);
    dashboard();
  }) });
  const start = quiz => guard(async () => {
    const g = await api('POST', '/api/games', { quizId: quiz.id });
    store.set('sessionStorage', 'host', g);
    go('host');
  });
  const strip = ({ title, description, shuffle, questions }) => ({ title, description, shuffle, questions });
  screen('page',
    h('header', { class: 'top' },
      h('div', null, h('h1', null, 'Мои тесты'), h('p', { class: 'hint' }, `Учитель: ${teacher.name}`)),
      h('button', { class: 'btn ghost', onclick: () => { store.set('localStorage', 'teacher', null); store.set('sessionStorage', 'host', null); go(''); } }, 'Выйти'),
    ),
    active && h('button', { class: 'btn warn big', onclick: () => go('host') }, `Вернуться к идущей игре · PIN ${active.pin}`),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: () => go('edit/new') }, '+ Новый тест'),
      h('button', { class: 'btn', onclick: () => file.click() }, 'Импорт'), file,
    ),
    quizzes.length ? quizzes.map(quiz => h('article', { class: 'card' },
      h('h2', null, quiz.title),
      h('p', { class: 'hint' }, `Вопросов: ${quiz.questions.length}. ${quiz.description}`),
      h('div', { class: 'row' },
        h('button', { class: 'btn go', onclick: start(quiz) }, '▶ Запустить'),
        h('button', { class: 'btn', onclick: () => go('edit/' + quiz.id) }, 'Редактировать'),
        h('button', { class: 'btn', onclick: guard(async () => { await api('POST', '/api/quizzes', { ...strip(quiz), title: (quiz.title + ' (копия)').slice(0, 120) }); dashboard(); }) }, 'Копия'),
        h('button', { class: 'btn', onclick: () => download('test.json', JSON.stringify(strip(quiz), null, 2), 'application/json') }, 'Экспорт'),
        h('button', { class: 'btn danger', onclick: guard(async () => { if (!confirm(`Удалить «${quiz.title}»?`)) return; await api('DELETE', '/api/quizzes/' + quiz.id); dashboard(); }) }, 'Удалить'),
      ),
    )) : h('p', null, 'Тестов пока нет. Создайте первый.'),
  );
});

/* ---------- редактор ---------- */
const blankQuestion = () => ({ type: 'quiz', text: '', time: 20, points: 1, image: '', answers: [0, 1, 2, 3].map(i => ({ text: '', correct: i === 0 })) });

const editor = guard(async quizId => {
  if (quizId === 'new') draft = { title: '', description: '', shuffle: false, questions: [blankQuestion()] };
  else {
    const found = (await api('GET', '/api/quizzes')).find(q => q.id === quizId);
    if (!found) return go('teacher');
    draft = structuredClone(found);
  }
  dirty = false;
  drawEditor(quizId);
});

function drawEditor(quizId) {
  const redraw = () => { const y = window.scrollY; drawEditor(quizId); window.scrollTo(0, y); };
  const change = fn => () => { fn(); dirty = true; redraw(); };
  const bind = (obj, key, el) => { el.value = obj[key]; el.addEventListener('input', () => { obj[key] = el.value; dirty = true; }); return el; };
  const select = (value, options, onchange) => h('select', { onchange: e => { onchange(e.target.value); dirty = true; } },
    options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value) }, label)));

  const card = (q, i) => {
    const tf = q.type === 'truefalse';
    const move = d => change(() => { const [x] = draft.questions.splice(i, 1); draft.questions.splice(i + d, 0, x); });
    const time = h('input', { type: 'number', min: 5, max: 240, step: 5 });
    return h('article', { class: 'card question-edit' },
      h('div', { class: 'between' },
        h('h2', null, `Вопрос ${i + 1}`),
        h('div', { class: 'row tight' },
          h('button', { class: 'btn small', title: 'Выше', disabled: i === 0, onclick: move(-1) }, '↑'),
          h('button', { class: 'btn small', title: 'Ниже', disabled: i === draft.questions.length - 1, onclick: move(1) }, '↓'),
          h('button', { class: 'btn small', onclick: change(() => draft.questions.splice(i + 1, 0, structuredClone(q))) }, 'Копия'),
          h('button', { class: 'btn small danger', disabled: draft.questions.length === 1, onclick: change(() => draft.questions.splice(i, 1)) }, 'Удалить'),
        ),
      ),
      h('label', null, 'Текст вопроса', bind(q, 'text', h('textarea', { rows: 2, maxLength: 300 }))),
      h('div', { class: 'settings' },
        h('label', null, 'Тип', select(q.type, [['quiz', 'Варианты ответа'], ['truefalse', 'Верно / неверно']], v => {
          q.type = v;
          q.answers = v === 'truefalse'
            ? [{ text: 'Верно', correct: true }, { text: 'Неверно', correct: false }]
            : blankQuestion().answers;
          redraw();
        })),
        h('label', null, 'Время, сек (5–240)', bind(q, 'time', time)),
        h('label', null, 'Баллы', select(q.points, [[1, 'Обычные'], [2, 'Двойные'], [0, 'Без баллов']], v => q.points = Number(v))),
      ),
      h('label', null, 'Ссылка на картинку (необязательно)', bind(q, 'image', h('input', { type: 'url', maxLength: 600, placeholder: 'https://…' }))),
      h('p', { class: 'hint' }, tf ? 'Отметьте правильный ответ.' : 'Отметьте галочкой правильные ответы (можно несколько). Лишние поля оставьте пустыми.'),
      q.answers.map((a, n) => h('div', { class: `answer-edit c${n}` },
        h('b', null, LETTERS[n]),
        bind(a, 'text', h('input', { maxLength: 150, disabled: tf, placeholder: `Вариант ${LETTERS[n]}` })),
        h('label', { class: 'check' },
          h('input', { type: tf ? 'radio' : 'checkbox', name: 'correct' + i, checked: a.correct, onchange: e => {
            if (tf) q.answers.forEach(x => x.correct = false);
            a.correct = e.target.checked; dirty = true;
          } }), 'верный'),
      )),
    );
  };

  const allTime = h('input', { type: 'number', min: 5, max: 240, step: 5, value: 20 });
  const saveQuiz = guard(async () => {
    const isNew = quizId === 'new';
    await api(isNew ? 'POST' : 'PUT', isNew ? '/api/quizzes' : '/api/quizzes/' + quizId, draft);
    dirty = false;
    toast('Тест сохранён');
    go('teacher');
  });

  screen('page',
    h('header', { class: 'top' },
      h('button', { class: 'btn ghost', onclick: () => go('teacher') }, '← Назад'),
      h('button', { class: 'btn go', onclick: saveQuiz }, 'Сохранить'),
    ),
    h('div', { class: 'card' },
      h('label', null, 'Название теста', bind(draft, 'title', h('input', { maxLength: 120 }))),
      h('label', null, 'Описание', bind(draft, 'description', h('input', { maxLength: 300 }))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: draft.shuffle, onchange: e => { draft.shuffle = e.target.checked; dirty = true; } }), 'Перемешивать порядок вопросов'),
      h('div', { class: 'row' }, h('label', null, 'Одно время для всех, сек', allTime),
        h('button', { class: 'btn', onclick: change(() => draft.questions.forEach(q => q.time = Math.min(240, Math.max(5, Number(allTime.value) || 20)))) }, 'Применить ко всем')),
    ),
    draft.questions.map(card),
    h('button', { class: 'btn primary big', onclick: change(() => draft.questions.push(blankQuestion())) }, '+ Добавить вопрос'),
    h('button', { class: 'btn go big', onclick: saveQuiz }, 'Сохранить тест'),
  );
}

/* ---------- живое соединение ---------- */
function connect(pin, access, render, onLost) {
  const url = `/api/games/${pin}/events?${new URLSearchParams(access)}`;
  let signature = '', deadline = 0, es, retry, stopped = false;
  stream = { close() { stopped = true; clearTimeout(retry); es?.close(); } };
  const open = () => {
  es = new EventSource(url);
  es.onmessage = e => {
    const s = JSON.parse(e.data);
    if (s.phase === 'closed' || s.phase === 'kicked') {
      stopLive();
      return onLost(s.phase === 'kicked' ? 'Учитель удалил вас из игры' : 'Игра завершена учителем');
    }
    deadline = performance.now() + s.remainingMs;
    // Перерисовываем только при изменениях, чтобы нажатия не терялись
    const { remainingMs, ...rest } = s;
    if (s.role === 'player' && s.phase !== 'lobby') delete rest.playerCount;
    const next = JSON.stringify(rest);
    if (next !== signature) { signature = next; render(s); }
    tick();
  };
  es.onerror = () => {
    if (es.readyState !== EventSource.CLOSED) return toast('Связь прервалась, переподключаюсь…');
    retry = setTimeout(verify, 1500);
  };
  };
  // Выходим из игры, только если сервер подтвердил, что её нет или доступ закрыт
  async function verify() {
    let status = 0;
    try {
      status = (await fetch(`/api/games/${pin}/check`, { method: 'POST', body: JSON.stringify(access) })).status;
    } catch {}
    if (stopped) return;
    if (status === 403 || status === 404) { stopLive(); onLost('Игра не найдена или уже закрыта'); }
    else if (status === 200) open();
    else { toast('Нет связи с сервером, пробую снова…'); retry = setTimeout(verify, 2000); }
  }
  open();
  function tick() {
    const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    app.querySelectorAll('.countdown').forEach(el => {
      el.textContent = left;
      el.classList.toggle('hurry', left <= 5);
    });
  }
  ticker = setInterval(tick, 200);
}
const picture = q => q.image && h('img', { class: 'picture', src: q.image, alt: 'Иллюстрация к вопросу', referrerPolicy: 'no-referrer' });
const leaderboard = list => h('ol', { class: 'board' }, list.map(p => h('li', null, h('span', null, p.name), h('b', null, p.score))));

/* ---------- экран учителя во время игры ---------- */
function hostGame() {
  const g = store.get('sessionStorage', 'host');
  if (!g) return go('teacher');
  let current;
  const leave = msg => { store.set('sessionStorage', 'host', null); if (msg) toast(msg); go('teacher'); };
  const act = (action, extra) => guard(async () => {
    await api('POST', `/api/games/${g.pin}/host`, { hostKey: g.hostKey, action, phase: current.phase, index: current.index, ...extra });
  });
  const end = guard(async () => {
    if (current.phase !== 'final' && !confirm('Завершить игру для всех?')) return;
    stopLive();
    await api('POST', `/api/games/${g.pin}/host`, { hostKey: g.hostKey, action: 'end' });
    leave();
  });
  const csv = guard(async () => {
    const r = await api('POST', `/api/games/${g.pin}/report`, { hostKey: g.hostKey });
    download(`results-${g.pin}.csv`, r.csv, 'text/csv;charset=utf-8');
  });

  function render(s) {
    current = s;
    const hidden = !!store.get('localStorage', 'hideAnswers');
    const q = s.question;
    const nextLabel = { lobby: 'Начать игру', question: 'Показать ответ', reveal: s.index + 1 >= s.total ? 'Итоги игры' : 'Таблица лидеров', board: 'Следующий вопрос' }[s.phase];
    const bar = h('header', { class: 'top' },
      h('span', { class: 'chip' }, s.index < 0 ? s.title : `Вопрос ${s.index + 1} из ${s.total}`),
      h('span', { class: 'chip' }, `PIN ${s.pin} · 👥 ${s.playerCount}`),
      h('button', { class: 'btn ghost', onclick: end }, s.phase === 'final' ? 'Закрыть игру' : 'Завершить'),
    );
    const next = nextLabel && h('button', { class: 'btn primary big next', disabled: s.phase === 'lobby' && !s.playerCount, onclick: act('next') }, nextLabel);
    let body;
    if (s.phase === 'lobby') {
      const link = `${location.origin}/?pin=${s.pin}`;
      body = [
        h('div', { class: 'card joinbox' },
          h('p', null, 'Ученики открывают ', h('b', null, location.host), ' и вводят PIN'),
          h('div', { class: 'pin' }, s.pin),
          h('button', { class: 'btn', onclick: guard(async () => {
            if (!navigator.clipboard) return prompt('Скопируйте ссылку', link);
            await navigator.clipboard.writeText(link); toast('Ссылка скопирована');
          }) }, 'Скопировать ссылку для учеников'),
          /^(localhost|127\.)/.test(location.hostname) && h('p', { class: 'hint' }, 'Адрес localhost работает только на этом компьютере. Откройте сайт по адресу «Для учеников» из окна сервера.'),
        ),
        h('h2', null, s.playerCount ? `Подключились: ${s.playerCount}` : 'Ждём учеников…'),
        h('div', { class: 'names' }, s.players.map(p => h('button', { class: 'name' + (p.online ? '' : ' off'), title: 'Удалить из игры', onclick: () => confirm(`Удалить «${p.name}»?`) && act('kick', { playerId: p.id })() }, p.name, ' ✕'))),
      ];
    } else if (s.phase === 'ready') {
      body = h('div', { class: 'hero' }, h('p', null, 'Приготовьтесь!'), h('div', { class: 'countdown huge' }));
    } else if (q) {
      const reveal = s.phase === 'reveal';
      const max = Math.max(1, ...(s.distribution || []));
      body = [
        h('h1', { class: 'qtext' }, q.text), picture(q),
        h('div', { class: 'between' },
          reveal ? h('span') : h('div', { class: 'countdown timer' }),
          h('label', { class: 'check chip' }, h('input', { type: 'checkbox', checked: !hidden, disabled: reveal, onchange: e => { store.set('localStorage', 'hideAnswers', !e.target.checked); render(s); } }), 'Видеть правильный ответ'),
          h('span', { class: 'chip' }, `Ответили: ${s.answeredCount} / ${s.playerCount}`),
        ),
        h('div', { class: 'answers' }, q.answers.map((a, i) => {
          const mark = a.correct && (reveal || !hidden);
          return h('div', { class: `answer c${i}` + (mark ? ' right' : reveal ? ' wrong' : '') },
            h('b', null, LETTERS[i]), h('span', null, a.text),
            mark && h('em', null, '✓ верно'),
            reveal && h('div', { class: 'stat' }, h('i', { style: `width:${s.distribution[i] / max * 100}%` }), h('strong', null, s.distribution[i])),
          );
        })),
        !reveal && s.players.length > 0 && h('div', { class: 'names' }, s.players.map(p => h('span', { class: 'name' + (p.answered ? ' done' : '') + (p.online ? '' : ' off') }, (p.answered ? '✓ ' : '… ') + p.name))),
      ];
    } else if (s.phase === 'board') {
      body = [h('h1', null, 'Таблица лидеров'), leaderboard(s.top)];
    } else {
      body = [
        h('h1', null, '🏆 Итоги игры'),
        h('div', { class: 'podium' }, [1, 0, 2].filter(i => s.players[i]).map(i =>
          h('div', { class: `step p${i}` }, h('span', null, s.players[i].name), h('b', null, i + 1), h('small', null, s.players[i].score)))),
        leaderboard(s.players),
        h('button', { class: 'btn primary big', onclick: csv }, 'Скачать результаты (CSV)'),
      ];
    }
    screen('page game', bar, body, next);
  }
  screen('center', h('p', null, 'Подключение…'));
  connect(g.pin, { hostKey: g.hostKey }, render, leave);
}

/* ---------- экран ученика во время игры ---------- */
function playerGame() {
  const me = store.get('sessionStorage', 'player');
  if (!me) return go('');
  let picked = new Set(), pickedFor = -1, sending = false;
  const leave = msg => { store.set('sessionStorage', 'player', null); if (msg) toast(msg); go(''); };

  function render(s) {
    if (pickedFor !== s.index) { picked = new Set(); pickedFor = s.index; }
    const q = s.question;
    const bar = h('header', { class: 'top' },
      h('span', { class: 'chip' }, s.me.name),
      h('span', { class: 'chip' }, `⭐ ${s.me.score}`),
    );
    const message = (cls, title, ...rest) => h('div', { class: 'hero ' + cls }, h('h1', null, title), rest);
    const submit = async choices => {
      if (sending) return;
      sending = true;
      await guard(() => api('POST', `/api/games/${me.pin}/answer`, { token: me.token, choices }))();
      sending = false;
    };
    let body;
    if (s.phase === 'lobby') body = message('', 'Вы в игре!', h('p', null, 'Ждите, пока учитель начнёт.'), h('p', { class: 'chip' }, `Участников: ${s.playerCount}`));
    else if (s.phase === 'ready') body = message('', `Вопрос ${s.index + 1} из ${s.total}`, q.points === 2 && h('p', null, 'Двойные баллы!'), h('div', { class: 'countdown huge' }));
    else if (s.phase === 'question' && s.answered) body = message('', 'Ответ принят', h('p', null, 'Ждём остальных…'), h('div', { class: 'countdown huge' }));
    else if (s.phase === 'question') {
      const send = q.multi && h('button', { class: 'btn primary big', disabled: !picked.size, onclick: () => submit([...picked]) }, 'Отправить ответ');
      body = [
        h('div', { class: 'between' }, h('span', { class: 'chip' }, `${s.index + 1} / ${s.total}`), h('div', { class: 'countdown timer' })),
        h('h1', { class: 'qtext' }, q.text), picture(q),
        q.multi && h('p', { class: 'chip' }, 'Выберите все верные варианты'),
        h('div', { class: 'answers' }, q.answers.map((a, i) => h('button', {
          class: `answer c${i}` + (picked.has(i) ? ' picked' : ''),
          onclick: e => {
            if (!q.multi) return submit([i]);
            picked.has(i) ? picked.delete(i) : picked.add(i);
            e.currentTarget.classList.toggle('picked', picked.has(i));
            send.disabled = !picked.size;
          },
        }, h('b', null, LETTERS[i]), h('span', null, a.text)))),
        send,
      ];
    } else if (s.phase === 'reveal') {
      const r = s.result;
      const right = q.answers.filter(a => a.correct).map(a => a.text).join(', ');
      body = message(r.correct ? 'good' : 'bad', r.correct ? '✓ Верно!' : r.timeout ? 'Время вышло' : '✗ Неверно',
        h('p', { class: 'gain' }, `+${r.gained}`),
        r.correct && s.me.streak > 1 && h('p', null, `🔥 Серия: ${s.me.streak}`),
        !r.correct && h('p', null, 'Правильный ответ: ', h('b', null, right)),
        h('p', null, `Ваше место: ${s.me.rank} из ${s.playerCount}`),
      );
    } else if (s.phase === 'board') body = [message('', `Вы на ${s.me.rank} месте`), leaderboard(s.top)];
    else body = [
      message('', s.me.rank <= 3 ? `🏆 ${s.me.rank} место!` : `Ваше место: ${s.me.rank}`,
        h('p', null, `Баллы: ${s.me.score}`), h('p', null, `Верных ответов: ${s.me.correctCount} из ${s.total}`)),
      leaderboard(s.top),
      h('button', { class: 'btn primary big', onclick: () => leave() }, 'На главную'),
    ];
    screen('page game', bar, body);
  }
  screen('center', h('p', null, 'Подключение…'));
  connect(me.pin, { token: me.token }, render, leave);
}

router();
