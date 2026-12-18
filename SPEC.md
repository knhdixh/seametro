# Sea Metro — spec (written by the orchestrator; workers follow it exactly)

A single-page static site that draws the world's main container-shipping network as a **metro map**:
shipping services are metro **lines**, ports are **stations**, chokepoints (canals/straits) are special
**junction stations**. Inspired by interactive Paris metro maps. No build step, no framework, no backend.

## Files (all in this folder)
- `data.js`  — defines `window.SEAMETRO = { ports, chokepoints, lines }` (schema below). Data only, no logic.
- `index.html` — markup; loads `styles.css`, d3 v7 + topojson-client v3 from cdn.jsdelivr.net, then `data.js`, then `app.js`.
- `styles.css`, `app.js` — vanilla JS (ES2020) + d3 for projection/land only.

## Data schema (data.js)
```js
window.SEAMETRO = {
  ports: [ { id:"SHA", name:"Shanghai", country:"China", locode:"CNSHA", lon:121.8, lat:31.2,
             teu:49.2,          // million TEU handled in 2023, approximate, one decimal
             sx: 52, sy: 14,     // schematic grid cell (integers), see layout rules
             fact:"One short true sentence." } ],
  chokepoints: [ { id:"SUEZ", name:"Suez Canal", lon:32.5, lat:30.5, sx:.., sy:..,
             fact:"One short true sentence (e.g. share of world trade)." } ],
  lines: [ { id:"AE", name:"Asia – North Europe", color:"#E4002B", transitDays: 35,
             stops:["SHA","NGB", ... ] } ]   // ordered ids of ports AND chokepoints the service passes
};
```
Every id used in `stops` must exist. Port ids = 3-letter codes (from UN/LOCODE suffix where possible).

### Ports (use these, real coordinates)
Shanghai, Ningbo, Shenzhen(Yantian), Hong Kong, Qingdao, Busan, Tokyo, Kaohsiung, Ho Chi Minh City (Cat Lai),
Laem Chabang, Singapore, Tanjung Pelepas, Port Klang, Jakarta (Tanjung Priok), Colombo, Nhava Sheva, Mundra,
Jebel Ali, Dammam, Jeddah, Port Said, Piraeus, Valencia, Genoa, Algeciras, Tanger Med, Rotterdam, Antwerp,
Hamburg, Felixstowe, Le Havre, New York/New Jersey, Norfolk, Savannah, Houston, Los Angeles, Oakland, Seattle,
Vancouver, Manzanillo (Mexico), Callao, San Antonio (Chile), Santos, Buenos Aires, Durban, Dakar, Abidjan, Tema,
Lagos (Apapa), Brisbane, Sydney, Melbourne, Auckland.

### Chokepoints
Strait of Malacca (MAL), Bab-el-Mandeb (BAB), Suez Canal (SUEZ), Strait of Gibraltar (GIB), Panama Canal (PAN),
Cape of Good Hope (CAPE), Strait of Hormuz (HOR), Dover Strait (DOV).

### Lines (realistic simplified services; stops in sailing order, insert chokepoints where the ship passes them)
1. AE Asia – North Europe: SHA NGB YTN SIN MAL? (order: SIN then MAL is wrong westbound — use MAL before SIN when coming from Europe; for this line eastern ports first then SIN, MAL, CMB, BAB, JED, SUEZ, PSD?, GIB, TNG?, RTM, ANR, HAM, FXT) — choose a clean realistic order.
2. AM Asia – Mediterranean: BUS SHA YTN PKL MAL CMB? BAB JED SUEZ PSD PIR GOA VLC
3. TPW Transpacific West Coast: HKG KHH SHA BUS TYO → VAN SEA OAK LAX
4. TPE Asia – US East Coast via Panama: SHA NGB BUS → PAN → SAV NYC
5. TA Transatlantic: RTM ANR LEH DOV? → NYC ORF SAV HOU
6. IA Intra-Asia: TYO BUS QDG SHA HKG SGN LCH SIN JKT
7. AME Asia – Middle East & India: SHA YTN SIN MAL PKL? CMB NSA MUN HOR JEA DMM
8. OC Asia – Oceania: SHA HKG SIN BNE SYD MEL AKL
9. WAF Europe – West Africa: ANR RTM DOV ALG(GIB) DKR ABJ TEM LOS
10. ASA Asia – South America East Coast via Cape: SHA YTN SIN CAPE? (DUR before CAPE) SSZ BUE
11. WSA Asia – South America West Coast: SHA BUS MZL CLL SAI
12. ESA Europe – South America East Coast: RTM LEH ALG SSZ BUE
Use distinct, metro-style saturated colours (all 12 clearly different on a dark navy background).
transitDays = typical end-to-end transit, approximate.

