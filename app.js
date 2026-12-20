(() => {
  'use strict';

  const {
    DEFAULT_CITY, SEARCH_RADIUS_KM, STATION_ENDPOINTS, cleanText, isPoint, normalizedText, distanceKm, decodeStations,
    stationsNear, stationRequest, cityRequest, decodeCities, osmStationUrl, directionsUrl,
  } = globalThis.ChargeData;
  const byId = (id) => document.getElementById(id);
  const cityDialog = byId('city-dialog');
  const stationDialog = byId('station-dialog');
  const locationDialog = byId('location-dialog');
  const list = byId('station-list');
  const search = byId('station-search');
  byId('file-launch-note').hidden = location.protocol !== 'file:';
  const pageSize = 35;
  const stationCache = new Map();
  const storageKeys = { city: 'echo-charge-city-v1', favorites: 'echo-charge-real-favorites-v1' };

  const icons = {
    'bolt-fill': '<path d="M13.5 2 4 13h7l-.5 9L20 11h-7z" fill="currentColor" stroke="none"/>',
    bolt: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>',
    map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15"/>',
    heart: '<path d="M20.8 4.7a5.4 5.4 0 0 0-7.6 0L12 5.9l-1.2-1.2a5.4 5.4 0 0 0-7.6 7.6l1.2 1.2L12 21l7.6-7.5 1.2-1.2a5.4 5.4 0 0 0 0-7.6Z"/>',
    locate: '<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
    plug: '<path d="M9 3v5m6-5v5M7 8h10v3a5 5 0 0 1-10 0V8Zm5 8v5"/>',
    'map-pin': '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    route: '<circle cx="5" cy="18" r="2"/><circle cx="19" cy="6" r="2"/><path d="m6.5 16.5 11-9"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14-4L3 10m0-5v5h5m-4 3a8 8 0 0 0 14 4l3-3m0 5v-5h-5"/>',
  };

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content) node.textContent = content;
    return node;
  }

  function icon(name) {
    const wrapper = element('span', '');
    wrapper.innerHTML = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
    return wrapper.firstElementChild;
  }

  document.querySelectorAll('[data-icon]').forEach((item) => item.append(icon(item.dataset.icon)));

  function readStorage(key) {
    try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
    catch { return null; }
  }

  function writeStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* The current session still has the in-memory state. */ }
  }

  const storedCity = readStorage(storageKeys.city);
  const city = isPoint(storedCity?.lat, storedCity?.lon) && cleanText(storedCity.name) ? storedCity : DEFAULT_CITY;
  const storedFavorites = readStorage(storageKeys.favorites);
  const saved = Array.isArray(storedFavorites) ? storedFavorites.filter((station) => {
    return typeof station?.id === 'string' && isPoint(station.lat, station.lon) && Array.isArray(station.sockets);
  }) : [];

  const state = {
    origin: { ...city, kind: 'city' },
    favorites: new Map(saved.map((station) => [station.id, station])),
    rows: [], status: 'loading', updated: '', snapshot: false, filter: 'all', search: '',
    view: 'map', maxRows: pageSize, selected: null, request: null, cityRequest: null,
    locating: false, locationId: 0,
  };

  const map = globalThis.createChargeMap(byId('map-stage'), state.origin, {
    onStation(id) {
      const match = matching().find(({ station }) => station.id === id);
      if (match) showStation(match.station);
    },
    onPan() {
      byId('search-map').hidden = distanceKm(map.center(), state.origin) < .7;
    },
  });

  function announce(message) { byId('announcement').textContent = message; }

  function sourceMessage(message) {
    const banner = byId('location-message');
    banner.hidden = !message;
    banner.textContent = message;
    if (message) announce(message);
  }

  function formatDistance(km) {
    if (km < 1) return Math.round(km * 1000) + ' м';
    return km.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' км';
  }

  function powerLabel(power) {
    return power.toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' кВт';
  }

  function formatOrigin() {
    const { kind, name, region, accuracy } = state.origin;
    if (kind === 'device') return 'Ваше местоположение' + (Number.isFinite(accuracy) ? ' · точность около ' + formatDistance(accuracy / 1000) : '');
    if (kind === 'map') return 'От центра выбранной области';
    return [name, region].filter(Boolean).join(' · ');
  }

  function matching() {
    const rows = state.view === 'favorites' ? stationsNear([...state.favorites.values()], state.origin, Infinity) : state.rows;
    const searchTerm = normalizedText(state.search);
    return rows.filter(({ station }) => {
      if (state.filter === 'dc' && !station.sockets.some((socket) => socket.dc)) return false;
      if (state.filter !== 'all' && state.filter !== 'dc' && !station.sockets.some((socket) => socket.label === state.filter)) return false;
      return normalizedText([station.name, station.address, station.operator].join(' ')).includes(searchTerm);
    });
  }

  function stationRow(station, km) {
    const item = element('li', 'station-item');
    const card = element('button', 'station-card');
    card.type = 'button';
    card.dataset.station = station.id;
    card.setAttribute('aria-haspopup', 'dialog');
    card.setAttribute('aria-pressed', String(state.selected?.id === station.id));
    const top = element('span', 'station-main');
    const badge = element('span', 'station-icon');
    badge.append(icon(station.sockets.some((socket) => socket.dc) ? 'bolt' : 'plug'));
    const heading = element('span', '');
    heading.append(element('span', 'station-name', station.name));
    if (station.address) heading.append(element('span', 'station-address', station.address));
    top.append(badge, heading);
    card.append(top);
    const summary = [station.power ? powerLabel(station.power) : '', station.sockets.map((socket) => socket.label).join(' / ')].filter(Boolean).join(' · ');
    card.append(element('span', 'station-specs', summary || 'Разъёмы и мощность не указаны'));

    const bottom = element('span', 'station-bottom');
    if (station.access) bottom.append(element('span', 'station-access', station.access));
    bottom.append(element('span', 'distance', formatDistance(km)));
    card.append(bottom);

    const favorite = element('button', 'favorite');
    favorite.type = 'button';
    favorite.dataset.favorite = station.id;
    favorite.setAttribute('aria-label', 'Избранное: ' + station.name);
    favorite.setAttribute('aria-pressed', String(state.favorites.has(station.id)));
    favorite.append(icon('heart'));
    item.append(card, favorite);
    return item;
  }

  function stateNote() {
    if (state.status === 'offline' || (state.status === 'loading' && state.snapshot)) {
      const date = new Date(state.updated);
      const formatted = Number.isNaN(date.getTime()) ? '' : ' от ' + date.toLocaleDateString('ru-RU');
      return 'Сохранённый снимок OpenStreetMap' + formatted + (state.status === 'loading' ? ' · обновляем список.' : '.');
    }
    if (state.status === 'loading') return 'Запрашиваем станции в OpenStreetMap…';
    if (state.status === 'failed') return 'Источник станций сейчас недоступен. Попробуйте обновить список.';
    return '';
  }

  function emptyMessage(rows) {
    if (rows.length) return [];
    if (state.view === 'favorites' && !state.favorites.size) return ['Избранное пока пусто', 'Чтобы сохранить станцию, нажмите на сердце рядом с ней.'];
    if (state.view === 'map' && state.status === 'loading') return ['Ищем станции рядом', 'Обычно это занимает несколько секунд.'];
    if (state.view === 'map' && state.status === 'failed' && !state.rows.length) return ['Не удалось загрузить список', 'Нажмите кнопку обновления над списком, чтобы попробовать ещё раз.'];
    if (state.search || state.filter !== 'all') return ['Ничего не найдено', 'Измените запрос или выберите другой тип разъёма.'];
    return ['Станции не найдены в радиусе ' + SEARCH_RADIUS_KM + ' км', 'В открытой карте могут отсутствовать станции. Попробуйте другую точку или город.'];
  }

  function render() {
    const rows = matching();
    const favorites = state.view === 'favorites';
    byId('page-title').textContent = favorites ? 'Избранное' : 'Зарядки рядом';
    byId('position-name').textContent = formatOrigin();
    byId('list-title').textContent = favorites ? 'Сохранённые станции' : 'Станции';
    byId('list-caption').textContent = favorites ? 'По расстоянию от точки отсчёта' : 'По прямой · до ' + SEARCH_RADIUS_KM + ' км';
    byId('location-legend').textContent = state.origin.kind === 'device' ? 'Вы здесь' : 'Точка отсчёта';
    byId('locate-label').textContent = state.locating ? 'Определяем…' : state.origin.kind === 'device' ? 'Обновить местоположение' : 'Моё местоположение';
    byId('locate-me').setAttribute('aria-disabled', String(state.locating));

    const note = favorites ? '' : stateNote();
    const noteNode = byId('station-note');
    noteNode.hidden = !note;
    noteNode.textContent = note;
    byId('refresh-stations').hidden = favorites;
    byId('refresh-stations').disabled = state.status === 'loading';
    byId('result-count').textContent = rows.length;
    byId('load-more').hidden = rows.length <= state.maxRows;
    const [title, detail] = emptyMessage(rows);
    byId('empty').hidden = !title;
    byId('empty-title').textContent = title ?? '';
    byId('empty-text').textContent = detail ?? '';
    list.replaceChildren(...rows.slice(0, state.maxRows).map(({ station, km }) => stationRow(station, km)));
    map?.setStations(rows.map(({ station }) => station));
  }

  async function fetchJson(url, signal, timeout, options = {}) {
    const limiter = AbortSignal.timeout(timeout);
    const response = await fetch(url, { ...options, signal: AbortSignal.any([signal, limiter]), credentials: 'omit' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response.json();
  }

  async function loadStations(force = false) {
    state.request?.abort();
    const controller = new AbortController();
    state.request = controller;
    const origin = state.origin;
    const coarse = origin.kind !== 'city';
    const endpointUrl = stationRequest(STATION_ENDPOINTS[0], origin, coarse);
    const key = endpointUrl.search;
    const cached = stationCache.get(key);
    if (!force && cached && Date.now() - cached.received < 10 * 60 * 1000) {
      state.rows = stationsNear(cached.stations, origin);
      state.updated = cached.updated;
      state.status = 'live';
      state.snapshot = false;
      render();
      announce('Найдено станций: ' + state.rows.length);
      return;
    }

    state.status = 'loading';
    render();

    for (const endpoint of navigator.onLine ? STATION_ENDPOINTS : []) {
      try {
        const stationUrl = stationRequest(endpoint, origin, coarse);
        const payload = await fetchJson(endpoint, controller.signal, 10000, { method: 'POST', body: stationUrl.searchParams });
        const dataset = decodeStations(payload);
        if (controller.signal.aborted) return;
        stationCache.set(key, { ...dataset, received: Date.now() });
        if (stationCache.size > 12) stationCache.delete(stationCache.keys().next().value);
        state.rows = stationsNear(dataset.stations, origin);
        state.updated = dataset.updated;
        state.status = 'live';
        state.snapshot = false;
        render();
        announce('Найдено станций: ' + state.rows.length);
        return;
      } catch {
        if (controller.signal.aborted) return;
      }
    }

    if (controller.signal.aborted) return;
    if (cached) {
      state.rows = stationsNear(cached.stations, origin);
      state.updated = cached.updated;
      state.status = 'offline';
    } else if (origin.kind === 'city' && origin.id === DEFAULT_CITY.id && globalThis.EchoMoscowSnapshot) {
      const snapshot = decodeStations(globalThis.EchoMoscowSnapshot);
      state.rows = stationsNear(snapshot.stations, origin);
      state.updated = snapshot.updated;
      state.status = 'offline';
    } else {
      state.status = 'failed';
    }
    render();
    announce(stateNote());
  }

  function refreshView(view) {
    state.view = view;
    state.filter = 'all';
    state.search = '';
    state.maxRows = pageSize;
    state.selected = null;
    search.value = '';
    map?.clearSelection();
    for (const [node, active] of [[byId('nav-map'), view === 'map'], [byId('nav-favorites'), view === 'favorites']]) {
      if (active) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    document.querySelectorAll('[data-filter]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.filter === 'all'));
    });
    byId('station-scroll').scrollTop = 0;
    render();
  }

  function useOrigin(origin) {
    state.locationId += 1;
    state.locating = false;
    state.origin = origin;
    state.rows = [];
    state.updated = '';
    state.snapshot = false;
    state.status = 'loading';
    sourceMessage('');
    if (origin.kind === 'city') writeStorage(storageKeys.city, origin);
    byId('search-map').hidden = true;
    map?.setOrigin(origin);
    refreshView('map');
    loadStations();
  }

  function toggleFavorite(station, restoreListFocus = false) {
    if (state.favorites.has(station.id)) state.favorites.delete(station.id);
    else state.favorites.set(station.id, station);
    writeStorage(storageKeys.favorites, [...state.favorites.values()]);
    render();
    byId('detail-favorite').setAttribute('aria-pressed', String(state.favorites.has(station.id)));
    if (restoreListFocus) {
      const favorite = [...list.querySelectorAll('[data-favorite]')].find((item) => item.dataset.favorite === station.id);
      (favorite ?? byId('nav-favorites')).focus({ preventScroll: true });
    }
    announce(station.name + (state.favorites.has(station.id) ? ' добавлена в избранное' : ' убрана из избранного'));
  }

  function appendFact(term, value) {
    if (!value) return;
    const row = element('div', '');
    row.append(element('dt', '', term), element('dd', '', value));
    byId('detail-facts').append(row);
  }

  let previousDetailFocus;
  function showStation(station) {
    state.selected = station;
    for (const row of list.querySelectorAll('[data-station]')) {
      row.setAttribute('aria-pressed', String(row.dataset.station === station.id));
    }
    byId('detail-name').textContent = station.name;
    byId('detail-address').textContent = station.address || 'Адрес не указан';
    byId('detail-facts').replaceChildren();
    appendFact('Расстояние', formatDistance(distanceKm(state.origin, station)) + ' по прямой');
    appendFact('Разъёмы', station.sockets.map((socket) => socket.label + (socket.power ? ' · ' + powerLabel(socket.power) : '')).join(', ') || 'Не указаны');
    if (station.powerScope === 'station') appendFact('Мощность станции', powerLabel(station.power));
    appendFact('Оператор', station.operator);
    appendFact('Доступ', station.access);
    appendFact('Свободные места', 'Данных в реальном времени нет');
    appendFact('Оплата', station.billing);
    appendFact('Часы работы', station.hours === '24/7' ? 'Круглосуточно' : station.hours);
    byId('detail-route').href = directionsUrl(station);
    byId('detail-source').href = osmStationUrl(station);
    byId('detail-map').hidden = !map?.ready();
    byId('detail-favorite').setAttribute('aria-pressed', String(state.favorites.has(station.id)));
    if (!stationDialog.open) {
      previousDetailFocus = document.activeElement;
      stationDialog.showModal();
    }
  }

  stationDialog.addEventListener('close', () => {
    if (previousDetailFocus && !previousDetailFocus.isConnected) {
      const row = [...list.querySelectorAll('[data-station]')].find((item) => item.dataset.station === state.selected?.id);
      (row ?? search).focus({ preventScroll: true });
    }
  });

  list.addEventListener('click', (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    const id = target.dataset.station || target.dataset.favorite;
    const match = matching().find(({ station }) => station.id === id);
    if (!match) return;
    if (target.dataset.favorite) toggleFavorite(match.station, true);
    else showStation(match.station);
  });
  byId('detail-favorite').addEventListener('click', () => {
    if (state.selected) toggleFavorite(state.selected);
  });
  byId('detail-map').addEventListener('click', () => {
    if (!state.selected || !map?.ready()) return;
    const station = state.selected;
    stationDialog.close();
    map.focusStation(station);
    byId('map-stage').scrollIntoView({ block: 'nearest' });
    requestAnimationFrame(() => map.canvas.focus({ preventScroll: true }));
  });

  byId('nav-map').addEventListener('click', () => refreshView('map'));
  byId('nav-favorites').addEventListener('click', () => refreshView('favorites'));
  byId('refresh-stations').addEventListener('click', () => loadStations(true));
  byId('load-more').addEventListener('click', () => {
    const index = state.maxRows;
    state.maxRows += pageSize;
    render();
    list.querySelectorAll('[data-station]')[index]?.focus();
  });
  byId('about').addEventListener('click', () => byId('about-dialog').showModal());
  search.addEventListener('input', () => {
    state.search = search.value;
    state.maxRows = pageSize;
    render();
    announce('Найдено станций: ' + matching().length);
  });
  document.querySelectorAll('[data-filter]').forEach((button, _, buttons) => {
    button.addEventListener('click', () => {
      state.filter = button.dataset.filter;
      state.maxRows = pageSize;
      buttons.forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
      render();
      announce('Найдено станций: ' + matching().length);
    });
  });

  byId('zoom-in').addEventListener('click', () => map?.zoomIn());
  byId('zoom-out').addEventListener('click', () => map?.zoomOut());
  byId('recenter').addEventListener('click', () => {
    map?.setOrigin(state.origin);
    byId('search-map').hidden = true;
  });
  byId('search-map').addEventListener('click', () => {
    if (map) useOrigin({ ...map.center(), kind: 'map' });
  });

  const citySearch = byId('city-search');
  const cityResults = byId('city-results');
  const cityStatus = byId('city-status');
  const cityExamples = byId('city-examples');

  function updateCityStatus(message) {
    cityStatus.hidden = !message;
    cityStatus.textContent = message;
  }

  function selectCity(item) {
    state.cityRequest?.abort();
    cityDialog.close();
    useOrigin({ ...item, kind: 'city' });
  }

  async function findCities() {
    const query = citySearch.value.trim();
    if (query.length < 2) {
      updateCityStatus('Введите хотя бы два символа.');
      citySearch.focus();
      return;
    }
    state.cityRequest?.abort();
    const controller = new AbortController();
    state.cityRequest = controller;
    cityExamples.hidden = true;
    cityResults.replaceChildren();
    updateCityStatus('Ищем города…');

    try {
      const payload = await fetchJson(cityRequest(query), controller.signal, 7000);
      if (controller.signal.aborted) return;
      const cities = decodeCities(payload);
      if (!cities.length) {
        updateCityStatus('Город не найден. Проверьте название или попробуйте другой вариант.');
        return;
      }
      updateCityStatus('Выберите нужный город.');
      cityResults.replaceChildren(...cities.map((result) => {
        const button = element('button', 'secondary', result.name);
        button.type = 'button';
        if (result.region) button.append(element('small', '', result.region));
        button.addEventListener('click', () => selectCity(result));
        return button;
      }));
    } catch {
      if (!controller.signal.aborted) updateCityStatus('Поиск городов недоступен. Проверьте подключение и повторите запрос.');
    }
  }

  byId('choose-city').addEventListener('click', () => {
    citySearch.value = '';
    cityExamples.hidden = false;
    cityResults.replaceChildren();
    updateCityStatus('');
    cityDialog.showModal();
  });
  byId('city-form').addEventListener('submit', (event) => {
    event.preventDefault();
    findCities();
  });
  cityExamples.addEventListener('click', (event) => {
    const target = event.target.closest('[data-city]');
    if (!target) return;
    if (target.dataset.city === 'Москва') selectCity(DEFAULT_CITY);
    else {
      citySearch.value = target.dataset.city;
      findCities();
    }
  });
  cityDialog.addEventListener('close', () => state.cityRequest?.abort());

  byId('locate-me').addEventListener('click', () => {
    if (state.locating) return;
    if (!window.isSecureContext || !navigator.geolocation) {
      sourceMessage('Геолокация здесь недоступна. Выберите город вручную.');
      return;
    }
    locationDialog.showModal();
  });
  byId('permit-location').addEventListener('click', () => {
    locationDialog.close();
    const request = ++state.locationId;
    state.locating = true;
    render();
    sourceMessage('Ожидаем разрешение браузера и координаты…');
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (request !== state.locationId) return;
      const { latitude: lat, longitude: lon, accuracy } = coords;
      useOrigin({ lat, lon, accuracy, kind: 'device' });
    }, ({ code }) => {
      if (request !== state.locationId) return;
      state.locating = false;
      render();
      const messages = {
        1: 'Браузер не разрешил доступ к местоположению. Можно выбрать город вручную.',
        2: 'Не удалось определить местоположение. Можно повторить запрос или выбрать город.',
        3: 'Запрос занял слишком много времени. Попробуйте ещё раз или выберите город.',
      };
      sourceMessage(messages[code] ?? messages[2]);
    }, { timeout: 10000, maximumAge: 0 });
  });

  const install = byId('install');
  let deferredInstall;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
    install.hidden = false;
  });
  install.addEventListener('click', async () => {
    if (!deferredInstall) return;
    const prompt = deferredInstall;
    deferredInstall = undefined;
    install.hidden = true;
    await prompt.prompt();
  });
  window.addEventListener('appinstalled', () => { install.hidden = true; });
  if (location.protocol !== 'file:' && window.isSecureContext && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* The website still works without an installation. */ });
  }

  if (state.origin.id === DEFAULT_CITY.id && globalThis.EchoMoscowSnapshot) {
    const snapshot = decodeStations(globalThis.EchoMoscowSnapshot);
    state.rows = stationsNear(snapshot.stations, state.origin);
    state.updated = snapshot.updated;
    state.snapshot = true;
  }
  loadStations();
})();
