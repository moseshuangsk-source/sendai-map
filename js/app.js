(function () {
  "use strict";

  const CENTER_LL = [38.2682, 140.8694]; // Leaflet [lat, lng]
  const CENTER_ML = [140.8694, 38.2682]; // MapLibre [lng, lat]
  const DEFAULT_ZOOM = 13;
  const ZOOM_3D = 15.2;
  const PITCH_3D = 52;
  const BEARING_3D = -18;

  /** Free vector basemap (no API key). Buildings via OpenMapTiles + local GeoJSON accent. */
  const STYLE_3D = "https://tiles.openfreemap.org/styles/liberty";
  const BUILDINGS_GEOJSON = "data/sendai-buildings.geojson";

  /** Public OSRM demo (no key). Fair-use / rate-limited — not for heavy production. */
  const OSRM_BASE = "https://router.project-osrm.org";

  /** Live nav thresholds (best-effort; not Google-grade). */
  const APPROACH_M = 35;
  const OFF_ROUTE_M = 40;
  const GEO_WATCH_OPTS = {
    enableHighAccuracy: true,
    timeout: 20000,
    maximumAge: 2000
  };

  /**
   * Optional floor chips for a couple of malls (simple UX; not a full indoor map).
   * filterTag is matched against place.levelLabel / tags / description when highlighting.
   */
  const MALL_FLOORS = {
    "mall-spal": [
      { id: "B1", label: "B1 食品" },
      { id: "1F", label: "1F" },
      { id: "2F", label: "2F" },
      { id: "3F", label: "3F+" }
    ],
    "mall-parco": [
      { id: "PARCO1", label: "PARCO1" },
      { id: "PARCO2", label: "PARCO2" },
      { id: "B1", label: "B1" },
      { id: "上层", label: "时装上层" }
    ]
  };

  const CATEGORIES = [
    { id: "all", label: "全部", color: "#9aacbf" },
    { id: "restaurant", label: "饭店", color: "#e85d5d" },
    { id: "cafe", label: "Cafe", color: "#c49a6c" },
    { id: "supermarket", label: "超市", color: "#4caf7a" },
    { id: "university", label: "大学", color: "#5b7cfa" },
    { id: "attraction", label: "景点", color: "#f0a202" },
    { id: "fuzoku", label: "风俗店", color: "#c44dff" },
    { id: "redlight", label: "红灯区", color: "#ff3d7f" },
    { id: "public", label: "公共设施", color: "#3d9cf0" },
    { id: "mall", label: "商场", color: "#00b8a9" },
    { id: "figure", label: "手办店", color: "#ff7eb6" },
    { id: "convenience", label: "便利店", color: "#7ed957" },
    { id: "drugstore", label: "药妆", color: "#56cfe1" }
  ];

  const MANEUVER_ZH = {
    turn: "转弯",
    "new name": "沿路继续",
    depart: "出发",
    arrive: "到达目的地",
    merge: "汇入",
    "on ramp": "上匝道",
    "off ramp": "下匝道",
    fork: "岔路",
    "end of road": "路尽头",
    continue: "继续直行",
    roundabout: "环岛",
    rotary: "环岛",
    "roundabout turn": "环岛转弯",
    notification: "注意",
    "exit roundabout": "驶出环岛",
    "exit rotary": "驶出环岛"
  };

  const MODIFIER_ZH = {
    uturn: "掉头",
    "sharp right": "向右急转",
    right: "右转",
    "slight right": "稍向右",
    straight: "直行",
    "slight left": "稍向左",
    left: "左转",
    "sharp left": "向左急转"
  };

  const catMap = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

  let places = [];
  let markersById2d = {};
  let markersById3d = {};
  let markerLayer2d = null;
  let map2d = null;
  let map3d = null;
  let map3dReady = false;
  let mapMode = "2d"; // "2d" | "3d"
  /** @type {Set<string>} empty = all categories */
  let activeCategories = new Set();
  let searchQuery = "";
  let selectedId = null;
  let activeFloorChip = null; // { mallId, floorId } | null

  /** In-app OSRM routing state */
  let routeProfile = "walking"; // walking | driving
  let routeBusy = false;
  let pickingStart = false;
  let userLatLng = null; // { lat, lng }
  let startLatLng = null; // { lat, lng, source: 'geo'|'pick' }
  let routeData = null; // { coordsLL, geojson, distance, duration, steps, profile }
  let routeLine2d = null;
  let startMarker2d = null;
  let userMarker2d = null;
  let startMarker3d = null;
  let userMarker3d = null;
  let mapClickBound2d = false;
  let mapClickBound3d = false;

  /** Continuous GPS / live guidance (best-effort local HTML — not Google Maps). */
  let geoWatchId = null;
  let userHeading = null; // degrees clockwise from north, or null
  let liveNavOn = false;
  let navStepIndex = 0;
  let offRoute = false;
  let speechOn = false;
  let lastSpokenStep = -1;
  let destPlaceCache = null; // last routed destination place

  const el = {
    chips: document.getElementById("category-chips"),
    filterHint: document.getElementById("filter-hint"),
    list: document.getElementById("place-list"),
    count: document.getElementById("place-count"),
    search: document.getElementById("search-input"),
    clearSearch: document.getElementById("btn-clear-search"),
    details: document.getElementById("details"),
    detailsBody: document.getElementById("details-body"),
    closeDetails: document.getElementById("btn-close-details"),
    sidebar: document.getElementById("sidebar"),
    toggleSidebar: document.getElementById("btn-toggle-sidebar"),
    backdrop: document.getElementById("sidebar-backdrop"),
    emptyMap: document.getElementById("empty-map-hint"),
    map2d: document.getElementById("map-2d"),
    map3d: document.getElementById("map-3d"),
    btn2d: document.getElementById("btn-mode-2d"),
    btn3d: document.getElementById("btn-mode-3d"),
    brandSub: document.getElementById("brand-sub"),
    pitchHint: document.getElementById("pitch-hint"),
    routeBanner: document.getElementById("route-banner"),
    fileTip: document.getElementById("file-protocol-tip"),
    pickHint: document.getElementById("pick-start-hint")
  };

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function categoryLabel(id) {
    return (catMap[id] && catMap[id].label) || id;
  }

  function categoryColor(id) {
    return (catMap[id] && catMap[id].color) || "#9aacbf";
  }

  function isMobileLayout() {
    return window.matchMedia("(max-width: 860px)").matches;
  }

  function makeLeafletIcon(category) {
    const color = categoryColor(category);
    return L.divIcon({
      className: "marker-pin",
      html: '<span style="background:' + color + '"></span>',
      iconSize: [22, 22],
      iconAnchor: [11, 22],
      popupAnchor: [0, -18]
    });
  }

  function makeMlMarkerEl(category) {
    const wrap = document.createElement("div");
    wrap.className = "marker-pin ml-marker";
    const span = document.createElement("span");
    span.style.background = categoryColor(category);
    wrap.appendChild(span);
    return wrap;
  }

  function makeDotMarkerEl(cls) {
    const d = document.createElement("div");
    d.className = cls;
    return d;
  }

  function isAllCategories() {
    return activeCategories.size === 0;
  }

  function matchesFilters(place) {
    if (!isAllCategories() && !activeCategories.has(place.category)) {
      return false;
    }
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    const hay = [
      place.name,
      place.nameJa,
      place.address,
      place.description,
      place.cuisine,
      place.nearestStation,
      place.levelLabel,
      place.nearbyStreet,
      place.hours,
      place.priceRange,
      categoryLabel(place.category),
      ...(place.tags || []),
      ...(place.services || [])
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function filteredPlaces() {
    return places.filter(matchesFilters);
  }

  function updateFilterHint() {
    if (!el.filterHint) return;
    if (isAllCategories()) {
      el.filterHint.textContent = "点击分类可多选筛选；再点「全部」重置。";
    } else {
      const labels = Array.from(activeCategories)
        .map(categoryLabel)
        .join("、");
      el.filterHint.textContent = "已选：" + labels + "（可再点取消）";
    }
  }

  function renderChips() {
    el.chips.innerHTML = "";
    CATEGORIES.forEach(function (cat) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isAll = cat.id === "all";
      const active = isAll
        ? isAllCategories()
        : activeCategories.has(cat.id);
      btn.className = "chip" + (active ? " active" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.innerHTML =
        '<span class="dot" style="background:' +
        cat.color +
        '"></span>' +
        escapeHtml(cat.label);
      btn.addEventListener("click", function () {
        if (isAll) {
          activeCategories = new Set();
        } else {
          if (activeCategories.has(cat.id)) {
            activeCategories.delete(cat.id);
          } else {
            activeCategories.add(cat.id);
          }
        }
        renderChips();
        refresh();
      });
      el.chips.appendChild(btn);
    });
    updateFilterHint();
  }

  function renderList() {
    const list = filteredPlaces();
    el.count.textContent = "(" + list.length + "/" + places.length + ")";
    el.list.innerHTML = "";
    if (!list.length) {
      const li = document.createElement("li");
      li.className = "place-item empty-state";
      li.innerHTML =
        '<div class="name">没有匹配的地点</div>' +
        '<div class="meta">试试清空搜索，或点「全部」重置分类筛选。</div>';
      el.list.appendChild(li);
      if (el.emptyMap) el.emptyMap.hidden = false;
      return;
    }
    if (el.emptyMap) el.emptyMap.hidden = true;
    list.forEach(function (place) {
      const li = document.createElement("li");
      li.className = "place-item" + (place.id === selectedId ? " active" : "");
      const extra = [];
      if (place.levelLabel) extra.push(place.levelLabel);
      if (place.cuisine) extra.push(place.cuisine);
      li.innerHTML =
        '<div class="name">' +
        escapeHtml(place.name) +
        "</div>" +
        '<div class="meta">' +
        escapeHtml(categoryLabel(place.category)) +
        (place.nameJa ? " · " + escapeHtml(place.nameJa) : "") +
        (extra.length ? " · " + escapeHtml(extra.join(" · ")) : "") +
        "</div>";
      li.addEventListener("click", function () {
        selectPlace(place.id, true);
        if (isMobileLayout()) {
          closeSidebar();
        }
      });
      el.list.appendChild(li);
    });
  }

  function navLinks(place) {
    const lat = place.lat;
    const lng = place.lng;
    const label = encodeURIComponent(place.nameJa || place.name);
    const origin =
      userLatLng ||
      (startLatLng
        ? { lat: startLatLng.lat, lng: startLatLng.lng }
        : null);
    const travel =
      routeProfile === "driving" ? "driving" : "walking";
    let google =
      "https://www.google.com/maps/dir/?api=1&destination=" +
      lat +
      "," +
      lng +
      "&travelmode=" +
      travel;
    if (origin) {
      google +=
        "&origin=" + origin.lat + "," + origin.lng;
    }
    // Android intent-style deep link (may open Google Maps app when installed)
    const googleNav =
      "google.navigation:q=" +
      lat +
      "," +
      lng +
      "&mode=" +
      (travel === "driving" ? "d" : "w");
    const apple =
      "https://maps.apple.com/?daddr=" +
      lat +
      "," +
      lng +
      "&q=" +
      label +
      (origin
        ? "&saddr=" + origin.lat + "," + origin.lng
        : "");
    const osm =
      "https://www.openstreetmap.org/directions?engine=fossgis_osrm_" +
      (travel === "driving" ? "car" : "foot") +
      "&route=" +
      (origin ? origin.lat + "%2C" + origin.lng + "%3B" : "") +
      lat +
      "%2C" +
      lng +
      "#map=16/" +
      lat +
      "/" +
      lng;
    return { google: google, googleNav: googleNav, apple: apple, osm: osm };
  }

  function formatDistance(meters) {
    if (meters == null || isNaN(meters)) return "—";
    if (meters < 1000) return Math.round(meters) + " 米";
    return (meters / 1000).toFixed(meters >= 10000 ? 0 : 1) + " 公里";
  }

  function formatDuration(seconds) {
    if (seconds == null || isNaN(seconds)) return "—";
    const s = Math.round(seconds);
    if (s < 60) return s + " 秒";
    const m = Math.round(s / 60);
    if (m < 60) return "约 " + m + " 分钟";
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return "约 " + h + " 小时" + (rm ? " " + rm + " 分" : "");
  }

  function stepLabel(step) {
    const m = (step && step.maneuver) || {};
    const type = m.type || "";
    const mod = m.modifier || "";
    const typeZh = MANEUVER_ZH[type] || type || "前进";
    const modZh = MODIFIER_ZH[mod] || "";
    const name = (step && step.name) || "";
    let text = typeZh;
    if (modZh && type !== "arrive" && type !== "depart") {
      text = modZh;
    }
    if (name) text += " · " + name;
    if (type === "arrive") text = "到达目的地";
    if (type === "depart") text = name ? "从「" + name + "」出发" : "出发";
    return text;
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = Math.PI / 180;
    const dLat = (lat2 - lat1) * toRad;
    const dLng = (lng2 - lng1) * toRad;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * toRad) *
        Math.cos(lat2 * toRad) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function distPointToSegMeters(lat, lng, aLat, aLng, bLat, bLng) {
    // Equirectangular approx in meters for short segments
    const x = ((lng - aLng) * Math.PI) / 180;
    const y = ((lat - aLat) * Math.PI) / 180;
    const bx = ((bLng - aLng) * Math.PI) / 180;
    const by = ((bLat - aLat) * Math.PI) / 180;
    const cos = Math.cos((aLat * Math.PI) / 180);
    const dx = bx * cos;
    const dy = by;
    const px = x * cos;
    const py = y;
    const len2 = dx * dx + dy * dy;
    let t = len2 < 1e-18 ? 0 : (px * dx + py * dy) / len2;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = (aLng + (bLng - aLng) * t) * 1;
    const cy = aLat + (bLat - aLat) * t;
    // project back: use haversine to interpolated point
    const iLng = aLng + (bLng - aLng) * t;
    const iLat = aLat + (bLat - aLat) * t;
    void cx;
    void cy;
    return haversineMeters(lat, lng, iLat, iLng);
  }

  function distanceToPolylineMeters(lat, lng, coordsLL) {
    if (!coordsLL || coordsLL.length < 2) return Infinity;
    let best = Infinity;
    for (let i = 0; i < coordsLL.length - 1; i++) {
      const a = coordsLL[i];
      const b = coordsLL[i + 1];
      const d = distPointToSegMeters(lat, lng, a[0], a[1], b[0], b[1]);
      if (d < best) best = d;
    }
    return best;
  }

  function stepManeuverLL(step) {
    const loc = step && step.maneuver && step.maneuver.location;
    if (!loc || loc.length < 2) return null;
    return { lat: loc[1], lng: loc[0] };
  }

  function remainingDistanceToStep(stepIndex) {
    if (!routeData || !routeData.steps) return null;
    const steps = routeData.steps;
    if (stepIndex < 0 || stepIndex >= steps.length) return 0;
    if (userLatLng) {
      const m = stepManeuverLL(steps[stepIndex]);
      if (m) {
        return haversineMeters(
          userLatLng.lat,
          userLatLng.lng,
          m.lat,
          m.lng
        );
      }
    }
    let sum = 0;
    for (let i = stepIndex; i < steps.length; i++) {
      sum += steps[i].distance || 0;
    }
    return sum;
  }

  function isFileProtocol() {
    return (
      typeof location !== "undefined" &&
      location.protocol === "file:"
    );
  }

  function showFileProtocolTip() {
    if (!el.fileTip) return;
    if (!isFileProtocol()) {
      el.fileTip.hidden = true;
      return;
    }
    el.fileTip.hidden = false;
    el.fileTip.innerHTML =
      '<button type="button" class="tip-close" id="btn-dismiss-file-tip" aria-label="关闭">×</button>' +
      "<strong>实时 GPS 提示：</strong>当前以 <code>file://</code> 打开，浏览器常无法定位。" +
      "请在本目录运行 <code>python3 -m http.server 8080</code>，再用 " +
      "<code>http://localhost:8080/</code> 打开以使用实况导航。";
    const btn = document.getElementById("btn-dismiss-file-tip");
    if (btn) {
      btn.addEventListener("click", function () {
        el.fileTip.hidden = true;
      });
    }
  }

  function renderFloorChips(place) {
    const floors = MALL_FLOORS[place.id];
    if (!floors || !floors.length) return "";
    let html =
      '<div class="floor-block"><div class="floor-label">楼层导览（示意）</div><div class="floor-chips" role="group" aria-label="楼层">';
    floors.forEach(function (f) {
      const active =
        activeFloorChip &&
        activeFloorChip.mallId === place.id &&
        activeFloorChip.floorId === f.id;
      html +=
        '<button type="button" class="floor-chip' +
        (active ? " active" : "") +
        '" data-mall="' +
        escapeHtml(place.id) +
        '" data-floor="' +
        escapeHtml(f.id) +
        '">' +
        escapeHtml(f.label) +
        "</button>";
    });
    html += "</div>";
    html +=
      '<p class="floor-note">点击楼层仅作界面提示；非室内定位。请以馆内导视为准。</p></div>';
    return html;
  }

  function renderRouteBlock(place) {
    const profileWalk = routeProfile === "walking";
    const hasRoute =
      routeData && selectedId === place.id && routeData.placeId === place.id;
    let html = '<div class="route-section">';
    html += '<div class="route-section-title">站内路线（OSRM）</div>';
    html += '<div class="route-profiles" role="group" aria-label="出行方式">';
    html +=
      '<button type="button" class="route-profile' +
      (profileWalk ? " active" : "") +
      '" data-profile="walking">步行</button>';
    html +=
      '<button type="button" class="route-profile' +
      (!profileWalk ? " active" : "") +
      '" data-profile="driving">驾车</button>';
    html += "</div>";
    html += '<div class="route-actions">';
    html +=
      '<button type="button" class="btn-route-primary" id="btn-route-from-me"' +
      (routeBusy ? " disabled" : "") +
      ">" +
      (routeBusy ? "规划中…" : "从我的位置出发") +
      "</button>";
    html +=
      '<button type="button" class="btn-route-secondary' +
      (pickingStart ? " active" : "") +
      '" id="btn-route-pick-start">' +
      (pickingStart ? "点击地图选起点…（再点取消）" : "地图选起点") +
      "</button>";
    if (hasRoute && !liveNavOn) {
      html +=
        '<button type="button" class="btn-route-secondary" id="btn-route-live-gps">开启 GPS 实况</button>';
    }
    if (hasRoute || startLatLng || userLatLng) {
      html +=
        '<button type="button" class="btn-route-ghost" id="btn-route-clear">清除路线</button>';
    }
    html += "</div>";

    html += '<div id="route-status" class="route-status" hidden></div>';
    html += '<div id="route-summary" class="route-summary" hidden></div>';
    html += '<ol id="route-steps" class="route-steps" hidden></ol>';
    html +=
      '<div class="live-nav-note">站内「实况」为简易 GPS 指引（蓝点跟随、下一转向提示、偏航提醒），<strong>不是完整 Google 地图导航</strong>。需要车道级／语音连续引导请用下方「在 Google 地图中导航」。</div>';
    html +=
      '<p class="floor-note">路线来自公共 OSRM 演示服务（无 Key），可能有限流；仅供参考。定位需 HTTPS 或 localhost（file:// 常无法 GPS）。</p>';
    html += "</div>";
    return html;
  }

  function updateRouteUiPanel() {
    const status = document.getElementById("route-status");
    const summary = document.getElementById("route-summary");
    const stepsEl = document.getElementById("route-steps");
    if (!status) return;

    if (routeBusy) {
      status.hidden = false;
      status.className = "route-status is-loading";
      status.textContent = pickingStart
        ? "请在地图上点击选择起点…"
        : "正在获取位置／规划路线…";
      if (summary) summary.hidden = true;
      if (stepsEl) stepsEl.hidden = true;
      updateRouteBanner();
      return;
    }

    if (routeData && selectedId && routeData.placeId === selectedId) {
      status.hidden = false;
      status.className = "route-status is-ok";
      status.textContent =
        (routeData.profile === "driving" ? "驾车" : "步行") +
        "路线已就绪 · 可在地图上查看折线";

      if (summary) {
        summary.hidden = false;
        summary.innerHTML =
          '<div class="route-stat"><div class="route-stat-label">距离</div><div class="route-stat-value">' +
          escapeHtml(formatDistance(routeData.distance)) +
          '</div></div><div class="route-stat"><div class="route-stat-label">预计时间</div><div class="route-stat-value">' +
          escapeHtml(formatDuration(routeData.duration)) +
          "</div></div>";
      }

      if (stepsEl && routeData.steps && routeData.steps.length) {
        stepsEl.hidden = false;
        stepsEl.innerHTML = "";
        routeData.steps.forEach(function (step, i) {
          const li = document.createElement("li");
          if (liveNavOn && i === navStepIndex) li.classList.add("is-current");
          if (liveNavOn && i < navStepIndex) li.classList.add("is-done");
          li.innerHTML =
            '<span class="route-step-num">' +
            (i + 1) +
            '</span><span class="route-step-text">' +
            escapeHtml(stepLabel(step)) +
            '</span><span class="route-step-dist">' +
            escapeHtml(formatDistance(step.distance)) +
            "</span>";
          stepsEl.appendChild(li);
        });
      }
    }

    updateRouteBanner();
  }

  function updateRouteBanner() {
    if (!el.routeBanner) return;
    if (!routeData) {
      el.routeBanner.hidden = true;
      el.routeBanner.className = "route-banner";
      el.routeBanner.innerHTML = "";
      return;
    }

    el.routeBanner.hidden = false;
    const profileLabel =
      routeData.profile === "driving" ? "驾车" : "步行";
    const steps = routeData.steps || [];

    if (!liveNavOn || !steps.length) {
      el.routeBanner.className = "route-banner is-summary";
      el.routeBanner.textContent =
        "简易路线（非 Google）· " +
        profileLabel +
        " · " +
        formatDistance(routeData.distance) +
        " · " +
        formatDuration(routeData.duration);
      return;
    }

    const idx = Math.min(Math.max(navStepIndex, 0), steps.length - 1);
    const step = steps[idx];
    const instr = stepLabel(step);
    const distLeft = remainingDistanceToStep(idx);
    const cls =
      "route-banner is-live" + (offRoute ? " is-offroute" : "");
    el.routeBanner.className = cls;

    let html = "";
    html +=
      '<div class="nav-banner-kicker">简易实况（非 Google 地图）· ' +
      escapeHtml(profileLabel) +
      "</div>";
    if (offRoute) {
      html +=
        '<div class="nav-banner-next">似乎已偏离路线</div>';
      html +=
        '<div class="nav-banner-dist">距路线约 &gt; ' +
        OFF_ROUTE_M +
        " 米</div>";
      html +=
        '<div class="nav-banner-meta">可重新规划，或打开 Google 地图做完整导航</div>';
    } else {
      html +=
        '<div class="nav-banner-next">' +
        escapeHtml(instr) +
        "</div>";
      html +=
        '<div class="nav-banner-dist">' +
        escapeHtml(
          distLeft != null ? formatDistance(distLeft) : "—"
        ) +
        "</div>";
      html +=
        '<div class="nav-banner-meta">总里程 ' +
        escapeHtml(formatDistance(routeData.distance)) +
        " · 预计 " +
        escapeHtml(formatDuration(routeData.duration)) +
        " · 步骤 " +
        (idx + 1) +
        "/" +
        steps.length +
        "</div>";
    }

    html += '<div class="nav-banner-actions">';
    if (offRoute) {
      html +=
        '<button type="button" class="warn" id="btn-nav-reroute">重新规划</button>';
    }
    html +=
      '<button type="button" class="' +
      (speechOn ? "is-on" : "") +
      '" id="btn-nav-speech">' +
      (speechOn ? "语音：开" : "语音") +
      "</button>";
    html +=
      '<button type="button" id="btn-nav-stop-live">结束实况</button>';
    html += "</div>";

    el.routeBanner.innerHTML = html;
    bindNavBannerActions();
  }

  function bindNavBannerActions() {
    const reroute = document.getElementById("btn-nav-reroute");
    if (reroute) {
      reroute.addEventListener("click", function () {
        rerouteFromHere();
      });
    }
    const speechBtn = document.getElementById("btn-nav-speech");
    if (speechBtn) {
      speechBtn.addEventListener("click", function () {
        speechOn = !speechOn;
        if (!speechOn && window.speechSynthesis) {
          try {
            window.speechSynthesis.cancel();
          } catch (e) {
            /* ignore */
          }
        } else if (speechOn && routeData && routeData.steps) {
          const step = routeData.steps[navStepIndex];
          if (step) speakInstruction(stepLabel(step), true);
        }
        updateRouteBanner();
      });
    }
    const stopBtn = document.getElementById("btn-nav-stop-live");
    if (stopBtn) {
      stopBtn.addEventListener("click", function () {
        stopLiveNav(false);
        updateRouteBanner();
        if (selectedId) {
          const place = places.find(function (p) {
            return p.id === selectedId;
          });
          if (place) updateRouteUiPanel();
        }
      });
    }
  }

  function speakInstruction(text, force) {
    if (!speechOn && !force) return;
    if (!window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(String(text || ""));
      u.lang = "zh-CN";
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (e) {
      console.warn("speech failed", e);
    }
  }

  function setRouteError(msg) {
    routeBusy = false;
    const status = document.getElementById("route-status");
    if (status) {
      status.hidden = false;
      status.className = "route-status is-error";
      status.textContent = msg;
    }
    const btn = document.getElementById("btn-route-from-me");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "从我的位置出发";
    }
  }

  function renderDetails(place) {
    if (!place) {
      el.details.classList.add("hidden");
      el.detailsBody.innerHTML = "";
      activeFloorChip = null;
      return;
    }
    const links = navLinks(place);
    const rows = [];
    rows.push(["分类", categoryLabel(place.category)]);
    if (place.address) rows.push(["地址", place.address]);
    if (place.cuisine) rows.push(["料理", place.cuisine]);
    if (place.nearbyStreet) rows.push(["附近商业街", place.nearbyStreet]);
    if (place.services && place.services.length) {
      rows.push(["服务类型", place.services.join(" / ")]);
    }
    if (place.hours) rows.push(["营业时间", place.hours]);
    if (place.priceRange) rows.push(["价格带", place.priceRange]);
    if (place.nearestStation) rows.push(["最近车站", place.nearestStation]);

    let html = "";
    html += "<h3>" + escapeHtml(place.name) + "</h3>";
    if (place.nameJa) {
      html += '<div class="name-ja">' + escapeHtml(place.nameJa) + "</div>";
    }
    html +=
      '<span class="badge">' +
      escapeHtml(categoryLabel(place.category)) +
      "</span>";
    if (place.levelLabel) {
      html +=
        '<span class="badge badge-level">' +
        escapeHtml(place.levelLabel) +
        "</span>";
    }

    if (place.category === "mall" || place.levelLabel) {
      html += '<div class="level-emphasize">';
      html += '<div class="level-emphasize-title">楼层 / 馆内位置</div>';
      if (place.levelLabel) {
        html +=
          '<div class="level-emphasize-value">' +
          escapeHtml(place.levelLabel) +
          "</div>";
      } else {
        html +=
          '<div class="level-emphasize-value muted">未标注具体楼层 · 请看馆内导视</div>';
      }
      html += "</div>";
    }

    html += renderFloorChips(place);

    if (place.description) {
      html +=
        '<p class="desc">' + escapeHtml(place.description) + "</p>";
    }
    html += "<dl>";
    rows.forEach(function (r) {
      html +=
        "<dt>" +
        escapeHtml(r[0]) +
        "</dt><dd>" +
        escapeHtml(r[1]) +
        "</dd>";
    });
    html += "</dl>";

    if (place.tags && place.tags.length) {
      html += '<ul class="tag-list">';
      place.tags.forEach(function (t) {
        html += "<li>" + escapeHtml(t) + "</li>";
      });
      html += "</ul>";
    }

    if (place.nearbyStreet) {
      html +=
        '<div class="street-hint">附近商业街：' +
        escapeHtml(place.nearbyStreet) +
        "</div>";
    }

    if (place.category === "fuzoku" || place.category === "redlight") {
      html +=
        '<div class="adult-note">成人相关区域说明 · 仅限 20 岁以上 · 请遵守当地法律与场所规则。本应用仅提供公开区域信息，不作推荐或诱导。不编造未核实的店名。</div>';
    }

    html += renderRouteBlock(place);

    html +=
      '<div class="nav-ext-label">完整导航请用外部应用（本站不是 Google 地图）</div>';
    html += '<div class="nav-buttons">';
    html +=
      '<a href="' +
      links.google +
      '" target="_blank" rel="noopener noreferrer">在 Google 地图中导航</a>';
    if (links.googleNav) {
      html +=
        '<a class="secondary" href="' +
        links.googleNav +
        '" rel="noopener noreferrer">Google 导航（App 深链）</a>';
    }
    html +=
      '<a class="secondary" href="' +
      links.apple +
      '" target="_blank" rel="noopener noreferrer">Apple 地图导航</a>';
    html +=
      '<a class="secondary" href="' +
      links.osm +
      '" target="_blank" rel="noopener noreferrer">OpenStreetMap 导航</a>';
    html += "</div>";

    el.detailsBody.innerHTML = html;
    el.details.classList.remove("hidden");

    el.detailsBody.querySelectorAll(".floor-chip").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const mallId = btn.getAttribute("data-mall");
        const floorId = btn.getAttribute("data-floor");
        if (
          activeFloorChip &&
          activeFloorChip.mallId === mallId &&
          activeFloorChip.floorId === floorId
        ) {
          activeFloorChip = null;
        } else {
          activeFloorChip = { mallId: mallId, floorId: floorId };
        }
        renderDetails(place);
      });
    });

    bindRouteControls(place);
    updateRouteUiPanel();
  }

  function bindRouteControls(place) {
    el.detailsBody.querySelectorAll(".route-profile").forEach(function (btn) {
      btn.addEventListener("click", function () {
        const p = btn.getAttribute("data-profile");
        if (p !== "walking" && p !== "driving") return;
        if (routeProfile === p) return;
        routeProfile = p;
        renderDetails(place);
        if (startLatLng && place) {
          requestRoute(startLatLng.lat, startLatLng.lng, place);
        }
      });
    });

    const fromMe = document.getElementById("btn-route-from-me");
    if (fromMe) {
      fromMe.addEventListener("click", function () {
        startFromMyLocation(place);
      });
    }

    const pickBtn = document.getElementById("btn-route-pick-start");
    if (pickBtn) {
      pickBtn.addEventListener("click", function () {
        togglePickStart(place);
      });
    }

    const clearBtn = document.getElementById("btn-route-clear");
    if (clearBtn) {
      clearBtn.addEventListener("click", function () {
        clearRoute(true);
        renderDetails(place);
      });
    }

    const liveBtn = document.getElementById("btn-route-live-gps");
    if (liveBtn) {
      liveBtn.addEventListener("click", function () {
        destPlaceCache = place;
        if (isFileProtocol() || !window.isSecureContext || !navigator.geolocation) {
          showFileProtocolTip();
          setRouteError(geoErrorMessage(null));
          return;
        }
        startGeoWatch(place);
        if (!userLatLng) {
          navigator.geolocation.getCurrentPosition(
            function (pos) {
              applyPositionFromGeo(pos, place, false);
              startLiveNav();
              renderDetails(place);
            },
            function (err) {
              setRouteError(geoErrorMessage(err));
            },
            GEO_WATCH_OPTS
          );
        } else {
          startLiveNav();
          renderDetails(place);
        }
      });
    }
  }

  function setPickHint(on) {
    if (!el.pickHint) return;
    el.pickHint.hidden = !on;
  }

  function togglePickStart(place) {
    pickingStart = !pickingStart;
    setPickHint(pickingStart);
    ensureMapClickHandlers(place);
    renderDetails(place);
    if (pickingStart && isMobileLayout()) {
      // Keep details open but user can see map — slight peek
    }
  }

  function ensureMapClickHandlers(place) {
    if (map2d && !mapClickBound2d) {
      map2d.on("click", function (e) {
        if (!pickingStart || !selectedId) return;
        const dest = places.find(function (p) {
          return p.id === selectedId;
        });
        if (!dest) return;
        pickingStart = false;
        setPickHint(false);
        startLatLng = {
          lat: e.latlng.lat,
          lng: e.latlng.lng,
          source: "pick"
        };
        showStartMarker(startLatLng.lat, startLatLng.lng);
        requestRoute(startLatLng.lat, startLatLng.lng, dest);
      });
      mapClickBound2d = true;
    }
    if (map3d && map3dReady && !mapClickBound3d) {
      map3d.on("click", function (e) {
        if (!pickingStart || !selectedId) return;
        const dest = places.find(function (p) {
          return p.id === selectedId;
        });
        if (!dest) return;
        const ll = e.lngLat;
        pickingStart = false;
        setPickHint(false);
        startLatLng = { lat: ll.lat, lng: ll.lng, source: "pick" };
        showStartMarker(startLatLng.lat, startLatLng.lng);
        requestRoute(startLatLng.lat, startLatLng.lng, dest);
      });
      mapClickBound3d = true;
    }
    void place;
  }

  function geoErrorMessage(err) {
    if (isFileProtocol() || !window.isSecureContext) {
      return "定位需要 HTTPS 或 localhost。当前可能是 file://：请运行 python3 -m http.server 8080 后访问 http://localhost:8080/，或改用「地图选起点」。";
    }
    if (!navigator.geolocation) {
      return "当前浏览器不支持定位。请改用「地图选起点」。";
    }
    if (!err) return "无法获取位置，请稍后重试或改用「地图选起点」。";
    switch (err.code) {
      case 1: // PERMISSION_DENIED
        return "无法获取位置：你已拒绝定位权限。请在浏览器设置中允许后重试，或改用「地图选起点」。";
      case 2: // POSITION_UNAVAILABLE
        return "暂时无法获取位置信息，请检查 GPS／网络后重试，或改用「地图选起点」。";
      case 3: // TIMEOUT
        return "定位超时，请稍后重试或改用「地图选起点」。";
      default:
        return "定位失败（" + (err.message || "未知错误") + "）。可改用「地图选起点」。";
    }
  }

  function applyPositionFromGeo(pos, place, alsoRoute) {
    const c = pos.coords;
    userLatLng = { lat: c.latitude, lng: c.longitude };
    if (c.heading != null && !isNaN(c.heading) && c.heading >= 0) {
      userHeading = c.heading;
    }
    startLatLng = {
      lat: userLatLng.lat,
      lng: userLatLng.lng,
      source: "geo"
    };
    showUserMarker(userLatLng.lat, userLatLng.lng, userHeading);
    showStartMarker(startLatLng.lat, startLatLng.lng);
    if (alsoRoute && place) {
      requestRoute(startLatLng.lat, startLatLng.lng, place);
    } else {
      onLivePositionUpdate();
    }
  }

  function startFromMyLocation(place) {
    if (!place) return;
    pickingStart = false;
    setPickHint(false);
    destPlaceCache = place;

    if (isFileProtocol() || !window.isSecureContext || !navigator.geolocation) {
      showFileProtocolTip();
      renderDetails(place);
      setRouteError(geoErrorMessage(null));
      return;
    }

    routeBusy = true;
    renderDetails(place);

    // One-shot first fix, then continuous watch for live marker / guidance
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        applyPositionFromGeo(pos, place, true);
        startGeoWatch(place);
      },
      function (err) {
        routeBusy = false;
        renderDetails(place);
        setRouteError(geoErrorMessage(err));
      },
      GEO_WATCH_OPTS
    );
  }

  function startGeoWatch(place) {
    if (!navigator.geolocation) return;
    if (geoWatchId != null) return;
    if (place) destPlaceCache = place;
    geoWatchId = navigator.geolocation.watchPosition(
      function (pos) {
        const c = pos.coords;
        userLatLng = { lat: c.latitude, lng: c.longitude };
        if (c.heading != null && !isNaN(c.heading) && c.heading >= 0) {
          userHeading = c.heading;
        }
        showUserMarker(userLatLng.lat, userLatLng.lng, userHeading);
        if (startLatLng && startLatLng.source === "geo") {
          startLatLng.lat = userLatLng.lat;
          startLatLng.lng = userLatLng.lng;
        }
        onLivePositionUpdate();
      },
      function (err) {
        console.warn("watchPosition:", err);
      },
      GEO_WATCH_OPTS
    );
  }

  function stopGeoWatch() {
    if (geoWatchId != null && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(geoWatchId);
      } catch (e) {
        /* ignore */
      }
    }
    geoWatchId = null;
  }

  function startLiveNav() {
    liveNavOn = true;
    navStepIndex = 0;
    offRoute = false;
    lastSpokenStep = -1;
    if (routeData && routeData.steps && routeData.steps.length > 1) {
      const first = routeData.steps[0];
      if (
        first &&
        first.maneuver &&
        first.maneuver.type === "depart"
      ) {
        navStepIndex = 1;
      }
    }
    updateRouteBanner();
    if (selectedId) updateRouteUiPanel();
    if (speechOn && routeData && routeData.steps[navStepIndex]) {
      speakInstruction(stepLabel(routeData.steps[navStepIndex]), true);
      lastSpokenStep = navStepIndex;
    }
  }

  function stopLiveNav(stopWatch) {
    liveNavOn = false;
    offRoute = false;
    navStepIndex = 0;
    lastSpokenStep = -1;
    if (stopWatch) stopGeoWatch();
    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function rerouteFromHere() {
    const place =
      destPlaceCache ||
      places.find(function (p) {
        return p.id === selectedId;
      });
    if (!place) return;
    if (!userLatLng) {
      startFromMyLocation(place);
      return;
    }
    offRoute = false;
    startLatLng = {
      lat: userLatLng.lat,
      lng: userLatLng.lng,
      source: "geo"
    };
    showStartMarker(startLatLng.lat, startLatLng.lng);
    requestRoute(startLatLng.lat, startLatLng.lng, place);
  }

  function onLivePositionUpdate() {
    if (!routeData || !userLatLng) {
      updateRouteBanner();
      return;
    }
    if (!liveNavOn) {
      // Auto-enable live guidance once a route exists and GPS is streaming
      startLiveNav();
    }

    const distPoly = distanceToPolylineMeters(
      userLatLng.lat,
      userLatLng.lng,
      routeData.coordsLL
    );
    const wasOff = offRoute;
    offRoute = distPoly > OFF_ROUTE_M;

    const steps = routeData.steps || [];
    if (steps.length && !offRoute) {
      // Advance when within APPROACH_M of the *next* step's maneuver
      let guard = 0;
      while (navStepIndex < steps.length - 1 && guard < 24) {
        guard++;
        const nextM = stepManeuverLL(steps[navStepIndex + 1]);
        const curM = stepManeuverLL(steps[navStepIndex]);
        let shouldAdvance = false;
        if (nextM) {
          const dNext = haversineMeters(
            userLatLng.lat,
            userLatLng.lng,
            nextM.lat,
            nextM.lng
          );
          if (dNext <= APPROACH_M) shouldAdvance = true;
        }
        // Fallback: near current maneuver point (non-depart)
        if (!shouldAdvance && curM) {
          const typ =
            (steps[navStepIndex].maneuver &&
              steps[navStepIndex].maneuver.type) ||
            "";
          if (typ !== "depart") {
            const dCur = haversineMeters(
              userLatLng.lat,
              userLatLng.lng,
              curM.lat,
              curM.lng
            );
            if (dCur <= APPROACH_M) shouldAdvance = true;
          }
        }
        if (!shouldAdvance) break;
        navStepIndex++;
        if (speechOn && navStepIndex !== lastSpokenStep) {
          speakInstruction(stepLabel(steps[navStepIndex]));
          lastSpokenStep = navStepIndex;
        }
      }
    }

    updateRouteBanner();
    const stepsEl = document.getElementById("route-steps");
    if (stepsEl && !stepsEl.hidden) {
      const lis = stepsEl.querySelectorAll("li");
      lis.forEach(function (li, i) {
        li.classList.toggle("is-current", liveNavOn && i === navStepIndex);
        li.classList.toggle("is-done", liveNavOn && i < navStepIndex);
      });
    }
    void wasOff;
  }

  function userMarkerHtml(heading) {
    const hasH = heading != null && !isNaN(heading);
    const rot = hasH ? ' style="transform:rotate(' + heading + 'deg)"' : "";
    const wrapCls = "user-loc-wrap" + (hasH ? "" : " no-heading");
    return (
      '<div class="' +
      wrapCls +
      '"' +
      rot +
      '><div class="user-heading-arrow"></div><div class="user-loc-marker is-pulse"></div></div>'
    );
  }

  function showUserMarker(lat, lng, heading) {
    const h = heading != null ? heading : userHeading;
    if (map2d) {
      if (userMarker2d) {
        userMarker2d.setLatLng([lat, lng]);
        const elIcon = userMarker2d.getElement();
        if (elIcon) {
          const wrap = elIcon.querySelector(".user-loc-wrap");
          if (wrap) {
            if (h != null && !isNaN(h)) {
              wrap.classList.remove("no-heading");
              wrap.style.transform = "rotate(" + h + "deg)";
            } else {
              wrap.classList.add("no-heading");
              wrap.style.transform = "";
            }
          }
        }
      } else {
        userMarker2d = L.marker([lat, lng], {
          icon: L.divIcon({
            className: "marker-pin",
            html: userMarkerHtml(h),
            iconSize: [36, 36],
            iconAnchor: [18, 18]
          }),
          zIndexOffset: 800,
          title: "我的位置（实况）"
        }).addTo(map2d);
      }
    }
    if (map3d && map3dReady) {
      if (userMarker3d) {
        userMarker3d.setLngLat([lng, lat]);
        const node = userMarker3d.getElement();
        if (node) {
          const wrap = node.classList.contains("user-loc-wrap")
            ? node
            : node.querySelector(".user-loc-wrap");
          if (wrap) {
            if (h != null && !isNaN(h)) {
              wrap.classList.remove("no-heading");
              wrap.style.transform = "rotate(" + h + "deg)";
            } else {
              wrap.classList.add("no-heading");
              wrap.style.transform = "";
            }
          }
        }
      } else {
        const wrap = document.createElement("div");
        wrap.innerHTML = userMarkerHtml(h);
        const elNode = wrap.firstChild;
        userMarker3d = new maplibregl.Marker({
          element: elNode,
          anchor: "center"
        })
          .setLngLat([lng, lat])
          .addTo(map3d);
      }
    }
  }

  function showStartMarker(lat, lng) {
    if (map2d) {
      if (startMarker2d) map2d.removeLayer(startMarker2d);
      startMarker2d = L.marker([lat, lng], {
        icon: L.divIcon({
          className: "marker-pin",
          html: '<div class="start-loc-marker"></div>',
          iconSize: [16, 16],
          iconAnchor: [8, 8]
        }),
        zIndexOffset: 700,
        title: "起点"
      }).addTo(map2d);
    }
    if (map3d && map3dReady) {
      if (startMarker3d) startMarker3d.remove();
      startMarker3d = new maplibregl.Marker({
        element: makeDotMarkerEl("start-loc-marker"),
        anchor: "center"
      })
        .setLngLat([lng, lat])
        .addTo(map3d);
    }
  }

  function clearRouteLayers() {
    if (map2d && routeLine2d) {
      map2d.removeLayer(routeLine2d);
      routeLine2d = null;
    }
    if (map3d && map3dReady) {
      try {
        if (map3d.getLayer("osrm-route-line")) map3d.removeLayer("osrm-route-line");
        if (map3d.getLayer("osrm-route-casing")) {
          map3d.removeLayer("osrm-route-casing");
        }
        if (map3d.getSource("osrm-route")) map3d.removeSource("osrm-route");
      } catch (e) {
        /* ignore */
      }
    }
  }

  function clearRoute(clearStart) {
    routeData = null;
    routeBusy = false;
    pickingStart = false;
    setPickHint(false);
    stopLiveNav(!!clearStart);
    clearRouteLayers();
    if (clearStart) {
      startLatLng = null;
      destPlaceCache = null;
      if (map2d && startMarker2d) {
        map2d.removeLayer(startMarker2d);
        startMarker2d = null;
      }
      if (startMarker3d) {
        startMarker3d.remove();
        startMarker3d = null;
      }
      // Keep blue user marker if watch still useful; stop watch on full clear
      stopGeoWatch();
      if (map2d && userMarker2d) {
        map2d.removeLayer(userMarker2d);
        userMarker2d = null;
      }
      if (userMarker3d) {
        userMarker3d.remove();
        userMarker3d = null;
      }
      userLatLng = null;
      userHeading = null;
    }
    updateRouteBanner();
  }

  function drawRouteOnMaps(fit) {
    if (!routeData || !routeData.coordsLL || !routeData.coordsLL.length) return;
    const doFit = fit !== false;

    clearRouteLayers();

    // Leaflet 2D polyline
    if (map2d) {
      routeLine2d = L.polyline(routeData.coordsLL, {
        color: "#2bb0ed",
        weight: 5,
        opacity: 0.92,
        lineJoin: "round",
        lineCap: "round"
      }).addTo(map2d);
      if (doFit) {
        try {
          map2d.fitBounds(routeLine2d.getBounds(), {
            padding: [48, 48],
            maxZoom: 17,
            animate: true
          });
        } catch (e) {
          /* ignore */
        }
      }
    }

    // MapLibre 3D line (same geometry; visible when in 3D)
    if (map3d && map3dReady && routeData.geojson) {
      try {
        if (map3d.getSource("osrm-route")) {
          map3d.getSource("osrm-route").setData(routeData.geojson);
        } else {
          map3d.addSource("osrm-route", {
            type: "geojson",
            data: routeData.geojson
          });
          map3d.addLayer({
            id: "osrm-route-casing",
            type: "line",
            source: "osrm-route",
            layout: {
              "line-join": "round",
              "line-cap": "round"
            },
            paint: {
              "line-color": "#0b3a52",
              "line-width": 8,
              "line-opacity": 0.55
            }
          });
          map3d.addLayer({
            id: "osrm-route-line",
            type: "line",
            source: "osrm-route",
            layout: {
              "line-join": "round",
              "line-cap": "round"
            },
            paint: {
              "line-color": "#2bb0ed",
              "line-width": 4,
              "line-opacity": 0.95
            }
          });
        }
        if (doFit && mapMode === "3d") {
          const b = routeData.boundsML;
          if (b) {
            map3d.fitBounds(b, {
              padding: 60,
              pitch: Math.max(map3d.getPitch(), 40),
              duration: 800
            });
          }
        }
      } catch (err) {
        console.warn("3D route draw skipped:", err);
      }
    }
  }

  function requestRoute(fromLat, fromLng, place) {
    if (!place) return;
    routeBusy = true;
    renderDetails(place);

    const profile = routeProfile === "driving" ? "driving" : "walking";
    const url =
      OSRM_BASE +
      "/route/v1/" +
      profile +
      "/" +
      fromLng +
      "," +
      fromLat +
      ";" +
      place.lng +
      "," +
      place.lat +
      "?overview=full&geometries=geojson&steps=true";

    fetch(url)
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then(function (data) {
        routeBusy = false;
        if (!data || data.code !== "Ok" || !data.routes || !data.routes.length) {
          const code = data && data.code ? data.code : "无路线";
          renderDetails(place);
          setRouteError(
            "未能规划路线（" +
              code +
              "）。请确认起终点在道路网络附近，或稍后重试。"
          );
          return;
        }
        const route = data.routes[0];
        const coords = (route.geometry && route.geometry.coordinates) || [];
        const coordsLL = coords.map(function (c) {
          return [c[1], c[0]];
        });
        const steps = [];
        (route.legs || []).forEach(function (leg) {
          (leg.steps || []).forEach(function (s) {
            steps.push(s);
          });
        });

        let minLng = Infinity;
        let minLat = Infinity;
        let maxLng = -Infinity;
        let maxLat = -Infinity;
        coords.forEach(function (c) {
          if (c[0] < minLng) minLng = c[0];
          if (c[0] > maxLng) maxLng = c[0];
          if (c[1] < minLat) minLat = c[1];
          if (c[1] > maxLat) maxLat = c[1];
        });

        routeData = {
          placeId: place.id,
          profile: profile,
          distance: route.distance,
          duration: route.duration,
          coordsLL: coordsLL,
          geojson: {
            type: "Feature",
            properties: {},
            geometry: route.geometry
          },
          boundsML:
            coords.length > 1
              ? [
                  [minLng, minLat],
                  [maxLng, maxLat]
                ]
              : null,
          steps: steps
        };

        destPlaceCache = place;
        navStepIndex = 0;
        offRoute = false;
        lastSpokenStep = -1;
        drawRouteOnMaps();
        // Enable live banner when GPS is active or origin was geolocation
        if (
          geoWatchId != null ||
          (startLatLng && startLatLng.source === "geo")
        ) {
          startLiveNav();
          if (geoWatchId == null) startGeoWatch(place);
        }
        renderDetails(place);
      })
      .catch(function (err) {
        console.warn("OSRM error:", err);
        routeBusy = false;
        renderDetails(place);
        setRouteError(
          "路线请求失败：网络异常或 OSRM 公共接口限流／不可用。请稍后重试，或使用下方外部地图导航。"
        );
      });
  }

  function clearMarkers2d() {
    if (markerLayer2d) markerLayer2d.clearLayers();
    markersById2d = {};
  }

  function clearMarkers3d() {
    Object.keys(markersById3d).forEach(function (id) {
      markersById3d[id].remove();
    });
    markersById3d = {};
  }

  function renderMarkers2d() {
    clearMarkers2d();
    if (!markerLayer2d) return;
    filteredPlaces().forEach(function (place) {
      const marker = L.marker([place.lat, place.lng], {
        icon: makeLeafletIcon(place.category),
        title: place.name
      });
      marker.bindTooltip(place.name, { direction: "top", offset: [0, -12] });
      marker.on("click", function () {
        selectPlace(place.id, false);
      });
      marker.addTo(markerLayer2d);
      markersById2d[place.id] = marker;
    });
    if (routeData) drawRouteOnMaps(false);
    if (userLatLng) showUserMarker(userLatLng.lat, userLatLng.lng);
    if (startLatLng) showStartMarker(startLatLng.lat, startLatLng.lng);
  }

  function renderMarkers3d() {
    clearMarkers3d();
    if (!map3d || !map3dReady) return;
    filteredPlaces().forEach(function (place) {
      const marker = new maplibregl.Marker({
        element: makeMlMarkerEl(place.category),
        anchor: "bottom"
      })
        .setLngLat([place.lng, place.lat])
        .setPopup(
          new maplibregl.Popup({ offset: 18, closeButton: false }).setText(
            place.name
          )
        )
        .addTo(map3d);
      marker.getElement().title = place.name;
      marker.getElement().addEventListener("click", function (e) {
        e.stopPropagation();
        selectPlace(place.id, false);
      });
      markersById3d[place.id] = marker;
    });
    // Re-attach route + start markers after marker refresh
    if (routeData) drawRouteOnMaps(false);
    if (userLatLng) showUserMarker(userLatLng.lat, userLatLng.lng);
    if (startLatLng) showStartMarker(startLatLng.lat, startLatLng.lng);
    ensureMapClickHandlers(null);
  }

  function panToPlace(place, animate) {
    if (!place) return;
    if (mapMode === "2d" && map2d) {
      map2d.setView(
        [place.lat, place.lng],
        Math.max(map2d.getZoom(), 15),
        { animate: animate !== false }
      );
      if (markersById2d[place.id]) {
        markersById2d[place.id].openTooltip();
      }
    } else if (mapMode === "3d" && map3d && map3dReady) {
      map3d.flyTo({
        center: [place.lng, place.lat],
        zoom: Math.max(map3d.getZoom(), 16),
        pitch: Math.max(map3d.getPitch(), 45),
        essential: true
      });
      if (markersById3d[place.id]) {
        markersById3d[place.id].togglePopup();
      }
    }
  }

  function selectPlace(id, pan) {
    if (selectedId !== id) {
      // New destination — keep start if any, clear old route geometry
      clearRouteLayers();
      routeData = null;
      stopLiveNav(false);
      updateRouteBanner();
      pickingStart = false;
      setPickHint(false);
    }
    selectedId = id;
    activeFloorChip = null;
    const place = places.find(function (p) {
      return p.id === id;
    });
    renderList();
    renderDetails(place);
    if (place && pan !== false) {
      panToPlace(place, true);
    }
  }

  function refresh() {
    renderList();
    renderMarkers2d();
    renderMarkers3d();
    if (selectedId) {
      const still = filteredPlaces().some(function (p) {
        return p.id === selectedId;
      });
      if (!still) {
        selectedId = null;
        clearRoute(true);
        renderDetails(null);
      } else {
        renderDetails(
          places.find(function (p) {
            return p.id === selectedId;
          })
        );
      }
    }
  }

  function syncSidebarToggleUi() {
    if (!el.toggleSidebar) return;
    const open = el.sidebar.classList.contains("open");
    el.toggleSidebar.setAttribute("aria-expanded", open && isMobileLayout() ? "true" : "false");
  }

  function openSidebar() {
    el.sidebar.classList.add("open");
    el.backdrop.hidden = false;
    syncSidebarToggleUi();
  }

  function closeSidebar() {
    el.sidebar.classList.remove("open");
    el.backdrop.hidden = true;
    syncSidebarToggleUi();
  }

  function toggleSidebar() {
    if (el.sidebar.classList.contains("open")) {
      closeSidebar();
    } else {
      openSidebar();
    }
  }

  function syncClearSearchBtn() {
    if (!el.clearSearch) return;
    el.clearSearch.hidden = !searchQuery;
  }

  function syncViewBetweenModes() {
    if (mapMode === "3d" && map3d && map3dReady && map2d) {
      const c = map2d.getCenter();
      map3d.jumpTo({
        center: [c.lng, c.lat],
        zoom: Math.max(map2d.getZoom(), ZOOM_3D - 1),
        pitch: PITCH_3D,
        bearing: BEARING_3D
      });
    } else if (mapMode === "2d" && map2d && map3d && map3dReady) {
      const c = map3d.getCenter();
      map2d.setView([c.lat, c.lng], Math.round(map3d.getZoom()), {
        animate: false
      });
    }
  }

  function setPaneActive(pane, active) {
    if (!pane) return;
    pane.classList.toggle("is-active", !!active);
    pane.classList.toggle("active", !!active); // legacy class kept for safety
    if (active) {
      pane.hidden = false;
      pane.removeAttribute("hidden");
      pane.setAttribute("aria-hidden", "false");
    } else {
      pane.setAttribute("aria-hidden", "true");
    }
  }

  function ensureMap3dContainer() {
    let node = document.getElementById("map-3d");
    if (!node) {
      node = document.createElement("div");
      node.id = "map-3d";
      node.className = "map-pane";
      node.setAttribute("role", "application");
      node.setAttribute("aria-label", "仙台地图 3D");
      const main = document.querySelector(".main");
      const map2 = document.getElementById("map-2d");
      if (main && map2 && map2.parentNode === main) {
        main.insertBefore(node, map2.nextSibling);
      } else if (main) {
        main.appendChild(node);
      } else {
        document.body.appendChild(node);
      }
    }
    // Never leave the MapLibre host with display:none from legacy markup
    node.hidden = false;
    node.removeAttribute("hidden");
    if (!node.classList.contains("map-pane")) {
      node.classList.add("map-pane");
    }
    el.map3d = node;
    return node;
  }

  function setMode(mode) {
    if (mode !== "2d" && mode !== "3d") return;
    const prev = mapMode;
    mapMode = mode;

    el.btn2d.classList.toggle("active", mode === "2d");
    el.btn3d.classList.toggle("active", mode === "3d");
    el.btn2d.setAttribute("aria-pressed", mode === "2d" ? "true" : "false");
    el.btn3d.setAttribute("aria-pressed", mode === "3d" ? "true" : "false");

    if (el.brandSub) {
      el.brandSub.textContent =
        mode === "3d" ? "仙台 · Sendai · 3D" : "仙台 · Sendai · 2D";
    }
    if (el.pitchHint) el.pitchHint.hidden = mode !== "3d";

    // Refresh pane refs in case DOM was patched
    el.map2d = document.getElementById("map-2d") || el.map2d;
    el.map3d = ensureMap3dContainer();

    if (mode === "3d") {
      setPaneActive(el.map2d, false);
      setPaneActive(el.map3d, true);
      // Force layout so MapLibre sees non-zero size before construction
      void el.map3d.offsetWidth;
      if (!map3d) {
        initMap3d();
      } else {
        syncViewBetweenModes();
        map3d.resize();
        renderMarkers3d();
      }
    } else {
      setPaneActive(el.map3d, false);
      setPaneActive(el.map2d, true);
      void el.map2d.offsetWidth;
      if (prev === "3d") syncViewBetweenModes();
      if (map2d) {
        map2d.invalidateSize();
        renderMarkers2d();
        if (routeData) drawRouteOnMaps();
        if (userLatLng) showUserMarker(userLatLng.lat, userLatLng.lng);
        if (startLatLng) showStartMarker(startLatLng.lat, startLatLng.lng);
      }
    }

    if (selectedId) {
      const place = places.find(function (p) {
        return p.id === selectedId;
      });
      if (place) panToPlace(place, false);
    }
  }

  function initMap2d() {
    map2d = L.map(el.map2d, {
      center: CENTER_LL,
      zoom: DEFAULT_ZOOM,
      zoomControl: true
    });

    // Avoid tile.openstreetmap.org (403 without Referer on file://) and
    // CARTO basemaps that now require an API key. Esri World Street Map works
    // without a key for light local/demo use; note Esri tile order is z/y/x.
    L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      {
        maxZoom: 19,
        attribution:
          "Tiles &copy; Esri &mdash; Source: Esri, OpenStreetMap, and the GIS User Community"
      }
    ).addTo(map2d);

    if (L.Icon && L.Icon.Default) {
      L.Icon.Default.mergeOptions({
        iconUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABkAAAApCAYAAADAk4LOAAAFgUlEQVR4Aa1XA5BjWRTN2oW17d3YaZtr2962HUzbDNpjszW24mRt28p47v7zq/bXZtrp/lWnXr337j3nPCe85NcypgSFdugCpW5YoDAMRaIMqRi6aKq5E3YqDQO3qAwjVWrD8Ncq/RBpykd8oZUb/kaJutow8r1aP9II0WmLKLIsJyv1w/kqw9Ch2MYdB++12Onxee/QMwvf4/Dk/Lfp/i4nxTXtOoQ4pW5Aj7wpici1A9erdAN2OH64x8OSP9j3Ft3b7aWkTg/Fm91siTra0f9on5sQr9INejH6CUUUpavjFNq1B+Oadhxmnfa8RfEmN8VNAsQhPqF55xHkMzz3jSmChWU6f7/XZKNH+9+hBLOHYozuKQPxyMPUKkrX/K0uWnfFaJGS1QPRtZsOPtr3NsW0uyh6NNCOkU3Yz+bXbT3I8G3xE5EXLXtCXbbqwCO9zPQYPRTZ5vIDXD7U+w7rFDEoUUf7ibHIR4y6bLVPXrz8JVZEql13trxwue/uDivd3fkWRbS6/IA2bID4uk0UpF1N8qLlbBlXs4Ee7HLTfV1j54APvODnSfOWBqtKVvjgLKzF5YdEk5ewRkGlK0i33Eofffc7HT56jD7/6U+qH3Cx7SBLNntH5YIPvODnyfIXZYRVDPqgHtLs5ABHD3YzLuespb7t79FY34DjMwrVrcTuwlT55YMPvOBnRrJ4VXTdNnYug5ucHLBjEpt30701A3Ts+HEa73u6dT3FNWwflY86eMHPk+Yu+i6pzUpRrW7SNDg5JHR4KapmM5Wv2E8Tfcb1HoqqHMHU+uWDD7zg54mz5/2BSnizi9T1Dg4QQXLToGNCkb6tb1NU+QAlGr1++eADrzhn/u8Q2YZhQVlZ5+CAOtqfbhmaUCS1ezNFVm2imDbPmPng5wmz+gwh+oHDce0eUtQ6OGDIyR0uUhUsoO3vfDmmgOezH0mZN59x7MBi++WDL1g/eEiU3avlidO671bkLfwbw5XV2P8Pzo0ydy4t2/0eu33xYSOMOD8hTf4CrBtGMSoXfPLchX+J0ruSePw3LZeK0juPJbYzrhkH0io7B3k164hiGvawhOKMLkrQLyVpZg8rHFW7E2uHOL888IBPlNZ1FPzstSJM694fWr6RwpvcJK60+0HCILTBzZLFNdtAzJaohze60T8qBzyh5ZuOg5e7uwQppofEmf2++DYvmySqGBuKaicF1blQjhuHdvCIMvp8whTTfZzI7RldpwtSzL+F1+wkdZ2TBOW2gIF88PBTzD/gpeREAMEbxnJcaJHNHrpzji0gQCS6hdkEeYt9DF/2qPcEC8RM28Hwmr3sdNyht00byAut2k3gufWNtgtOEOFGUwcXWNDbdNbpgBGxEvKkOQsxivJx33iow0Vw5S6SVTrpVq11ysA2Rp7gTfPfktc6zhtXBBC+adRLshf6sG2RfHPZ5EAc4sVZ83yCN00Fk/4kggu40ZTvIEm5g24qtU4KjBrx/BTTH8ifVASAG7gKrnWxJDcU7x8X6Ecczhm3o6YicvsLXWfh3Ch1W0k8x0nXF+0fFxgt4phz8QvypiwCCFKMqXCnqXExjq10beH+UUA7+nG6mdG/Pu0f3LgFcGrl2s0kNNjpmoJ9o4B29CMO8dMT4Q5ox8uitF6fqsrJOr8qnwNbRzv6hSnG5wP+64C7h9lp30hKNtKdWjtdkbuPA19nJ7Tz3zR/ibgARbhb4AlhavcBebmTHcFl2fvYEnW0ox9xMxKBS8btJ+KiEbq9zA4RthQXDhPa0T9TEe69gWupwc6uBUphquXgf+/FrIjweHQS4/pduMe5ERUMHUd9xv8ZR98CxkS4F2n3EUrUZ10EYNw7BWm9x1GiPssi3GgiGRDKWRYZfXlON+dfNbM+GgIwYdwAAAAASUVORK5CYII=",
        iconRetinaUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADIAAABSCAMAAAAhFXfZAAAC91BMVEVMaXEzeak2f7I4g7g3g7cua5gzeKg8hJo3grY4g7c3grU0gLI2frE0daAubJc2gbQwd6QzeKk2gLMtd5sxdKIua5g1frA2f7IydaM0e6w2fq41fK01eqo3grgubJgta5cxdKI1f7AydaQydaMxc6EubJgvbJkwcZ4ubZkwcJwubZgubJcydqUydKIxapgubJctbJcubZcubJcvbJYubJcvbZkubJctbJctbZcubJg2f7AubJcrbZcubJcubJcua5g3grY0fq8ubJcubJdEkdEwhsw6i88vhswuhcsuhMtBjMgthMsrg8srgss6is8qgcs8i9A9iMYtg8spgcoogMo7hcMngMonf8olfso4gr8kfck5iM8jfMk4iM8he8k1fro7itAgesk2hs8eecgzfLcofssdeMg0hc4cd8g2hcsxeLQbdsgZdcgxeLImfcszhM0vda4xgckzhM4xg84wf8Yxgs4udKsvfcQucqhUndROmdM1fK0wcZ8vb5w0eqpQm9MzeKhXoNVcpdYydKNWn9VZotVKltJFjsIwcJ1Rms9OlslLmtH///8+kc9epdYzd6dbo9VHkMM2f7FHmNBClM8ydqVcpNY9hro3gLM9hLczealQmcw3fa46f7A8gLMxc6I3eagyc6FIldJMl9JSnNRSntNNl9JPnNJFi75UnM9ZodVKksg8kM45jc09e6ZHltFBk883gbRBh7pDk9EwcaBzn784g7dKkcY2i81Om9M7j85Llc81is09g7Q4grY/j9A0eqxKmdFFltBEjcXf6fFImdBCiLxJl9FGlNFBi78yiMxVndEvbpo6js74+vx+psPP3+o/ks5HkcpGmNCjwdZCkNDM3ehYoNJEls+lxNkxh8xHks0+jdC1zd5Lg6r+/v/H2ufz9/o3jM3t8/edvdM/k89Th61OiLBSjbZklbaTt9BfptdjmL1AicBHj8hGk9FAgK1dkLNTjLRekrdClc/k7fM0icy0y9tgp9c4jc2NtM9Dlc8zicxeXZn3AAAAQ3RSTlMAHDdTb4yPA+LtnEQmC4L2EmHqB7XA0d0sr478x4/Yd5i1zOfyPkf1sLVq4Nh3FvjxopQ2/STNuFzUwFIwxKaejILpIBEV9wAABhVJREFUeF6s1NdyFEcYBeBeoQIhRAkLlRDGrhIgY3BJL8CVeKzuyXFzzjkn5ZxzzuScg3PO8cKzu70JkO0LfxdTU//pM9vTu7Xgf6KqOVTb9X7toRrVEfBf1HTVjZccrT/2by1VV928Yty9ZbVuucdz90frG8DBjl9pVApbOstvmMuvVgaNXSfAAd6pGxpy6yxf5ph43pS/4f3uoaGm2rdu72S9xzOvMymkZFq/ptDrk90mhW7e4zl7HLzhxGWPR20xmSxJ/VqldG5m9XhaVOA1DadsNh3Pu5L2N6QtPO/32JpqQBVVk20oy/Pi2s23WEvyfHbe1thadVQttvm7Llf65gGmXK67XtupyoM7HQhmXdLS8oGWJNeOJ3C5fG5XCEJnkez3/oFdsvgJ4l2ANZwhrJKk/7OSXa+3Vw2WJMlKnGkobouYk6T0TyX30klOUnTD9HJ5qpckL3EW/w4XF3Xd0FGywXUrstrclVsqz5Pd/sXFYyDnPdrLcQODmGOK47IZb4CmibmMn+MYRzFZ5jg33ZL/EJrWcszHmANy3ARBK/IXtciJy8VsitPSdE3uuHxzougojcUdr8/32atnz/ev3f/K5wtpxUTpcaI45zusVDpYtZi+jg0oU9b3x74h7+n9ABvYEZeKaVq0sh0AtLKsFtqNBdeT0MrSzwwlq9+x6xAO4tgOtSzbCjrNQQiNvQUbUEubvzBUeGw26yDCsRHCoLkTHDa7IdOLIThs/gHvChszh2CimE8peRs47cxANI0lYNB5y1DljpOF0IhzBDPOZnDOqYYbeGKECbPzWnXludPphw5c2YBq5zlwXphIbO4VDCZ0gnPfUO1TwZoYwAs2ExPCedAu9DAjfQUjzITQb3jNj0KG2Sgt6BHaQUdYzWz+XmBktOHwanXjaSTcwwziBcuMOtwBmqPrTOxFQR/DRKKPqyur0aiW6cULYsx6tBm0jXpR/AUWR6HRq9WVW6MRhIq5jLyjbaCTDCijyYJNpCajdyobP/eTw0iexBAKkJ3gA5KcQb2zBXsIBckn+xVv8jkZSaEFHE+jFEleAEfayRU0MouNoBmB/L50Ai/HSLIHxcrpCvnhSQAuakKp2C/YbCylJjXRVy/z3+Kv/RrNcCo+WUzlVEhzKffnTQnxeN9fWF88fiNCUdSTsaufaChKWInHeysygfpIqagoakW+vV20J8uyl6TyNKEZWV4oRSPyCkWpgOLSbkCObT8o2r6tlG58HQquf6O0v50tB7JM7F4EORd2dx/K0w/KHsVkLPaoYrwgP/y7krr3SSMA4zj+OBgmjYkxcdIJQyQRKgg2viX9Hddi9UBb29LrKR7CVVEEEXWojUkXNyfTNDE14W9gbHJNuhjDettN3ZvbOvdOqCD3Jp/9l+/wJE+9PkYGjx/fqkys3S2rMozM/o2106rfMUINo6hVqz+eu/hd1c4xTg0TAfy5kV+4UG6+IthHTU9woWmxuKNbTfuCSfovBCxq7EtHqvYL4Sm6F8GVxsSXHMQ07TOi1DKtZxjWaaIyi4CXWjxPccUw8WVbMYY5wxC1mzEyXMJWkllpRloi+Kkoq69sxBTlElF6aAxYUbjXNlhlDZilDnM4U5SlN5biRsRHnbx3mbeWjEh4mEyiuJDl5XcWVmX5GvNkFgLWZM5qwsop4/AWfLhU1cR7k1VVvcYCWRkOI6Xy5gmnphCYIkvzuNYzHzosq2oNk2RtSs8khfUOfHIDgR6ysYBaMpl4uEgk2U/oJTs9AaTSwma7dT69geAE2ZpEjUsn2ieJNHeKfrI3EcAGJ2ZaNgVuC8EBctCLc57P5u5led6IOBkIYkuQMrmmjChs4VkfOerHqSBkPzZlhe06RslZ3zMjk2sscqKwY0RcjKK+LWbzd7KiHhkncs/siFJ+V5eXxD34B8nVuJEpGJNmxN2gH3vSvp7J70tF+D1Ej8qUJD1TkErAND2GZwTFg/LubvmgiBG3SOvdlsqFQrkEzJCL1rstlnVFROixZoDDSuXQFHESwVGlcuQcMb/b42NgjLowh5MTDFE3vNB5qStRIErdCQEh6pLPR92anSUb/wAIhldAaDMpGgAAAABJRU5ErkJggg==",
        shadowUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACkAAAApCAQAAAACach9AAACMUlEQVR4Ae3ShY7jQBAE0Aoz/f9/HTMzhg1zrdKUrJbdx+Kd2nD8VNudfsL/Th///dyQN2TH6f3y/BGpC379rV+S+qqetBOxImNQXL8JCAr2V4iMQXHGNJxeCfZXhSRBcQMfvkOWUdtfzlLgAENmZDcmo2TVmt8OSM2eXxBp3DjHSMFutqS7SbmemzBiR+xpKCNUIRkdkkYxhAkyGoBvyQFEJEefwSmmvBfJuJ6aKqKWnAkvGZOaZXTUgFqYULWNSHUckZuR1HIIimUExutRxwzOLROIG4vKmCKQt364mIlhSyzAf1m9lHZHJZrlAOMMztRRiKimp/rpdJDc9Awry5xTZCte7FHtuS8wJgeYGrex28xNTd086Dik7vUMscQOa8y4DoGtCCSkAKlNwpgNtphjrC6MIHUkR6YWxxs6Sc5xqn222mmCRFzIt8lEdKx+ikCtg91qS2WpwVfBelJCiQJwvzixfI9cxZQWgiSJelKnwBElKYtDOb2MFbhmUigbReQBV0Cg4+qMXSxXSyGUn4UbF8l+7qdSGnTC0XLCmahIgUHLhLOhpVCtw4CzYXvLQWQbJNmxoCsOKAxSgBJno75avolkRw8iIAFcsdc02e9iyCd8tHwmeSSoKTowIgvscSGZUOA7PuCN5b2BX9mQM7S0wYhMNU74zgsPBj3HU7wguAfnxxjFQGBE6pwN+GjME9zHY7zGp8wVxMShYX9NXvEWD3HbwJf4giO4CFIQxXScH1/TM+04kkBiAAAAAElFTkSuQmCC"
      });
    }

    markerLayer2d = L.layerGroup().addTo(map2d);
    ensureMapClickHandlers(null);
  }

  function addOpenFreeMapBuildings() {
    if (!map3d) return;
    try {
      if (map3d.getLayer("3d-buildings")) return;
      const layers = map3d.getStyle().layers || [];
      let labelLayerId;
      for (let i = 0; i < layers.length; i++) {
        if (
          layers[i].type === "symbol" &&
          layers[i].layout &&
          layers[i].layout["text-field"]
        ) {
          labelLayerId = layers[i].id;
          break;
        }
      }
      // Liberty may already include building-3d; only add if missing
      const has3d = layers.some(function (l) {
        return (
          l.id === "building-3d" ||
          l.id === "3d-buildings" ||
          (l.type === "fill-extrusion" &&
            (l["source-layer"] === "building" ||
              (l.source && String(l.source).indexOf("openmap") !== -1)))
        );
      });
      if (!has3d) {
        if (!map3d.getSource("openfreemap-buildings")) {
          map3d.addSource("openfreemap-buildings", {
            type: "vector",
            url: "https://tiles.openfreemap.org/planet"
          });
        }
        map3d.addLayer(
          {
            id: "3d-buildings",
            source: "openfreemap-buildings",
            "source-layer": "building",
            type: "fill-extrusion",
            minzoom: 14,
            filter: ["!=", ["get", "hide_3d"], true],
            paint: {
              "fill-extrusion-color": [
                "interpolate",
                ["linear"],
                ["coalesce", ["get", "render_height"], 10],
                0,
                "#d8dde3",
                40,
                "#b0bac6",
                100,
                "#8a9aab"
              ],
              "fill-extrusion-height": [
                "coalesce",
                ["get", "render_height"],
                12
              ],
              "fill-extrusion-base": [
                "coalesce",
                ["get", "render_min_height"],
                0
              ],
              "fill-extrusion-opacity": 0.85
            }
          },
          labelLayerId
        );
      }
    } catch (err) {
      console.warn("OpenFreeMap buildings layer skipped:", err);
    }
  }

  function addLocalBuildingAccent() {
    if (!map3d) return;
    fetch(BUILDINGS_GEOJSON)
      .then(function (res) {
        if (!res.ok) throw new Error("buildings geojson " + res.status);
        return res.json();
      })
      .then(function (geojson) {
        if (map3d.getSource("sendai-buildings")) return;
        map3d.addSource("sendai-buildings", {
          type: "geojson",
          data: geojson
        });
        map3d.addLayer({
          id: "sendai-buildings-extrusion",
          type: "fill-extrusion",
          source: "sendai-buildings",
          minzoom: 13,
          paint: {
            "fill-extrusion-color": [
              "coalesce",
              ["get", "color"],
              "#c8d0d8"
            ],
            "fill-extrusion-height": ["get", "height"],
            "fill-extrusion-base": ["get", "base"],
            "fill-extrusion-opacity": 0.72
          }
        });
        map3d.addLayer({
          id: "sendai-buildings-outline",
          type: "line",
          source: "sendai-buildings",
          minzoom: 14,
          paint: {
            "line-color": "#ffffff",
            "line-width": 0.6,
            "line-opacity": 0.35
          }
        });
      })
      .catch(function (err) {
        console.warn("Local building accent skipped:", err);
      });
  }

  function initMap3d() {
    const container = ensureMap3dContainer();
    setPaneActive(container, true);
    // Ensure attribute-based hiding from older markup cannot zero-size the pane
    container.hidden = false;
    container.removeAttribute("hidden");
    void container.offsetWidth;

    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w < 2 || h < 2) {
      // Layout not ready yet (e.g. still display:none) — retry next frames
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          if (!map3d && mapMode === "3d") initMap3d();
        });
      });
      return;
    }

    // Clear leftover canvas/DOM from a previous failed Map() construction
    if (container.childNodes.length) {
      container.innerHTML = "";
    }

    try {
      map3d = new maplibregl.Map({
        // Prefer live element; string id is also valid and matches #map-3d in HTML
        container: container,
        style: STYLE_3D,
        center: CENTER_ML,
        zoom: ZOOM_3D,
        pitch: PITCH_3D,
        bearing: BEARING_3D,
        maxPitch: 70,
        canvasContextAttributes: { antialias: true },
        attributionControl: true
      });
    } catch (err) {
      console.error("MapLibre init failed:", err);
      map3d = null;
      map3dReady = false;
      container.innerHTML = "";
      return;
    }

    map3d.addControl(
      new maplibregl.NavigationControl({
        visualizePitch: true,
        showCompass: true
      }),
      "top-right"
    );
    map3d.addControl(
      new maplibregl.ScaleControl({ maxWidth: 100 }),
      "bottom-left"
    );

    map3d.on("load", function () {
      map3dReady = true;
      addOpenFreeMapBuildings();
      addLocalBuildingAccent();
      if (map2d) syncViewBetweenModes();
      renderMarkers3d();
      map3d.resize();
      if (routeData) drawRouteOnMaps();
      if (userLatLng) showUserMarker(userLatLng.lat, userLatLng.lng);
      if (startLatLng) showStartMarker(startLatLng.lat, startLatLng.lng);
      ensureMapClickHandlers(null);
      if (selectedId) {
        const place = places.find(function (p) {
          return p.id === selectedId;
        });
        if (place) panToPlace(place, false);
      }
    });

    map3d.on("error", function (e) {
      console.warn("MapLibre error:", e && e.error);
    });

    // Size can settle after first paint
    requestAnimationFrame(function () {
      if (map3d) map3d.resize();
    });
  }

  function loadPlaces() {
    if (window.SENDAI_PLACES && Array.isArray(window.SENDAI_PLACES)) {
      return Promise.resolve(window.SENDAI_PLACES);
    }
    return fetch("data/places.json")
      .then(function (res) {
        if (!res.ok) throw new Error("无法加载 places.json (" + res.status + ")");
        return res.json();
      })
      .catch(function (err) {
        console.warn(err);
        el.list.innerHTML =
          '<li class="place-item empty-state"><div class="name">无法加载地点数据</div>' +
          '<div class="meta">请确认 data/places-data.js 或 data/places.json 存在。' +
          "若仅用 file:// 打开且失败，请用本地静态服务器（见 README）。</div></li>";
        if (el.emptyMap) {
          el.emptyMap.hidden = false;
          el.emptyMap.textContent = "地点数据未加载";
        }
        throw err;
      });
  }

  function bindUi() {
    el.search.addEventListener("input", function () {
      searchQuery = el.search.value.trim();
      syncClearSearchBtn();
      refresh();
    });
    if (el.clearSearch) {
      el.clearSearch.addEventListener("click", function () {
        el.search.value = "";
        searchQuery = "";
        syncClearSearchBtn();
        el.search.focus();
        refresh();
      });
    }
    el.closeDetails.addEventListener("click", function () {
      selectedId = null;
      activeFloorChip = null;
      pickingStart = false;
      setPickHint(false);
      renderDetails(null);
      renderList();
    });
    el.toggleSidebar.addEventListener("click", toggleSidebar);
    el.backdrop.addEventListener("click", closeSidebar);
    el.btn2d.addEventListener("click", function () {
      setMode("2d");
    });
    el.btn3d.addEventListener("click", function () {
      setMode("3d");
    });
    window.addEventListener("resize", function () {
      if (!isMobileLayout()) {
        el.sidebar.classList.add("open");
        el.backdrop.hidden = true;
      } else if (!el.sidebar.classList.contains("open")) {
        el.backdrop.hidden = true;
      }
      syncSidebarToggleUi();
      if (map2d) map2d.invalidateSize();
      if (map3d) map3d.resize();
    });
  }

  function boot() {
    el.map2d = document.getElementById("map-2d") || el.map2d;
    el.map3d = ensureMap3dContainer();
    el.routeBanner = document.getElementById("route-banner") || el.routeBanner;
    el.fileTip = document.getElementById("file-protocol-tip") || el.fileTip;
    setPaneActive(el.map2d, true);
    setPaneActive(el.map3d, false);
    // Mobile: start with sidebar closed so map is full-screen
    if (isMobileLayout()) {
      closeSidebar();
    }
    showFileProtocolTip();
    initMap2d();
    bindUi();
    renderChips();
    loadPlaces().then(function (data) {
      places = Array.isArray(data) ? data : [];
      refresh();
      setTimeout(function () {
        if (map2d) map2d.invalidateSize();
      }, 100);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
