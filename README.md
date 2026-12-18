# Sea Metro

The world's container shipping network, drawn as a metro map.

## Screenshots

Metro view — services as octilinear lines, ports as stations, chokepoints as amber diamonds:

![Sea Metro in metro view](docs/shot-metro.png)

Geographic view — the same network on a Natural Earth projection, with land drawn faintly:

![Sea Metro in geographic view](docs/shot-geo.png)

## Features

- Two views of the same network with a 1.2 s animated morph between them: a schematic metro layout and a geographic layout.
- 12 shipping services, each a coloured line with its own transit time, drawn octilinear in metro view and straight in geographic view.
- 53 ports, sized by whether they are served by one line or several, with labels placed to avoid collisions and hidden at small zoom for minor ports.
- 8 chokepoints (Malacca, Bab-el-Mandeb, Suez, Gibraltar, Panama, Cape of Good Hope, Hormuz, Dover) drawn as amber diamond junctions.
- Close-a-chokepoint disruption mode: a closed chokepoint turns red, every line through it becomes dashed and red-tinted, and the panel lists the disrupted services. Several can be closed at once, and "Reopen all" resets them.
- Line strips: clicking a line or its legend entry shows a vertical strip of its stops with station dots, chokepoint tags and transit days.
- Port panel: name, country, LOCODE, approximate 2023 TEU, a short fact, and clickable badges for the lines serving it.
- Search by port name, id or LOCODE; Enter selects the port and zooms to it.
- Zoom and pan with mouse or touch, with label placement recomputed after zooming.
- Simulated ships: small glowing dots loop along each line, paced by transit time, and pause when another line is hovered.
- Transpacific segments run off one edge and re-enter on the other, marked with arrowheads and "Pacific" labels.
- Collapsible legend, Esc to close the panel, and a bottom sheet instead of a side panel on narrow screens.

## Run locally

No build step, no dependencies to install. Serve the folder over HTTP:

```
python3 -m http.server 8765
```

Then open http://localhost:8765. Serving over HTTP is recommended: opening `index.html` from disk blocks the land-data fetch, so the geographic view loses its coastline.

## Data & caveats

- TEU figures are approximate 2023 throughput in millions of TEU, rounded to one decimal.
- Routes are simplified representative services, not specific carrier schedules. Real services vary by alliance, season and vessel.
- Ship movement is simulated, not live AIS. Positions are decorative and carry no schedule information.
- The geographic view draws each segment as a straight line between ports, not as an actual sailed route.
- Data lives in `data.js` as plain objects, so corrections are a text edit rather than a rebuild.

## Project structure

- `index.html` — page markup; loads d3, topojson-client, `data.js` and `app.js`.
- `styles.css` — dark navy theme, chrome, legend, panel and station styling.
- `data.js` — ports, chokepoints and lines, with coordinates, schematic grid cells, TEU and facts.
- `app.js` — layout, morphing geometry, rendering, ships, zoom, search and panel logic.
- `SPEC.md` — the design spec the implementation follows.
- `docs/shot-metro.png`, `docs/shot-geo.png` — the screenshots above.

## Credits

- [d3](https://d3js.org/) v7 — projection, path generation and zoom.
- [topojson-client](https://github.com/topojson/topojson-client) v3 — decoding the land topology.
- [world-atlas](https://github.com/topojson/world-atlas) land-110m, derived from [Natural Earth](https://www.naturalearthdata.com/) — the coastline drawn in geographic view.
