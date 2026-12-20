(() => {
  'use strict';

  const MIN_ZOOM = 3;
  const MAX_ZOOM = 18;
  const CITY_ZOOM = 11.6;
  const STYLE = 'https://tiles.openfreemap.org/styles/positron';
  const empty = { type: 'FeatureCollection', features: [] };
  const accent = '#176358';

  function point(item, properties = {}) {
    return { type: 'Feature', geometry: { type: 'Point', coordinates: [item.lon, item.lat] }, properties };
  }

  function collection(features) {
    return { type: 'FeatureCollection', features };
  }

  function availabilityMessage() {
    document.getElementById('map-message-title').textContent = 'Карта недоступна';
    document.getElementById('map-message-text').textContent = 'Станции по-прежнему можно открыть из списка.';
  }

  function createChargeMap(container, start, callbacks) {
    if (!globalThis.maplibregl) {
      availabilityMessage();
      return null;
    }
    let map;
    try {
      map = new maplibregl.Map({
        container, style: STYLE, center: [start.lon, start.lat], zoom: CITY_ZOOM,
        minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM, attributionControl: false,
        dragRotate: false, pitchWithRotate: false, cooperativeGestures: true,
        locale: {
          'ScrollZoomBlocker.CtrlMessage': 'Масштаб: Ctrl + прокрутка',
          'ScrollZoomBlocker.CmdMessage': 'Масштаб: ⌘ + прокрутка',
          'TouchPanBlocker.Message': 'Перемещайте карту двумя пальцами',
        },
      });
    } catch {
      availabilityMessage();
      return null;
    }

    let currentOrigin = start;
    let currentStations = [];
    let currentSelection = null;
    let sourcesReady = false;
    const fallback = setTimeout(availabilityMessage, 12000);

    function drawOrigin() {
      if (!sourcesReady) return;
      map.getSource('echo-origin').setData(point(currentOrigin));
    }

    function drawStations() {
      if (!sourcesReady) return;
      map.getSource('echo-stations').setData(collection(currentStations.map((station) => point(station, { id: station.id }))));
    }

    function drawSelected() {
      if (!sourcesReady) return;
      map.getSource('echo-selection').setData(currentSelection ? point(currentSelection) : empty);
    }

    function expandCluster(event) {
      const feature = event.features[0];
      map.getSource('echo-stations').getClusterExpansionZoom(feature.properties.cluster_id).then((zoom) => {
        map.easeTo({ center: feature.geometry.coordinates, zoom });
      }).catch(() => map.zoomIn());
    }

    function openStation(event) {
      callbacks.onStation(event.features[0].properties.id);
    }

    map.once('load', () => {
      clearTimeout(fallback);
      map.addSource('echo-stations', { type: 'geojson', data: empty, cluster: true, clusterRadius: 33, clusterMaxZoom: 14 });
      map.addSource('echo-origin', { type: 'geojson', data: empty });
      map.addSource('echo-selection', { type: 'geojson', data: empty });
      map.addLayer({
        id: 'echo-clusters', type: 'circle', source: 'echo-stations', filter: ['has', 'point_count'],
        paint: { 'circle-color': accent, 'circle-radius': ['step', ['get', 'point_count'], 15, 20, 19, 80, 23], 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' },
      });
      map.addLayer({
        id: 'echo-cluster-count', type: 'symbol', source: 'echo-stations', filter: ['has', 'point_count'],
        layout: { 'text-field': '{point_count_abbreviated}', 'text-size': 12, 'text-font': ['Noto Sans Regular'], 'text-allow-overlap': true },
        paint: { 'text-color': '#fff' },
      });
      map.addLayer({
        id: 'echo-individual', type: 'circle', source: 'echo-stations', filter: ['!', ['has', 'point_count']],
        paint: { 'circle-color': accent, 'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 6, 12, 8, 15, 11], 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' },
      });
      map.addLayer({
        id: 'echo-highlight', type: 'circle', source: 'echo-selection',
        paint: { 'circle-color': accent, 'circle-radius': 13, 'circle-stroke-width': 3, 'circle-stroke-color': '#fff' },
      });
      map.addLayer({
        id: 'echo-origin-halo', type: 'circle', source: 'echo-origin',
        paint: { 'circle-radius': 13, 'circle-color': '#2163c2', 'circle-opacity': .21 },
      });
      map.addLayer({
        id: 'echo-origin-dot', type: 'circle', source: 'echo-origin',
        paint: { 'circle-radius': 6, 'circle-color': '#2163c2', 'circle-stroke-width': 2, 'circle-stroke-color': '#fff' },
      });

      for (const layer of ['echo-clusters', 'echo-individual', 'echo-highlight']) {
        map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = 'pointer'; });
        map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; });
      }
      map.on('click', 'echo-clusters', expandCluster);
      map.on('click', 'echo-individual', openStation);
      map.on('click', 'echo-highlight', () => {
        if (currentSelection) callbacks.onStation(currentSelection.id);
      });

      sourcesReady = true;
      drawOrigin();
      drawStations();
      drawSelected();
      container.classList.add('ready');
      map.resize();
    });
    map.on('moveend', (event) => {
      if (event.originalEvent) callbacks.onPan();
    });
    map.on('error', () => {
      if (!sourcesReady) availabilityMessage();
    });
    map.getCanvas().setAttribute('aria-label', 'Интерактивная карта. Перемещайтесь стрелками или откройте станцию из списка.');

    return {
      center() {
        const { lat, lng } = map.getCenter().wrap();
        return { lat, lon: lng };
      },
      canvas: map.getCanvas(),
      ready: () => sourcesReady,
      setOrigin(origin) {
        currentOrigin = origin;
        drawOrigin();
        map.jumpTo({ center: [origin.lon, origin.lat], zoom: CITY_ZOOM });
      },
      setStations(stations) {
        currentStations = stations;
        drawStations();
      },
      focusStation(station) {
        currentSelection = station;
        drawSelected();
        map.easeTo({ center: [station.lon, station.lat], zoom: Math.max(map.getZoom(), 14) });
      },
      clearSelection() {
        currentSelection = null;
        drawSelected();
      },
      zoomIn: () => map.zoomIn(),
      zoomOut: () => map.zoomOut(),
    };
  }

  globalThis.createChargeMap = createChargeMap;
})();
