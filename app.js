/* ============================================================
   Sea Metro — app.js
   The world's container shipping network drawn as a metro map.

   Sections
     1. data preparation
     2. layout (metro grid + geographic projection)
     3. geometry (octilinear segments, morphing)
     4. scene build
     5. DOM construction
     6. frame loop / render
     7. ships
     8. interaction (zoom, hover, search, view toggle)
     9. side panel
    10. boot
   ============================================================ */

(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var GRID_W = 96;
  var GRID_H = 54;
  var OFFSET = 6;                 // px between parallel lines sharing a segment
  var LAND_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json';
  var hasD3 = typeof window.d3 !== 'undefined';
  var hasTopo = typeof window.topojson !== 'undefined';

  var DATA = window.SEAMETRO;
  if (!DATA) return;

  /* ============================================================
     1. data preparation
     ============================================================ */

  var stations = [];
  var byId = new Map();

  DATA.ports.forEach(function (p) {
    var st = {
      kind: 'port', id: p.id, name: p.name, country: p.country, locode: p.locode,
      lon: p.lon, lat: p.lat, teu: p.teu, sx: p.sx, sy: p.sy, fact: p.fact, lines: []
    };
    stations.push(st);
    byId.set(st.id, st);
  });

  DATA.chokepoints.forEach(function (c) {
    var st = {
      kind: 'choke', id: c.id, name: c.name, country: '', locode: '',
      lon: c.lon, lat: c.lat, teu: 0, sx: c.sx, sy: c.sy, fact: c.fact, lines: []
    };
    stations.push(st);
    byId.set(st.id, st);
  });

  var lines = DATA.lines.map(function (l, i) {
    return {
      id: l.id, name: l.name, color: l.color, transitDays: l.transitDays,
      stops: l.stops.slice(), idx: i, segs: [], disrupted: false
    };
  });
  var lineById = new Map();
  lines.forEach(function (line) {
    lineById.set(line.id, line);
    line.stops.forEach(function (id) {
      var st = byId.get(id);
      if (st && st.lines.indexOf(line) === -1) st.lines.push(line);
    });
  });

  // Group identical station pairs so parallel services can be offset side by side.
  var pairGroups = new Map();
  lines.forEach(function (line) {
    for (var i = 0; i < line.stops.length - 1; i++) {
      var a = line.stops[i], b = line.stops[i + 1];
      var key = a < b ? a + '|' + b : b + '|' + a;
      if (!pairGroups.has(key)) pairGroups.set(key, []);
      pairGroups.get(key).push({ line: line, i: i, a: a, b: b });
    }
  });
  pairGroups.forEach(function (group) {
    group.sort(function (p, q) {
      return p.line.idx - q.line.idx || (p.a < q.a ? -1 : 1);
    });
    var n = group.length;
    group.forEach(function (e, i) {
      e.off = (i - (n - 1) / 2) * OFFSET;
    });
  });

  var segEntry = new Map();
  pairGroups.forEach(function (group) {
    group.forEach(function (e) { segEntry.set(e.line.id + '|' + e.i, e); });
  });

  lines.forEach(function (line) {
    for (var i = 0; i < line.stops.length - 1; i++) {
      var a = byId.get(line.stops[i]);
      var b = byId.get(line.stops[i + 1]);
      if (!a || !b) continue;
      var entry = segEntry.get(line.id + '|' + i);
      var crossing = Math.abs(a.sx - b.sx) > GRID_W / 2 || Math.abs(a.lon - b.lon) > 180;
      line.segs.push({
        a: a, b: b, off: entry ? entry.off : 0,
        crossing: crossing,
        eastShiftM: 0, eastShiftG: 0, westShiftM: 0, westShiftG: 0
      });
    }
  });

  /* ============================================================
     state
     ============================================================ */

  var state = {
    W: 0, H: 0,
    k: 1,
    tf: { k: 1, x: 0, y: 0 },
    t: 0,
    target: 0,
    anim: null,
    hover: null,
    selected: null,
    closed: new Set(),
    scene: null,
    legendOpen: true
  };

  var layout = {
    W: 0, H: 0, s: 1, mox: 0, moy: 0, mw: 0, mh: 0,
    area: { x0: 0, y0: 0, x1: 0, y1: 0 },
    metroBox: { x0: 0, y0: 0, x1: 0, y1: 0 },
    geoBox: { x0: 0, y0: 0, x1: 0, y1: 0 },
    projection: null
  };

  /* ============================================================
     helpers
     ============================================================ */

  function el(tag, attrs) {
    var node = document.createElementNS(NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (Object.prototype.hasOwnProperty.call(attrs, k)) node.setAttribute(k, attrs[k]);
      }
    }
    return node;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function labelText(st) {
    return st.name.replace(/\s*\([^)]*\)\s*$/, '');
  }

  function hexToRgb(h) {
    h = String(h).replace('#', '');
    if (h.length === 3) h = h.split('').map(function (c) { return c + c; }).join('');
    var n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function mixHex(a, b, t) {
    var A = hexToRgb(a), B = hexToRgb(b);
    var c = A.map(function (v, i) { return Math.round(v + (B[i] - v) * t); });
    return '#' + c.map(function (v) { return v.toString(16).padStart(2, '0'); }).join('');
  }

  function overlap(a, b) {
    var x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    var y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return x * y;
  }

  function boxAround(p, r) {
    return { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
  }

  /* ============================================================
     2. layout
     ============================================================ */

  function makeFallbackProjection(area) {
    var cx = (area.x0 + area.x1) / 2;
    var cy = (area.y0 + area.y1) / 2;
    var sx = (area.x1 - area.x0) / (2 * Math.PI);
    var sy = (area.y1 - area.y0) / Math.PI;
    return function (lonlat) {
      var lon = (lonlat[0] - 20) * Math.PI / 180;
      var lat = lonlat[1] * Math.PI / 180;
      return [cx + lon * sx, cy - lat * sy];
    };
  }

  function computeLayout() {
    var W = window.innerWidth;
    var H = window.innerHeight;
    var wide = W >= 900;
    var padL = wide ? 246 : 18;
    var padR = wide ? 24 : 14;
    var padT = wide ? 60 : 150;
    var padB = wide ? 34 : 24;

    var area = { x0: padL, y0: padT, x1: W - padR, y1: H - padB };
    var aw = area.x1 - area.x0;
    var ah = area.y1 - area.y0;
    var s = Math.max(1, Math.min(aw / GRID_W, ah / GRID_H));
    var mw = GRID_W * s;
    var mh = GRID_H * s;
    var mox = area.x0 + (aw - mw) / 2;
    var moy = area.y0 + (ah - mh) / 2;

    layout.W = W;
    layout.H = H;
    layout.s = s;
    layout.mox = mox;
    layout.moy = moy;
    layout.mw = mw;
    layout.mh = mh;
    layout.area = area;
    layout.metroBox = { x0: mox, y0: moy, x1: mox + mw, y1: moy + mh };

    var projection = null;
    var geoBox = null;

    if (hasD3) {
      try {
        projection = d3.geoNaturalEarth1().rotate([-20, 0]);
        projection.fitExtent([[area.x0, area.y0], [area.x1, area.y1]], { type: 'Sphere' });
        var gb = d3.geoPath(projection).bounds({ type: 'Sphere' });
        geoBox = { x0: gb[0][0], y0: gb[0][1], x1: gb[1][0], y1: gb[1][1] };
      } catch (err) {
        projection = null;
      }
    }
    if (!projection) {
      projection = makeFallbackProjection(area);
      geoBox = { x0: area.x0, y0: area.y0, x1: area.x1, y1: area.y1 };
    }

    layout.projection = projection;
    layout.geoBox = geoBox;

    stations.forEach(function (st) {
      st.m = { x: mox + st.sx * s, y: moy + st.sy * s };
      var p = projection([st.lon, st.lat]);
      st.g = p ? { x: p[0], y: p[1] } : { x: st.m.x, y: st.m.y };
    });

    assignCrossShifts();
    placeLabels(state.tf);
  }

  // Spread the Pacific crossing stubs apart per map edge so their
  // arrowheads and labels never land on top of each other.
  function assignCrossShifts() {
    var east = [], west = [];
    lines.forEach(function (line) {
      line.segs.forEach(function (seg) {
        if (!seg.crossing) return;
        var e = seg.a.g.x >= seg.b.g.x ? seg.a : seg.b;
        var w = e === seg.a ? seg.b : seg.a;
        east.push({ seg: seg, ym: e.m.y, yg: e.g.y });
        west.push({ seg: seg, ym: w.m.y, yg: w.g.y });
      });
    });
    [['eastShift', east], ['westShift', west]].forEach(function (pair) {
      var key = pair[0], list = pair[1];
      ['m', 'g'].forEach(function (view) {
        var sorted = list.map(function (item) {
          return { item: item, y: item['y' + view] };
        }).sort(function (p, q) { return p.y - q.y; });
        var last = -Infinity;
        sorted.forEach(function (o) {
          var y = Math.max(o.y, last + 19);
          o.item.seg[key + (view === 'm' ? 'M' : 'G')] = y - o.y;
          last = y;
        });
      });
    });
  }

  // Stations that begin or end a service. These always keep a label.
  var terminus = new Set();
  lines.forEach(function (line) {
    if (!line.stops.length) return;
    terminus.add(line.stops[0]);
    terminus.add(line.stops[line.stops.length - 1]);
  });

  // Eight candidate label positions, in preference order. Offsets are in
  // screen pixels: station groups are scaled by 1/k, so label coordinates
  // stay constant on screen at every zoom level.
  var LABEL_CANDS = [
    { key: 'E', dx: 10, dy: 4, anchor: 'start' },
    { key: 'W', dx: -10, dy: 4, anchor: 'end' },
    { key: 'N', dx: 0, dy: -12, anchor: 'middle' },
    { key: 'S', dx: 0, dy: 17, anchor: 'middle' },
    { key: 'NE', dx: 8, dy: -7, anchor: 'start' },
    { key: 'NW', dx: -8, dy: -7, anchor: 'end' },
    { key: 'SE', dx: 8, dy: 14, anchor: 'start' },
    { key: 'SW', dx: -8, dy: 14, anchor: 'end' }
  ];

  function isMinorPort(st) {
    return st.kind === 'port' && st.teu < 5;
  }

  function labelFontSize(st) {
    return isMinorPort(st) ? 10.5 : 12;
  }

  var measureCtx = null;
  var labelWidths = new Map();

  function measureLabel(st) {
    if (!measureCtx) {
      measureCtx = document.createElement('canvas').getContext('2d');
    }
    var fs = labelFontSize(st);
    var family = getComputedStyle(document.body).fontFamily ||
      'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    measureCtx.font = '500 ' + fs + 'px ' + family;
    return measureCtx.measureText(labelText(st)).width;
  }

  function viewPoint(st, key, tf) {
    var p = st[key];
    return { x: p.x * tf.k + tf.x, y: p.y * tf.k + tf.y };
  }

  function labelWeight(st) {
    if (terminus.has(st.id)) return 1000 + (st.teu || 0);
    if (st.kind === 'choke') return 700 + st.lines.length * 8;
    return st.teu + st.lines.length * 8;
  }

  // Every station gets a precomputed label side for each of the two views.
  // Sides are chosen greedily (termini, then chokepoints, then biggest ports
  // first) in screen space, so a placement is valid for the current zoom.
  function placeLabels(tf) {
    tf = tf || { k: 1, x: 0, y: 0 };
    stations.forEach(function (st) {
      if (!labelWidths.has(st.id)) labelWidths.set(st.id, measureLabel(st));
    });

    var order = stations.slice().sort(function (a, b) {
      return labelWeight(b) - labelWeight(a);
    });
    var lineGrids = { m: sampleLineGrid(0, tf), g: sampleLineGrid(1, tf) };
    var area = layout.area;

    ['m', 'g'].forEach(function (key) {
      var placed = [];
      var markers = stations.map(function (st) {
        return { id: st.id, box: boxAround(viewPoint(st, key, tf), 9) };
      });

      order.forEach(function (st) {
        var p = viewPoint(st, key, tf);
        var best = LABEL_CANDS[0];
        var bestBox = null;
        var bestScore = Infinity;
        var bestOverlap = Infinity;

        LABEL_CANDS.forEach(function (c, ci) {
          var r = labelBox(st, c, p);
          var labelOv = 0;
          var markerOv = 0;
          var i;
          for (i = 0; i < placed.length; i++) labelOv += overlap(r, placed[i]);
          for (i = 0; i < markers.length; i++) {
            if (markers[i].id === st.id) continue;
            markerOv += overlap(r, markers[i].box);
          }
          var lineHits = countPoints(lineGrids[key], r);
          var out =
            Math.max(0, area.x0 - r.x) + Math.max(0, r.x + r.w - area.x1) +
            Math.max(0, area.y0 - r.y) + Math.max(0, r.y + r.h - area.y1);
          // Labels and markers are hard obstacles; lines are soft ones.
          var score = (labelOv + markerOv) * 1000 + lineHits * 2 + out * 24 + ci * 0.4;
          if (score < bestScore) {
            bestScore = score;
            best = c;
            bestBox = r;
            bestOverlap = labelOv + markerOv;
          }
        });

        // Termini, chokepoints and major ports must always be labelled; only a
        // minor port may disappear, and only when no candidate fits at all.
        var mustShow = terminus.has(st.id) || st.kind === 'choke' || !isMinorPort(st);
        var hide = !mustShow && bestOverlap > 1;
        if (!hide) placed.push(bestBox);

        if (key === 'm') { st.sideM = best; st.hiddenM = hide; }
        else { st.sideG = best; st.hiddenG = hide; }
      });
    });
  }

  function sampleLineGrid(t, tf) {
    var scene = buildScene(t);
    var pts = [];
    lines.forEach(function (line) {
      var geoms = scene.geoms.get(line.id);
      geoms.forEach(function (g) {
        if (g.crossing) return;
        var poly = g.pts;
        for (var i = 1; i < poly.length; i++) {
          var a = poly[i - 1], b = poly[i];
          var L = Math.hypot(b.x - a.x, b.y - a.y);
          var n = Math.max(1, Math.round(L / 6));
          for (var j = 0; j < n; j++) {
            var u = j / n;
            pts.push({
              x: (a.x + (b.x - a.x) * u) * tf.k + tf.x,
              y: (a.y + (b.y - a.y) * u) * tf.k + tf.y
            });
          }
        }
      });
    });
    var cell = 24;
    var map = new Map();
    pts.forEach(function (p) {
      var k = Math.floor(p.x / cell) + ',' + Math.floor(p.y / cell);
      var arr = map.get(k);
      if (!arr) { arr = []; map.set(k, arr); }
      arr.push(p);
    });
    return { cell: cell, map: map };
  }

  function countPoints(grid, r) {
    var c = grid.cell;
    var x0 = Math.floor(r.x / c), x1 = Math.floor((r.x + r.w) / c);
    var y0 = Math.floor(r.y / c), y1 = Math.floor((r.y + r.h) / c);
    var n = 0;
    for (var gx = x0; gx <= x1; gx++) {
      for (var gy = y0; gy <= y1; gy++) {
        var arr = grid.map.get(gx + ',' + gy);
        if (!arr) continue;
        for (var i = 0; i < arr.length; i++) {
          var p = arr[i];
          if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) n++;
        }
      }
    }
    return n;
  }

  function labelBox(st, c, p) {
    var w = labelWidths.get(st.id) || measureLabel(st);
    var fs = labelFontSize(st);
    var x;
    if (c.anchor === 'start') x = p.x + c.dx;
    else if (c.anchor === 'end') x = p.x + c.dx - w;
    else x = p.x + c.dx - w / 2;
    // Pad the collision box slightly so the halo and letter-spacing do not
    // let two labels visually touch.
    var padX = 3, padY = 2.5;
    return { x: x - padX, y: p.y + c.dy - fs * 0.82 - padY, w: w + padX * 2, h: fs + padY * 2 + 1 };
  }

  /* ============================================================
     3. geometry
     ============================================================ */

  function stationPos(st, t) {
    return {
      x: st.m.x + (st.g.x - st.m.x) * t,
      y: st.m.y + (st.g.y - st.m.y) * t
    };
  }

  // Octilinear elbow: one straight piece plus one 45°/90° elbow.
  function elbow(a, b) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    if (Math.abs(dx) < 0.5 || Math.abs(dy) < 0.5) {
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    if (Math.abs(dx) >= Math.abs(dy)) {
      return { x: a.x + Math.sign(dx) * Math.abs(dy), y: b.y };
    }
    return { x: b.x, y: a.y + Math.sign(dy) * Math.abs(dx) };
  }

  function segGeom(seg, t) {
    var A = seg.a;
    var B = seg.b;
    var pa = stationPos(A, t);
    var pb = stationPos(B, t);

    if (seg.crossing) {
      var mb = layout.metroBox;
      var gb = layout.geoBox;
      var east = A.g.x >= B.g.x ? A : B;
      var west = east === A ? B : A;
      var eastP = stationPos(east, t);
      var westP = stationPos(west, t);
      var eastShift = (seg.eastShiftM || 0) * (1 - t) + (seg.eastShiftG || 0) * t;
      var westShift = (seg.westShiftM || 0) * (1 - t) + (seg.westShiftG || 0) * t;
      var eastEdge = { x: mb.x1 + (gb.x1 - mb.x1) * t, y: eastP.y + eastShift };
      var westEdge = { x: mb.x0 + (gb.x0 - mb.x0) * t, y: westP.y + westShift };
      return {
        crossing: true,
        stubs: [
          { from: east.id, pts: [eastP, eastEdge] },
          { from: west.id, pts: [westP, westEdge] }
        ]
      };
    }

    var off = seg.off || 0;
    var metroPts = offsetPath(A.m, elbow(A.m, B.m), B.m, off);
    var geoPts = offsetStraight(A.g, B.g, off);
    var pts = new Array(5);
    for (var i = 0; i < 5; i++) {
      pts[i] = {
        x: metroPts[i].x + (geoPts[i].x - metroPts[i].x) * t,
        y: metroPts[i].y + (geoPts[i].y - metroPts[i].y) * t
      };
    }
    return { crossing: false, pts: pts };
  }

  // Offset a straight (geographic) segment sideways by `off`, fanning in
  // from the two station endpoints so the middle runs exactly parallel.
  function offsetStraight(a, b, off) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var L = Math.hypot(dx, dy) || 1;
    var ux = dx / L, uy = dy / L;
    var px = -uy, py = ux;
    var t = Math.min(18, L * 0.18);
    return [
      { x: a.x, y: a.y },
      { x: a.x + ux * t + px * off, y: a.y + uy * t + py * off },
      { x: (a.x + b.x) / 2 + px * off, y: (a.y + b.y) / 2 + py * off },
      { x: b.x - ux * t + px * off, y: b.y - uy * t + py * off },
      { x: b.x, y: b.y }
    ];
  }

  // Offset the two octilinear legs of a → elbow → b sideways by `off`,
  // keeping the 45°/90° legs parallel and the elbow sharp.
  function offsetPath(a, e, b, off) {
    var d1x = e.x - a.x, d1y = e.y - a.y, L1 = Math.hypot(d1x, d1y);
    var d2x = b.x - e.x, d2y = b.y - e.y, L2 = Math.hypot(d2x, d2y);
    if (L1 < 0.5 || L2 < 0.5) return offsetStraight(a, b, off);
    d1x /= L1; d1y /= L1; d2x /= L2; d2y /= L2;
    var p1x = -d1y, p1y = d1x, p2x = -d2y, p2y = d2x;
    var A1x = a.x + p1x * off, A1y = a.y + p1y * off;
    var B1x = b.x + p2x * off, B1y = b.y + p2y * off;
    var den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-4) return offsetStraight(a, b, off);
    var s = ((B1x - A1x) * d2y - (B1y - A1y) * d2x) / den;
    if (!(s > 0.01)) return offsetStraight(a, b, off);
    var Ex = A1x + d1x * s, Ey = A1y + d1y * s;
    var s2 = Math.hypot(Ex - B1x, Ey - B1y);
    var t1 = Math.min(18, s * 0.4);
    var t2 = Math.min(18, s2 * 0.4);
    return [
      { x: a.x, y: a.y },
      { x: A1x + d1x * t1, y: A1y + d1y * t1 },
      { x: Ex, y: Ey },
      { x: B1x - d2x * t2, y: B1y - d2y * t2 },
      { x: b.x, y: b.y }
    ];
  }

  function pathD(points) {
    if (!points || !points.length) return '';
    var d = 'M' + points[0].x.toFixed(2) + ' ' + points[0].y.toFixed(2);
    for (var i = 1; i < points.length; i++) {
      d += 'L' + points[i].x.toFixed(2) + ' ' + points[i].y.toFixed(2);
    }
    return d;
  }

  function segD(g) {
    if (g.crossing) return pathD(g.stubs[0].pts) + pathD(g.stubs[1].pts);
    return pathD(g.pts);
  }

  function lineD(geoms) {
    var d = '';
    for (var i = 0; i < geoms.length; i++) d += segD(geoms[i]);
    return d;
  }

  /* ============================================================
     4. scene build
     ============================================================ */

  function buildScene(t) {
    var pos = new Map();
    stations.forEach(function (st) { pos.set(st.id, stationPos(st, t)); });

    var geoms = new Map();
    lines.forEach(function (line) {
      var arr = new Array(line.segs.length);
      for (var i = 0; i < line.segs.length; i++) arr[i] = segGeom(line.segs[i], t);
      geoms.set(line.id, arr);
    });

    return { t: t, pos: pos, geoms: geoms };
  }

  /* ============================================================
     5. DOM construction
     ============================================================ */

  var svg, mapg, defs, gridPattern, gridDot, gridRect;
  var landG, landPath, lineG, arrowG, shipG, stationG, crossG;
  var panel, panelBody, searchEl, viewBtn, reopenBtn, legendEl, legendToggle, legendList;
  var legendItems = [];
  var crossLabels = [];
  var zoomBehavior = null;
  var landFeature = null;

  function buildDefs() {
    defs = el('defs');
    svg.appendChild(defs);

    gridPattern = el('pattern', { id: 'gridDots', patternUnits: 'userSpaceOnUse' });
    gridDot = el('circle', { r: 0.75, fill: 'rgba(190, 220, 245, 0.14)' });
    gridPattern.appendChild(gridDot);
    defs.appendChild(gridPattern);

    lines.forEach(function (line) {
      var grad = el('radialGradient', { id: 'ship-glow-' + line.id });
      var s1 = el('stop', { offset: '0', 'stop-color': line.color, 'stop-opacity': '0.72' });
      var s2 = el('stop', { offset: '1', 'stop-color': line.color, 'stop-opacity': '0' });
      grad.appendChild(s1);
      grad.appendChild(s2);
      defs.appendChild(grad);
      line.glowStops = [s1, s2];
    });
  }

  function buildLayers() {
    mapg = el('g', { class: 'mapg' });
    svg.appendChild(mapg);

    landG = el('g', { class: 'land' });
    landPath = el('path');
    landG.appendChild(landPath);
    mapg.appendChild(landG);

    gridRect = el('rect', { class: 'grid-dots', x: 0, y: 0, fill: 'url(#gridDots)' });
    mapg.appendChild(gridRect);

    lineG = el('g', { class: 'lines' });
    mapg.appendChild(lineG);

    arrowG = el('g', { class: 'arrows' });
    mapg.appendChild(arrowG);

    shipG = el('g', { class: 'ship-layer' });
    mapg.appendChild(shipG);

    stationG = el('g', { class: 'stations' });
    mapg.appendChild(stationG);

    crossG = el('g', { class: 'cross-labels' });
    mapg.appendChild(crossG);
  }

  function buildLines() {
    lines.forEach(function (line) {
      var g = el('g', { class: 'line', 'data-line': line.id });
      line.pathEls = line.segs.map(function () {
        var p = el('path', { class: 'line-path', stroke: line.color });
        g.appendChild(p);
        return p;
      });
      var hit = el('path', { class: 'line-hit' });
      hit.addEventListener('pointerenter', function () { setHover(line.id); });
      hit.addEventListener('pointerleave', function () { setHover(null); });
      hit.addEventListener('click', function (e) {
        e.stopPropagation();
        openLine(line);
      });
      g.appendChild(hit);
      line.hitEl = hit;
      line.g = g;
      lineG.appendChild(g);
    });
  }

  function buildArrows() {
    lines.forEach(function (line) {
      line.segs.forEach(function (seg) {
        if (!seg.crossing) return;
        seg.arrowEls = [0, 1].map(function () {
          var p = el('polygon', { class: 'cross-arrow', fill: line.color });
          arrowG.appendChild(p);
          return p;
        });
        seg.labelEls = [0, 1].map(function (_, i) {
          var g = el('g', { class: 'cross-label' });
          var t = el('text', { class: 'cross-label-text' });
          t.textContent = i === 0 ? 'Pacific ⇢' : '⇢';
          g.appendChild(t);
          crossG.appendChild(g);
          crossLabels.push(g);
          return g;
        });
      });
    });
  }

  function buildShips() {
    lines.forEach(function (line) {
      var g = el('g', { class: 'ships' });
      line.ships = [];
      var n = Math.max(2, Math.min(4, Math.round(line.stops.length / 4)));
      for (var i = 0; i < n; i++) {
        var sg = el('g', { class: 'ship' });
        var glow = el('circle', {
          class: 'ship-glow', r: 9, fill: 'url(#ship-glow-' + line.id + ')'
        });
        var core = el('circle', { class: 'ship-core', r: 2.3, fill: '#ffffff' });
        sg.appendChild(glow);
        sg.appendChild(core);
        g.appendChild(sg);
        line.ships.push({
          el: sg, glow: glow, core: core,
          phase: (i / n + line.idx * 0.11) % 1
        });
      }
      line.shipG = g;
      shipG.appendChild(g);
    });
  }

  function buildStations() {
    stations.forEach(function (st) {
      var cls = 'station ' + st.kind;
      if (st.kind === 'port' && st.lines.length >= 2) cls += ' interchange';
      if (st.kind === 'port' && st.teu < 5) cls += ' minor';
      var g = el('g', { class: cls, 'data-id': st.id });

      g.appendChild(el('circle', { class: 'station-hit', r: 12 }));

      if (st.kind === 'choke') {
        g.appendChild(el('rect', {
          class: 'marker', x: -4.8, y: -4.8, width: 9.6, height: 9.6, transform: 'rotate(45)'
        }));
      } else {
        g.appendChild(el('circle', {
          class: 'marker', r: st.lines.length >= 2 ? 7 : 4.6
        }));
      }

      g.appendChild(el('circle', { class: 'ring', r: 11.5 }));

      var label = el('text', { class: 'station-label' });
      label.textContent = labelText(st);
      g.appendChild(label);

      st.el = g;
      st.labelEl = label;
      g.addEventListener('click', function (e) {
        e.stopPropagation();
        selectStation(st, false);
      });
      stationG.appendChild(g);
    });
  }

  function buildLegend() {
    legendItems = [];
    legendList.textContent = '';
    lines.forEach(function (line) {
      var li = document.createElement('li');
      li.className = 'legend-item';
      li.style.setProperty('--c', line.color);
      li.innerHTML =
        '<span class="swatch"></span>' +
        '<span class="legend-name">' + esc(line.name) + '</span>' +
        '<span class="legend-id">' + line.id + '</span>';
      li.addEventListener('pointerenter', function () { setHover(line.id); });
      li.addEventListener('pointerleave', function () { setHover(null); });
      li.addEventListener('click', function () { openLine(line); });
      legendList.appendChild(li);
      legendItems.push({ el: li, line: line });
    });
  }

  function applyLayout() {
    svg.setAttribute('viewBox', '0 0 ' + layout.W + ' ' + layout.H);
    gridPattern.setAttribute('width', layout.s);
    gridPattern.setAttribute('height', layout.s);
    gridPattern.setAttribute('x', layout.mox);
    gridPattern.setAttribute('y', layout.moy);
    gridDot.setAttribute('cx', layout.s / 2);
    gridDot.setAttribute('cy', layout.s / 2);
    gridRect.setAttribute('width', layout.W);
    gridRect.setAttribute('height', layout.H);
    updateLabelOffsets(state.t);
    updateLabelVisibility();
    renderLand();
  }

  var labelT = -1;
  function updateLabelOffsets(t) {
    stations.forEach(function (st) {
      var sm = st.sideM || { dx: 9, dy: 4, anchor: 'start' };
      var sg = st.sideG || sm;
      st.labelEl.setAttribute('x', (sm.dx + (sg.dx - sm.dx) * t).toFixed(2));
      st.labelEl.setAttribute('y', (sm.dy + (sg.dy - sm.dy) * t).toFixed(2));
      st.labelEl.setAttribute('text-anchor', t < 0.5 ? sm.anchor : sg.anchor);
    });
    labelT = t;
  }

  function updateLabelVisibility() {
    var geo = state.t >= 0.5;
    stations.forEach(function (st) {
      var hide = geo ? !!st.hiddenG : !!st.hiddenM;
      st.labelEl.classList.toggle('is-hidden', hide);
    });
    var eff = layout.s * state.k;    // screen px per grid cell
    var hideCross = eff < 6;
    crossLabels.forEach(function (g) { g.classList.toggle('is-hidden', hideCross); });
  }

  // Re-run collision-aware placement at the current zoom level. Zooming in
  // frees space, so minor labels that had to be hidden reappear here.
  function relabelCurrentView() {
    if (!stations.length) return;
    placeLabels(state.tf);
    updateLabelOffsets(state.t);
    updateLabelVisibility();
  }

  function renderLand() {
    if (!landFeature || !hasD3) return;
    try {
      var path = d3.geoPath(layout.projection);
      landPath.setAttribute('d', path(landFeature) || '');
    } catch (err) {
      /* no land if projection fails */
    }
  }

  function loadLand() {
    if (!hasTopo) return;
    fetch(LAND_URL)
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (topo) {
        if (!topo || !topo.objects || !topo.objects.land) return;
        landFeature = topojson.feature(topo, topo.objects.land);
        renderLand();
      })
      .catch(function () { /* land is optional */ });
  }

  /* ============================================================
     6. frame loop / render
     ============================================================ */

  var lastNow = 0;

  function frame(now) {
    var dt = lastNow ? Math.min(0.06, (now - lastNow) / 1000) : 0;
    lastNow = now;

    if (state.anim) {
      var a = state.anim;
      var p = Math.min(1, (now - a.start) / a.dur);
      var e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      state.t = a.from + (a.to - a.from) * e;
      if (p >= 1) {
        state.t = a.to;
        state.anim = null;
        relabelCurrentView();
      }
    }

    var scene = buildScene(state.t);
    state.scene = scene;

    var k = state.k;
    var inv = 1 / k;
    var i;

    for (i = 0; i < stations.length; i++) {
      var st = stations[i];
      var sp = scene.pos.get(st.id);
      st.el.setAttribute(
        'transform',
        'translate(' + sp.x.toFixed(2) + ' ' + sp.y.toFixed(2) + ') scale(' + inv.toFixed(4) + ')'
      );
    }

    if (Math.abs(state.t - labelT) > 0.0004) updateLabelOffsets(state.t);

    lines.forEach(function (line) {
      var geoms = scene.geoms.get(line.id);

      for (var j = 0; j < geoms.length; j++) {
        line.pathEls[j].setAttribute('d', segD(geoms[j]));
      }
      line.hitEl.setAttribute('d', lineD(geoms));

      line.segs.forEach(function (seg, si) {
        if (!seg.crossing) return;
        var g = geoms[si];
        for (var a2 = 0; a2 < 2; a2++) {
          var tip = g.stubs[a2].pts[1];
          var dir = a2 === 0 ? 1 : -1;
          setArrow(seg.arrowEls[a2], tip, dir, k);
          var lg = seg.labelEls[a2];
          lg.setAttribute(
            'transform',
            'translate(' + tip.x.toFixed(1) + ' ' + tip.y.toFixed(1) + ') scale(' + inv.toFixed(3) + ')'
          );
          var tEl = lg.firstChild;
          tEl.setAttribute('x', dir === 1 ? -9 : 9);
          tEl.setAttribute('y', -10);
          tEl.setAttribute('text-anchor', dir === 1 ? 'end' : 'start');
        }
      });

      var runs = buildRuns(line, geoms);
      var measured = measure(runs);
      var paused = !!state.hover && state.hover !== line.id;
      var speed = 1 / (line.transitDays * 0.9);
      line.ships.forEach(function (ship) {
        if (!paused) ship.phase = (ship.phase + dt * speed) % 1;
        var pt = sampleRuns(measured, ship.phase);
        if (!pt) return;
        ship.el.setAttribute(
          'transform',
          'translate(' + pt.x.toFixed(1) + ' ' + pt.y.toFixed(1) + ')'
        );
        ship.glow.setAttribute('r', (9 * inv).toFixed(2));
        ship.core.setAttribute('r', (2.3 * inv).toFixed(2));
      });
    });

    landG.setAttribute('opacity', state.t.toFixed(3));
    gridRect.setAttribute('opacity', (1 - state.t).toFixed(3));

    requestAnimationFrame(frame);
  }

  function setArrow(poly, tip, dir, k) {
    var s = 7.5 / k;
    poly.setAttribute('points',
      tip.x + ',' + tip.y + ' ' +
      (tip.x - dir * s) + ',' + (tip.y - s * 0.55) + ' ' +
      (tip.x - dir * s) + ',' + (tip.y + s * 0.55));
  }

  /* ============================================================
     7. ships
     ============================================================ */

  function buildRuns(line, geoms) {
    var runs = [];
    var cur = [];

    function add(pts) {
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (i === 0 && cur.length) {
          var last = cur[cur.length - 1];
          if (Math.abs(last.x - p.x) < 0.05 && Math.abs(last.y - p.y) < 0.05) continue;
        }
        cur.push(p);
      }
    }

    line.segs.forEach(function (seg, i) {
      var g = geoms[i];
      if (g.crossing) {
        var first = g.stubs.filter(function (s) { return s.from === seg.a.id; })[0];
        var second = g.stubs.filter(function (s) { return s.from === seg.b.id; })[0];
        if (first) add(first.pts);
        if (cur.length) runs.push(cur);
        cur = [];
        if (second) add(second.pts);
      } else {
        add(g.pts);
      }
    });
    if (cur.length) runs.push(cur);
    return runs.filter(function (r) { return r.length > 1; });
  }

  function measure(runs) {
    var lens = [];
    var total = 0;
    runs.forEach(function (r) {
      var L = 0;
      for (var i = 1; i < r.length; i++) {
        L += Math.hypot(r[i].x - r[i - 1].x, r[i].y - r[i - 1].y);
      }
      lens.push(L);
      total += L;
    });
    return { runs: runs, lens: lens, total: total };
  }

  function sampleRuns(m, f) {
    if (!m.runs.length || !m.total) return null;
    var d = ((f % 1) + 1) % 1 * m.total;
    for (var i = 0; i < m.runs.length; i++) {
      var r = m.runs[i];
      var L = m.lens[i];
      if (d <= L || i === m.runs.length - 1) {
        var acc = 0;
        for (var j = 1; j < r.length; j++) {
          var segLen = Math.hypot(r[j].x - r[j - 1].x, r[j].y - r[j - 1].y);
          if (acc + segLen >= d || j === r.length - 1) {
            var u = segLen > 0 ? Math.min(1, (d - acc) / segLen) : 0;
            return {
              x: r[j - 1].x + (r[j].x - r[j - 1].x) * u,
              y: r[j - 1].y + (r[j].y - r[j - 1].y) * u
            };
          }
          acc += segLen;
        }
        return r[r.length - 1];
      }
      d -= L;
    }
    return null;
  }

  /* ============================================================
     8. interaction
     ============================================================ */

  function setHover(id) {
    if (state.hover === id) return;
    state.hover = id;
    applyEmphasis();
  }

  function applyEmphasis() {
    var h = state.hover;
    lines.forEach(function (line) {
      var dim = !!h && h !== line.id;
      line.g.classList.toggle('dimmed', dim);
      line.g.classList.toggle('hovered', h === line.id);
      line.shipG.classList.toggle('dimmed', dim);
    });
    legendItems.forEach(function (item) {
      item.el.classList.toggle('hot', h === item.line.id);
    });
  }

  function initZoom() {
    if (!hasD3) return;
    zoomBehavior = d3.zoom()
      .scaleExtent([0.6, 8])
      .on('zoom', function (ev) {
        state.k = ev.transform.k;
        state.tf = { k: ev.transform.k, x: ev.transform.x, y: ev.transform.y };
        mapg.setAttribute('transform', ev.transform.toString());
        updateLabelVisibility();
      })
      .on('end', function (ev) {
        state.k = ev.transform.k;
        state.tf = { k: ev.transform.k, x: ev.transform.x, y: ev.transform.y };
        relabelCurrentView();
      });
    d3.select(svg).call(zoomBehavior).on('dblclick.zoom', null);
  }

  function zoomToStation(st) {
    if (!hasD3 || !zoomBehavior) return;
    var p = state.scene ? state.scene.pos.get(st.id) : stationPos(st, state.t);
    if (!p) return;
    var k = 3;
    var cx = layout.W >= 900 ? (layout.W - 390) / 2 : layout.W / 2;
    var cy = layout.H / 2;
    var transform = d3.zoomIdentity
      .translate(cx - p.x * k, cy - p.y * k)
      .scale(k);
    d3.select(svg)
      .transition()
      .duration(820)
      .ease(d3.easeCubicInOut)
      .call(zoomBehavior.transform, transform);
  }

  function toggleView() {
    var to = state.t > 0.5 ? 0 : 1;
    state.target = to;
    state.anim = { from: state.t, to: to, start: performance.now(), dur: 1200 };
    viewBtn.setAttribute('aria-pressed', String(to === 1));
    try {
      history.replaceState(null, '', location.pathname + location.search + (to === 1 ? '#geo' : ''));
    } catch (err) { /* ignore */ }
  }

  function runSearch(raw) {
    var q = String(raw || '').trim().toLowerCase();
    if (!q) return;
    var hit =
      stations.filter(function (s) {
        return s.name.toLowerCase() === q || s.id.toLowerCase() === q ||
          (s.locode && s.locode.toLowerCase() === q);
      })[0] ||
      stations.filter(function (s) {
        return s.name.toLowerCase().indexOf(q) === 0 ||
          (s.locode && s.locode.toLowerCase().indexOf(q) === 0);
      })[0] ||
      stations.filter(function (s) {
        return s.name.toLowerCase().indexOf(q) !== -1 ||
          s.country.toLowerCase().indexOf(q) !== -1;
      })[0];

    if (!hit) {
      searchEl.classList.remove('miss');
      void searchEl.offsetWidth;
      searchEl.classList.add('miss');
      setTimeout(function () { searchEl.classList.remove('miss'); }, 520);
      return;
    }
    selectStation(hit, true);
  }

  /* ============================================================
     9. side panel
     ============================================================ */

  function showPanel() {
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    panel.scrollTop = 0;
  }

  function closePanel() {
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
    state.selected = null;
    refreshStations();
  }

  function openLine(line) {
    if (!line) return;
    state.selected = { kind: 'line', id: line.id };
    renderPanel();
    showPanel();
    refreshStations();
  }

  function selectStation(st, doZoom) {
    if (!st) return;
    state.selected = { kind: st.kind, id: st.id };
    renderPanel();
    showPanel();
    refreshStations();
    if (doZoom) zoomToStation(st);
  }

  function renderPanel() {
    if (!state.selected) return;
    if (state.selected.kind === 'line') {
      var line = lineById.get(state.selected.id);
      if (line) panelBody.innerHTML = lineHTML(line);
      return;
    }
    var st = byId.get(state.selected.id);
    if (!st) return;
    panelBody.innerHTML = st.kind === 'choke' ? chokeHTML(st) : portHTML(st);
  }

  function fmtLat(v) {
    return Math.abs(v).toFixed(1) + '° ' + (v >= 0 ? 'N' : 'S');
  }

  function fmtLon(v) {
    return Math.abs(v).toFixed(1) + '° ' + (v >= 0 ? 'E' : 'W');
  }

  function badgeHTML(line) {
    return '<button class="badge" type="button" data-line-id="' + line.id + '" title="' +
      esc(line.name) + '"><i style="background:' + line.color + '"></i>' + line.id +
      '<em>' + esc(line.name) + '</em></button>';
  }

  function portHTML(st) {
    var badges = st.lines.map(badgeHTML).join('');
    return '' +
      '<div class="kicker">Port · ' + esc(st.country) + '</div>' +
      '<h2>' + esc(st.name) + '</h2>' +
      '<div class="meta"><span class="mono">' + esc(st.locode) + '</span>' +
      '<span>' + fmtLat(st.lat) + ' · ' + fmtLon(st.lon) + '</span></div>' +
      '<div class="stats">' +
      '<div class="stat"><span>TEU 2023</span><strong>' + st.teu.toFixed(1) +
      '<span class="unit">M</span></strong></div>' +
      '<div class="stat"><span>Services</span><strong>' + st.lines.length + '</strong></div>' +
      '</div>' +
      '<p class="fact">' + esc(st.fact) + '</p>' +
      '<h3 class="section-title">Lines serving this port</h3>' +
      '<div class="badges">' + badges + '</div>';
  }

  function chokeHTML(st) {
    var affected = lines.filter(function (l) { return l.stops.indexOf(st.id) !== -1; });
    var closed = state.closed.has(st.id);
    var anyClosed = state.closed.size > 0;
    var list = affected.map(function (l) {
      return '<li style="--c:' + l.color + '"><i></i>' + esc(l.name) + '</li>';
    }).join('');

    return '' +
      '<div class="kicker">Chokepoint</div>' +
      '<h2>' + esc(st.name) + '</h2>' +
      '<div class="meta"><span>' + fmtLat(st.lat) + ' · ' + fmtLon(st.lon) + '</span></div>' +
      '<p class="fact">' + esc(st.fact) + '</p>' +
      '<div class="status-row">' +
      '<span class="status ' + (closed ? 'closed' : 'open') + '">' + (closed ? 'Closed' : 'Open') + '</span>' +
      '<span class="muted">' + affected.length + ' services pass</span>' +
      '</div>' +
      '<button class="btn ' + (closed ? 'ghost' : 'danger') + '" type="button" ' +
      'data-action="toggle-choke" data-id="' + st.id + '">' +
      (closed ? 'Reopen this chokepoint' : 'Close this chokepoint') + '</button>' +
      (anyClosed ? '<button class="btn ghost" type="button" data-action="reopen-all">Reopen all</button>' : '') +
      (closed ?
        '<div class="disrupt"><strong>' + affected.length + ' services disrupted</strong>' +
        '<ul>' + list + '</ul></div>' : '') +
      '<h3 class="section-title">Lines through this chokepoint</h3>' +
      '<div class="badges">' + affected.map(badgeHTML).join('') + '</div>';
  }

  function lineHTML(line) {
    var closedChokes = line.stops.filter(function (id) {
      return state.closed.has(id);
    }).map(function (id) { return byId.get(id).name; });

    var rows = line.stops.map(function (id) {
      var st = byId.get(id);
      var isChoke = st.kind === 'choke';
      var closed = state.closed.has(id);
      var tag = isChoke
        ? '<span class="stop-tag">' + (closed ? 'closed' : 'chokepoint') + '</span>'
        : '';
      return '<li class="strip-stop ' + (isChoke ? 'choke' : 'port') + (closed ? ' closed' : '') + '">' +
        '<button class="stop" type="button" data-goto="' + st.id + '">' +
        '<span class="stop-dot"></span>' +
        '<span class="stop-name">' + esc(st.name) + '</span>' + tag +
        '</button></li>';
    }).join('');

    var warn = closedChokes.length
      ? '<div class="warn">Disrupted — closed at ' + esc(closedChokes.join(', ')) + '.</div>'
      : '';

    return '' +
      '<div class="kicker">Service · ' + line.id + '</div>' +
      '<h2>' + esc(line.name) + '</h2>' +
      '<div class="stats">' +
      '<div class="stat"><span>Transit</span><strong>' + line.transitDays +
      '<span class="unit">days</span></strong></div>' +
      '<div class="stat"><span>Stops</span><strong>' + line.stops.length + '</strong></div>' +
      '</div>' + warn +
      '<div class="strip" style="--c:' + line.color + '">' +
      '<ol>' + rows + '</ol></div>';
  }

  function refreshStations() {
    stations.forEach(function (st) {
      st.el.classList.toggle('closed', st.kind === 'choke' && state.closed.has(st.id));
      st.el.classList.toggle(
        'selected',
        !!state.selected && state.selected.id === st.id
      );
    });
  }

  function refreshLineStyles() {
    lines.forEach(function (line) {
      var disrupted = line.stops.some(function (id) { return state.closed.has(id); });
      line.disrupted = disrupted;
      var stroke = disrupted ? mixHex(line.color, '#ff3b3b', 0.62) : line.color;
      line.pathEls.forEach(function (p) {
        p.setAttribute('stroke', stroke);
        if (disrupted) p.setAttribute('stroke-dasharray', '10 7');
        else p.removeAttribute('stroke-dasharray');
      });
      line.segs.forEach(function (seg) {
        if (seg.arrowEls) {
          seg.arrowEls.forEach(function (a) { a.setAttribute('fill', stroke); });
        }
      });
      if (line.glowStops) {
        line.glowStops.forEach(function (s) { s.setAttribute('stop-color', stroke); });
      }
    });
    refreshLegend();
  }

  function refreshLegend() {
    legendItems.forEach(function (item) {
      item.el.classList.toggle('disrupted', !!item.line.disrupted);
    });
  }

  function updateReopenAll() {
    reopenBtn.hidden = state.closed.size === 0;
  }

  function afterDisruptionChange() {
    refreshLineStyles();
    refreshStations();
    updateReopenAll();
    renderPanel();
  }

  /* ============================================================
     10. boot
     ============================================================ */

  function boot() {
    svg = document.getElementById('map');
    panel = document.getElementById('panel');
    panelBody = document.getElementById('panel-body');
    searchEl = document.getElementById('search');
    viewBtn = document.getElementById('view-toggle');
    reopenBtn = document.getElementById('reopen-all');
    legendEl = document.getElementById('legend');
    legendToggle = document.getElementById('legend-toggle');
    legendList = document.getElementById('legend-list');

    computeLayout();
    buildDefs();
    buildLayers();
    buildLines();
    buildArrows();
    buildShips();
    buildStations();
    applyLayout();
    buildLegend();

    document.getElementById('panel-close').addEventListener('click', closePanel);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (searchEl === document.activeElement) searchEl.blur();
        if (state.selected) closePanel();
      }
    });

    panelBody.addEventListener('click', function (e) {
      var badge = e.target.closest('[data-line-id]');
      if (badge) {
        openLine(lineById.get(badge.getAttribute('data-line-id')));
        return;
      }
      var go = e.target.closest('[data-goto]');
      if (go) {
        selectStation(byId.get(go.getAttribute('data-goto')), false);
        return;
      }
      var act = e.target.closest('[data-action]');
      if (!act) return;
      var action = act.getAttribute('data-action');
      if (action === 'toggle-choke') {
        var id = act.getAttribute('data-id');
        if (state.closed.has(id)) state.closed.delete(id);
        else state.closed.add(id);
        afterDisruptionChange();
      } else if (action === 'reopen-all') {
        state.closed.clear();
        afterDisruptionChange();
      }
    });

    searchEl.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        runSearch(searchEl.value);
      }
    });

    viewBtn.addEventListener('click', toggleView);
    reopenBtn.addEventListener('click', function () {
      state.closed.clear();
      afterDisruptionChange();
    });

    legendToggle.addEventListener('click', function () {
      state.legendOpen = !state.legendOpen;
      legendEl.classList.toggle('collapsed', !state.legendOpen);
      legendToggle.setAttribute('aria-expanded', String(state.legendOpen));
    });

    if (window.innerWidth < 900) {
      state.legendOpen = false;
      legendEl.classList.add('collapsed');
      legendToggle.setAttribute('aria-expanded', 'false');
    }

    initZoom();

    if (location.hash.replace('#', '') === 'geo') {
      state.t = 1;
      state.target = 1;
      viewBtn.setAttribute('aria-pressed', 'true');
    }

    refreshLineStyles();
    refreshStations();
    updateReopenAll();
    loadLand();

    var resizeTimer = null;
    window.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        computeLayout();
        applyLayout();
      }, 120);
    });

    requestAnimationFrame(frame);
  }

  boot();
})();
