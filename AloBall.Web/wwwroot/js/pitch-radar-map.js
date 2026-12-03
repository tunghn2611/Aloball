/**
 * AloBall Scientific Pitch Radar Map
 * - Google Maps HiDPI (scale=2, Vietnamese) Street / Hybrid Satellite / Terrain + Carto Dark
 * - Browser Geolocation API (real user GPS + draggable marker + city quick-jump fallback)
 * - Concentric Geodesic Radar Rings (0-5km, 0-15km, 0-30km) using WGS-84 Haversine
 * - Dual-layer Pitch Discovery: AloBall Partner Venues + Live OpenStreetMap Football Pitches (Overpass API)
 * - Real Road Turn-by-Turn Routing via OSRM (Google-Maps-style blue polyline + distance & travel time)
 */
(function () {
    'use strict';

    var EARTH_RADIUS_KM = 6371.0088;
    var DEFAULT_CENTER = { lat: 21.0245, lng: 105.8018, label: 'Cầu Giấy, Hà Nội' };
    var RING_DISTANCES_KM = [5, 15, 30];

    function toRad(deg) {
        return deg * (Math.PI / 180);
    }

    function haversineKm(lat1, lng1, lat2, lng2) {
        var dLat = toRad(lat2 - lat1);
        var dLng = toRad(lng2 - lng1);
        var r1 = toRad(lat1);
        var r2 = toRad(lat2);
        var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(r1) * Math.cos(r2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
        return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatVndShort(price) {
        if (!price || isNaN(price)) return '';
        var n = Number(price);
        if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'tr';
        if (n >= 1000) return Math.round(n / 1000) + 'k';
        return n.toString();
    }

    function formatVndFull(price) {
        if (!price || isNaN(price)) return 'Liên hệ';
        return Number(price).toLocaleString('vi-VN') + 'đ/giờ';
    }

    function estimateDriveMins(km) {
        return Math.max(2, Math.round((km / 24) * 60));
    }

    function createPartnerPinIcon(price) {
        var priceTag = price ? '<span class="aloball-pitch-pin-price">' + escapeHtml(formatVndShort(price)) + '</span>' : '';
        var svg =
            '<svg width="32" height="40" viewBox="0 0 32 40" fill="none" xmlns="http://www.w3.org/2000/svg">' +
            '<path d="M16 1C7.716 1 1 7.716 1 16C1 26.8 16 39 16 39C16 39 31 26.8 31 16C31 7.716 24.284 1 16 1Z" fill="#059669" stroke="#FFFFFF" stroke-width="2"/>' +
            '<circle cx="16" cy="15.5" r="7.5" fill="#FFFFFF"/>' +
            '<path d="M16 10.7L19.6 13.3L18.2 17.6H13.8L12.4 13.3L16 10.7Z" fill="#064E3B"/>' +
            '<path d="M16 10.7V8.3M19.6 13.3L22.3 12.3M18.2 17.6L19.9 20M13.8 17.6L12.1 20M12.4 13.3L9.7 12.3" stroke="#064E3B" stroke-width="1.2" stroke-linecap="round"/>' +
            '</svg>';
        return L.divIcon({
            className: 'aloball-pitch-pin-wrap',
            html: '<div class="aloball-pitch-pin">' + priceTag + svg + '</div>',
            iconSize: [44, 52],
            iconAnchor: [22, 50],
            popupAnchor: [0, -46]
        });
    }

    function createOsmPinIcon() {
        var svg =
            '<svg width="26" height="34" viewBox="0 0 32 40" fill="none" xmlns="http://www.w3.org/2000/svg">' +
            '<path d="M16 1C7.716 1 1 7.716 1 16C1 26.8 16 39 16 39C16 39 31 26.8 31 16C31 7.716 24.284 1 16 1Z" fill="#EA580C" stroke="#FFFFFF" stroke-width="2.2"/>' +
            '<circle cx="16" cy="15.5" r="6.5" fill="#FFFFFF"/>' +
            '<circle cx="16" cy="15.5" r="3.2" fill="#EA580C"/>' +
            '</svg>';
        return L.divIcon({
            className: 'aloball-pitch-pin-wrap',
            html: '<div class="aloball-pitch-pin">' + svg + '</div>',
            iconSize: [28, 36],
            iconAnchor: [14, 35],
            popupAnchor: [0, -32]
        });
    }

    function createUserPinIcon() {
        return L.divIcon({
            className: 'aloball-user-pin-wrap',
            html: '<div class="aloball-user-pin" title="Vị trí của bạn (kéo để đổi điểm xuất phát)"><span class="user-pulse"></span><span class="user-core"></span></div>',
            iconSize: [24, 24],
            iconAnchor: [12, 12]
        });
    }

    function initPitchRadarMap() {
        var mapEl = document.getElementById('aloballPitchRadarMap');
        var dataEl = document.getElementById('aloballVenueMapData');
        if (!mapEl || !dataEl || typeof L === 'undefined') return;

        var config = {};
        try {
            config = JSON.parse(dataEl.textContent || '{}');
        } catch (e) {
            config = { venues: [], canBook: false, bookingBaseUrl: '/Contact/CreatePitchBookingRequest', detailsBaseUrl: '/Contact/PitchVenueDetails', tomorrowDate: '' };
        }

        var partnerVenues = Array.isArray(config.venues) ? config.venues : [];
        var osmPitches = [];
        var osmCache = {};
        var osmAbortController = null;

        var state = {
            userLat: DEFAULT_CENTER.lat,
            userLng: DEFAULT_CENTER.lng,
            userAccuracyM: null,
            hasRealGps: false,
            locationLabel: DEFAULT_CENTER.label,
            radiusKm: 15, // default 0-15km (options: 5, 15, 30, 0 = all)
            sourceFilter: 'all', // 'all' | 'partner' | 'osm'
            layerKey: 'roadmap',
            pickPointMode: false
        };

        // 1. Initialize Leaflet Map with Retina Google Tiles (custom Google-Maps-style control dock below)
        var map = L.map(mapEl, {
            center: [state.userLat, state.userLng],
            zoom: 12,
            zoomControl: false,
            scrollWheelZoom: true,
            preferCanvas: true
        });

        L.control.scale({ metric: true, imperial: false, maxWidth: 130 }).addTo(map);

        var tileLayers = {
            roadmap: L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&hl=vi&scale=2&x={x}&y={y}&z={z}', {
                subdomains: ['0', '1', '2', '3'],
                maxZoom: 21,
                maxNativeZoom: 20,
                attribution: '&copy; Google Maps · AloBall GIS'
            }),
            hybrid: L.tileLayer('https://mt{s}.google.com/vt/lyrs=y&hl=vi&scale=2&x={x}&y={y}&z={z}', {
                subdomains: ['0', '1', '2', '3'],
                maxZoom: 21,
                maxNativeZoom: 20,
                attribution: '&copy; Google Satellite · AloBall GIS'
            }),
            terrain: L.tileLayer('https://mt{s}.google.com/vt/lyrs=p&hl=vi&scale=2&x={x}&y={y}&z={z}', {
                subdomains: ['0', '1', '2', '3'],
                maxZoom: 20,
                maxNativeZoom: 18,
                attribution: '&copy; Google Terrain · AloBall GIS'
            }),
            dark: L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
                subdomains: 'abcd',
                maxZoom: 20,
                attribution: '&copy; CARTO · OpenStreetMap'
            }),
            fallback: L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
                subdomains: 'abcd',
                maxZoom: 20,
                attribution: '&copy; OpenStreetMap · CARTO'
            })
        };

        var tileErrorCount = 0;
        var currentTileLayer = tileLayers.roadmap.addTo(map);
        tileLayers.roadmap.on('tileerror', function () {
            tileErrorCount++;
            if (tileErrorCount >= 6 && state.layerKey === 'roadmap') {
                map.removeLayer(currentTileLayer);
                currentTileLayer = tileLayers.fallback.addTo(map);
            }
        });

        // Feature Groups
        var ringsLayer = L.layerGroup().addTo(map);
        var userLayer = L.layerGroup().addTo(map);
        var routeLayer = L.layerGroup().addTo(map);
        var markersLayer = L.layerGroup().addTo(map);
        var searchPinLayer = L.layerGroup().addTo(map);
        var partnerMarkersById = {};

        // DOM references
        var shellEl = document.getElementById('pitchRadarShell');
        var gpsStatusEl = document.getElementById('radarGpsStatusText');
        var gpsDotEl = document.getElementById('radarGpsDot');
        var telemetryEl = document.getElementById('radarTelemetryText');
        var routeCardEl = document.getElementById('radarRouteCard');
        var routeDestEl = document.getElementById('radarRouteDest');
        var routeDistEl = document.getElementById('radarRouteDist');
        var routeTimeEl = document.getElementById('radarRouteTime');
        var routeNoteEl = document.getElementById('radarRouteNote');
        var routeGmapsEl = document.getElementById('radarRouteGmaps');
        var radiusAlertEl = document.getElementById('venueRadiusNotice');

        function setGpsStatus(mode, text) {
            if (gpsStatusEl) gpsStatusEl.textContent = text;
            if (gpsDotEl) {
                gpsDotEl.className = 'gps-pulse-dot ' + (mode === 'loading' ? 'is-loading' : mode === 'fallback' ? 'is-fallback' : '');
            }
        }

        function drawUserAndRings(fitToActiveRing) {
            userLayer.clearLayers();
            ringsLayer.clearLayers();

            // Accuracy circle if real GPS
            if (state.userAccuracyM && state.userAccuracyM > 0 && state.userAccuracyM < 3000) {
                L.circle([state.userLat, state.userLng], {
                    radius: state.userAccuracyM,
                    color: '#1a73e8',
                    weight: 1,
                    fillColor: '#1a73e8',
                    fillOpacity: 0.14,
                    interactive: false
                }).addTo(userLayer);
            }

            // Draggable blue Google-style user location marker
            var userMarker = L.marker([state.userLat, state.userLng], {
                icon: createUserPinIcon(),
                draggable: true,
                zIndexOffset: 1000
            }).addTo(userLayer);

            userMarker.bindTooltip('Vị trí của bạn · Kéo để đổi điểm quét', { direction: 'top', offset: [0, -10] });
            userMarker.on('dragend', function (ev) {
                var pos = ev.target.getLatLng();
                setOrigin(pos.lat, pos.lng, null, false, 'Điểm ghim tùy chỉnh');
            });

            // Scientific Concentric Distance Rings (5km, 15km, 30km)
            var activeCircle = null;
            RING_DISTANCES_KM.forEach(function (km) {
                var isSelected = state.radiusKm === km;
                var isOutside = state.radiusKm > 0 && km > state.radiusKm;
                var circle = L.circle([state.userLat, state.userLng], {
                    radius: km * 1000,
                    color: isSelected ? '#10b981' : isOutside ? 'rgba(100,116,139,0.28)' : 'rgba(16,185,129,0.5)',
                    weight: isSelected ? 2.5 : 1.3,
                    dashArray: isSelected ? null : '6 6',
                    fillColor: '#10b981',
                    fillOpacity: isSelected ? 0.06 : 0,
                    interactive: false
                }).addTo(ringsLayer);

                if (isSelected) activeCircle = circle;

                // Geodesic North label on each ring (1 deg lat ~= 111.32 km)
                if (!isOutside || state.radiusKm === 0) {
                    var labelLat = state.userLat + (km / 111.32);
                    L.marker([labelLat, state.userLng], {
                        interactive: false,
                        icon: L.divIcon({
                            className: 'radar-ring-label-wrap',
                            html: '<span class="radar-ring-label">' + km + ' km</span>',
                            iconSize: [48, 20],
                            iconAnchor: [24, 10]
                        })
                    }).addTo(ringsLayer);
                }
            });

            if (fitToActiveRing) {
                if (activeCircle) {
                    map.flyToBounds(activeCircle.getBounds(), { padding: [30, 30], duration: 0.7, maxZoom: 14 });
                } else {
                    map.flyTo([state.userLat, state.userLng], 11, { duration: 0.7 });
                }
            }
        }

        function buildPartnerPopupHtml(v, distKm) {
            var bookUrl = config.bookingBaseUrl + '?venueId=' + encodeURIComponent(v.id) +
                (config.tomorrowDate ? '&date=' + encodeURIComponent(config.tomorrowDate) : '') + '&start=19:00&end=20:30';
            var detailUrl = config.detailsBaseUrl + '/' + encodeURIComponent(v.id);
            var gmapsDirUrl = 'https://www.google.com/maps/dir/?api=1&origin=' +
                state.userLat.toFixed(6) + ',' + state.userLng.toFixed(6) +
                '&destination=' + v.lat.toFixed(6) + ',' + v.lng.toFixed(6) + '&travelmode=driving';

            var coverHtml = v.imageUrl
                ? '<div class="map-popup-cover" style="background-image:url(\'' + escapeHtml(v.imageUrl) + '\')">' +
                  '<span class="badge bg-success position-absolute top-0 start-0 m-2">Đối tác AloBall</span>' +
                  '<span class="badge bg-dark bg-opacity-75 position-absolute top-0 end-0 m-2">' + (v.totalPitches || 4) + ' sân con</span></div>'
                : '';

            var bookBtn = config.canBook
                ? '<a href="' + bookUrl + '" class="btn btn-success text-white"><i class="bi bi-calendar-check"></i> Đặt sân 19:00</a>'
                : '<a href="' + detailUrl + '" class="btn btn-success text-white"><i class="bi bi-eye"></i> Xem chi tiết</a>';

            return '<div class="map-popup-card">' + coverHtml +
                '<div class="map-popup-body">' +
                '<div class="map-popup-title">' + escapeHtml(v.name) + '</div>' +
                '<div class="map-popup-meta"><i class="bi bi-geo-alt-fill text-danger me-1"></i>' + escapeHtml(v.fullAddress) + '</div>' +
                '<div class="map-popup-dist-row">' +
                '<span><strong class="text-success">' + distKm.toFixed(1) + ' km</strong> · ~' + estimateDriveMins(distKm) + ' phút</span>' +
                '<strong class="text-dark">' + escapeHtml(formatVndFull(v.indicativePricePerHour)) + '</strong>' +
                '</div>' +
                '<div class="small text-muted mb-2">Sân ' + escapeHtml(v.supportedFormats) + ' · ' + escapeHtml(v.surfaceType) + '</div>' +
                '<div class="map-popup-actions">' +
                '<button type="button" class="btn btn-primary js-draw-route" data-lat="' + v.lat + '" data-lng="' + v.lng + '" data-name="' + escapeHtml(v.name) + '"><i class="bi bi-sign-turn-right-fill"></i> Vẽ cung đường</button>' +
                bookBtn +
                '</div>' +
                '<div class="mt-2 text-center"><a href="' + gmapsDirUrl + '" target="_blank" rel="noopener noreferrer" class="small text-decoration-none fw-semibold"><i class="bi bi-box-arrow-up-right me-1"></i>Mở dẫn đường Google Maps</a></div>' +
                '</div></div>';
        }

        function buildOsmPopupHtml(p, distKm) {
            var gmapsDirUrl = 'https://www.google.com/maps/dir/?api=1&origin=' +
                state.userLat.toFixed(6) + ',' + state.userLng.toFixed(6) +
                '&destination=' + p.lat.toFixed(6) + ',' + p.lng.toFixed(6) + '&travelmode=driving';

            var metaBits = [];
            if (p.surface) metaBits.push('Mặt sân: ' + p.surface);
            if (p.lit) metaBits.push('Có đèn chiếu sáng');
            if (p.address) metaBits.push(p.address);
            var metaLine = metaBits.length ? metaBits.join(' · ') : 'Sân bóng đá khu vực gần bạn (OpenStreetMap)';

            return '<div class="map-popup-card">' +
                '<div class="map-popup-body">' +
                '<span class="badge bg-warning-subtle text-warning-emphasis border border-warning mb-1">Sân bóng thực tế gần bạn</span>' +
                '<div class="map-popup-title">' + escapeHtml(p.name) + '</div>' +
                '<div class="map-popup-meta">' + escapeHtml(metaLine) + '</div>' +
                '<div class="map-popup-dist-row">' +
                '<span><strong class="text-primary">' + distKm.toFixed(1) + ' km</strong> · ~' + estimateDriveMins(distKm) + ' phút</span>' +
                '<span class="text-muted">' + p.lat.toFixed(4) + ', ' + p.lng.toFixed(4) + '</span>' +
                '</div>' +
                '<div class="map-popup-actions">' +
                '<button type="button" class="btn btn-primary js-draw-route" data-lat="' + p.lat + '" data-lng="' + p.lng + '" data-name="' + escapeHtml(p.name) + '"><i class="bi bi-sign-turn-right-fill"></i> Vẽ cung đường</button>' +
                '<a href="' + gmapsDirUrl + '" target="_blank" rel="noopener noreferrer" class="btn btn-outline-success"><i class="bi bi-map"></i> Google Maps</a>' +
                '</div>' +
                '</div></div>';
        }

        function updateRadiusCounts() {
            var allPoints = [];
            if (state.sourceFilter !== 'osm') {
                partnerVenues.forEach(function (v) { allPoints.push({ lat: v.lat, lng: v.lng }); });
            }
            if (state.sourceFilter !== 'partner') {
                osmPitches.forEach(function (p) { allPoints.push({ lat: p.lat, lng: p.lng }); });
            }

            var c5 = 0, c15 = 0, c30 = 0;
            allPoints.forEach(function (pt) {
                var d = haversineKm(state.userLat, state.userLng, pt.lat, pt.lng);
                if (d <= 5) c5++;
                if (d <= 15) c15++;
                if (d <= 30) c30++;
            });

            var el5 = document.getElementById('radarCount5');
            var el15 = document.getElementById('radarCount15');
            var el30 = document.getElementById('radarCount30');
            var elAll = document.getElementById('radarCountAll');
            if (el5) el5.textContent = c5;
            if (el15) el15.textContent = c15;
            if (el30) el30.textContent = c30;
            if (elAll) elAll.textContent = allPoints.length;
        }

        function syncVenueCardsWithRadius() {
            var grid = document.getElementById('partnerVenueGrid');
            if (!grid) return;

            var cols = Array.prototype.slice.call(grid.querySelectorAll('.js-venue-card-col'));
            var visiblePartnerCount = 0;

            cols.forEach(function (col) {
                var lat = parseFloat(col.getAttribute('data-lat'));
                var lng = parseFloat(col.getAttribute('data-lng'));
                if (isNaN(lat) || isNaN(lng)) return;

                var d = haversineKm(state.userLat, state.userLng, lat, lng);
                col.setAttribute('data-dist-km', d.toFixed(2));

                var distBadge = col.querySelector('.js-venue-dist-badge');
                if (distBadge) {
                    distBadge.classList.remove('d-none');
                    distBadge.classList.toggle('is-near', d <= 5);
                    distBadge.innerHTML = '<i class="bi bi-cursor-fill"></i> Cách bạn ' + d.toFixed(1) + ' km';
                }

                var withinRadius = state.radiusKm === 0 || d <= state.radiusKm;
                col.classList.toggle('d-none', !withinRadius);
                if (withinRadius) visiblePartnerCount++;
            });

            // Sort nearest-first in the grid
            cols.sort(function (a, b) {
                return parseFloat(a.getAttribute('data-dist-km') || '9999') - parseFloat(b.getAttribute('data-dist-km') || '9999');
            });
            cols.forEach(function (col) { grid.appendChild(col); });

            var visibleCountEl = document.getElementById('partnerVisibleCount');
            if (visibleCountEl) visibleCountEl.textContent = visiblePartnerCount;

            if (radiusAlertEl) {
                if (state.radiusKm > 0 && visiblePartnerCount === 0 && cols.length > 0) {
                    radiusAlertEl.classList.remove('d-none');
                    radiusAlertEl.innerHTML =
                        '<div class="d-flex flex-wrap align-items-center justify-content-between gap-2">' +
                        '<span><i class="bi bi-radar me-1 text-primary"></i>Chưa có <strong>sân đối tác AloBall</strong> nào trong bán kính <strong>0 – ' + state.radiusKm + ' km</strong> (bạn vẫn có thể xem các sân thực tế màu cam trên bản đồ hoặc mở rộng bán kính).</span>' +
                        '<button type="button" class="btn btn-sm btn-arena-outline js-expand-all-radius">Hiện tất cả sân đối tác</button>' +
                        '</div>';
                    var expandBtn = radiusAlertEl.querySelector('.js-expand-all-radius');
                    if (expandBtn) {
                        expandBtn.addEventListener('click', function () { selectRadius(0, true); });
                    }
                } else {
                    radiusAlertEl.classList.add('d-none');
                }
            }
        }

        function renderMarkers() {
            markersLayer.clearLayers();
            partnerMarkersById = {};
            var shownPartners = 0;
            var shownOsm = 0;

            if (state.sourceFilter !== 'osm') {
                partnerVenues.forEach(function (v) {
                    var d = haversineKm(state.userLat, state.userLng, v.lat, v.lng);
                    if (state.radiusKm > 0 && d > state.radiusKm) return;

                    var marker = L.marker([v.lat, v.lng], {
                        icon: createPartnerPinIcon(v.indicativePricePerHour),
                        zIndexOffset: 500
                    });
                    marker.bindPopup(buildPartnerPopupHtml(v, d), { className: 'aloball-map-popup', maxWidth: 300 });
                    marker.bindTooltip(escapeHtml(v.name) + ' · ' + d.toFixed(1) + ' km', { direction: 'top', offset: [0, -44] });
                    marker.addTo(markersLayer);
                    partnerMarkersById[v.id] = marker;
                    shownPartners++;
                });
            }

            if (state.sourceFilter !== 'partner') {
                osmPitches.forEach(function (p) {
                    var d = haversineKm(state.userLat, state.userLng, p.lat, p.lng);
                    if (state.radiusKm > 0 && d > state.radiusKm) return;

                    var marker = L.marker([p.lat, p.lng], {
                        icon: createOsmPinIcon(),
                        zIndexOffset: 200
                    });
                    marker.bindPopup(buildOsmPopupHtml(p, d), { className: 'aloball-map-popup', maxWidth: 300 });
                    marker.bindTooltip(escapeHtml(p.name) + ' · ' + d.toFixed(1) + ' km', { direction: 'top', offset: [0, -32] });
                    marker.addTo(markersLayer);
                    shownOsm++;
                });
            }

            updateRadiusCounts();
            syncVenueCardsWithRadius();

            if (telemetryEl) {
                var radiusLabel = state.radiusKm > 0 ? ('0 – ' + state.radiusKm + ' km') : 'Toàn quốc';
                telemetryEl.textContent =
                    state.userLat.toFixed(4) + '°N, ' + state.userLng.toFixed(4) + '°E · Bán kính ' + radiusLabel +
                    ' · Hiển thị ' + (shownPartners + shownOsm) + ' sân (' + shownPartners + ' đối tác + ' + shownOsm + ' sân bản đồ)';
            }
        }

        // Fetch Real-World Football Pitches around User GPS (client-side Overpass API, zero Vercel CPU)
        function fetchNearbyOsmPitches(lat, lng) {
            var cacheKey = lat.toFixed(2) + ',' + lng.toFixed(2);
            if (osmCache[cacheKey]) {
                osmPitches = osmCache[cacheKey];
                renderMarkers();
                return;
            }

            if (osmAbortController) {
                try { osmAbortController.abort(); } catch (e) { }
            }
            osmAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;

            // Query 30km radius once so switching 5 / 15 / 30km is instant with zero extra API calls!
            var query =
                '[out:json][timeout:14];(' +
                'nwr["leisure"="pitch"]["sport"~"soccer|football"](around:30000,' + lat.toFixed(5) + ',' + lng.toFixed(5) + ');' +
                'nwr["leisure"="stadium"]["sport"~"soccer|football"](around:30000,' + lat.toFixed(5) + ',' + lng.toFixed(5) + ');' +
                ');out center 120;';

            var endpoints = [
                'https://overpass-api.de/api/interpreter',
                'https://overpass.kumi.systems/api/interpreter'
            ];

            function tryEndpoint(idx) {
                if (idx >= endpoints.length) return;
                fetch(endpoints[idx], {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                    body: 'data=' + encodeURIComponent(query),
                    signal: osmAbortController ? osmAbortController.signal : undefined
                })
                    .then(function (r) {
                        if (!r.ok) throw new Error('Overpass HTTP ' + r.status);
                        return r.json();
                    })
                    .then(function (json) {
                        var elements = (json && Array.isArray(json.elements)) ? json.elements : [];
                        var parsed = [];
                        var seenGrid = {};

                        elements.forEach(function (el) {
                            var pLat = el.lat != null ? el.lat : (el.center ? el.center.lat : null);
                            var pLng = el.lon != null ? el.lon : (el.center ? el.center.lon : null);
                            if (pLat == null || pLng == null) return;

                            var tags = el.tags || {};
                            var rawName = tags.name || tags['name:vi'] || tags.operator || '';
                            if (!rawName) {
                                // Only keep unnamed pitches if within 5km so 30km map stays clean and sharp
                                if (haversineKm(lat, lng, pLat, pLng) > 5) return;
                                rawName = tags.leisure === 'stadium' ? 'Sân vận động bóng đá' : 'Sân bóng đá khu vực';
                            }

                            // Deduplicate within ~120m of existing Partner Venues or already parsed OSM pitches
                            var gridKey = Math.round(pLat * 800) + ':' + Math.round(pLng * 800);
                            if (seenGrid[gridKey]) return;
                            seenGrid[gridKey] = true;

                            var overlapsPartner = partnerVenues.some(function (pv) {
                                return haversineKm(pv.lat, pv.lng, pLat, pLng) < 0.14;
                            });
                            if (overlapsPartner) return;

                            var addrParts = [tags['addr:housenumber'], tags['addr:street'], tags['addr:suburb'], tags['addr:district']].filter(Boolean);
                            parsed.push({
                                id: 'osm-' + el.type + '-' + el.id,
                                name: rawName,
                                lat: pLat,
                                lng: pLng,
                                surface: tags.surface === 'artificial_turf' ? 'Cỏ nhân tạo' : tags.surface === 'grass' ? 'Cỏ tự nhiên' : '',
                                lit: tags.lit === 'yes',
                                address: addrParts.join(', ')
                            });
                        });

                        osmCache[cacheKey] = parsed;
                        osmPitches = parsed;
                        renderMarkers();
                    })
                    .catch(function (err) {
                        if (err && err.name === 'AbortError') return;
                        tryEndpoint(idx + 1);
                    });
            }

            tryEndpoint(0);
        }

        // Draw Real Road Route via OSRM (Google Maps blue polyline style)
        function drawRouteTo(destLat, destLng, destName) {
            routeLayer.clearLayers();
            var straightKm = haversineKm(state.userLat, state.userLng, destLat, destLng);
            var gmapsDirUrl = 'https://www.google.com/maps/dir/?api=1&origin=' +
                state.userLat.toFixed(6) + ',' + state.userLng.toFixed(6) +
                '&destination=' + destLat.toFixed(6) + ',' + destLng.toFixed(6) + '&travelmode=driving';

            if (routeCardEl) {
                routeCardEl.classList.remove('d-none');
                if (routeDestEl) routeDestEl.textContent = destName || 'Sân bóng đã chọn';
                if (routeDistEl) routeDistEl.textContent = 'Đang tính cung đường...';
                if (routeTimeEl) routeTimeEl.textContent = '—';
                if (routeNoteEl) routeNoteEl.textContent = 'Khoảng cách chim bay: ' + straightKm.toFixed(1) + ' km';
                if (routeGmapsEl) routeGmapsEl.setAttribute('href', gmapsDirUrl);
            }

            var osrmUrl = 'https://router.project-osrm.org/route/v1/driving/' +
                state.userLng.toFixed(6) + ',' + state.userLat.toFixed(6) + ';' +
                destLng.toFixed(6) + ',' + destLat.toFixed(6) +
                '?overview=full&geometries=geojson';

            fetch(osrmUrl)
                .then(function (r) {
                    if (!r.ok) throw new Error('OSRM HTTP ' + r.status);
                    return r.json();
                })
                .then(function (data) {
                    var route = data && data.routes && data.routes[0];
                    if (!route || !route.geometry || !Array.isArray(route.geometry.coordinates)) {
                        throw new Error('No route geometry');
                    }

                    var latLngs = route.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
                    // Double-layer Google Maps style casing + vibrant blue path
                    L.polyline(latLngs, { color: '#1e3a8a', weight: 8, opacity: 0.72, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
                    var mainLine = L.polyline(latLngs, { color: '#1a73e8', weight: 4.8, opacity: 0.98, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);

                    map.flyToBounds(mainLine.getBounds(), { padding: [55, 55], duration: 0.7 });

                    var roadKm = (route.distance / 1000).toFixed(1);
                    var mins = Math.max(2, Math.round(route.duration / 60));
                    if (routeDistEl) routeDistEl.textContent = roadKm + ' km (đường bộ)';
                    if (routeTimeEl) routeTimeEl.textContent = '~' + mins + ' phút đi xe';
                    if (routeNoteEl) routeNoteEl.textContent = 'Chim bay: ' + straightKm.toFixed(1) + ' km · Cung đường tối ưu thực tế';
                })
                .catch(function () {
                    // Clean geodesic fallback line if OSRM is temporarily unreachable
                    var fallbackLine = L.polyline([[state.userLat, state.userLng], [destLat, destLng]], {
                        color: '#1a73e8',
                        weight: 4,
                        dashArray: '8 8',
                        opacity: 0.9
                    }).addTo(routeLayer);
                    map.flyToBounds(fallbackLine.getBounds(), { padding: [55, 55], duration: 0.65 });
                    if (routeDistEl) routeDistEl.textContent = straightKm.toFixed(1) + ' km (đường thẳng)';
                    if (routeTimeEl) routeTimeEl.textContent = '~' + estimateDriveMins(straightKm) + ' phút ước tính';
                    if (routeNoteEl) routeNoteEl.textContent = 'Bấm nút bên dưới để mở dẫn đường chi tiết từng ngã rẽ trên Google Maps.';
                });
        }

        function clearRoute() {
            routeLayer.clearLayers();
            if (routeCardEl) routeCardEl.classList.add('d-none');
        }

        function setOrigin(lat, lng, accuracyM, isRealGps, label) {
            state.userLat = lat;
            state.userLng = lng;
            state.userAccuracyM = accuracyM;
            state.hasRealGps = isRealGps;
            state.locationLabel = label || (lat.toFixed(4) + ', ' + lng.toFixed(4));

            clearRoute();
            if (isRealGps) {
                var accText = accuracyM ? (' (±' + Math.round(accuracyM) + 'm)') : '';
                setGpsStatus('live', 'Đã định vị GPS thực tế' + accText + ' · ' + lat.toFixed(4) + '°N, ' + lng.toFixed(4) + '°E');
            } else {
                setGpsStatus('fallback', 'Tâm quét hiện tại: ' + state.locationLabel + ' (kéo chấm xanh hoặc bấm Định vị GPS)');
            }

            drawUserAndRings(true);
            renderMarkers();
            if (state.sourceFilter === 'osm') {
                fetchNearbyOsmPitches(lat, lng);
            }
        }

        function selectRadius(km, shouldFit) {
            state.radiusKm = km;
            document.querySelectorAll('.js-radar-radius').forEach(function (btn) {
                btn.classList.toggle('active', parseInt(btn.getAttribute('data-radius') || '0', 10) === km);
            });
            drawUserAndRings(shouldFit !== false);
            renderMarkers();
        }

        function requestUserGeolocation(userTriggered) {
            if (!navigator.geolocation) {
                setGpsStatus('fallback', 'Trình duyệt không hỗ trợ GPS · Đang dùng tâm Cầu Giấy, Hà Nội');
                setOrigin(DEFAULT_CENTER.lat, DEFAULT_CENTER.lng, null, false, DEFAULT_CENTER.label);
                return;
            }

            setGpsStatus('loading', 'Đang yêu cầu quyền truy cập vị trí GPS của bạn...');
            navigator.geolocation.getCurrentPosition(
                function (pos) {
                    setOrigin(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy, true, 'Vị trí GPS của bạn');
                },
                function (err) {
                    var reason = err && err.code === 1
                        ? 'Bạn chưa cấp quyền vị trí GPS'
                        : 'Không lấy được tín hiệu GPS tự động';
                    setGpsStatus('fallback', reason + ' · Đang hiển thị từ ' + state.locationLabel + ' (có thể kéo chấm xanh hoặc chọn khu vực)');
                    if (!userTriggered) {
                        drawUserAndRings(true);
                        renderMarkers();
                    }
                },
                { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 }
            );
        }

        // Event Delegation for Popup "Vẽ cung đường" buttons
        map.on('popupopen', function (e) {
            var popupEl = e.popup && e.popup.getElement ? e.popup.getElement() : null;
            if (!popupEl) return;
            var routeBtn = popupEl.querySelector('.js-draw-route');
            if (routeBtn) {
                routeBtn.addEventListener('click', function () {
                    var lat = parseFloat(routeBtn.getAttribute('data-lat'));
                    var lng = parseFloat(routeBtn.getAttribute('data-lng'));
                    var name = routeBtn.getAttribute('data-name') || '';
                    if (!isNaN(lat) && !isNaN(lng)) drawRouteTo(lat, lng, name);
                });
            }
        });

        // Map click when Pick-Point mode is active
        map.on('click', function (ev) {
            if (!state.pickPointMode) return;
            state.pickPointMode = false;
            var pickBtn = document.getElementById('btnRadarPickPoint');
            if (pickBtn) pickBtn.classList.remove('active');
            mapEl.style.cursor = '';
            setOrigin(ev.latlng.lat, ev.latlng.lng, null, false, 'Điểm chọn trên bản đồ');
        });

        // Toolbar Controls
        var locateBtn = document.getElementById('btnRadarLocateMe');
        if (locateBtn) {
            locateBtn.addEventListener('click', function () { requestUserGeolocation(true); });
        }

        var pickPointBtn = document.getElementById('btnRadarPickPoint');
        if (pickPointBtn) {
            pickPointBtn.addEventListener('click', function () {
                state.pickPointMode = !state.pickPointMode;
                pickPointBtn.classList.toggle('active', state.pickPointMode);
                mapEl.style.cursor = state.pickPointMode ? 'crosshair' : '';
                if (state.pickPointMode) {
                    setGpsStatus('loading', 'Chạm vào bất kỳ điểm nào trên bản đồ để đặt vị trí của bạn...');
                }
            });
        }

        var fullscreenBtn = document.getElementById('btnRadarFullscreen');
        var fullscreenFloatBtn = document.getElementById('btnMapFullscreenFloat');
        var zoomInBtn = document.getElementById('btnMapZoomIn');
        var zoomOutBtn = document.getElementById('btnMapZoomOut');
        var fitRadiusBtn = document.getElementById('btnMapFitRadius');
        var zoomReadoutEl = document.getElementById('radarZoomLevel');

        function updateZoomReadout() {
            if (zoomReadoutEl) zoomReadoutEl.textContent = map.getZoom() + 'x';
        }
        map.on('zoomend', updateZoomReadout);
        updateZoomReadout();

        if (zoomInBtn) {
            zoomInBtn.addEventListener('click', function () { map.zoomIn(); });
        }
        if (zoomOutBtn) {
            zoomOutBtn.addEventListener('click', function () { map.zoomOut(); });
        }
        if (fitRadiusBtn) {
            fitRadiusBtn.addEventListener('click', function () { drawUserAndRings(true); });
        }

        function syncFullscreenUi(isFs) {
            if (!shellEl) return;
            shellEl.classList.toggle('is-fullscreen', isFs);
            document.body.classList.toggle('aloball-map-fs-lock', isFs);
            if (fullscreenBtn) {
                fullscreenBtn.classList.toggle('active', isFs);
                fullscreenBtn.innerHTML = isFs
                    ? '<i class="bi bi-fullscreen-exit"></i> Thu nhỏ (ESC)'
                    : '<i class="bi bi-arrows-fullscreen"></i> Toàn màn hình';
            }
            if (fullscreenFloatBtn) {
                fullscreenFloatBtn.classList.toggle('active', isFs);
                fullscreenFloatBtn.innerHTML = isFs
                    ? '<i class="bi bi-fullscreen-exit"></i>'
                    : '<i class="bi bi-arrows-fullscreen"></i>';
                fullscreenFloatBtn.setAttribute('title', isFs ? 'Thu nhỏ bản đồ (ESC)' : 'Phóng to toàn màn hình');
            }
            setTimeout(function () { map.invalidateSize({ animate: false }); }, 140);
            setTimeout(function () { map.invalidateSize({ animate: false }); }, 360);
        }

        function toggleFullscreen() {
            if (!shellEl) return;
            var nativeFsEl = document.fullscreenElement || document.webkitFullscreenElement;
            var isCurrentlyFs = Boolean(nativeFsEl === shellEl || shellEl.classList.contains('is-fullscreen'));

            if (!isCurrentlyFs) {
                if (shellEl.requestFullscreen) {
                    shellEl.requestFullscreen().then(function () {
                        syncFullscreenUi(true);
                    }).catch(function () {
                        syncFullscreenUi(true);
                    });
                } else if (shellEl.webkitRequestFullscreen) {
                    try { shellEl.webkitRequestFullscreen(); } catch (e) { }
                    syncFullscreenUi(true);
                } else {
                    syncFullscreenUi(true);
                }
            } else {
                if (nativeFsEl && document.exitFullscreen) {
                    document.exitFullscreen().catch(function () { syncFullscreenUi(false); });
                } else if (nativeFsEl && document.webkitExitFullscreen) {
                    try { document.webkitExitFullscreen(); } catch (e) { }
                    syncFullscreenUi(false);
                } else {
                    syncFullscreenUi(false);
                }
            }
        }

        if (fullscreenBtn) fullscreenBtn.addEventListener('click', toggleFullscreen);
        if (fullscreenFloatBtn) fullscreenFloatBtn.addEventListener('click', toggleFullscreen);

        document.addEventListener('fullscreenchange', function () {
            var isNative = document.fullscreenElement === shellEl;
            if (!isNative && shellEl && shellEl.classList.contains('is-fullscreen')) {
                syncFullscreenUi(false);
            } else if (isNative) {
                syncFullscreenUi(true);
            }
        });

        document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && shellEl && shellEl.classList.contains('is-fullscreen')) {
                toggleFullscreen();
            }
        });

        // Inline map size switcher (Thu nhỏ / Vừa / Rộng)
        document.querySelectorAll('.js-radar-size').forEach(function (btn) {
            btn.addEventListener('click', function () {
                if (!shellEl) return;
                var size = btn.getAttribute('data-size') || 'normal';
                if (shellEl.classList.contains('is-fullscreen')) {
                    toggleFullscreen();
                }
                shellEl.classList.remove('size-compact', 'size-large');
                if (size === 'compact') shellEl.classList.add('size-compact');
                if (size === 'large') shellEl.classList.add('size-large');
                document.querySelectorAll('.js-radar-size').forEach(function (b) {
                    b.classList.toggle('active', b === btn);
                });
                setTimeout(function () { map.invalidateSize({ animate: false }); }, 160);
            });
        });

        if (typeof ResizeObserver !== 'undefined' && mapEl) {
            var ro = new ResizeObserver(function () {
                map.invalidateSize({ animate: false });
            });
            ro.observe(mapEl);
        }

        // =========================================================================
        // GOOGLE-MAPS-STYLE ADDRESS / HOUSE NUMBER / STREET SEARCH BAR
        // =========================================================================
        var searchInput = document.getElementById('radarAddressSearch');
        var searchClearBtn = document.getElementById('btnRadarSearchClear');
        var searchSubmitBtn = document.getElementById('btnRadarSearchSubmit');
        var searchResultsEl = document.getElementById('radarSearchResults');
        var searchBoxEl = document.getElementById('radarSearchBox');
        var searchDebounceTimer = null;
        var searchAbortController = null;
        var lastSearchItems = [];

        function normalizeVi(str) {
            return String(str || '')
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/đ/g, 'd');
        }

        function createSearchedAddressIcon() {
            var svg =
                '<svg width="30" height="38" viewBox="0 0 32 40" fill="none" xmlns="http://www.w3.org/2000/svg">' +
                '<path d="M16 1C7.716 1 1 7.716 1 16C1 26.8 16 39 16 39C16 39 31 26.8 31 16C31 7.716 24.284 1 16 1Z" fill="#DC2626" stroke="#FFFFFF" stroke-width="2.2"/>' +
                '<circle cx="16" cy="15.5" r="5.5" fill="#FFFFFF"/>' +
                '</svg>';
            return L.divIcon({
                className: 'aloball-search-pin-wrap',
                html: '<div class="aloball-pitch-pin">' + svg + '</div>',
                iconSize: [30, 38],
                iconAnchor: [15, 37],
                popupAnchor: [0, -34]
            });
        }

        function hideSearchDropdown() {
            if (searchResultsEl) searchResultsEl.classList.add('d-none');
        }

        function findLocalMatches(query) {
            var qNorm = normalizeVi(query).trim();
            if (!qNorm) return [];
            var hits = [];

            partnerVenues.forEach(function (v) {
                var hay = normalizeVi(v.name + ' ' + v.fullAddress + ' ' + v.district + ' ' + v.city);
                if (hay.indexOf(qNorm) !== -1) {
                    hits.push({
                        kind: 'partner',
                        id: v.id,
                        title: v.name,
                        subtitle: v.fullAddress + ' · Đối tác AloBall',
                        lat: v.lat,
                        lng: v.lng
                    });
                }
            });

            osmPitches.forEach(function (p) {
                if (hits.length >= 6) return;
                var hay = normalizeVi(p.name + ' ' + (p.address || ''));
                if (hay.indexOf(qNorm) !== -1) {
                    hits.push({
                        kind: 'osm',
                        id: p.id,
                        title: p.name,
                        subtitle: (p.address || 'Sân bóng khu vực') + ' · Sân gần đây',
                        lat: p.lat,
                        lng: p.lng
                    });
                }
            });

            return hits.slice(0, 4);
        }

        function formatNominatimItem(item) {
            var addr = item.address || {};
            var houseRoad = [addr.house_number, addr.road || addr.pedestrian || addr.residential || addr.footway].filter(Boolean).join(' ');
            var primary = item.name && item.name !== addr.road ? item.name : (houseRoad || (item.display_name || '').split(',')[0]);
            var subParts = [
                houseRoad && houseRoad !== primary ? houseRoad : '',
                addr.suburb || addr.quarter || addr.neighbourhood || addr.village || '',
                addr.city_district || addr.district || addr.county || addr.town || '',
                addr.city || addr.state || ''
            ].filter(Boolean);
            var subtitle = subParts.length ? subParts.join(', ') : (item.display_name || '');
            return {
                kind: 'address',
                title: primary || 'Địa điểm đã tìm',
                subtitle: subtitle,
                lat: parseFloat(item.lat),
                lng: parseFloat(item.lon)
            };
        }

        function formatPhotonItem(feat) {
            var props = feat.properties || {};
            var coords = feat.geometry && feat.geometry.coordinates ? feat.geometry.coordinates : [0, 0];
            var houseRoad = [props.housenumber, props.street].filter(Boolean).join(' ');
            var primary = props.name || houseRoad || props.district || props.city || 'Địa điểm đã tìm';
            var subParts = [
                houseRoad && houseRoad !== primary ? houseRoad : '',
                props.district || props.locality || '',
                props.city || props.state || '',
                props.country || ''
            ].filter(Boolean);
            return {
                kind: 'address',
                title: primary,
                subtitle: subParts.join(', '),
                lat: coords[1],
                lng: coords[0]
            };
        }

        function selectSearchItem(item) {
            if (!item || isNaN(item.lat) || isNaN(item.lng)) return;
            hideSearchDropdown();
            if (searchInput) searchInput.value = item.title;
            if (searchClearBtn) searchClearBtn.classList.remove('d-none');

            searchPinLayer.clearLayers();

            if (item.kind === 'partner' || item.kind === 'osm') {
                // Focus venue directly & draw road route from user's location
                var d = haversineKm(state.userLat, state.userLng, item.lat, item.lng);
                if (state.radiusKm > 0 && d > state.radiusKm) {
                    selectRadius(d <= 15 ? 15 : d <= 30 ? 30 : 0, false);
                }
                map.flyTo([item.lat, item.lng], 16, { duration: 0.7 });
                var marker = item.id ? partnerMarkersById[item.id] : null;
                if (marker) {
                    setTimeout(function () { marker.openPopup(); }, 350);
                }
                drawRouteTo(item.lat, item.lng, item.title);
                return;
            }

            // Specific house number / street / address: move scan center there & drop red pin
            setOrigin(item.lat, item.lng, null, false, item.title);
            var pin = L.marker([item.lat, item.lng], {
                icon: createSearchedAddressIcon(),
                zIndexOffset: 900
            }).addTo(searchPinLayer);

            pin.bindPopup(
                '<div class="map-popup-card"><div class="map-popup-body">' +
                '<span class="badge bg-danger-subtle text-danger border border-danger-subtle mb-1">Địa chỉ vừa tìm kiếm</span>' +
                '<div class="map-popup-title">' + escapeHtml(item.title) + '</div>' +
                '<div class="map-popup-meta">' + escapeHtml(item.subtitle) + '</div>' +
                '<div class="small text-success fw-semibold"><i class="bi bi-broadcast me-1"></i>Đang quét toàn bộ sân bóng theo bán kính từ địa chỉ này.</div>' +
                '</div></div>',
                { className: 'aloball-map-popup', maxWidth: 290 }
            ).openPopup();

            map.flyTo([item.lat, item.lng], state.radiusKm === 5 ? 14 : 13, { duration: 0.75 });
        }

        function renderSearchDropdown(items, loadingRemote) {
            if (!searchResultsEl) return;
            lastSearchItems = items;
            searchResultsEl.classList.remove('d-none');

            if (!items.length && loadingRemote) {
                searchResultsEl.innerHTML = '<div class="radar-search-empty"><span class="spinner-border spinner-border-sm text-primary me-2"></span>Đang tìm số nhà, tên đường trên bản đồ...</div>';
                return;
            }
            if (!items.length) {
                searchResultsEl.innerHTML = '<div class="radar-search-empty">Không tìm thấy địa chỉ phù hợp. Hãy thử thêm tên đường hoặc quận/thành phố (VD: <em>72 Trần Thái Tông, Cầu Giấy</em>).</div>';
                return;
            }

            searchResultsEl.innerHTML = items.map(function (it, idx) {
                var icoClass = it.kind === 'partner' ? 'is-partner' : it.kind === 'osm' ? 'is-osm' : '';
                var icoHtml = it.kind === 'partner' ? '<i class="bi bi-star-fill"></i>' : it.kind === 'osm' ? '<i class="bi bi-dribbble"></i>' : '<i class="bi bi-geo-alt-fill"></i>';
                return '<button type="button" class="radar-search-item" role="option" data-idx="' + idx + '">' +
                    '<span class="radar-search-item-ico ' + icoClass + '">' + icoHtml + '</span>' +
                    '<span class="min-w-0 flex-grow-1">' +
                    '<span class="radar-search-item-title d-block">' + escapeHtml(it.title) + '</span>' +
                    '<span class="radar-search-item-sub">' + escapeHtml(it.subtitle) + '</span>' +
                    '</span></button>';
            }).join('') + (loadingRemote ? '<div class="radar-search-empty py-1"><span class="spinner-border spinner-border-sm text-primary me-1"></span>Đang tìm thêm địa chỉ chính xác...</div>' : '');

            searchResultsEl.querySelectorAll('.radar-search-item').forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var idx = parseInt(btn.getAttribute('data-idx') || '-1', 10);
                    if (idx >= 0 && lastSearchItems[idx]) selectSearchItem(lastSearchItems[idx]);
                });
            });
        }

        function runAddressSearch(rawQuery, autoPickFirst) {
            var q = (rawQuery || '').trim();
            if (!q) {
                hideSearchDropdown();
                return;
            }

            var localHits = findLocalMatches(q);
            renderSearchDropdown(localHits, true);

            if (searchAbortController) {
                try { searchAbortController.abort(); } catch (e) { }
            }
            searchAbortController = typeof AbortController !== 'undefined' ? new AbortController() : null;

            var nomUrl = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&accept-language=vi&countrycodes=vn&limit=6&q=' + encodeURIComponent(q);
            var photonUrl = 'https://photon.komoot.io/api/?limit=6&q=' + encodeURIComponent(q + ', Vietnam');

            fetch(nomUrl, {
                headers: { 'Accept': 'application/json' },
                signal: searchAbortController ? searchAbortController.signal : undefined
            })
                .then(function (r) {
                    if (!r.ok) throw new Error('Nominatim ' + r.status);
                    return r.json();
                })
                .then(function (rows) {
                    var remoteHits = Array.isArray(rows) ? rows.map(formatNominatimItem).filter(function (x) { return !isNaN(x.lat) && !isNaN(x.lng); }) : [];
                    if (remoteHits.length === 0) {
                        return fetch(photonUrl, { signal: searchAbortController ? searchAbortController.signal : undefined })
                            .then(function (pr) { return pr.ok ? pr.json() : { features: [] }; })
                            .then(function (pjson) {
                                return (pjson && Array.isArray(pjson.features))
                                    ? pjson.features.map(formatPhotonItem).filter(function (x) { return !isNaN(x.lat) && !isNaN(x.lng); })
                                    : [];
                            });
                    }
                    return remoteHits;
                })
                .catch(function (err) {
                    if (err && err.name === 'AbortError') return null;
                    return fetch(photonUrl, { signal: searchAbortController ? searchAbortController.signal : undefined })
                        .then(function (pr) { return pr.ok ? pr.json() : { features: [] }; })
                        .then(function (pjson) {
                            return (pjson && Array.isArray(pjson.features))
                                ? pjson.features.map(formatPhotonItem).filter(function (x) { return !isNaN(x.lat) && !isNaN(x.lng); })
                                : [];
                        })
                        .catch(function () { return []; });
                })
                .then(function (remoteHits) {
                    if (remoteHits === null) return; // aborted
                    var combined = localHits.concat(remoteHits || []).slice(0, 8);
                    renderSearchDropdown(combined, false);
                    if (autoPickFirst && combined.length > 0) {
                        selectSearchItem(combined[0]);
                    }
                });
        }

        if (searchInput) {
            searchInput.addEventListener('input', function () {
                var val = searchInput.value || '';
                if (searchClearBtn) searchClearBtn.classList.toggle('d-none', !val.trim());
                if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
                if (!val.trim()) {
                    hideSearchDropdown();
                    return;
                }
                if (val.trim().length < 2) {
                    var fastLocal = findLocalMatches(val);
                    if (fastLocal.length) renderSearchDropdown(fastLocal, false);
                    return;
                }
                searchDebounceTimer = setTimeout(function () {
                    runAddressSearch(val, false);
                }, 320);
            });

            searchInput.addEventListener('keydown', function (ev) {
                if (ev.key === 'Enter') {
                    ev.preventDefault();
                    if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
                    runAddressSearch(searchInput.value, true);
                } else if (ev.key === 'Escape') {
                    hideSearchDropdown();
                }
            });
        }

        if (searchSubmitBtn && searchInput) {
            searchSubmitBtn.addEventListener('click', function () {
                if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
                runAddressSearch(searchInput.value, true);
            });
        }

        if (searchClearBtn && searchInput) {
            searchClearBtn.addEventListener('click', function () {
                searchInput.value = '';
                searchClearBtn.classList.add('d-none');
                searchPinLayer.clearLayers();
                hideSearchDropdown();
                searchInput.focus();
            });
        }

        document.addEventListener('click', function (ev) {
            if (searchBoxEl && !searchBoxEl.contains(ev.target)) {
                hideSearchDropdown();
            }
        });

        var closeRouteBtn = document.getElementById('btnRadarCloseRoute');
        if (closeRouteBtn) {
            closeRouteBtn.addEventListener('click', clearRoute);
        }

        // Radius segmented buttons (0-5km, 0-15km, 0-30km, All)
        document.querySelectorAll('.js-radar-radius').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var r = parseInt(btn.getAttribute('data-radius') || '15', 10);
                selectRadius(r, true);
            });
        });

        // Source filter buttons (All / Partner / OSM)
        document.querySelectorAll('.js-radar-source').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.sourceFilter = btn.getAttribute('data-source') || 'all';
                document.querySelectorAll('.js-radar-source').forEach(function (b) {
                    b.classList.toggle('active', b === btn);
                });
                if (state.sourceFilter === 'osm') {
                    fetchNearbyOsmPitches(state.userLat, state.userLng);
                }
                renderMarkers();
            });
        });

        // Map style layer switcher (Google Roadmap / Hybrid / Terrain / Dark)
        document.querySelectorAll('.js-radar-layer').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var key = btn.getAttribute('data-layer') || 'roadmap';
                if (!tileLayers[key] || key === state.layerKey) return;
                map.removeLayer(currentTileLayer);
                currentTileLayer = tileLayers[key].addTo(map);
                state.layerKey = key;
                document.querySelectorAll('.js-radar-layer').forEach(function (b) {
                    b.classList.toggle('active', b === btn);
                });
            });
        });

        // Quick city presets (fallback when GPS is unavailable or exploring other cities)
        document.querySelectorAll('.js-radar-city-preset').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var lat = parseFloat(btn.getAttribute('data-lat'));
                var lng = parseFloat(btn.getAttribute('data-lng'));
                var name = btn.getAttribute('data-label') || 'Khu vực đã chọn';
                if (!isNaN(lat) && !isNaN(lng)) setOrigin(lat, lng, null, false, name);
            });
        });

        // Sync: "Xem trên bản đồ & vẽ đường" button on venue cards below
        document.querySelectorAll('.js-focus-venue-map').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var id = btn.getAttribute('data-venue-id');
                var lat = parseFloat(btn.getAttribute('data-lat'));
                var lng = parseFloat(btn.getAttribute('data-lng'));
                var name = btn.getAttribute('data-venue-name') || '';

                if (shellEl && shellEl.scrollIntoView) {
                    shellEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }

                // Ensure venue is visible even if outside current radius
                var d = haversineKm(state.userLat, state.userLng, lat, lng);
                if (state.radiusKm > 0 && d > state.radiusKm) {
                    selectRadius(d <= 15 ? 15 : d <= 30 ? 30 : 0, false);
                }

                setTimeout(function () {
                    map.invalidateSize();
                    var marker = id ? partnerMarkersById[id] : null;
                    if (marker) {
                        map.flyTo([lat, lng], 15, { duration: 0.65 });
                        marker.openPopup();
                    }
                    if (!isNaN(lat) && !isNaN(lng)) {
                        drawRouteTo(lat, lng, name);
                    }
                }, 260);
            });
        });

        // Initial render + request real GPS permission immediately
        drawUserAndRings(false);
        renderMarkers();
        requestUserGeolocation(false);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initPitchRadarMap);
    } else {
        initPitchRadarMap();
    }
})();