## Layout rules for sx/sy (the schematic)
- Grid 0..96 (x) by 0..54 (y). Start from an equirectangular projection centred on lon 20°E
  (x = (lon - (-160)) / 360 * 96 wrapped into range; y = (80 - lat) / 140 * 54), round to integers,
  then nudge so that: no two stations share a cell; stations at least 2 cells apart; consecutive stops of a
  line are, where possible, on the same row, column or 45° diagonal (octilinear metro look); keep the
  geography recognisable (Europe top-centre, Asia right, Americas left, Africa bottom-centre).
- Transpacific crossings run off the right edge and re-enter on the left: the app handles that, do not fake it.

## App behaviour (app.js)
1. Full-window SVG on dark navy (#0b1622). Two views with an animated morph (1.2 s ease) toggled by a
   button "Metro ⇄ Geographic":
   - Metro: stations at grid cells (scaled to the viewport); segments drawn octilinear = one straight
     piece + one 45°/90° elbow; rounded joins; parallel lines that share a segment are offset side by side
     (like a real metro map) by 6px each.
   - Geographic: stations at projected lon/lat (d3.geoNaturalEarth1, rotated so lon 20 is centre); segments
     straight; land from https://cdn.jsdelivr.net/npm/world-atlas@2/land-110m.json drawn faintly; land fades
     out in Metro view.
   - Morph: interpolate every station position and every elbow between the two layouts each frame.
   - A segment whose two stops are more than half the map width apart (Pacific crossing) is drawn as two
     stubs leaving the edge with a small arrowhead and the label "Pacific ⇢" / "⇢".
2. Stations: white circle with dark stroke; ports served by ≥2 lines = larger interchange circle;
   chokepoints = rotated square (diamond) in amber #ffb020. Labels next to stations, collision-light
   (offset by a precomputed side), hidden at small zoom for minor ports (teu < 5).
3. Zoom & pan with mouse/touch (d3.zoom is allowed).
4. Hover a line → it brightens, all others dim to 15 %. Click a line or its legend entry → side panel shows
   a vertical metro "strip" of its stops (coloured bar, station dots, names, chokepoints marked), transit days.
5. Click a station → side panel: name, country, LOCODE, TEU (million, 2023, approx), fact, coloured badges of
   lines serving it (clickable).
6. Click a chokepoint → panel with fact and button "Close this chokepoint". Closed chokepoints turn red;
   every line passing through it is drawn dashed red-tinted and the panel lists "N services disrupted".
   Multiple can be closed; a "Reopen all" button resets.
7. Ships: small glowing dots move along each line (2–4 per line, speed proportional to path length /
   transitDays so it looks steady), looping; pause when a line is dimmed. Footer note: "Ship movement is
   simulated, not live AIS."
8. Legend (collapsible, top-left): list of lines with colour swatch + name. Search box: type a port name,
   Enter → zoom to and select it.
9. Title top-left: "Sea Metro" with subtitle "The world's container shipping network, drawn as a metro map".
10. Responsive: side panel becomes a bottom sheet under 700px width. Keyboard: Esc closes panel.
11. No console errors. No external requests except the jsdelivr scripts and land JSON.

## Visual style
Dark navy ocean, subtle 1px grid dots in Metro view, lines 6px wide, white labels in a clean sans
(system-ui), amber chokepoints, panel = dark glass (#0f2233 at 92 %, blur), 12px radius. Smooth, polished.
