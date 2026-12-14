/* Guess The Price — client-side game */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var state = {
    listings: [], demoListings: [], mode: 'guess', kind: 'all', region: 'all',
    round: 0, totalRounds: 5, score: 0, roundScores: [], used: [], current: null,
    compare: null, photo: 0, revealed: false, best: Number(localStorage.getItem('gtp-best') || 0),
    player: localStorage.getItem('gtp-player') || 'Игрок', timer: 60, timerId: null,
    remaining: 60, twitchEnabled: false, socket: null, chatConnected: false,
    chatToken: '', chatChannel: 'ferifest', spectatorAnswers: new Map(),
    spectatorScores: new Map(), chatAccepting: false, spectatorsScored: false, map: null, mapMarker: null, customImported: false
  };

  function formatMoney(value, currency) {
    var code = currency || (state.current && state.current.currency) || 'RUB';
    if (code === 'USD') return '
  function formatCompact(value) {
    if (value >= 1000000000) return (value / 1000000000).toFixed(value % 1000000000 === 0 ? 0 : 1).replace('.', ',') + ' млрд';
    if (value >= 1000000) return (value / 1000000).toFixed(value % 1000000 === 0 ? 0 : 1).replace('.', ',') + ' млн';
    if (value >= 1000) return (value / 1000).toFixed(value % 1000 === 0 ? 0 : 1).replace('.', ',') + ' тыс.';
    return String(Math.round(value));
  }
  function parsePrice(raw) {
    if (typeof raw === 'number') return raw > 0 ? raw : null;
    var text = String(raw || '').toLowerCase().trim().replace(/\u00a0/g, '').replace(/\s+/g, '').replace(/₽|руб\.?/g, '').replace(',', '.');
    if (!text) return null;
    var match = text.match(/^(\d+(?:\.\d+)?)(.*)$/);
    if (!match) return null;
    var number = Number(match[1]);
    var suffix = match[2];
    if (/млрд|миллиард|лярд|б\b/.test(suffix)) number *= 1000000000;
    else if (/млн|миллион|лям/.test(suffix)) number *= 1000000;
    else if (/тыс|тысяч|тыщ|тыс\.|к$|k$/.test(suffix)) number *= 1000;
    else if (suffix && !/^(?:р|руб|рублей)?$/.test(suffix)) return null;
    return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
  }
  function scoreFor(guess, price) {
    var error = Math.abs(guess - price) / price;
    return Math.max(0, Math.min(1000, Math.round(1000 / (1 + error * 1.25))));
  }
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { $('toast').classList.remove('show'); }, 2800);
  }
  function setView(name) {
    ['homeView', 'gameView', 'finishView'].forEach(function (id) { $(id).classList.toggle('active', id === name); });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function getFilteredListings() {
    return state.listings.filter(function (item) {
      var kindOk = state.kind === 'all' || (state.kind === 'apartment' ? item.kind !== 'house' : item.kind === 'house');
      var city = String(item.city || '').toLowerCase();
      var isMoscow = city === 'москва' || city.indexOf('москва') === 0 || item.isMoscow === true;
      var isBatumi = city === 'батуми' || item.country === 'Georgia' || item.country === 'Грузия';
      var regionOk = state.region === 'all' ||
        (state.region === 'moscow' ? isMoscow : state.region === 'batumi' ? isBatumi : !isMoscow);
      return kindOk && regionOk && Number(item.price) > 0 && Array.isArray(item.images) && item.images.length > 0;
    });
  }
  function updateCatalogStats() {
    var count = state.listings.length;
    $('catalogCount').textContent = count + ' объектов';
    $('statListings').textContent = count;
    $('footerCatalog').textContent = 'КАТАЛОГ · ' + count;
    $('bestScore').textContent = state.best;
    $('demoNote').textContent = state.customImported ? 'Импортированный каталог активен в этом браузере. Цены не публикуются до ответа.' : 'Тестовый каталог: примеры объектов для проверки игры. Импортируй реальные объявления в JSON.';
  }
  function chooseRandom(exclude) {
    var filtered = getFilteredListings().filter(function (item) { return exclude.indexOf(item.id) === -1; });
    if (!filtered.length) return null;
    return filtered[Math.floor(Math.random() * filtered.length)];
  }
  function startGame() {
    var pool = getFilteredListings();
    if (pool.length < 2) { toast('В этой подборке недостаточно объявлений. Выбери другие фильтры.'); return; }
    state.round = 0; state.score = 0; state.roundScores = []; state.used = []; state.spectatorScores = new Map();
    state.twitchEnabled = $('twitchMode').checked;
    if (state.twitchEnabled) {
      $('spectatorPanel').classList.remove('hidden');
      if (!state.chatConnected) openModal('profileModal');
    } else {
      $('spectatorPanel').classList.add('hidden');
    }
    setView('gameView');
    nextRound();
  }
  function nextRound() {
    clearInterval(state.timerId);
    if (state.round >= state.totalRounds) { finishGame(); return; }
    var item = chooseRandom(state.used);
    if (!item) { finishGame(); return; }
    state.current = item; state.used.push(item.id); state.round += 1;
    state.photo = 0; state.revealed = false; state.spectatorAnswers = new Map(); state.chatAccepting = state.twitchEnabled; state.spectatorsScored = false;
    state.remaining = state.timer;
    $('roundLabel').textContent = 'РАУНД ' + String(state.round).padStart(2, '0') + ' / ' + String(state.totalRounds).padStart(2, '0');
    $('progressBar').style.width = (state.round / state.totalRounds * 100) + '%';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.toggle('hidden', state.mode !== 'guess');
    $('compareCard').classList.toggle('hidden', state.mode !== 'compare');
    $('revealCard').classList.add('hidden');
    $('guessInput').value = '';
    $('guessInput').disabled = false;
    renderListing(item);
    if (state.mode === 'compare') setupCompare(item);
    if (state.twitchEnabled) {
      $('spectatorResults').classList.add('hidden');
      $('spectatorNames').textContent = 'Ожидаем ответы в чате…';
      $('spectatorCount').textContent = '0';
      $('timerValue').textContent = state.timer ? state.timer : '∞';
      if (state.chatConnected && state.timer > 0) startTimer();
      else if (state.chatConnected) $('timerValue').textContent = '∞';
    }
  }
  function renderListing(item) {
    var pictures = item.images || [];
    $('listingPhoto').src = pictures[0] || '';
    $('listingPhoto').alt = item.title || 'Объект недвижимости';
    $('photoIndex').textContent = '01 / ' + String(pictures.length).padStart(2, '0');
    $('photoLabel').textContent = item.isDemo ? 'ТЕСТОВЫЙ ОБЪЕКТ · ДЕМО' : (item.imageNote || 'ОБЪЯВЛЕНИЕ · ' + String(item.source || 'ИСТОЧНИК').toUpperCase());
    $('thumbRow').innerHTML = pictures.map(function (url, index) {
      return '<button class="thumb ' + (index === 0 ? 'selected' : '') + '" data-photo="' + index + '" aria-label="Фото ' + (index + 1) + '"><img src="' + escapeHtml(url) + '" alt=""></button>';
    }).join('');
    $('listingTitle').textContent = item.title;
    $('listingDescription').textContent = item.description || 'Информация об объекте недвижимости.';
    $('listingKind').textContent = item.kind === 'house' ? 'ЧАСТНЫЙ ДОМ' : 'КВАРТИРА';
    $('propertyTitle').textContent = (item.rooms || (item.kind === 'house' ? 'Дом' : 'Квартира')) + ', ' + String(item.area).replace('.', ',') + ' м²';
    $('propertyLocation').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ');
    $('sourceBadge').textContent = item.isDemo ? 'DEMO' : String(item.source || 'ИСТОЧНИК').toUpperCase();
    var facts = [
      ['ПЛОЩАДЬ', String(item.area).replace('.', ',') + ' м²'],
      ['КОМНАТЫ', item.rooms || (item.kind === 'house' ? 'Дом' : '—')],
      ['ЭТАЖ', item.floor ? item.floor + ' из ' + (item.buildingFloors || '—') : (item.kind === 'house' ? '—' : '—')],
      ['ГОД ПОСТРОЙКИ', item.year || '—'],
      ['МАТЕРИАЛ', item.material || '—'],
      ['ТИП ОБЪЕКТА', item.kind === 'house' ? 'Дом' : 'Квартира']
    ];
    $('propertyFacts').innerHTML = facts.map(function (fact) { return '<div class="fact"><span>' + escapeHtml(fact[0]) + '</span><b>' + escapeHtml(fact[1]) + '</b></div>'; }).join('');
    renderCurrencyTools(item);
    $('mapCaption').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ') || 'Расположение объекта';
    $('sourceLink').href = item.sourceUrl || portalSearchUrl(item);
    $('sourceLink').textContent = item.sourceUrl ? 'Открыть оригинал объявления ↗' : 'Найти похожие объявления ↗';
    $('sourceLink').classList.remove('disabled-link');
    renderPhotoThumbs();
  }
  function portalSearchUrl(item) {
    var q = encodeURIComponent((item.city || '') + ' ' + (item.rooms || '') + ' ' + (item.area || '') + ' м2 продажа');
    return 'https://www.cian.ru/cat.php?deal_type=sale&engine_version=2&region=1&query=' + q;
  }
  function renderPhotoThumbs() {
    var pictures = state.current.images || [];
    $('photoIndex').textContent = String(state.photo + 1).padStart(2, '0') + ' / ' + String(pictures.length).padStart(2, '0');
    $('listingPhoto').src = pictures[state.photo] || pictures[0] || '';
    Array.prototype.forEach.call(document.querySelectorAll('.thumb'), function (button) {
      button.classList.toggle('selected', Number(button.dataset.photo) === state.photo);
    });
  }
  function movePhoto(direction) {
    var length = (state.current.images || []).length;
    if (!length) return;
    state.photo = (state.photo + direction + length) % length;
    renderPhotoThumbs();
  }
  function setupCompare(current) {
    var candidate = chooseRandom(state.used);
    if (!candidate) { candidate = state.listings.filter(function (x) { return x.id !== current.id; })[0]; }
    state.compare = candidate;
    $('compareTarget').innerHTML = '<img src="' + escapeHtml(candidate.images[0]) + '" alt=""><span><b>' + escapeHtml(candidate.title) + '</b><small>' + escapeHtml(candidate.city + ' · ' + formatCompact(candidate.area)) + ' м² · ' + escapeHtml(formatMoney(candidate.price)) + '</small></span>';
    $('lowerButton').disabled = false; $('higherButton').disabled = false;
  }
  function submitGuess(value, fromChat) {
    if (state.revealed || !state.current) return false;
    var guess = parsePrice(value);
    if (!guess) return false;
    state.revealed = true; state.chatAccepting = false;
    clearInterval(state.timerId);
    var points = scoreFor(guess, Number(state.current.price));
    var error = Math.abs(guess - Number(state.current.price)) / Number(state.current.price) * 100;
    state.score += points; state.roundScores.push({ points: points, error: error, guess: guess, price: Number(state.current.price) });
    $('guessInput').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price, state.current.currency);
    $('yourAnswer').textContent = formatMoney(guess, state.current.currency);
    $('errorPercent').textContent = Math.round(error) + '%';
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = error < 5 ? 'ПОЧТИ ИДЕАЛЬНО' : error < 20 ? 'ОЧЕНЬ БЛИЗКО' : error < 50 ? 'НЕПЛОХАЯ ОЦЕНКА' : error < 100 ? 'ЕСТЬ КУДА РАСТИ' : 'ПОКА ДАЛЕКО';
    $('resultMark').textContent = error < 20 ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
    return true;
  }
  function submitCompare(isHigher) {
    if (state.revealed || !state.current || !state.compare) return;
    state.revealed = true; state.chatAccepting = false;
    var actualHigher = Number(state.current.price) > Number(state.compare.price);
    var correct = actualHigher === isHigher;
    var points = correct ? 1000 : 0;
    state.score += points;
    state.roundScores.push({ points: points, error: correct ? 0 : 100, guess: null, price: Number(state.current.price) });
    $('lowerButton').disabled = true; $('higherButton').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price, state.current.currency);
    $('yourAnswer').textContent = isHigher ? 'ДОРОЖЕ' : 'ДЕШЕВЛЕ';
    $('errorPercent').textContent = correct ? 'Верно' : 'Неверно · ' + (actualHigher ? 'дороже' : 'дешевле');
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = correct ? 'ТАК И ЕСТЬ!' : 'НЕ УГАДАЛИ';
    $('resultMark').textContent = correct ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('compareCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
  }
  function startTimer() {
    clearInterval(state.timerId);
    state.remaining = state.timer; state.chatAccepting = true;
    $('timerValue').textContent = state.remaining;
    state.timerId = setInterval(function () {
      state.remaining -= 1;
      $('timerValue').textContent = state.remaining;
      if (state.remaining <= 0) {
        clearInterval(state.timerId); state.chatAccepting = false;
        $('timerValue').textContent = '0';
        if (!state.revealed) {
          state.revealed = true;
          $('guessCard').classList.add('hidden');
          $('compareCard').classList.add('hidden');
          $('realPrice').textContent = formatMoney(state.current.price, state.current.currency);
          $('yourAnswer').textContent = 'Ответы зрителей';
          $('errorPercent').textContent = 'Время вышло';
          $('roundPoints').textContent = '—';
          $('revealStatus').textContent = 'ВРЕМЯ ВЫШЛО';
          $('resultMark').textContent = '✦';
          $('revealCard').classList.remove('hidden');
        }
        revealSpectatorResults();
      }
    }, 1000);
  }
  function receiveChatAnswer(nickname, message) {
    if (!state.twitchEnabled || !state.chatAccepting || state.revealed || !state.current) return;
    var entry;
    if (state.mode === 'compare') {
      var answer = String(message || '').toLowerCase().trim();
      if (/^(дороже|выше|больше|>)$/.test(answer)) entry = { name: nickname, isHigher: true };
      else if (/^(дешевле|ниже|меньше|<)$/.test(answer)) entry = { name: nickname, isHigher: false };
      else return;
    } else {
      var guess = parsePrice(message);
      if (!guess || guess < 100000 || guess > 100000000000) return;
      entry = { name: nickname, guess: guess };
    }
    state.spectatorAnswers.set(nickname.toLowerCase(), entry);
    $('spectatorCount').textContent = state.spectatorAnswers.size;
    $('spectatorNames').textContent = Array.from(state.spectatorAnswers.values()).map(function (x) { return x.name; }).slice(-8).join(', ') || 'Ожидаем ответы в чате…';
  }
  function revealSpectatorResults() {
    if (!state.twitchEnabled || state.spectatorsScored) return;
    state.chatAccepting = false;
    state.spectatorsScored = true;
    Array.from(state.spectatorAnswers.values()).forEach(function (entry) {
      var points;
      if (state.mode === 'guess') points = scoreFor(entry.guess, Number(state.current.price));
      else {
        var actualHigher = Number(state.current.price) > Number(state.compare.price);
        points = entry.isHigher === actualHigher ? 1000 : 0;
      }
      var key = entry.name.toLowerCase();
      var previous = state.spectatorScores.get(key) || { name: entry.name, score: 0, rounds: 0 };
      previous.score += points;
      previous.rounds += 1;
      previous.lastPoints = points;
      previous.lastAnswer = state.mode === 'guess' ? formatCompact(entry.guess) : (entry.isHigher ? 'дороже' : 'дешевле');
      state.spectatorScores.set(key, previous);
    });
    var leaderboard = Array.from(state.spectatorScores.values()).sort(function (a, b) { return b.score - a.score; });
    $('spectatorResults').innerHTML = leaderboard.length ? leaderboard.slice(0, 10).map(function (entry, index) {
      return '<div class="spectator-result-row"><span>' + (index + 1) + '. ' + escapeHtml(entry.name) + ' · ' + escapeHtml(entry.lastAnswer || '') + '</span><b>' + entry.score + ' очк.</b></div>';
    }).join('') : '<div class="spectator-result-row"><span>Ответов за этот раунд нет</span><b>—</b></div>';
    $('spectatorResults').classList.remove('hidden');
  }
  function finishGame() {
    clearInterval(state.timerId);
    var score = state.score;
    if (score > state.best) { state.best = score; localStorage.setItem('gtp-best', String(score)); }
    var accuracy = state.roundScores.length ? Math.max(0, Math.round(state.roundScores.reduce(function (a, x) { return a + (100 - x.error); }, 0) / state.roundScores.length)) : 0;
    $('finalScore').textContent = score.toLocaleString('ru-RU');
    $('finalAccuracy').textContent = accuracy + '%';
    $('finalBest').textContent = state.roundScores.length ? Math.max.apply(null, state.roundScores.map(function (x) { return x.points; })) : 0;
    $('finalRounds').textContent = state.roundScores.length + ' / ' + state.totalRounds;
    updateCatalogStats();
    setView('finishView');
  }

  function openModal(id) { $(id).classList.add('open'); }
  function closeModal(id) { $(id).classList.remove('open'); }
  function openMap() {
    if (!state.current) return;
    openModal('mapModal');
    var item = state.current;
    var lat = Number(item.lat) || 55.7558;
    var lon = Number(item.lon) || 37.6173;
    setTimeout(function () {
      if (!window.L) { $('map').innerHTML = '<div style="padding:25px;color:#182016">Карта не загрузилась. Координаты: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '</div>'; return; }
      if (!state.map) {
        state.map = L.map('map', { scrollWheelZoom: false }).setView([lat, lon], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(state.map);
      } else {
        state.map.setView([lat, lon], 12);
      }
      if (state.mapMarker) state.map.removeLayer(state.mapMarker);
      state.mapMarker = L.marker([lat, lon]).addTo(state.map).bindPopup('<b>' + escapeHtml(item.title) + '</b><br>' + escapeHtml(item.city + ' · ' + (item.district || item.region))).openPopup();
      state.map.invalidateSize();
    }, 130);
  }
  function downloadFile(name, content) {
    var blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a'); link.href = url; link.download = name; link.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function templateRecord() {
    return [{ id: 'listing-001', title: '2-комнатная квартира, 54 м²', city: 'Казань', region: 'Республика Татарстан', district: 'Ново-Савиновский район', price: 12500000, area: 54, rooms: '2 комнаты', floor: 7, buildingFloors: 16, year: 2018, material: 'Монолит', kind: 'apartment', lat: 55.8304, lon: 49.0661, description: 'Описание объекта и особенности ремонта.', images: ['https://example.com/photo-1.jpg'], source: 'Cian', sourceUrl: 'https://www.cian.ru/' }];
  }
  function validateListing(item, index) {
    if (!item || typeof item !== 'object') return 'Строка ' + (index + 1) + ': ожидался объект.';
    var price = parsePrice(item.price);
    var area = Number(item.area);
    if (!item.title || !item.city || !price || !area || !Array.isArray(item.images) || !item.images.length) return 'Строка ' + (index + 1) + ': нужны title, city, price, area и непустой images.';
    if (!item.id) item.id = 'import-' + Date.now() + '-' + index;
    item.price = price; item.area = area;
    item.kind = item.kind === 'house' ? 'house' : 'apartment';
    item.isDemo = false;
    return '';
  }
  function importCatalog(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed)) throw new Error('В корне JSON должен быть массив объявлений.');
        for (var i = 0; i < parsed.length; i++) {
          var error = validateListing(parsed[i], i);
          if (error) throw new Error(error);
        }
        state.listings = parsed;
        state.customImported = true;
        try { localStorage.setItem('gtp-custom-catalog', JSON.stringify(parsed)); }
        catch (storageError) { toast('Каталог большой: он загружен, но не сохранён в браузере.'); }
        updateCatalogStats();
        $('importMessage').textContent = 'Загружено объектов: ' + parsed.length + '. Они доступны в этом браузере.';
        toast('Каталог успешно импортирован');
      } catch (error) {
        $('importMessage').textContent = 'Ошибка: ' + error.message;
        $('importMessage').style.color = '#ef927a';
      }
      $('catalogFile').value = '';
    };
    reader.onerror = function () { $('importMessage').textContent = 'Не удалось прочитать файл.'; };
    reader.readAsText(file, 'utf-8');
  }
  function openChat() {
    var channel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
    var token = String($('twitchToken').value || '').trim().replace(/^oauth:/i, '');
    if (!channel) { $('chatMessage').textContent = 'Укажи название Twitch-канала.'; return; }
    if (!token) { $('chatMessage').textContent = 'Добавь User Access Token с разрешением chat:read.'; return; }
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.chatChannel = channel; state.chatToken = token;
    $('chatMessage').textContent = 'Подключение к #' + channel + '…';
    try {
      var socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
      state.socket = socket;
      socket.onopen = function () {
        socket.send('PASS oauth:' + token + '\r\n');
        socket.send('NICK ' + channel + '\r\n');
        socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
        socket.send('JOIN #' + channel + '\r\n');
      };
      socket.onmessage = function (event) {
        String(event.data).split('\r\n').forEach(function (line) {
          if (!line) return;
          if (line.indexOf('PING') === 0) { socket.send('PONG :tmi.twitch.tv\r\n'); return; }
          if (line.indexOf(' 001 ') > -1) {
            state.chatConnected = true;
            if (state.twitchEnabled && state.current && !state.revealed && state.timer > 0) startTimer();
            $('chatMessage').textContent = 'Подключено к #' + channel + '. Чат слушается.';
            $('chatConnection').textContent = '● #' + channel + ' · онлайн';
            $('chatConnection').classList.add('connected');
            toast('Twitch-чат подключён');
          }
          var match = line.match(/:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/);
          if (match) receiveChatAnswer(match[1], match[2]);
          if (line.indexOf(' NOTICE ') > -1 && /Login authentication failed|Improperly formatted auth|Login unsuccessful/i.test(line)) {
            $('chatMessage').textContent = 'Twitch отклонил токен. Проверь его и разрешение chat:read.';
          }
        });
      };
      socket.onerror = function () { $('chatMessage').textContent = 'Ошибка подключения Twitch. Проверь соединение и токен.'; };
      socket.onclose = function () {
        state.chatConnected = false;
        $('chatConnection').textContent = 'Не подключён';
        $('chatConnection').classList.remove('connected');
      };
    } catch (error) { $('chatMessage').textContent = 'Не удалось открыть соединение: ' + error.message; }
  }
  function disconnectChat() {
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.socket = null; state.chatConnected = false; state.chatToken = '';
    $('chatConnection').textContent = 'Не подключён';
    $('chatConnection').classList.remove('connected');
  }
  function setupControls() {
    $('playButton').addEventListener('click', startGame);
    $('backHome').addEventListener('click', function () { clearInterval(state.timerId); setView('homeView'); });
    $('brandHome').addEventListener('click', function (e) { e.preventDefault(); clearInterval(state.timerId); setView('homeView'); });
    $('playAgain').addEventListener('click', startGame);
    $('finishHome').addEventListener('click', function () { setView('homeView'); });
    $('nextRound').addEventListener('click', nextRound);
    $('photoPrev').addEventListener('click', function () { movePhoto(-1); });
    $('photoNext').addEventListener('click', function () { movePhoto(1); });
    $('thumbRow').addEventListener('click', function (event) { var button = event.target.closest('[data-photo]'); if (button) { state.photo = Number(button.dataset.photo); renderPhotoThumbs(); } });
    $('guessForm').addEventListener('submit', function (event) { event.preventDefault(); var ok = submitGuess($('guessInput').value, false); if (!ok) toast('Введи цену: например, 12,5 млн или 12500000'); });
    document.querySelectorAll('.quick-values button').forEach(function (button) { button.addEventListener('click', function () { $('guessInput').value = formatCompact(Number(button.dataset.value)); }); });
    $('lowerButton').addEventListener('click', function () { submitCompare(false); });
    $('higherButton').addEventListener('click', function () { submitCompare(true); });
    $('mapOpen').addEventListener('click', openMap);
    document.querySelectorAll('[data-close]').forEach(function (button) { button.addEventListener('click', function () { closeModal(button.dataset.close); }); });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) { backdrop.addEventListener('click', function (event) { if (event.target === backdrop) backdrop.classList.remove('open'); }); });
    $('importOpen').addEventListener('click', function () { openModal('importModal'); });
    $('importOpenSecondary').addEventListener('click', function () { openModal('importModal'); });
    $('catalogFile').addEventListener('change', function (event) { if (event.target.files && event.target.files[0]) importCatalog(event.target.files[0]); });
    $('downloadTemplate').addEventListener('click', function () { downloadFile('guess-the-price-template.json', JSON.stringify(templateRecord(), null, 2)); });
    $('resetCatalog').addEventListener('click', function () { localStorage.removeItem('gtp-custom-catalog'); state.listings = state.demoListings.slice(); state.customImported = false; updateCatalogStats(); $('importMessage').textContent = 'Демо-каталог восстановлен.'; toast('Демо-каталог восстановлен'); });
    $('profileButton').addEventListener('click', function () { $('playerNameInput').value = state.player; $('twitchChannel').value = state.chatChannel; openModal('profileModal'); });
    $('saveProfile').addEventListener('click', function () {
      state.player = String($('playerNameInput').value || 'Игрок').trim().slice(0, 24) || 'Игрок';
      state.chatChannel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
      state.timer = Number(document.querySelector('#timerSelect button.selected').dataset.seconds);
      localStorage.setItem('gtp-player', state.player); $('profileName').textContent = state.player;
      $('profileModal').classList.remove('open'); toast('Настройки сохранены');
    });
    $('connectChat').addEventListener('click', openChat);
    document.querySelectorAll('#modeSelect button').forEach(function (button) { button.addEventListener('click', function () { state.mode = button.dataset.mode; selectButton('#modeSelect', button); }); });
    document.querySelectorAll('#kindSelect button').forEach(function (button) { button.addEventListener('click', function () { state.kind = button.dataset.kind; selectButton('#kindSelect', button); }); });
    document.querySelectorAll('#regionSelect button').forEach(function (button) { button.addEventListener('click', function () { state.region = button.dataset.region; selectButton('#regionSelect', button); }); });
    document.querySelectorAll('#timerSelect button').forEach(function (button) { button.addEventListener('click', function () { selectButton('#timerSelect', button); state.timer = Number(button.dataset.seconds); }); });
    $('twitchMode').addEventListener('change', function () { if (this.checked) openModal('profileModal'); });
    $('guessInput').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); $('guessForm').requestSubmit(); } });
  }
  function selectButton(selector, selected) {
    document.querySelectorAll(selector + ' button').forEach(function (button) { button.classList.toggle('selected', button === selected); });
  }
  async function loadCatalog() {
    var local = localStorage.getItem('gtp-custom-catalog');
    if (local) {
      try { state.listings = JSON.parse(local); state.customImported = true; return; } catch (e) { localStorage.removeItem('gtp-custom-catalog'); }
    }
    try {
      var response = await fetch('./data/listings.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('Не удалось загрузить каталог');
      state.demoListings = await response.json();
      state.listings = state.demoListings.slice();
    } catch (error) {
      state.listings = [];
      $('demoNote').textContent = 'Каталог не загрузился. Проверь, что data/listings.json опубликован вместе с сайтом.';
      toast('Не удалось загрузить объявления');
    }
    updateCatalogStats();
  }
  async function init() {
    $('profileName').textContent = state.player;
    setupControls();
    await loadCatalog();
    updateCatalogStats();
    var saved = Number(localStorage.getItem('gtp-best') || 0);
    state.best = saved;
    $('bestScore').textContent = saved;
  }
  window.addEventListener('beforeunload', disconnectChat);
  init();
})(); + new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(value));
    if (code === 'GEL') return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.round(value)) + ' ₾';
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 }).format(Math.round(value)) + ' ₽';
  }
  function currencySymbol(currency) {
    return currency === 'USD' ? '
  function formatCompact(value) {
    if (value >= 1000000000) return (value / 1000000000).toFixed(value % 1000000000 === 0 ? 0 : 1).replace('.', ',') + ' млрд';
    if (value >= 1000000) return (value / 1000000).toFixed(value % 1000000 === 0 ? 0 : 1).replace('.', ',') + ' млн';
    if (value >= 1000) return (value / 1000).toFixed(value % 1000 === 0 ? 0 : 1).replace('.', ',') + ' тыс.';
    return String(Math.round(value));
  }
  function parsePrice(raw) {
    if (typeof raw === 'number') return raw > 0 ? raw : null;
    var text = String(raw || '').toLowerCase().trim().replace(/\u00a0/g, '').replace(/\s+/g, '').replace(/₽|руб\.?/g, '').replace(',', '.');
    if (!text) return null;
    var match = text.match(/^(\d+(?:\.\d+)?)(.*)$/);
    if (!match) return null;
    var number = Number(match[1]);
    var suffix = match[2];
    if (/млрд|миллиард|лярд|б\b/.test(suffix)) number *= 1000000000;
    else if (/млн|миллион|лям/.test(suffix)) number *= 1000000;
    else if (/тыс|тысяч|тыщ|тыс\.|к$|k$/.test(suffix)) number *= 1000;
    else if (suffix && !/^(?:р|руб|рублей)?$/.test(suffix)) return null;
    return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
  }
  function scoreFor(guess, price) {
    var error = Math.abs(guess - price) / price;
    return Math.max(0, Math.min(1000, Math.round(1000 / (1 + error * 1.25))));
  }
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { $('toast').classList.remove('show'); }, 2800);
  }
  function setView(name) {
    ['homeView', 'gameView', 'finishView'].forEach(function (id) { $(id).classList.toggle('active', id === name); });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function getFilteredListings() {
    return state.listings.filter(function (item) {
      var kindOk = state.kind === 'all' || (state.kind === 'apartment' ? item.kind !== 'house' : item.kind === 'house');
      var city = String(item.city || '').toLowerCase();
      var isMoscow = city === 'москва' || city.indexOf('москва') === 0 || item.isMoscow === true;
      var regionOk = state.region === 'all' || (state.region === 'moscow' ? isMoscow : !isMoscow);
      return kindOk && regionOk && Number(item.price) > 0 && Array.isArray(item.images) && item.images.length > 0;
    });
  }
  function updateCatalogStats() {
    var count = state.listings.length;
    $('catalogCount').textContent = count + ' объектов';
    $('statListings').textContent = count;
    $('footerCatalog').textContent = 'КАТАЛОГ · ' + count;
    $('bestScore').textContent = state.best;
    $('demoNote').textContent = state.customImported ? 'Импортированный каталог активен в этом браузере. Цены не публикуются до ответа.' : 'Тестовый каталог: примеры объектов для проверки игры. Импортируй реальные объявления в JSON.';
  }
  function chooseRandom(exclude) {
    var filtered = getFilteredListings().filter(function (item) { return exclude.indexOf(item.id) === -1; });
    if (!filtered.length) return null;
    return filtered[Math.floor(Math.random() * filtered.length)];
  }
  function startGame() {
    var pool = getFilteredListings();
    if (pool.length < 2) { toast('В этой подборке недостаточно объявлений. Выбери другие фильтры.'); return; }
    state.round = 0; state.score = 0; state.roundScores = []; state.used = []; state.spectatorScores = new Map();
    state.twitchEnabled = $('twitchMode').checked;
    if (state.twitchEnabled) {
      $('spectatorPanel').classList.remove('hidden');
      if (!state.chatConnected) openModal('profileModal');
    } else {
      $('spectatorPanel').classList.add('hidden');
    }
    setView('gameView');
    nextRound();
  }
  function nextRound() {
    clearInterval(state.timerId);
    if (state.round >= state.totalRounds) { finishGame(); return; }
    var item = chooseRandom(state.used);
    if (!item) { finishGame(); return; }
    state.current = item; state.used.push(item.id); state.round += 1;
    state.photo = 0; state.revealed = false; state.spectatorAnswers = new Map(); state.chatAccepting = state.twitchEnabled; state.spectatorsScored = false;
    state.remaining = state.timer;
    $('roundLabel').textContent = 'РАУНД ' + String(state.round).padStart(2, '0') + ' / ' + String(state.totalRounds).padStart(2, '0');
    $('progressBar').style.width = (state.round / state.totalRounds * 100) + '%';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.toggle('hidden', state.mode !== 'guess');
    $('compareCard').classList.toggle('hidden', state.mode !== 'compare');
    $('revealCard').classList.add('hidden');
    $('guessInput').value = '';
    $('guessInput').disabled = false;
    renderListing(item);
    if (state.mode === 'compare') setupCompare(item);
    if (state.twitchEnabled) {
      $('spectatorResults').classList.add('hidden');
      $('spectatorNames').textContent = 'Ожидаем ответы в чате…';
      $('spectatorCount').textContent = '0';
      $('timerValue').textContent = state.timer ? state.timer : '∞';
      if (state.chatConnected && state.timer > 0) startTimer();
      else if (state.chatConnected) $('timerValue').textContent = '∞';
    }
  }
  function renderListing(item) {
    var pictures = item.images || [];
    $('listingPhoto').src = pictures[0] || '';
    $('listingPhoto').alt = item.title || 'Объект недвижимости';
    $('photoIndex').textContent = '01 / ' + String(pictures.length).padStart(2, '0');
    $('photoLabel').textContent = item.isDemo ? 'ТЕСТОВЫЙ ОБЪЕКТ · ДЕМО' : 'ОБЪЯВЛЕНИЕ · ' + String(item.source || 'ИСТОЧНИК').toUpperCase();
    $('thumbRow').innerHTML = pictures.map(function (url, index) {
      return '<button class="thumb ' + (index === 0 ? 'selected' : '') + '" data-photo="' + index + '" aria-label="Фото ' + (index + 1) + '"><img src="' + escapeHtml(url) + '" alt=""></button>';
    }).join('');
    $('listingTitle').textContent = item.title;
    $('listingDescription').textContent = item.description || 'Информация об объекте недвижимости.';
    $('listingKind').textContent = item.kind === 'house' ? 'ЧАСТНЫЙ ДОМ' : 'КВАРТИРА';
    $('propertyTitle').textContent = (item.rooms || (item.kind === 'house' ? 'Дом' : 'Квартира')) + ', ' + String(item.area).replace('.', ',') + ' м²';
    $('propertyLocation').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ');
    $('sourceBadge').textContent = item.isDemo ? 'DEMO' : String(item.source || 'ИСТОЧНИК').toUpperCase();
    var facts = [
      ['ПЛОЩАДЬ', String(item.area).replace('.', ',') + ' м²'],
      ['КОМНАТЫ', item.rooms || (item.kind === 'house' ? 'Дом' : '—')],
      ['ЭТАЖ', item.floor ? item.floor + ' из ' + (item.buildingFloors || '—') : (item.kind === 'house' ? '—' : '—')],
      ['ГОД ПОСТРОЙКИ', item.year || '—'],
      ['МАТЕРИАЛ', item.material || '—'],
      ['ТИП ОБЪЕКТА', item.kind === 'house' ? 'Дом' : 'Квартира']
    ];
    $('propertyFacts').innerHTML = facts.map(function (fact) { return '<div class="fact"><span>' + escapeHtml(fact[0]) + '</span><b>' + escapeHtml(fact[1]) + '</b></div>'; }).join('');
    $('mapCaption').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ') || 'Расположение объекта';
    $('sourceLink').href = item.sourceUrl || portalSearchUrl(item);
    $('sourceLink').textContent = item.sourceUrl ? 'Открыть оригинал объявления ↗' : 'Найти похожие объявления ↗';
    $('sourceLink').classList.remove('disabled-link');
    renderPhotoThumbs();
  }
  function portalSearchUrl(item) {
    var q = encodeURIComponent((item.city || '') + ' ' + (item.rooms || '') + ' ' + (item.area || '') + ' м2 продажа');
    return 'https://www.cian.ru/cat.php?deal_type=sale&engine_version=2&region=1&query=' + q;
  }
  function renderPhotoThumbs() {
    var pictures = state.current.images || [];
    $('photoIndex').textContent = String(state.photo + 1).padStart(2, '0') + ' / ' + String(pictures.length).padStart(2, '0');
    $('listingPhoto').src = pictures[state.photo] || pictures[0] || '';
    Array.prototype.forEach.call(document.querySelectorAll('.thumb'), function (button) {
      button.classList.toggle('selected', Number(button.dataset.photo) === state.photo);
    });
  }
  function movePhoto(direction) {
    var length = (state.current.images || []).length;
    if (!length) return;
    state.photo = (state.photo + direction + length) % length;
    renderPhotoThumbs();
  }
  function setupCompare(current) {
    var candidate = chooseRandom(state.used);
    if (!candidate) { candidate = state.listings.filter(function (x) { return x.id !== current.id; })[0]; }
    state.compare = candidate;
    $('compareTarget').innerHTML = '<img src="' + escapeHtml(candidate.images[0]) + '" alt=""><span><b>' + escapeHtml(candidate.title) + '</b><small>' + escapeHtml(candidate.city + ' · ' + formatCompact(candidate.area)) + ' м² · ' + escapeHtml(formatMoney(candidate.price)) + '</small></span>';
    $('lowerButton').disabled = false; $('higherButton').disabled = false;
  }
  function submitGuess(value, fromChat) {
    if (state.revealed || !state.current) return false;
    var guess = parsePrice(value);
    if (!guess) return false;
    state.revealed = true; state.chatAccepting = false;
    clearInterval(state.timerId);
    var points = scoreFor(guess, Number(state.current.price));
    var error = Math.abs(guess - Number(state.current.price)) / Number(state.current.price) * 100;
    state.score += points; state.roundScores.push({ points: points, error: error, guess: guess, price: Number(state.current.price) });
    $('guessInput').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price);
    $('yourAnswer').textContent = formatMoney(guess);
    $('errorPercent').textContent = Math.round(error) + '%';
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = error < 5 ? 'ПОЧТИ ИДЕАЛЬНО' : error < 20 ? 'ОЧЕНЬ БЛИЗКО' : error < 50 ? 'НЕПЛОХАЯ ОЦЕНКА' : error < 100 ? 'ЕСТЬ КУДА РАСТИ' : 'ПОКА ДАЛЕКО';
    $('resultMark').textContent = error < 20 ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
    return true;
  }
  function submitCompare(isHigher) {
    if (state.revealed || !state.current || !state.compare) return;
    state.revealed = true; state.chatAccepting = false;
    var actualHigher = Number(state.current.price) > Number(state.compare.price);
    var correct = actualHigher === isHigher;
    var points = correct ? 1000 : 0;
    state.score += points;
    state.roundScores.push({ points: points, error: correct ? 0 : 100, guess: null, price: Number(state.current.price) });
    $('lowerButton').disabled = true; $('higherButton').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price);
    $('yourAnswer').textContent = isHigher ? 'ДОРОЖЕ' : 'ДЕШЕВЛЕ';
    $('errorPercent').textContent = correct ? 'Верно' : 'Неверно · ' + (actualHigher ? 'дороже' : 'дешевле');
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = correct ? 'ТАК И ЕСТЬ!' : 'НЕ УГАДАЛИ';
    $('resultMark').textContent = correct ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('compareCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
  }
  function startTimer() {
    clearInterval(state.timerId);
    state.remaining = state.timer; state.chatAccepting = true;
    $('timerValue').textContent = state.remaining;
    state.timerId = setInterval(function () {
      state.remaining -= 1;
      $('timerValue').textContent = state.remaining;
      if (state.remaining <= 0) {
        clearInterval(state.timerId); state.chatAccepting = false;
        $('timerValue').textContent = '0';
        if (!state.revealed) {
          state.revealed = true;
          $('guessCard').classList.add('hidden');
          $('compareCard').classList.add('hidden');
          $('realPrice').textContent = formatMoney(state.current.price);
          $('yourAnswer').textContent = 'Ответы зрителей';
          $('errorPercent').textContent = 'Время вышло';
          $('roundPoints').textContent = '—';
          $('revealStatus').textContent = 'ВРЕМЯ ВЫШЛО';
          $('resultMark').textContent = '✦';
          $('revealCard').classList.remove('hidden');
        }
        revealSpectatorResults();
      }
    }, 1000);
  }
  function receiveChatAnswer(nickname, message) {
    if (!state.twitchEnabled || !state.chatAccepting || state.revealed || !state.current) return;
    var entry;
    if (state.mode === 'compare') {
      var answer = String(message || '').toLowerCase().trim();
      if (/^(дороже|выше|больше|>)$/.test(answer)) entry = { name: nickname, isHigher: true };
      else if (/^(дешевле|ниже|меньше|<)$/.test(answer)) entry = { name: nickname, isHigher: false };
      else return;
    } else {
      var guess = parsePrice(message);
      if (!guess || guess < 100000 || guess > 100000000000) return;
      entry = { name: nickname, guess: guess };
    }
    state.spectatorAnswers.set(nickname.toLowerCase(), entry);
    $('spectatorCount').textContent = state.spectatorAnswers.size;
    $('spectatorNames').textContent = Array.from(state.spectatorAnswers.values()).map(function (x) { return x.name; }).slice(-8).join(', ') || 'Ожидаем ответы в чате…';
  }
  function revealSpectatorResults() {
    if (!state.twitchEnabled || state.spectatorsScored) return;
    state.chatAccepting = false;
    state.spectatorsScored = true;
    Array.from(state.spectatorAnswers.values()).forEach(function (entry) {
      var points;
      if (state.mode === 'guess') points = scoreFor(entry.guess, Number(state.current.price));
      else {
        var actualHigher = Number(state.current.price) > Number(state.compare.price);
        points = entry.isHigher === actualHigher ? 1000 : 0;
      }
      var key = entry.name.toLowerCase();
      var previous = state.spectatorScores.get(key) || { name: entry.name, score: 0, rounds: 0 };
      previous.score += points;
      previous.rounds += 1;
      previous.lastPoints = points;
      previous.lastAnswer = state.mode === 'guess' ? formatCompact(entry.guess) : (entry.isHigher ? 'дороже' : 'дешевле');
      state.spectatorScores.set(key, previous);
    });
    var leaderboard = Array.from(state.spectatorScores.values()).sort(function (a, b) { return b.score - a.score; });
    $('spectatorResults').innerHTML = leaderboard.length ? leaderboard.slice(0, 10).map(function (entry, index) {
      return '<div class="spectator-result-row"><span>' + (index + 1) + '. ' + escapeHtml(entry.name) + ' · ' + escapeHtml(entry.lastAnswer || '') + '</span><b>' + entry.score + ' очк.</b></div>';
    }).join('') : '<div class="spectator-result-row"><span>Ответов за этот раунд нет</span><b>—</b></div>';
    $('spectatorResults').classList.remove('hidden');
  }
  function finishGame() {
    clearInterval(state.timerId);
    var score = state.score;
    if (score > state.best) { state.best = score; localStorage.setItem('gtp-best', String(score)); }
    var accuracy = state.roundScores.length ? Math.max(0, Math.round(state.roundScores.reduce(function (a, x) { return a + (100 - x.error); }, 0) / state.roundScores.length)) : 0;
    $('finalScore').textContent = score.toLocaleString('ru-RU');
    $('finalAccuracy').textContent = accuracy + '%';
    $('finalBest').textContent = state.roundScores.length ? Math.max.apply(null, state.roundScores.map(function (x) { return x.points; })) : 0;
    $('finalRounds').textContent = state.roundScores.length + ' / ' + state.totalRounds;
    updateCatalogStats();
    setView('finishView');
  }

  function openModal(id) { $(id).classList.add('open'); }
  function closeModal(id) { $(id).classList.remove('open'); }
  function openMap() {
    if (!state.current) return;
    openModal('mapModal');
    var item = state.current;
    var lat = Number(item.lat) || 55.7558;
    var lon = Number(item.lon) || 37.6173;
    setTimeout(function () {
      if (!window.L) { $('map').innerHTML = '<div style="padding:25px;color:#182016">Карта не загрузилась. Координаты: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '</div>'; return; }
      if (!state.map) {
        state.map = L.map('map', { scrollWheelZoom: false }).setView([lat, lon], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(state.map);
      } else {
        state.map.setView([lat, lon], 12);
      }
      if (state.mapMarker) state.map.removeLayer(state.mapMarker);
      state.mapMarker = L.marker([lat, lon]).addTo(state.map).bindPopup('<b>' + escapeHtml(item.title) + '</b><br>' + escapeHtml(item.city + ' · ' + (item.district || item.region))).openPopup();
      state.map.invalidateSize();
    }, 130);
  }
  function downloadFile(name, content) {
    var blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a'); link.href = url; link.download = name; link.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function templateRecord() {
    return [{ id: 'listing-001', title: '2-комнатная квартира, 54 м²', city: 'Казань', region: 'Республика Татарстан', district: 'Ново-Савиновский район', price: 12500000, area: 54, rooms: '2 комнаты', floor: 7, buildingFloors: 16, year: 2018, material: 'Монолит', kind: 'apartment', lat: 55.8304, lon: 49.0661, description: 'Описание объекта и особенности ремонта.', images: ['https://example.com/photo-1.jpg'], source: 'Cian', sourceUrl: 'https://www.cian.ru/' }];
  }
  function validateListing(item, index) {
    if (!item || typeof item !== 'object') return 'Строка ' + (index + 1) + ': ожидался объект.';
    var price = parsePrice(item.price);
    var area = Number(item.area);
    if (!item.title || !item.city || !price || !area || !Array.isArray(item.images) || !item.images.length) return 'Строка ' + (index + 1) + ': нужны title, city, price, area и непустой images.';
    if (!item.id) item.id = 'import-' + Date.now() + '-' + index;
    item.price = price; item.area = area;
    item.kind = item.kind === 'house' ? 'house' : 'apartment';
    item.isDemo = false;
    return '';
  }
  function importCatalog(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed)) throw new Error('В корне JSON должен быть массив объявлений.');
        for (var i = 0; i < parsed.length; i++) {
          var error = validateListing(parsed[i], i);
          if (error) throw new Error(error);
        }
        state.listings = parsed;
        state.customImported = true;
        try { localStorage.setItem('gtp-custom-catalog', JSON.stringify(parsed)); }
        catch (storageError) { toast('Каталог большой: он загружен, но не сохранён в браузере.'); }
        updateCatalogStats();
        $('importMessage').textContent = 'Загружено объектов: ' + parsed.length + '. Они доступны в этом браузере.';
        toast('Каталог успешно импортирован');
      } catch (error) {
        $('importMessage').textContent = 'Ошибка: ' + error.message;
        $('importMessage').style.color = '#ef927a';
      }
      $('catalogFile').value = '';
    };
    reader.onerror = function () { $('importMessage').textContent = 'Не удалось прочитать файл.'; };
    reader.readAsText(file, 'utf-8');
  }
  function openChat() {
    var channel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
    var token = String($('twitchToken').value || '').trim().replace(/^oauth:/i, '');
    if (!channel) { $('chatMessage').textContent = 'Укажи название Twitch-канала.'; return; }
    if (!token) { $('chatMessage').textContent = 'Добавь User Access Token с разрешением chat:read.'; return; }
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.chatChannel = channel; state.chatToken = token;
    $('chatMessage').textContent = 'Подключение к #' + channel + '…';
    try {
      var socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
      state.socket = socket;
      socket.onopen = function () {
        socket.send('PASS oauth:' + token + '\r\n');
        socket.send('NICK ' + channel + '\r\n');
        socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
        socket.send('JOIN #' + channel + '\r\n');
      };
      socket.onmessage = function (event) {
        String(event.data).split('\r\n').forEach(function (line) {
          if (!line) return;
          if (line.indexOf('PING') === 0) { socket.send('PONG :tmi.twitch.tv\r\n'); return; }
          if (line.indexOf(' 001 ') > -1) {
            state.chatConnected = true;
            if (state.twitchEnabled && state.current && !state.revealed && state.timer > 0) startTimer();
            $('chatMessage').textContent = 'Подключено к #' + channel + '. Чат слушается.';
            $('chatConnection').textContent = '● #' + channel + ' · онлайн';
            $('chatConnection').classList.add('connected');
            toast('Twitch-чат подключён');
          }
          var match = line.match(/:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/);
          if (match) receiveChatAnswer(match[1], match[2]);
          if (line.indexOf(' NOTICE ') > -1 && /Login authentication failed|Improperly formatted auth|Login unsuccessful/i.test(line)) {
            $('chatMessage').textContent = 'Twitch отклонил токен. Проверь его и разрешение chat:read.';
          }
        });
      };
      socket.onerror = function () { $('chatMessage').textContent = 'Ошибка подключения Twitch. Проверь соединение и токен.'; };
      socket.onclose = function () {
        state.chatConnected = false;
        $('chatConnection').textContent = 'Не подключён';
        $('chatConnection').classList.remove('connected');
      };
    } catch (error) { $('chatMessage').textContent = 'Не удалось открыть соединение: ' + error.message; }
  }
  function disconnectChat() {
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.socket = null; state.chatConnected = false; state.chatToken = '';
    $('chatConnection').textContent = 'Не подключён';
    $('chatConnection').classList.remove('connected');
  }
  function setupControls() {
    $('playButton').addEventListener('click', startGame);
    $('backHome').addEventListener('click', function () { clearInterval(state.timerId); setView('homeView'); });
    $('brandHome').addEventListener('click', function (e) { e.preventDefault(); clearInterval(state.timerId); setView('homeView'); });
    $('playAgain').addEventListener('click', startGame);
    $('finishHome').addEventListener('click', function () { setView('homeView'); });
    $('nextRound').addEventListener('click', nextRound);
    $('photoPrev').addEventListener('click', function () { movePhoto(-1); });
    $('photoNext').addEventListener('click', function () { movePhoto(1); });
    $('thumbRow').addEventListener('click', function (event) { var button = event.target.closest('[data-photo]'); if (button) { state.photo = Number(button.dataset.photo); renderPhotoThumbs(); } });
    $('guessForm').addEventListener('submit', function (event) { event.preventDefault(); var ok = submitGuess($('guessInput').value, false); if (!ok) toast('Введи цену: например, 12,5 млн или 12500000'); });
    document.querySelectorAll('.quick-values button').forEach(function (button) { button.addEventListener('click', function () { $('guessInput').value = formatCompact(Number(button.dataset.value)); }); });
    $('lowerButton').addEventListener('click', function () { submitCompare(false); });
    $('higherButton').addEventListener('click', function () { submitCompare(true); });
    $('mapOpen').addEventListener('click', openMap);
    document.querySelectorAll('[data-close]').forEach(function (button) { button.addEventListener('click', function () { closeModal(button.dataset.close); }); });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) { backdrop.addEventListener('click', function (event) { if (event.target === backdrop) backdrop.classList.remove('open'); }); });
    $('importOpen').addEventListener('click', function () { openModal('importModal'); });
    $('importOpenSecondary').addEventListener('click', function () { openModal('importModal'); });
    $('catalogFile').addEventListener('change', function (event) { if (event.target.files && event.target.files[0]) importCatalog(event.target.files[0]); });
    $('downloadTemplate').addEventListener('click', function () { downloadFile('guess-the-price-template.json', JSON.stringify(templateRecord(), null, 2)); });
    $('resetCatalog').addEventListener('click', function () { localStorage.removeItem('gtp-custom-catalog'); state.listings = state.demoListings.slice(); state.customImported = false; updateCatalogStats(); $('importMessage').textContent = 'Демо-каталог восстановлен.'; toast('Демо-каталог восстановлен'); });
    $('profileButton').addEventListener('click', function () { $('playerNameInput').value = state.player; $('twitchChannel').value = state.chatChannel; openModal('profileModal'); });
    $('saveProfile').addEventListener('click', function () {
      state.player = String($('playerNameInput').value || 'Игрок').trim().slice(0, 24) || 'Игрок';
      state.chatChannel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
      state.timer = Number(document.querySelector('#timerSelect button.selected').dataset.seconds);
      localStorage.setItem('gtp-player', state.player); $('profileName').textContent = state.player;
      $('profileModal').classList.remove('open'); toast('Настройки сохранены');
    });
    $('connectChat').addEventListener('click', openChat);
    document.querySelectorAll('#modeSelect button').forEach(function (button) { button.addEventListener('click', function () { state.mode = button.dataset.mode; selectButton('#modeSelect', button); }); });
    document.querySelectorAll('#kindSelect button').forEach(function (button) { button.addEventListener('click', function () { state.kind = button.dataset.kind; selectButton('#kindSelect', button); }); });
    document.querySelectorAll('#regionSelect button').forEach(function (button) { button.addEventListener('click', function () { state.region = button.dataset.region; selectButton('#regionSelect', button); }); });
    document.querySelectorAll('#timerSelect button').forEach(function (button) { button.addEventListener('click', function () { selectButton('#timerSelect', button); state.timer = Number(button.dataset.seconds); }); });
    $('twitchMode').addEventListener('change', function () { if (this.checked) openModal('profileModal'); });
    $('guessInput').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); $('guessForm').requestSubmit(); } });
  }
  function selectButton(selector, selected) {
    document.querySelectorAll(selector + ' button').forEach(function (button) { button.classList.toggle('selected', button === selected); });
  }
  async function loadCatalog() {
    var local = localStorage.getItem('gtp-custom-catalog');
    if (local) {
      try { state.listings = JSON.parse(local); state.customImported = true; return; } catch (e) { localStorage.removeItem('gtp-custom-catalog'); }
    }
    try {
      var response = await fetch('./data/listings.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('Не удалось загрузить каталог');
      state.demoListings = await response.json();
      state.listings = state.demoListings.slice();
    } catch (error) {
      state.listings = [];
      $('demoNote').textContent = 'Каталог не загрузился. Проверь, что data/listings.json опубликован вместе с сайтом.';
      toast('Не удалось загрузить объявления');
    }
    updateCatalogStats();
  }
  async function init() {
    $('profileName').textContent = state.player;
    setupControls();
    await loadCatalog();
    updateCatalogStats();
    var saved = Number(localStorage.getItem('gtp-best') || 0);
    state.best = saved;
    $('bestScore').textContent = saved;
  }
  window.addEventListener('beforeunload', disconnectChat);
  init();
})(); : currency === 'GEL' ? '₾' : '₽';
  }
  function renderCurrencyTools(item) {
    var usd = item.currency === 'USD';
    $('inputCurrency').textContent = currencySymbol(item.currency);
    $('guessInput').placeholder = usd ? 'Например, 75 000' : (item.currency === 'GEL' ? 'Например, 180 000' : 'Например, 12,5 млн');
    var values = usd ? [[25000,'$25k'],[50000,'$50k'],[100000,'$100k'],[250000,'$250k']] :
      (item.currency === 'GEL' ? [[50000,'50k ₾'],[100000,'100k ₾'],[200000,'200k ₾'],[500000,'500k ₾']] :
      [[5000000,'5 млн'],[10000000,'10 млн'],[20000000,'20 млн'],[50000000,'50 млн']]);
    document.querySelectorAll('.quick-values button').forEach(function(button,index) {
      button.dataset.value = values[index][0];
      button.textContent = values[index][1];
    });
  }
  function formatCompact(value) {
    if (value >= 1000000000) return (value / 1000000000).toFixed(value % 1000000000 === 0 ? 0 : 1).replace('.', ',') + ' млрд';
    if (value >= 1000000) return (value / 1000000).toFixed(value % 1000000 === 0 ? 0 : 1).replace('.', ',') + ' млн';
    if (value >= 1000) return (value / 1000).toFixed(value % 1000 === 0 ? 0 : 1).replace('.', ',') + ' тыс.';
    return String(Math.round(value));
  }
  function parsePrice(raw) {
    if (typeof raw === 'number') return raw > 0 ? raw : null;
    var text = String(raw || '').toLowerCase().trim().replace(/\u00a0/g, '').replace(/\s+/g, '').replace(/₽|руб\.?/g, '').replace(',', '.');
    if (!text) return null;
    var match = text.match(/^(\d+(?:\.\d+)?)(.*)$/);
    if (!match) return null;
    var number = Number(match[1]);
    var suffix = match[2];
    if (/млрд|миллиард|лярд|б\b/.test(suffix)) number *= 1000000000;
    else if (/млн|миллион|лям/.test(suffix)) number *= 1000000;
    else if (/тыс|тысяч|тыщ|тыс\.|к$|k$/.test(suffix)) number *= 1000;
    else if (suffix && !/^(?:р|руб|рублей)?$/.test(suffix)) return null;
    return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
  }
  function scoreFor(guess, price) {
    var error = Math.abs(guess - price) / price;
    return Math.max(0, Math.min(1000, Math.round(1000 / (1 + error * 1.25))));
  }
  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function toast(message) {
    $('toast').textContent = message;
    $('toast').classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { $('toast').classList.remove('show'); }, 2800);
  }
  function setView(name) {
    ['homeView', 'gameView', 'finishView'].forEach(function (id) { $(id).classList.toggle('active', id === name); });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function getFilteredListings() {
    return state.listings.filter(function (item) {
      var kindOk = state.kind === 'all' || (state.kind === 'apartment' ? item.kind !== 'house' : item.kind === 'house');
      var city = String(item.city || '').toLowerCase();
      var isMoscow = city === 'москва' || city.indexOf('москва') === 0 || item.isMoscow === true;
      var regionOk = state.region === 'all' || (state.region === 'moscow' ? isMoscow : !isMoscow);
      return kindOk && regionOk && Number(item.price) > 0 && Array.isArray(item.images) && item.images.length > 0;
    });
  }
  function updateCatalogStats() {
    var count = state.listings.length;
    $('catalogCount').textContent = count + ' объектов';
    $('statListings').textContent = count;
    $('footerCatalog').textContent = 'КАТАЛОГ · ' + count;
    $('bestScore').textContent = state.best;
    $('demoNote').textContent = state.customImported ? 'Импортированный каталог активен в этом браузере. Цены не публикуются до ответа.' : 'Тестовый каталог: примеры объектов для проверки игры. Импортируй реальные объявления в JSON.';
  }
  function chooseRandom(exclude) {
    var filtered = getFilteredListings().filter(function (item) { return exclude.indexOf(item.id) === -1; });
    if (!filtered.length) return null;
    return filtered[Math.floor(Math.random() * filtered.length)];
  }
  function startGame() {
    var pool = getFilteredListings();
    if (pool.length < 2) { toast('В этой подборке недостаточно объявлений. Выбери другие фильтры.'); return; }
    state.round = 0; state.score = 0; state.roundScores = []; state.used = []; state.spectatorScores = new Map();
    state.twitchEnabled = $('twitchMode').checked;
    if (state.twitchEnabled) {
      $('spectatorPanel').classList.remove('hidden');
      if (!state.chatConnected) openModal('profileModal');
    } else {
      $('spectatorPanel').classList.add('hidden');
    }
    setView('gameView');
    nextRound();
  }
  function nextRound() {
    clearInterval(state.timerId);
    if (state.round >= state.totalRounds) { finishGame(); return; }
    var item = chooseRandom(state.used);
    if (!item) { finishGame(); return; }
    state.current = item; state.used.push(item.id); state.round += 1;
    state.photo = 0; state.revealed = false; state.spectatorAnswers = new Map(); state.chatAccepting = state.twitchEnabled; state.spectatorsScored = false;
    state.remaining = state.timer;
    $('roundLabel').textContent = 'РАУНД ' + String(state.round).padStart(2, '0') + ' / ' + String(state.totalRounds).padStart(2, '0');
    $('progressBar').style.width = (state.round / state.totalRounds * 100) + '%';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.toggle('hidden', state.mode !== 'guess');
    $('compareCard').classList.toggle('hidden', state.mode !== 'compare');
    $('revealCard').classList.add('hidden');
    $('guessInput').value = '';
    $('guessInput').disabled = false;
    renderListing(item);
    if (state.mode === 'compare') setupCompare(item);
    if (state.twitchEnabled) {
      $('spectatorResults').classList.add('hidden');
      $('spectatorNames').textContent = 'Ожидаем ответы в чате…';
      $('spectatorCount').textContent = '0';
      $('timerValue').textContent = state.timer ? state.timer : '∞';
      if (state.chatConnected && state.timer > 0) startTimer();
      else if (state.chatConnected) $('timerValue').textContent = '∞';
    }
  }
  function renderListing(item) {
    var pictures = item.images || [];
    $('listingPhoto').src = pictures[0] || '';
    $('listingPhoto').alt = item.title || 'Объект недвижимости';
    $('photoIndex').textContent = '01 / ' + String(pictures.length).padStart(2, '0');
    $('photoLabel').textContent = item.isDemo ? 'ТЕСТОВЫЙ ОБЪЕКТ · ДЕМО' : 'ОБЪЯВЛЕНИЕ · ' + String(item.source || 'ИСТОЧНИК').toUpperCase();
    $('thumbRow').innerHTML = pictures.map(function (url, index) {
      return '<button class="thumb ' + (index === 0 ? 'selected' : '') + '" data-photo="' + index + '" aria-label="Фото ' + (index + 1) + '"><img src="' + escapeHtml(url) + '" alt=""></button>';
    }).join('');
    $('listingTitle').textContent = item.title;
    $('listingDescription').textContent = item.description || 'Информация об объекте недвижимости.';
    $('listingKind').textContent = item.kind === 'house' ? 'ЧАСТНЫЙ ДОМ' : 'КВАРТИРА';
    $('propertyTitle').textContent = (item.rooms || (item.kind === 'house' ? 'Дом' : 'Квартира')) + ', ' + String(item.area).replace('.', ',') + ' м²';
    $('propertyLocation').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ');
    $('sourceBadge').textContent = item.isDemo ? 'DEMO' : String(item.source || 'ИСТОЧНИК').toUpperCase();
    var facts = [
      ['ПЛОЩАДЬ', String(item.area).replace('.', ',') + ' м²'],
      ['КОМНАТЫ', item.rooms || (item.kind === 'house' ? 'Дом' : '—')],
      ['ЭТАЖ', item.floor ? item.floor + ' из ' + (item.buildingFloors || '—') : (item.kind === 'house' ? '—' : '—')],
      ['ГОД ПОСТРОЙКИ', item.year || '—'],
      ['МАТЕРИАЛ', item.material || '—'],
      ['ТИП ОБЪЕКТА', item.kind === 'house' ? 'Дом' : 'Квартира']
    ];
    $('propertyFacts').innerHTML = facts.map(function (fact) { return '<div class="fact"><span>' + escapeHtml(fact[0]) + '</span><b>' + escapeHtml(fact[1]) + '</b></div>'; }).join('');
    $('mapCaption').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ') || 'Расположение объекта';
    $('sourceLink').href = item.sourceUrl || portalSearchUrl(item);
    $('sourceLink').textContent = item.sourceUrl ? 'Открыть оригинал объявления ↗' : 'Найти похожие объявления ↗';
    $('sourceLink').classList.remove('disabled-link');
    renderPhotoThumbs();
  }
  function portalSearchUrl(item) {
    var q = encodeURIComponent((item.city || '') + ' ' + (item.rooms || '') + ' ' + (item.area || '') + ' м2 продажа');
    return 'https://www.cian.ru/cat.php?deal_type=sale&engine_version=2&region=1&query=' + q;
  }
  function renderPhotoThumbs() {
    var pictures = state.current.images || [];
    $('photoIndex').textContent = String(state.photo + 1).padStart(2, '0') + ' / ' + String(pictures.length).padStart(2, '0');
    $('listingPhoto').src = pictures[state.photo] || pictures[0] || '';
    Array.prototype.forEach.call(document.querySelectorAll('.thumb'), function (button) {
      button.classList.toggle('selected', Number(button.dataset.photo) === state.photo);
    });
  }
  function movePhoto(direction) {
    var length = (state.current.images || []).length;
    if (!length) return;
    state.photo = (state.photo + direction + length) % length;
    renderPhotoThumbs();
  }
  function setupCompare(current) {
    var candidate = chooseRandom(state.used);
    if (!candidate) { candidate = state.listings.filter(function (x) { return x.id !== current.id; })[0]; }
    state.compare = candidate;
    $('compareTarget').innerHTML = '<img src="' + escapeHtml(candidate.images[0]) + '" alt=""><span><b>' + escapeHtml(candidate.title) + '</b><small>' + escapeHtml(candidate.city + ' · ' + formatCompact(candidate.area)) + ' м² · ' + escapeHtml(formatMoney(candidate.price)) + '</small></span>';
    $('lowerButton').disabled = false; $('higherButton').disabled = false;
  }
  function submitGuess(value, fromChat) {
    if (state.revealed || !state.current) return false;
    var guess = parsePrice(value);
    if (!guess) return false;
    state.revealed = true; state.chatAccepting = false;
    clearInterval(state.timerId);
    var points = scoreFor(guess, Number(state.current.price));
    var error = Math.abs(guess - Number(state.current.price)) / Number(state.current.price) * 100;
    state.score += points; state.roundScores.push({ points: points, error: error, guess: guess, price: Number(state.current.price) });
    $('guessInput').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price);
    $('yourAnswer').textContent = formatMoney(guess);
    $('errorPercent').textContent = Math.round(error) + '%';
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = error < 5 ? 'ПОЧТИ ИДЕАЛЬНО' : error < 20 ? 'ОЧЕНЬ БЛИЗКО' : error < 50 ? 'НЕПЛОХАЯ ОЦЕНКА' : error < 100 ? 'ЕСТЬ КУДА РАСТИ' : 'ПОКА ДАЛЕКО';
    $('resultMark').textContent = error < 20 ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('guessCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
    return true;
  }
  function submitCompare(isHigher) {
    if (state.revealed || !state.current || !state.compare) return;
    state.revealed = true; state.chatAccepting = false;
    var actualHigher = Number(state.current.price) > Number(state.compare.price);
    var correct = actualHigher === isHigher;
    var points = correct ? 1000 : 0;
    state.score += points;
    state.roundScores.push({ points: points, error: correct ? 0 : 100, guess: null, price: Number(state.current.price) });
    $('lowerButton').disabled = true; $('higherButton').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price);
    $('yourAnswer').textContent = isHigher ? 'ДОРОЖЕ' : 'ДЕШЕВЛЕ';
    $('errorPercent').textContent = correct ? 'Верно' : 'Неверно · ' + (actualHigher ? 'дороже' : 'дешевле');
    $('roundPoints').textContent = '+' + points;
    $('revealStatus').textContent = correct ? 'ТАК И ЕСТЬ!' : 'НЕ УГАДАЛИ';
    $('resultMark').textContent = correct ? '✦' : '↗';
    $('scoreValue').textContent = String(state.score).padStart(4, '0');
    $('compareCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    if (state.twitchEnabled) revealSpectatorResults();
  }
  function startTimer() {
    clearInterval(state.timerId);
    state.remaining = state.timer; state.chatAccepting = true;
    $('timerValue').textContent = state.remaining;
    state.timerId = setInterval(function () {
      state.remaining -= 1;
      $('timerValue').textContent = state.remaining;
      if (state.remaining <= 0) {
        clearInterval(state.timerId); state.chatAccepting = false;
        $('timerValue').textContent = '0';
        if (!state.revealed) {
          state.revealed = true;
          $('guessCard').classList.add('hidden');
          $('compareCard').classList.add('hidden');
          $('realPrice').textContent = formatMoney(state.current.price);
          $('yourAnswer').textContent = 'Ответы зрителей';
          $('errorPercent').textContent = 'Время вышло';
          $('roundPoints').textContent = '—';
          $('revealStatus').textContent = 'ВРЕМЯ ВЫШЛО';
          $('resultMark').textContent = '✦';
          $('revealCard').classList.remove('hidden');
        }
        revealSpectatorResults();
      }
    }, 1000);
  }
  function receiveChatAnswer(nickname, message) {
    if (!state.twitchEnabled || !state.chatAccepting || state.revealed || !state.current) return;
    var entry;
    if (state.mode === 'compare') {
      var answer = String(message || '').toLowerCase().trim();
      if (/^(дороже|выше|больше|>)$/.test(answer)) entry = { name: nickname, isHigher: true };
      else if (/^(дешевле|ниже|меньше|<)$/.test(answer)) entry = { name: nickname, isHigher: false };
      else return;
    } else {
      var guess = parsePrice(message);
      if (!guess || guess < 100000 || guess > 100000000000) return;
      entry = { name: nickname, guess: guess };
    }
    state.spectatorAnswers.set(nickname.toLowerCase(), entry);
    $('spectatorCount').textContent = state.spectatorAnswers.size;
    $('spectatorNames').textContent = Array.from(state.spectatorAnswers.values()).map(function (x) { return x.name; }).slice(-8).join(', ') || 'Ожидаем ответы в чате…';
  }
  function revealSpectatorResults() {
    if (!state.twitchEnabled || state.spectatorsScored) return;
    state.chatAccepting = false;
    state.spectatorsScored = true;
    Array.from(state.spectatorAnswers.values()).forEach(function (entry) {
      var points;
      if (state.mode === 'guess') points = scoreFor(entry.guess, Number(state.current.price));
      else {
        var actualHigher = Number(state.current.price) > Number(state.compare.price);
        points = entry.isHigher === actualHigher ? 1000 : 0;
      }
      var key = entry.name.toLowerCase();
      var previous = state.spectatorScores.get(key) || { name: entry.name, score: 0, rounds: 0 };
      previous.score += points;
      previous.rounds += 1;
      previous.lastPoints = points;
      previous.lastAnswer = state.mode === 'guess' ? formatCompact(entry.guess) : (entry.isHigher ? 'дороже' : 'дешевле');
      state.spectatorScores.set(key, previous);
    });
    var leaderboard = Array.from(state.spectatorScores.values()).sort(function (a, b) { return b.score - a.score; });
    $('spectatorResults').innerHTML = leaderboard.length ? leaderboard.slice(0, 10).map(function (entry, index) {
      return '<div class="spectator-result-row"><span>' + (index + 1) + '. ' + escapeHtml(entry.name) + ' · ' + escapeHtml(entry.lastAnswer || '') + '</span><b>' + entry.score + ' очк.</b></div>';
    }).join('') : '<div class="spectator-result-row"><span>Ответов за этот раунд нет</span><b>—</b></div>';
    $('spectatorResults').classList.remove('hidden');
  }
  function finishGame() {
    clearInterval(state.timerId);
    var score = state.score;
    if (score > state.best) { state.best = score; localStorage.setItem('gtp-best', String(score)); }
    var accuracy = state.roundScores.length ? Math.max(0, Math.round(state.roundScores.reduce(function (a, x) { return a + (100 - x.error); }, 0) / state.roundScores.length)) : 0;
    $('finalScore').textContent = score.toLocaleString('ru-RU');
    $('finalAccuracy').textContent = accuracy + '%';
    $('finalBest').textContent = state.roundScores.length ? Math.max.apply(null, state.roundScores.map(function (x) { return x.points; })) : 0;
    $('finalRounds').textContent = state.roundScores.length + ' / ' + state.totalRounds;
    updateCatalogStats();
    setView('finishView');
  }

  function openModal(id) { $(id).classList.add('open'); }
  function closeModal(id) { $(id).classList.remove('open'); }
  function openMap() {
    if (!state.current) return;
    openModal('mapModal');
    var item = state.current;
    var lat = Number(item.lat) || 55.7558;
    var lon = Number(item.lon) || 37.6173;
    setTimeout(function () {
      if (!window.L) { $('map').innerHTML = '<div style="padding:25px;color:#182016">Карта не загрузилась. Координаты: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '</div>'; return; }
      if (!state.map) {
        state.map = L.map('map', { scrollWheelZoom: false }).setView([lat, lon], 12);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(state.map);
      } else {
        state.map.setView([lat, lon], 12);
      }
      if (state.mapMarker) state.map.removeLayer(state.mapMarker);
      state.mapMarker = L.marker([lat, lon]).addTo(state.map).bindPopup('<b>' + escapeHtml(item.title) + '</b><br>' + escapeHtml(item.city + ' · ' + (item.district || item.region))).openPopup();
      state.map.invalidateSize();
    }, 130);
  }
  function downloadFile(name, content) {
    var blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a'); link.href = url; link.download = name; link.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function templateRecord() {
    return [{ id: 'listing-001', title: '2-комнатная квартира, 54 м²', city: 'Казань', region: 'Республика Татарстан', district: 'Ново-Савиновский район', price: 12500000, area: 54, rooms: '2 комнаты', floor: 7, buildingFloors: 16, year: 2018, material: 'Монолит', kind: 'apartment', lat: 55.8304, lon: 49.0661, description: 'Описание объекта и особенности ремонта.', images: ['https://example.com/photo-1.jpg'], source: 'Cian', sourceUrl: 'https://www.cian.ru/' }];
  }
  function validateListing(item, index) {
    if (!item || typeof item !== 'object') return 'Строка ' + (index + 1) + ': ожидался объект.';
    var price = parsePrice(item.price);
    var area = Number(item.area);
    if (!item.title || !item.city || !price || !area || !Array.isArray(item.images) || !item.images.length) return 'Строка ' + (index + 1) + ': нужны title, city, price, area и непустой images.';
    if (!item.id) item.id = 'import-' + Date.now() + '-' + index;
    item.price = price; item.area = area;
    item.kind = item.kind === 'house' ? 'house' : 'apartment';
    item.isDemo = false;
    return '';
  }
  function importCatalog(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        if (!Array.isArray(parsed)) throw new Error('В корне JSON должен быть массив объявлений.');
        for (var i = 0; i < parsed.length; i++) {
          var error = validateListing(parsed[i], i);
          if (error) throw new Error(error);
        }
        state.listings = parsed;
        state.customImported = true;
        try { localStorage.setItem('gtp-custom-catalog', JSON.stringify(parsed)); }
        catch (storageError) { toast('Каталог большой: он загружен, но не сохранён в браузере.'); }
        updateCatalogStats();
        $('importMessage').textContent = 'Загружено объектов: ' + parsed.length + '. Они доступны в этом браузере.';
        toast('Каталог успешно импортирован');
      } catch (error) {
        $('importMessage').textContent = 'Ошибка: ' + error.message;
        $('importMessage').style.color = '#ef927a';
      }
      $('catalogFile').value = '';
    };
    reader.onerror = function () { $('importMessage').textContent = 'Не удалось прочитать файл.'; };
    reader.readAsText(file, 'utf-8');
  }
  function openChat() {
    var channel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
    var token = String($('twitchToken').value || '').trim().replace(/^oauth:/i, '');
    if (!channel) { $('chatMessage').textContent = 'Укажи название Twitch-канала.'; return; }
    if (!token) { $('chatMessage').textContent = 'Добавь User Access Token с разрешением chat:read.'; return; }
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.chatChannel = channel; state.chatToken = token;
    $('chatMessage').textContent = 'Подключение к #' + channel + '…';
    try {
      var socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
      state.socket = socket;
      socket.onopen = function () {
        socket.send('PASS oauth:' + token + '\r\n');
        socket.send('NICK ' + channel + '\r\n');
        socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
        socket.send('JOIN #' + channel + '\r\n');
      };
      socket.onmessage = function (event) {
        String(event.data).split('\r\n').forEach(function (line) {
          if (!line) return;
          if (line.indexOf('PING') === 0) { socket.send('PONG :tmi.twitch.tv\r\n'); return; }
          if (line.indexOf(' 001 ') > -1) {
            state.chatConnected = true;
            if (state.twitchEnabled && state.current && !state.revealed && state.timer > 0) startTimer();
            $('chatMessage').textContent = 'Подключено к #' + channel + '. Чат слушается.';
            $('chatConnection').textContent = '● #' + channel + ' · онлайн';
            $('chatConnection').classList.add('connected');
            toast('Twitch-чат подключён');
          }
          var match = line.match(/:([^!]+)![^ ]+ PRIVMSG #[^ ]+ :(.*)$/);
          if (match) receiveChatAnswer(match[1], match[2]);
          if (line.indexOf(' NOTICE ') > -1 && /Login authentication failed|Improperly formatted auth|Login unsuccessful/i.test(line)) {
            $('chatMessage').textContent = 'Twitch отклонил токен. Проверь его и разрешение chat:read.';
          }
        });
      };
      socket.onerror = function () { $('chatMessage').textContent = 'Ошибка подключения Twitch. Проверь соединение и токен.'; };
      socket.onclose = function () {
        state.chatConnected = false;
        $('chatConnection').textContent = 'Не подключён';
        $('chatConnection').classList.remove('connected');
      };
    } catch (error) { $('chatMessage').textContent = 'Не удалось открыть соединение: ' + error.message; }
  }
  function disconnectChat() {
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.socket = null; state.chatConnected = false; state.chatToken = '';
    $('chatConnection').textContent = 'Не подключён';
    $('chatConnection').classList.remove('connected');
  }
  function setupControls() {
    $('playButton').addEventListener('click', startGame);
    $('backHome').addEventListener('click', function () { clearInterval(state.timerId); setView('homeView'); });
    $('brandHome').addEventListener('click', function (e) { e.preventDefault(); clearInterval(state.timerId); setView('homeView'); });
    $('playAgain').addEventListener('click', startGame);
    $('finishHome').addEventListener('click', function () { setView('homeView'); });
    $('nextRound').addEventListener('click', nextRound);
    $('photoPrev').addEventListener('click', function () { movePhoto(-1); });
    $('photoNext').addEventListener('click', function () { movePhoto(1); });
    $('thumbRow').addEventListener('click', function (event) { var button = event.target.closest('[data-photo]'); if (button) { state.photo = Number(button.dataset.photo); renderPhotoThumbs(); } });
    $('guessForm').addEventListener('submit', function (event) { event.preventDefault(); var ok = submitGuess($('guessInput').value, false); if (!ok) toast('Введи цену: например, 12,5 млн или 12500000'); });
    document.querySelectorAll('.quick-values button').forEach(function (button) { button.addEventListener('click', function () { $('guessInput').value = formatCompact(Number(button.dataset.value)); }); });
    $('lowerButton').addEventListener('click', function () { submitCompare(false); });
    $('higherButton').addEventListener('click', function () { submitCompare(true); });
    $('mapOpen').addEventListener('click', openMap);
    document.querySelectorAll('[data-close]').forEach(function (button) { button.addEventListener('click', function () { closeModal(button.dataset.close); }); });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) { backdrop.addEventListener('click', function (event) { if (event.target === backdrop) backdrop.classList.remove('open'); }); });
    $('importOpen').addEventListener('click', function () { openModal('importModal'); });
    $('importOpenSecondary').addEventListener('click', function () { openModal('importModal'); });
    $('catalogFile').addEventListener('change', function (event) { if (event.target.files && event.target.files[0]) importCatalog(event.target.files[0]); });
    $('downloadTemplate').addEventListener('click', function () { downloadFile('guess-the-price-template.json', JSON.stringify(templateRecord(), null, 2)); });
    $('resetCatalog').addEventListener('click', function () { localStorage.removeItem('gtp-custom-catalog'); state.listings = state.demoListings.slice(); state.customImported = false; updateCatalogStats(); $('importMessage').textContent = 'Демо-каталог восстановлен.'; toast('Демо-каталог восстановлен'); });
    $('profileButton').addEventListener('click', function () { $('playerNameInput').value = state.player; $('twitchChannel').value = state.chatChannel; openModal('profileModal'); });
    $('saveProfile').addEventListener('click', function () {
      state.player = String($('playerNameInput').value || 'Игрок').trim().slice(0, 24) || 'Игрок';
      state.chatChannel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
      state.timer = Number(document.querySelector('#timerSelect button.selected').dataset.seconds);
      localStorage.setItem('gtp-player', state.player); $('profileName').textContent = state.player;
      $('profileModal').classList.remove('open'); toast('Настройки сохранены');
    });
    $('connectChat').addEventListener('click', openChat);
    document.querySelectorAll('#modeSelect button').forEach(function (button) { button.addEventListener('click', function () { state.mode = button.dataset.mode; selectButton('#modeSelect', button); }); });
    document.querySelectorAll('#kindSelect button').forEach(function (button) { button.addEventListener('click', function () { state.kind = button.dataset.kind; selectButton('#kindSelect', button); }); });
    document.querySelectorAll('#regionSelect button').forEach(function (button) { button.addEventListener('click', function () { state.region = button.dataset.region; selectButton('#regionSelect', button); }); });
    document.querySelectorAll('#timerSelect button').forEach(function (button) { button.addEventListener('click', function () { selectButton('#timerSelect', button); state.timer = Number(button.dataset.seconds); }); });
    $('twitchMode').addEventListener('change', function () { if (this.checked) openModal('profileModal'); });
    $('guessInput').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); $('guessForm').requestSubmit(); } });
  }
  function selectButton(selector, selected) {
    document.querySelectorAll(selector + ' button').forEach(function (button) { button.classList.toggle('selected', button === selected); });
  }
  async function loadCatalog() {
    var local = localStorage.getItem('gtp-custom-catalog');
    if (local) {
      try { state.listings = JSON.parse(local); state.customImported = true; return; } catch (e) { localStorage.removeItem('gtp-custom-catalog'); }
    }
    try {
      var response = await fetch('./data/listings.json', { cache: 'no-store' });
      if (!response.ok) throw new Error('Не удалось загрузить каталог');
      state.demoListings = await response.json();
      state.listings = state.demoListings.slice();
    } catch (error) {
      state.listings = [];
      $('demoNote').textContent = 'Каталог не загрузился. Проверь, что data/listings.json опубликован вместе с сайтом.';
      toast('Не удалось загрузить объявления');
    }
    updateCatalogStats();
  }
  async function init() {
    $('profileName').textContent = state.player;
    setupControls();
    await loadCatalog();
    updateCatalogStats();
    var saved = Number(localStorage.getItem('gtp-best') || 0);
    state.best = saved;
    $('bestScore').textContent = saved;
  }
  window.addEventListener('beforeunload', disconnectChat);
  init();
})();