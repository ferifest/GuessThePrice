/* Guess The Price — client-side game */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var catalog = window.GTPCatalog;
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  var state = {
    listings: [], defaultListings: [], mode: 'guess', kind: 'all', geo: {}, photosOnly: false, withoutMoscow: false, source: '', ready: false, catalogError: false, deck: [],
    round: 0, totalRounds: 5, score: 0, roundScores: [], current: null,
    compare: null, photo: 0, comparePhotos: { left: 0, right: 0 }, compareResult: null, revealed: false, best: Number(localStorage.getItem('gtp-best') || 0),
    player: localStorage.getItem('gtp-player') || 'Игрок', timer: 60, timerId: null,
    remaining: 60, twitchEnabled: false, socket: null, chatConnected: false,
    chatChannel: 'ferifest', spectatorAnswers: new Map(),
    spectatorScores: new Map(), chatAccepting: false, spectatorsScored: false, map: null, mapMarker: null, customImported: false
  };

  function formatMoney(value, currency) {
    var code = currency || (state.current && state.current.currency) || 'RUB';
    var amount = value;
    if (code === 'USD') return '$' + new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount);
    if (code === 'GEL') return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount) + ' ₾';
    return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount) + ' ₽';
  }
  function currencySymbol(currency) {
    return currency === 'USD' ? '$' : currency === 'GEL' ? '₾' : '₽';
  }
  function renderCurrencyTools(item) {
    var values = item.currency === 'USD'
      ? [[25000, '$25k'], [50000, '$50k'], [100000, '$100k'], [250000, '$250k']]
      : item.currency === 'GEL'
        ? [[50000, '50k ₾'], [100000, '100k ₾'], [200000, '200k ₾'], [500000, '500k ₾']]
        : [[5000000, '5 млн'], [10000000, '10 млн'], [20000000, '20 млн'], [50000000, '50 млн']];
    $('inputCurrency').textContent = currencySymbol(item.currency);
    $('guessInput').placeholder = item.currency === 'USD' ? 'Например, 75 000' : (item.currency === 'GEL' ? 'Например, 180 000' : 'Например, 12,5 млн');
    document.querySelectorAll('.quick-values button').forEach(function(button, index) {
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
  function parsePrice(raw, currency) {
    if (typeof raw === 'string' && currency) {
      var symbols = { USD: /[$]/, RUB: /₽|руб/i, GEL: /₾/ };
      if (Object.keys(symbols).some(function (code) { return code !== currency && symbols[code].test(raw); })) return null;
    }
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 && raw <= Number.MAX_SAFE_INTEGER ? raw : null;
    var text = String(raw || '').toLowerCase().trim().replace(/\u00a0/g, '').replace(/\s+/g, '').replace(/[$₾₽]|руб\.?/g, '').replace(/,(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
    if (!text) return null;
    var match = text.match(/^(\d+(?:\.\d+)?)(.*)$/);
    if (!match) return null;
    var number = Number(match[1]);
    var suffix = match[2];
    if (/млрд|миллиард|лярд|б\b/.test(suffix)) number *= 1000000000;
    else if (/млн|миллион|лям/.test(suffix)) number *= 1000000;
    else if (/тыс|тысяч|тыщ|тыс\.|к$|k$/.test(suffix)) number *= 1000;
    else if (suffix && !/^(?:р|руб|рублей)?$/.test(suffix)) return null;
    return Number.isFinite(number) && number > 0 && number <= Number.MAX_SAFE_INTEGER ? number : null;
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
    if (name !== 'gameView') { state.chatAccepting = false; clearInterval(state.timerId); }
    window.scrollTo(0, 0);
    if (name === 'finishView') $('finalScore').focus({ preventScroll: true });
  }
  function numberTo(id, value) {
    var el = $(id);
    if (el.dataset.count === String(value)) return;
    el.dataset.count = String(value);
    el.textContent = Number(value).toLocaleString('ru-RU');
    if (!reduced.matches && el.animate) {
      if (el.countAnimation) el.countAnimation.cancel();
      el.countAnimation = el.animate([{ opacity: .55, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 240, easing: 'ease-out' });
    }
  }
  function updateCatalogStats() {
    var sources = Array.from(new Set(state.listings.map(function (row) { return row.source; }))).sort();
    if (!sources.includes(state.source)) state.source = '';
    var base = catalog.base(state.listings, state);
    catalog.fields.forEach(function (field, index) {
      var el = $('geo-' + field);
      var scoped = catalog.selection(base, state.geo, index);
      var opts = catalog.options(catalog.selection(state.listings, state.geo, index), field);
      var counts = new Map(catalog.options(scoped, field).map(function (option) { return [option.value, option.count]; }));
      if (!opts.some(function (option) { return option.value === state.geo[field]; })) state.geo[field] = '';
      var any = ['Все страны', 'Все регионы', 'Все города', 'Все районы'][index];
      var options = [new Option(any + ' (' + scoped.length + ')', '')];
      opts.forEach(function (option) { options.push(new Option(option.name + ' (' + (counts.get(option.value) || 0) + ')', option.value)); });
      el.replaceChildren.apply(el, options);
      el.value = state.geo[field];
      el.disabled = !opts.length;
    });
    var sourceOptions = [new Option('Все источники', '')].concat(sources.map(function (source) { return new Option(source, source); }));
    $('sourceFilter').replaceChildren.apply($('sourceFilter'), sourceOptions);
    $('sourceFilter').value = state.source;
    var filtered = catalog.selection(base, state.geo);
    var photoCount = filtered.filter(catalog.hasPhotos).length;
    var playableCount = catalog.playable(filtered, state.mode).length;
    var rounds = Math.min(playableCount, state.mode === 'compare' ? 15 : 5);
    numberTo('statListings', filtered.length);
    numberTo('statCountries', new Set(filtered.map(function (row) { return row.country; })).size);
    numberTo('matchedCount', filtered.length);
    numberTo('filteredPhotoCount', photoCount);
    numberTo('playableCount', playableCount);
    numberTo('bestScore', state.best);
    $('playButton').disabled = !state.ready || !rounds;
    $('catalogCount').textContent = 'В подборке: ' + filtered.length;
    $('footerCatalog').textContent = 'В ПОДБОРКЕ · ' + filtered.length;
    $('roundPlan').textContent = rounds ? 'Раундов: ' + rounds + ' · до ' + (rounds * 1000).toLocaleString('ru-RU') + ' очков' : 'Нет раундов для этой подборки';
    $('filterCount').textContent = rounds ? 'Раундов в сессии: ' + rounds : (state.mode === 'compare' && filtered.length ? 'Нужны два объекта с разными ценами в одной валюте' : 'Нет подходящих объявлений');
    $('catalogStatus').textContent = state.catalogError ? 'Базовый каталог недоступен' : (state.customImported ? 'Локальный каталог' : 'Базовый каталог');
    $('catalogNote').textContent = state.catalogError && !state.customImported ? 'Не удалось загрузить data/listings.json. Запустите сайт через HTTP или загрузите свой каталог.' : 'В каталоге: ' + state.listings.length + ' · Цены — из объявлений, не сделок. Актуальность уточняйте в источнике.';
  }
  function startGame() {
    var filtered = catalog.selection(catalog.base(state.listings, state), state.geo);
    state.deck = catalog.deck(filtered, state.mode);
    if (!state.ready || !state.deck.length) return;
    state.round = 0; state.score = 0; state.roundScores = []; state.spectatorScores = new Map();
    state.totalRounds = state.deck.length;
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
    if (state.round > 0 && !state.revealed) return;
    clearInterval(state.timerId);
    if (state.round >= state.totalRounds) { finishGame(); return; }
    var round = state.deck[state.round];
    var item = round.item;
    state.current = item; state.round += 1;
    state.photo = 0; state.revealed = false; state.spectatorAnswers = new Map(); state.chatAccepting = state.twitchEnabled && state.chatConnected; state.spectatorsScored = false;
    state.remaining = state.timer;
    state.compare = null;
    $('roundLabel').textContent = 'РАУНД ' + String(state.round).padStart(2, '0') + ' / ' + String(state.totalRounds).padStart(2, '0');
    $('progressBar').style.width = (state.round / state.totalRounds * 100) + '%';
    numberTo('scoreValue', state.score);
    $('guessCard').classList.toggle('hidden', state.mode !== 'guess');
    $('revealCard').classList.add('hidden');
    $('gameLayout').classList.toggle('hidden', state.mode === 'compare');
    $('compareArena').classList.toggle('hidden', state.mode !== 'compare');
    $('compareFeedback').classList.add('hidden');
    $('compareNextRound').classList.add('hidden');
    $('compareHigherButton').disabled = false;
    $('compareLowerButton').disabled = false;
    $('compareDecision').dataset.result = '';
    $('guessInput').value = '';
    $('guessInput').disabled = false;
    if (state.mode === 'compare') {
      state.compare = round.reference;
      state.comparePhotos = { left: 0, right: 0 };
      state.compareResult = null;
      renderCompareArena();
    } else {
      renderListing(item);
      if (!$('profileModal').classList.contains('open')) $('guessInput').focus({ preventScroll: true });
    }
    var nextLabel = state.round === state.totalRounds ? 'Итоги игры' : 'Следующий раунд';
    ['nextRound', 'compareNextRound'].forEach(function (id) { $(id).querySelector('span').textContent = nextLabel; });
    var stage = state.mode === 'compare' ? $('compareArena') : $('gameLayout');
    if (!reduced.matches && stage.animate) stage.animate([{ opacity: .45, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 270, easing: 'ease-out' });
    if (state.twitchEnabled) {
      $('spectatorResults').classList.add('hidden');
      $('spectatorNames').textContent = 'Ожидаем ответы в чате…';
      numberTo('spectatorCount', 0);
      $('timerValue').textContent = state.timer ? state.timer : '∞';
      if (state.chatConnected && state.timer > 0) startTimer();
      else if (state.chatConnected) $('timerValue').textContent = '∞';
    }
  }
  function renderListing(item) {
    var pictures = item.images || [];
    $('listingPhoto').classList.toggle('hidden', !pictures.length);
    $('listingNoPhoto').classList.toggle('hidden', pictures.length > 0);
    $('listingNoPhoto').querySelector('b').textContent = pictures.length ? 'Фото недоступно' : 'Фотографии в карточке нет';
    $('listingPhotoWrap').classList.toggle('no-photo', pictures.length === 0);
    $('listingPhoto').removeAttribute('src');
    $('listingPhoto').alt = item.title || 'Объект недвижимости';
    $('photoIndex').textContent = pictures.length ? '01 / ' + String(pictures.length).padStart(2, '0') : 'БЕЗ ФОТО';
    $('photoPrev').classList.toggle('hidden', pictures.length < 2);
    $('photoNext').classList.toggle('hidden', pictures.length < 2);
    $('photoLabel').textContent = item.imageNote || 'ОБЪЯВЛЕНИЕ · ' + String(item.source || 'ИСТОЧНИК').toUpperCase();
    $('thumbRow').innerHTML = pictures.map(function (url, index) {
      return '<button class="thumb ' + (index === 0 ? 'selected' : '') + '" data-photo="' + index + '" aria-label="Фото ' + (index + 1) + '"><img src="' + escapeHtml(url) + '" alt=""></button>';
    }).join('');
    $('listingTitle').textContent = item.title;
    $('listingDescription').textContent = item.description || 'Информация об объекте недвижимости.';
    $('listingKind').textContent = item.kind === 'house' ? 'ЧАСТНЫЙ ДОМ' : 'КВАРТИРА';
    $('propertyTitle').textContent = (item.rooms || (item.kind === 'house' ? 'Дом' : 'Квартира')) + ', ' + (item.area ? String(item.area).replace('.', ',') + ' м²' : 'Не указано');
    $('propertyLocation').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ');
    $('sourceBadge').textContent = String(item.source || 'ИСТОЧНИК').toUpperCase();
    var facts = [
      ['ПЛОЩАДЬ', (item.area ? String(item.area).replace('.', ',') + ' м²' : 'Не указано')],
      ['КОМНАТЫ', item.rooms || 'Не указано'],
      ['ЭТАЖ', item.floor != null ? item.floor + (item.buildingFloors ? ' из ' + item.buildingFloors : '') : 'Не указано'],
      ['ГОД ПОСТРОЙКИ', item.year || 'Не указано'],
      ['МАТЕРИАЛ', item.material || 'Не указано'],
      ['ТИП ОБЪЕКТА', item.kind === 'house' ? 'Дом' : 'Квартира']
    ];
    $('propertyFacts').innerHTML = facts.map(function (fact) { return '<div class="fact"><span>' + escapeHtml(fact[0]) + '</span><b>' + escapeHtml(fact[1]) + '</b></div>'; }).join('');
    renderCurrencyTools(item);
    $('mapOpen').classList.toggle('hidden', !Number.isFinite(item.lat) || !Number.isFinite(item.lon) || Math.abs(item.lat) > 90 || Math.abs(item.lon) > 180);
    $('mapCaption').textContent = [item.city, item.district || item.region].filter(Boolean).join(' · ') || 'Расположение объекта';
    $('sourceLink').href = item.sourceUrl;
    $('sourceLink').classList.add('hidden');
    $('sourceLink').textContent = 'Открыть оригинал объявления ↗';
    $('listingVerification').textContent = verification(item);
    $('sourceLink').classList.remove('disabled-link');
    renderPhotoThumbs();
  }
  function renderPhotoThumbs() {
    var pictures = state.current.images || [];
    if (!pictures.length) return;
    $('photoIndex').textContent = String(state.photo + 1).padStart(2, '0') + ' / ' + String(pictures.length).padStart(2, '0');
    var image = $('listingPhoto');
    image.classList.remove('hidden');
    $('listingNoPhoto').classList.add('hidden');
    image.src = pictures[state.photo];
    if (image.photoAnimation) image.photoAnimation.cancel();
    if (!reduced.matches && image.animate) image.photoAnimation = image.animate([{ opacity: .48 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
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
  function verification(item) {
    if (item.lastChecked) return 'Последняя проверка: ' + item.lastChecked.split('-').reverse().join('.');
    return 'Актуальность объявления не проверена';
  }
  function comparePropertyCard(item, side, revealRight) {
    var photos = item.images || [];
    var photoIndex = state.comparePhotos[side] || 0;
    var hasPhotos = photos.length > 0;
    var photoContent = hasPhotos
      ? '<img class="compare-main-image" data-side-image="' + side + '" src="' + escapeHtml(photos[photoIndex] || photos[0]) + '" alt="' + escapeHtml(item.title) + '">' +
        (photos.length > 1 ? '<button class="compare-photo-nav previous" data-photo-nav="' + side + '" data-direction="-1" aria-label="Предыдущее фото">‹</button><button class="compare-photo-nav next" data-photo-nav="' + side + '" data-direction="1" aria-label="Следующее фото">›</button>' : '') +
        '<span class="compare-photo-count">' + (photoIndex + 1) + ' / ' + photos.length + '</span>' +
        '<span class="compare-photo-source">' + escapeHtml(item.imageNote || 'ФОТО ИЗ ОБЪЯВЛЕНИЯ') + '</span>'
      : '<div class="compare-no-photo"><span class="no-photo-mark">▧</span><b>Галерея не загружена</b><small>В каталоге нет фотографий этого объекта.</small></div>';
    var thumbs = photos.length > 1 ? '<div class="compare-thumbnails">' + photos.map(function (url, index) {
      return '<button type="button" class="' + (index === photoIndex ? 'selected' : '') + '" data-side-photo="' + side + '" data-photo-index="' + index + '" aria-label="Фото ' + (index + 1) + '"><img src="' + escapeHtml(url) + '" alt=""></button>';
    }).join('') + '</div>' : '';
    var floor = item.floor != null ? item.floor + (item.buildingFloors ? ' / ' + item.buildingFloors : '') : 'Не указано';
    var currency = currencySymbol(item.currency);
    var price = side === 'left' ? formatMoney(item.price, item.currency) : '??? ' + currency;
    var revealedPrice = side === 'right' && revealRight ? formatMoney(item.price, item.currency) : '';
    var priceBlock = side === 'right'
      ? '<div class="compare-price-block secret-price"><span>ЦЕНА ПРОДАВЦА</span><strong class="' + (revealRight ? 'hidden' : '') + '" data-price-secret>??? ' + currency + '</strong><strong class="revealed-price ' + (revealRight ? '' : 'hidden') + '" data-price-revealed>' + revealedPrice + '</strong></div>'
      : '<div class="compare-price-block"><span>ЦЕНА В ОБЪЯВЛЕНИИ</span><strong>' + escapeHtml(price) + '</strong></div>';
    var factList = [
      ['ПЛОЩАДЬ', (item.area ? String(item.area).replace('.', ',') + ' м²' : 'Не указано')],
      ['КОМНАТЫ', item.rooms || 'Не указано'],
      ['ЭТАЖ', floor],
      ['ГОД', item.year || 'Не указано']
    ];
    return '<article class="compare-property-card ' + (side === 'left' ? 'reference-card' : 'mystery-card') + '" data-side-card="' + side + '">' +
      '<div class="compare-property-media">' + photoContent + '</div>' + thumbs +
      '<div class="compare-property-content">' +
        '<div class="compare-property-tags"><span>' + (item.kind === 'house' ? 'ДОМ' : 'КВАРТИРА') + '</span><span>' + escapeHtml(item.city) + '</span><b>' + (side === 'left' ? 'ОБЪЕКТ А' : 'ОБЪЕКТ Б') + '</b></div>' +
        '<h3>' + escapeHtml(item.title) + '</h3><p class="compare-location">' + escapeHtml([item.city, item.district || item.region].filter(Boolean).join(' · ')) + '</p>' +
        '<div class="compare-facts">' + factList.map(function (fact) { return '<div><span>' + escapeHtml(fact[0]) + '</span><b>' + escapeHtml(fact[1]) + '</b></div>'; }).join('') + '</div>' +
        priceBlock + '<p class="verification-note">' + escapeHtml(verification(item)) + '</p>' +
        (side === 'left' || revealRight ? '<a class="compare-source-link" href="' + escapeHtml(item.sourceUrl) + '" target="_blank" rel="noopener noreferrer">Источник · ' + escapeHtml(item.source || 'объявление') + ' ↗</a>' : '') +
      '</div></article>';
  }

  function renderCompareArena(revealRight) {
    if (!state.compare || !state.current) return;
    $('compareCards').innerHTML = comparePropertyCard(state.compare, 'left', false) + comparePropertyCard(state.current, 'right', !!revealRight);
    var rightCard = $('compareCards').querySelector('[data-side-card="right"]');
    if (rightCard && state.compareResult) rightCard.classList.add('result-' + state.compareResult);
    numberTo('compareArenaScore', state.score);
    $('compareArena').dataset.revealed = revealRight ? 'true' : 'false';
  }
  function submitGuess(value, fromChat) {
    if (state.mode !== 'guess' || state.revealed || !state.current || !$('gameView').classList.contains('active')) return false;
    var guess = parsePrice(value, state.current.currency);
    if (!guess) return false;
    state.revealed = true; state.chatAccepting = false;
    clearInterval(state.timerId);
    var points = scoreFor(guess, Number(state.current.price));
    var error = Math.abs(guess - Number(state.current.price)) / Number(state.current.price) * 100;
    state.score += points; state.roundScores.push({ points: points, error: error, guess: guess, price: Number(state.current.price) });
    $('guessInput').disabled = true;
    $('realPrice').textContent = formatMoney(state.current.price, state.current.currency);
    $('yourAnswer').textContent = formatMoney(guess, state.current.currency);
    $('errorPercent').textContent = error.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%';
    $('roundPoints').textContent = '+' + points;
    var resultState = error <= 10 ? 'great' : error <= 35 ? 'close' : 'miss';
    $('revealCard').dataset.resultState = resultState;
    $('revealStatus').textContent = error <= 5 ? 'ПОЧТИ ИДЕАЛЬНО' : error <= 10 ? 'ОЧЕНЬ БЛИЗКО' : error <= 35 ? 'ЕСТЬ ПРИБЛИЖЕНИЕ' : 'СИЛЬНЫЙ ПРОМАХ';
    $('resultMark').textContent = resultState === 'great' ? '✓' : resultState === 'close' ? '≈' : '×';
    numberTo('scoreValue', state.score);
    $('guessCard').classList.add('hidden'); $('revealCard').classList.remove('hidden');
    $('sourceLink').classList.remove('hidden');
    $('nextRound').focus({ preventScroll: true });
    $('revealCard').classList.remove('reveal-in'); void $('revealCard').offsetWidth; $('revealCard').classList.add('reveal-in');
    if (state.twitchEnabled) revealSpectatorResults();
    return true;
  }
  function submitCompare(isHigher) {
    if (state.mode !== 'compare' || state.revealed || !state.current || !state.compare || !$('gameView').classList.contains('active')) return;
    state.revealed = true;
    state.chatAccepting = false;
    clearInterval(state.timerId);
    var actualHigher = Number(state.current.price) > Number(state.compare.price);
    var correct = actualHigher === isHigher;
    var points = correct ? 1000 : 0;
    state.score += points;
    state.roundScores.push({ points: points, error: correct ? 0 : 100, guess: null, price: Number(state.current.price) });
    $('compareHigherButton').disabled = true;
    $('compareLowerButton').disabled = true;
    state.compareResult = correct ? 'correct' : 'wrong';
    $('compareDecision').dataset.result = state.compareResult;
    $('compareFeedback').classList.remove('hidden');
    $('compareFeedback').innerHTML = '<span class="compare-result-mark">' + (correct ? '✓' : '×') + '</span><div><b>' + (correct ? 'Верно!' : 'Не угадал') + '</b><p>Правая квартира ' + (actualHigher ? 'дороже' : 'дешевле') + '. ' + escapeHtml(formatMoney(state.current.price, state.current.currency)) + ' против ' + escapeHtml(formatMoney(state.compare.price, state.compare.currency)) + '.</p><small>' + (correct ? '+1 000 очков' : '0 очков') + '</small></div>';
    $('compareNextRound').classList.remove('hidden');
    numberTo('compareArenaScore', state.score);
    numberTo('scoreValue', state.score);
    renderCompareArena(true);
    $('compareNextRound').focus({ preventScroll: true });
    if (state.twitchEnabled) revealSpectatorResults();
  }
  function startTimer() {
    clearInterval(state.timerId);
    var deadline = Date.now() + state.timer * 1000;
    state.remaining = state.timer; state.chatAccepting = true;
    $('timerValue').textContent = state.remaining;
    state.timerId = setInterval(function () {
      state.remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      $('timerValue').textContent = state.remaining;
      if (state.remaining <= 0) {
        clearInterval(state.timerId); state.chatAccepting = false;
        $('timerValue').textContent = '0';
        if (!state.revealed) {
          state.roundScores.push({ points: 0, error: 100 });
          if (state.mode === 'compare') {
            state.revealed = true;
            state.compareResult = null;
            $('compareDecision').dataset.result = 'timeout';
            $('compareFeedback').classList.remove('hidden');
            $('compareFeedback').innerHTML = '<span class="compare-result-mark">⌛</span><div><b>Время вышло</b><p>Правая квартира стоит ' + escapeHtml(formatMoney(state.current.price, state.current.currency)) + '.</p></div>';
            $('compareHigherButton').disabled = true;
            $('compareLowerButton').disabled = true;
            $('compareNextRound').classList.remove('hidden');
            renderCompareArena(true);
          } else {
            state.revealed = true;
            $('guessCard').classList.add('hidden');
            $('realPrice').textContent = formatMoney(state.current.price, state.current.currency);
            $('yourAnswer').textContent = 'Нет ответа';
            $('errorPercent').textContent = 'Время вышло';
            $('roundPoints').textContent = '0';
            $('revealStatus').textContent = 'ВРЕМЯ ВЫШЛО';
            $('resultMark').textContent = '⌛';
            $('revealCard').dataset.resultState = 'close';
            $('revealCard').classList.remove('hidden');
            $('sourceLink').classList.remove('hidden');
          }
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
      var guess = parsePrice(message, state.current.currency);
      if (!guess || guess > Number.MAX_SAFE_INTEGER) return;
      entry = { name: nickname, guess: guess };
    }
    state.spectatorAnswers.set(nickname.toLowerCase(), entry);
    numberTo('spectatorCount', state.spectatorAnswers.size);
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
      previous.lastAnswer = state.mode === 'guess' ? formatMoney(entry.guess, state.current.currency) : (entry.isHigher ? 'дороже' : 'дешевле');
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
    numberTo('finalScore', score);
    $('finalAccuracy').textContent = accuracy + '%';
    $('finalBest').textContent = state.roundScores.length ? Math.max.apply(null, state.roundScores.map(function (x) { return x.points; })) : 0;
    $('finalRounds').textContent = state.roundScores.length + ' / ' + state.totalRounds;
    $('finalMax').textContent = 'из ' + (state.totalRounds * 1000).toLocaleString('ru-RU') + ' очков';
    updateCatalogStats();
    setView('finishView');
  }

  function openModal(id) {
    var modal = $(id);
    if (modal.classList.contains('open')) return;
    modal.restoreFocus = document.activeElement;
    modal.classList.add('open');
    document.querySelectorAll('body > header, body > main, body > footer').forEach(function (el) { el.inert = true; });
    modal.querySelector('.modal-close').focus();
  }
  function closeModal(id) {
    var modal = $(id);
    modal.classList.remove('open');
    document.querySelectorAll('body > header, body > main, body > footer').forEach(function (el) { el.inert = false; });
    if (modal.restoreFocus && modal.restoreFocus.getClientRects().length) modal.restoreFocus.focus({ preventScroll: true });
    else if ($('gameView').classList.contains('active')) {
      var target = state.mode === 'guess' ? $('guessInput') : $('compareHigherButton');
      target.focus({ preventScroll: true });
    }
  }
  function openMap() {
    if (!state.current) return;
    var item = state.current;
    var lat = item.lat;
    var lon = item.lon;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    openModal('mapModal');
    setTimeout(function () {
      if (!$('mapModal').classList.contains('open')) return;
      if (!window.L) { $('map').innerHTML = '<div style="padding:25px;color:#182016">Карта не загрузилась. Координаты: ' + lat.toFixed(4) + ', ' + lon.toFixed(4) + '</div>'; return; }
      if (!state.map) {
        $('map').replaceChildren();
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
    return [{ id: '', title: '', country: '', region: '', city: '', district: '', price: null, currency: 'RUB', kind: 'apartment', area: null, rooms: null, floor: null, buildingFloors: null, year: null, material: null, description: '', images: [], source: '', sourceUrl: '', status: 'unverified', lastChecked: null }];
  }
  function importCatalog(file) {
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(reader.result);
        state.listings = catalog.normalize(parsed);
        state.geo = {}; state.source = '';
        $('importMessage').style.color = '';
        state.customImported = true;
        try { localStorage.setItem('gtp-custom-catalog', JSON.stringify(parsed)); }
        catch (storageError) { toast('Каталог большой: он загружен, но не сохранён в браузере.'); }
        updateCatalogStats();
        $('importMessage').textContent = 'Загружено объектов: ' + state.listings.length + '. Они доступны в этом браузере.';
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
    var login = String($('twitchLogin').value || channel).trim().toLowerCase();
    var token = String($('twitchToken').value || '').trim().replace(/^oauth:/i, '');
    if (!/^[a-z0-9_]{1,25}$/.test(channel)) { $('chatMessage').textContent = 'Укажи название Twitch-канала.'; return; }
    if (!/^[a-z0-9_]{1,25}$/.test(login)) { $('chatMessage').textContent = 'Проверьте логин владельца токена.'; return; }
    if (!/^[a-z0-9]+$/i.test(token)) { $('chatMessage').textContent = 'Добавь User Access Token с разрешением chat:read.'; return; }
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    $('chatConnection').textContent = 'Подключение…';
    $('chatConnection').classList.remove('connected');
    state.chatChannel = channel; state.chatConnected = false; state.chatAccepting = false;
    $('twitchToken').value = '';
    $('chatMessage').textContent = 'Подключение к #' + channel + '…';
    try {
      var socket = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
      state.socket = socket;
      socket.onopen = function () {
        socket.send('PASS oauth:' + token + '\r\n');
        socket.send('NICK ' + login + '\r\n');
        socket.send('CAP REQ :twitch.tv/tags twitch.tv/commands\r\n');
        socket.send('JOIN #' + channel + '\r\n');
      };
      socket.onmessage = function (event) {
        if (state.socket !== socket) return;
        String(event.data).split('\r\n').forEach(function (line) {
          if (!line) return;
          if (line.indexOf('PING') === 0) { socket.send('PONG :tmi.twitch.tv\r\n'); return; }
          if (line.indexOf(' 001 ') > -1) {
            state.chatConnected = true;
            if (state.twitchEnabled && state.current && !state.revealed && $('gameView').classList.contains('active')) {
              if (state.timer > 0) startTimer(); else state.chatAccepting = true;
            }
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
        if (state.socket !== socket) return;
        state.chatConnected = false;
        state.chatAccepting = false;
        $('chatConnection').textContent = 'Не подключён';
        $('chatConnection').classList.remove('connected');
      };
    } catch (error) { $('chatMessage').textContent = 'Не удалось открыть соединение: ' + error.message; }
  }
  function disconnectChat() {
    if (state.socket) { try { state.socket.close(); } catch (e) {} }
    state.socket = null; state.chatConnected = false; state.chatAccepting = false;
    $('chatConnection').textContent = 'Не подключён';
    $('chatConnection').classList.remove('connected');
  }
  function setupControls() {
    document.addEventListener('keydown', function (event) {
      var modal = document.querySelector('.modal-backdrop.open');
      if (!modal) return;
      if (event.key === 'Escape') { event.preventDefault(); closeModal(modal.id); }
      if (event.key === 'Tab') {
        var items = Array.from(modal.querySelectorAll('button, a[href], input, select, [tabindex="0"]')).filter(function (el) { return !el.disabled && el.getClientRects().length; });
        var first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
    var upload = document.querySelector('.upload-zone');
    upload.addEventListener('dragover', function (event) { event.preventDefault(); });
    upload.addEventListener('drop', function (event) {
      event.preventDefault();
      if (event.dataTransfer.files.length) importCatalog(event.dataTransfer.files[0]);
    });
    if ('IntersectionObserver' in window) {
      var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          observer.unobserve(entry.target);
          if (!reduced.matches) entry.target.classList.add('in-view');
        });
      });
      document.querySelectorAll('.setup-panel, .bottom-strip').forEach(function (element) { observer.observe(element); });
    }
    $('playButton').addEventListener('click', startGame);
    $('backHome').addEventListener('click', function () { clearInterval(state.timerId); setView('homeView'); });
    $('brandHome').addEventListener('click', function (e) { e.preventDefault(); clearInterval(state.timerId); setView('homeView'); });
    $('playAgain').addEventListener('click', startGame);
    $('finishHome').addEventListener('click', function () { setView('homeView'); });
    $('nextRound').addEventListener('click', nextRound);
    $('photoPrev').addEventListener('click', function () { movePhoto(-1); });
    $('photoNext').addEventListener('click', function () { movePhoto(1); });
    $('thumbRow').addEventListener('click', function (event) { var button = event.target.closest('[data-photo]'); if (button) { state.photo = Number(button.dataset.photo); renderPhotoThumbs(); } });
    $('guessForm').addEventListener('submit', function (event) { event.preventDefault(); var ok = submitGuess($('guessInput').value, false); if (!ok) toast('Введите сумму в валюте объявления: ' + state.current.currency); });
    document.querySelectorAll('.quick-values button').forEach(function (button) { button.addEventListener('click', function () { $('guessInput').value = formatCompact(Number(button.dataset.value)); }); });
    $('compareLowerButton').addEventListener('click', function () { submitCompare(false); });
    $('compareHigherButton').addEventListener('click', function () { submitCompare(true); });
    $('compareNextRound').addEventListener('click', nextRound);
    $('compareCards').addEventListener('click', function (event) {
      var nav = event.target.closest('[data-photo-nav]');
      if (nav) {
        var side = nav.dataset.photoNav;
        var item = side === 'left' ? state.compare : state.current;
        var length = (item.images || []).length;
        if (length > 1) {
          state.comparePhotos[side] = (state.comparePhotos[side] + Number(nav.dataset.direction) + length) % length;
          renderCompareArena(state.revealed);
          var replacement = $('compareCards').querySelector('[data-photo-nav="' + side + '"][data-direction="' + nav.dataset.direction + '"]');
          if (replacement) replacement.focus({ preventScroll: true });
        }
        return;
      }
      var thumb = event.target.closest('[data-side-photo]');
      if (thumb) {
        var sideName = thumb.dataset.sidePhoto;
        state.comparePhotos[sideName] = Number(thumb.dataset.photoIndex);
        renderCompareArena(state.revealed);
        var replacement = $('compareCards').querySelector('[data-side-photo="' + sideName + '"][data-photo-index="' + thumb.dataset.photoIndex + '"]');
        if (replacement) replacement.focus({ preventScroll: true });
      }
    });
    $('mapOpen').addEventListener('click', openMap);
    document.querySelectorAll('[data-close]').forEach(function (button) { button.addEventListener('click', function () { closeModal(button.dataset.close); }); });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) { backdrop.addEventListener('click', function (event) { if (event.target === backdrop) closeModal(backdrop.id); }); });
    $('importOpen').addEventListener('click', function () { openModal('importModal'); });
    $('importOpenSecondary').addEventListener('click', function () { openModal('importModal'); });
    $('catalogFile').addEventListener('change', function (event) { if (event.target.files && event.target.files[0]) importCatalog(event.target.files[0]); });
    $('downloadTemplate').addEventListener('click', function () { downloadFile('guess-the-price-template.json', JSON.stringify(templateRecord(), null, 2)); });
    $('resetCatalog').addEventListener('click', function () { localStorage.removeItem('gtp-custom-catalog'); state.listings = state.defaultListings.slice(); state.geo = {}; state.source = ''; state.customImported = false; $('importMessage').style.color = ''; updateCatalogStats(); $('importMessage').textContent = 'Базовый каталог восстановлен.'; toast('Базовый каталог восстановлен'); });
    $('profileButton').addEventListener('click', function () { $('playerNameInput').value = state.player; $('twitchChannel').value = state.chatChannel; openModal('profileModal'); });
    $('saveProfile').addEventListener('click', function () {
      state.player = String($('playerNameInput').value || 'Игрок').trim().slice(0, 24) || 'Игрок';
      state.chatChannel = String($('twitchChannel').value || 'ferifest').trim().replace(/^#/, '').toLowerCase();
      state.timer = Number(document.querySelector('#timerSelect button.selected').dataset.seconds);
      localStorage.setItem('gtp-player', state.player); $('profileName').textContent = state.player;
      closeModal('profileModal'); toast('Настройки сохранены');
    });
    $('connectChat').addEventListener('click', openChat);
    document.querySelectorAll('#modeSelect button').forEach(function (button) { button.addEventListener('click', function () { state.mode = button.dataset.mode; selectButton('#modeSelect', button); updateCatalogStats(); }); });
    document.querySelectorAll('#kindSelect button').forEach(function (button) { button.addEventListener('click', function () { state.kind = button.dataset.kind; selectButton('#kindSelect', button); updateCatalogStats(); }); });
    catalog.fields.forEach(function (field, index) {
      $('geo-' + field).addEventListener('change', function () {
        state.geo[field] = this.value;
        catalog.fields.slice(index + 1).forEach(function (next) { state.geo[next] = ''; });
        updateCatalogStats();
      });
    });
    $('sourceFilter').addEventListener('change', function () { state.source = this.value; updateCatalogStats(); });
    $('withoutMoscow').addEventListener('change', function () { state.withoutMoscow = this.checked; updateCatalogStats(); });
    $('photosOnly').addEventListener('change', function () { state.photosOnly = this.checked; updateCatalogStats(); });
    $('mapOpen').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openMap(); }
    });
    $('listingPhoto').addEventListener('error', function () {
      this.classList.add('hidden');
      $('listingNoPhoto').querySelector('b').textContent = 'Фото недоступно';
      $('listingNoPhoto').classList.remove('hidden');
    });
    $('compareCards').addEventListener('error', function (event) {
      if (!event.target.matches('.compare-main-image')) return;
      event.target.classList.add('hidden');
      var fallback = document.createElement('div');
      fallback.className = 'compare-no-photo';
      fallback.textContent = 'Фото недоступно';
      event.target.before(fallback);
    }, true);
    document.querySelectorAll('#timerSelect button').forEach(function (button) { button.addEventListener('click', function () { selectButton('#timerSelect', button); state.timer = Number(button.dataset.seconds); }); });
    $('twitchMode').addEventListener('change', function () { if (this.checked) openModal('profileModal'); });
    $('guessInput').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); $('guessForm').requestSubmit(); } });
  }
  function selectButton(selector, selected) {
    document.querySelectorAll(selector + ' button').forEach(function (button) { button.classList.toggle('selected', button === selected); button.setAttribute('aria-pressed', String(button === selected)); });
  }
  async function loadCatalog() {
    try {
      var response = await fetch('./data/listings.json', { cache: 'no-cache' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      state.defaultListings = catalog.normalize(await response.json());
    } catch (error) { state.catalogError = true; }
    state.listings = state.defaultListings.slice();
    try {
      var local = localStorage.getItem('gtp-custom-catalog');
      if (local) { state.listings = catalog.normalize(JSON.parse(local)); state.customImported = true; }
    } catch (error) { toast('Не удалось прочитать сохранённый каталог. Используется базовый.'); }
    state.ready = true;
    updateCatalogStats();
  }
  async function init() {
    $('profileName').textContent = state.player;
    setupControls();
    ['#modeSelect', '#kindSelect', '#timerSelect'].forEach(function (selector) { selectButton(selector, document.querySelector(selector + ' .selected')); });
    await loadCatalog();
  }
  window.addEventListener('beforeunload', disconnectChat);
  init();
})();