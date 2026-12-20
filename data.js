/* Parsing and distance calculations shared by the browser and the tests. */
(() => {
  'use strict';

  const SEARCH_RADIUS_KM = 20;
  const DEFAULT_CITY = Object.freeze({ id: 524901, name: 'Москва', region: 'Россия', lat: 55.75, lon: 37.62 });
  const STATION_ENDPOINTS = [
    'https://overpass.openstreetmap.fr/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];
  const connectors = {
    type1: { label: 'Type 1' },
    type2: { label: 'Type 2' },
    type2_cable: { label: 'Type 2' },
    type1_combo: { label: 'CCS1', dc: true },
    type2_combo: { label: 'CCS2', dc: true },
    chademo: { label: 'CHAdeMO', dc: true },
    gb_dc: { label: 'GB/T DC', dc: true },
    gbt_dc: { label: 'GB/T DC', dc: true },
    gb_ac: { label: 'GB/T AC' },
    gbt_ac: { label: 'GB/T AC' },
    nacs: { label: 'NACS' },
    nacs_cable: { label: 'NACS' },
    tesla_supercharger: { label: 'Tesla Supercharger', dc: true },
    tesla_destination: { label: 'Tesla Destination' },
    schuko: { label: 'Schuko' },
  };
  const privateAccess = new Set(['no', 'private', 'permit', 'residents', 'employees']);
  const accessNames = {
    yes: 'Общий доступ',
    permissive: 'Общий доступ',
    customers: 'Для клиентов',
    destination: 'Для посетителей',
  };

  function cleanText(value) {
    return typeof value === 'string' ? value.trim().slice(0, 180) : '';
  }

  function isPoint(lat, lon) {
    return Number.isFinite(lat) && lat >= -90 && lat <= 90 && Number.isFinite(lon) && lon >= -180 && lon <= 180;
  }

  function normalizedText(value) {
    return String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е').trim();
  }

  function distanceKm(start, end) {
    const radians = Math.PI / 180;
    const lat = (end.lat - start.lat) * radians;
    const lon = (end.lon - start.lon) * radians;
    const square = Math.sin(lat / 2) ** 2 + Math.cos(start.lat * radians) * Math.cos(end.lat * radians) * Math.sin(lon / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(square)));
  }

  function maxPower(value) {
    const readings = cleanText(value).split(';').map((reading) => {
      const match = reading.trim().match(/^(\d+(?:[.,]\d+)?)\s*(kW|W)$/i);
      if (!match) return 0;
      const number = Number(match[1].replace(',', '.'));
      return match[2].toLowerCase() === 'w' ? number / 1000 : number;
    });
    return Math.max(0, ...readings) || null;
  }

  function socketInfo(tags) {
    const sockets = new Map();
    for (const [key, connector] of Object.entries(connectors)) {
      const type = 'socket:' + key;
      const rating = cleanText(tags[type]).toLowerCase();
      if (rating !== 'yes' && !/^\d+(?:;\d+)*$/.test(rating)) continue;
      if (rating !== 'yes' && rating.split(';').every((count) => Number(count) === 0)) continue;
      const power = maxPower(tags[type + ':output']);
      const previous = sockets.get(connector.label);
      sockets.set(connector.label, {
        label: connector.label,
        dc: Boolean(connector.dc || previous?.dc || (connector.label === 'NACS' && power >= 50)),
        power: Math.max(previous?.power ?? 0, power ?? 0) || null,
      });
    }
    return [...sockets.values()];
  }

  function normalizeStation(element) {
    const type = element?.type;
    const osmId = element?.id;
    const tags = element?.tags;
    if (!['node', 'way', 'relation'].includes(type) || !Number.isSafeInteger(osmId) || osmId <= 0 ||
        tags?.amenity !== 'charging_station' || privateAccess.has(tags.access) ||
        tags.motorcar === 'no' || tags['motor_vehicle'] === 'no') return null;
    const lat = element.lat ?? element.center?.lat;
    const lon = element.lon ?? element.center?.lon;
    if (!isPoint(lat, lon)) return null;

    const sockets = socketInfo(tags);
    const operator = cleanText(tags['operator:ru'] || tags.operator);
    const brand = cleanText(tags['brand:ru'] || tags.brand);
    const named = cleanText(tags['name:ru'] || tags.name);
    const ref = cleanText(tags.ref);
    const address = [[tags['addr:street'] || tags['addr:place'], tags['addr:housenumber']]
      .map(cleanText).filter(Boolean).join(', '), tags['addr:city']].map(cleanText).filter(Boolean).join(' · ');
    const stationPower = maxPower(tags['charging_station:output']);
    return {
      id: type + '-' + osmId,
      type,
      osmId,
      lat,
      lon,
      name: named || ((brand || operator || 'Зарядная станция') + (ref ? ' № ' + ref : '')),
      address,
      operator,
      sockets,
      power: stationPower || Math.max(0, ...sockets.map((socket) => socket.power || 0)) || null,
      powerScope: stationPower ? 'station' : 'socket',
      billing: tags.fee === 'yes' ? 'Платная' : tags.fee === 'no' ? 'Без платы за зарядку по данным карты' : '',
      access: Object.hasOwn(accessNames, tags.access) ? accessNames[tags.access] : '',
      hours: cleanText(tags.opening_hours),
    };
  }

  function decodeStations(result) {
    if (!Array.isArray(result?.elements) || result.remark) throw new Error('Неполный ответ источника');
    const stations = new Map();
    for (const element of result.elements) {
      const station = normalizeStation(element);
      if (station) stations.set(station.id, station);
    }
    return {
      stations: [...stations.values()],
      updated: typeof result.osm3s?.timestamp_osm_base === 'string' ? result.osm3s.timestamp_osm_base : '',
    };
  }

  function stationsNear(stations, origin, limitKm = SEARCH_RADIUS_KM) {
    return stations
      .map((station) => ({ station, km: distanceKm(origin, station) }))
      .filter(({ km }) => km <= limitKm)
      .sort((a, b) => a.km - b.km || a.station.name.localeCompare(b.station.name, 'ru'));
  }

  function stationRequest(endpoint, origin, useCoarseLocation) {
    if (!isPoint(origin.lat, origin.lon)) throw new Error('Некорректная точка поиска');
    // 0.2° cells keep precise device coordinates out of the Overpass request.
    const coordinate = (value) => useCoarseLocation ? (Math.round(value * 5) / 5).toFixed(1) : value.toFixed(5);
    // Expand the broad query by more than the maximum ~16 km offset of that grid.
    const metres = useCoarseLocation ? 38000 : 20100;
    const url = new URL(endpoint);
    url.searchParams.set('data', '[out:json][timeout:12];nwr["amenity"="charging_station"]' +
      '(around:' + metres + ',' + coordinate(origin.lat) + ',' + coordinate(origin.lon) + ');out center;');
    return url;
  }

  function cityRequest(query) {
    const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
    url.search = new URLSearchParams({ name: query, language: 'ru', count: '15' });
    return url;
  }

  function decodeCities(input) {
    return (Array.isArray(input?.results) ? input.results : [])
      .filter((item) => typeof item?.feature_code === 'string' && item.feature_code.startsWith('PPL') && isPoint(item.latitude, item.longitude) && cleanText(item.name))
      .map((item) => ({
        id: item.id,
        name: cleanText(item.name),
        region: [...new Set([item.admin1, item.country].map(cleanText).filter(Boolean))].join(', '),
        lat: item.latitude,
        lon: item.longitude,
      }))
      .slice(0, 8);
  }

  function osmStationUrl(station) {
    return 'https://www.openstreetmap.org/' + station.type + '/' + station.osmId;
  }

  function directionsUrl(station) {
    const url = new URL('https://www.google.com/maps/dir/');
    url.search = new URLSearchParams({ api: '1', destination: station.lat + ',' + station.lon, travelmode: 'driving' });
    return url.href;
  }

  const api = { DEFAULT_CITY, SEARCH_RADIUS_KM, STATION_ENDPOINTS, cleanText, isPoint, normalizedText, distanceKm, maxPower,
    normalizeStation, decodeStations, stationsNear, stationRequest, cityRequest, decodeCities, osmStationUrl, directionsUrl };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.ChargeData = api;
})();
