# Straßenlaternen in OSM / Street lamps in OSM

[Testinstallation / Demo page](https://sb12.github.io/OSMStreetLight/) | [Quellcode / Source code repository](https://github.com/sb12/OSMStreetLight)

Diese Karte zeigt Straßenlaternen und ihre Eigenschaften in den Daten der [OpenStreetMap](http://osm.org). Es werden Betreiber, Referenznummern und Details zu den verwendeten Leuchtmitteln angezeigt.

This map shows street lamps and their settings in the data of [OpenStreetMap](http://osm.org). It shows e.g. operators, reference numbers and details about the used lights.</p>


## Unterstützte Tags / Supported Tags

Es werden zur Zeit die folgenden Tags für die Straßenlaternen-Ebene unterstützt:

Currently the following tags are supported for the street light layer:

* `highway=street_lamp` | `light_source=lantern|floodlight|*` | `tower:type=lighting`
* `ref|lamp_ref=*`
* `operator|lamp_operator=*`
* `start_date=*`
* `light:colour=white|orange|yellow|blue|red|green|* K`
* `light:flash=yes|pattern` | `light:character=*`
* `light:method|lamp_type=high_pressure_sodium|high-pressure_sodium|SON|HPSV|low_pressure_sodium|low-pressure_sodium|SOX|sodium|sodium_vapor|LED|led|metal-halide|metal_halide|fluorescent|incandescent|mercury|electric|electrical|gas|gaslight`
* `light:mount|lamp_mount|support=straight mast|straight_mast|bent mast|bent_mast|cast steel mast|cast_steel_mast|mast|pole|power_pole|wall_mounted|wall|suspended|wire|ceiling|ground`
* `light:count=1|2|3|4`
* `light:direction|direction=*`
* `light:lit=dusk-dawn|demand|*`
* `manufacturer=*`
* `model|lamp_model:de=*`
* `height|light:height=*`
* `width=*`
* `support=*`

Die folgenden zusätzlichen Tags werden für die Flughafenbefeuerung ausgewertet:

The following additional tags are used for aviation lights:

* `light_source=aviation|warning`
* `aeroway=navigationaid`
* `navigationaid=als|papi|vasi|txe|txc|rwe|rwc|tdz|rgl|beacon`

Es werden zur Zeit die folgenden Tags für die Beleuchtete-Straßen- und Unbeleuchtete-Straßen-Ebene unterstützt:

Currently the following tags are supported for the lit and unlit streets layer:

* `highway=*` 
* `lit=yes|sunrise-sunset|dusk-dawn`
* `lit=24/7` _(with dotted outline)_
* `lit=automatic` _(dotted)_
* `lit=limited|interval` _(dashed)_
* `lit=no|disused` _(unlit, black)_


Es dürfen gerne weitere Keys oder Values über Pull Requests vorgeschlagen werden.

Feel free to propose more key or values by a Pull Request.

## Einstellungen / Settings

Die folgenden Einstellungen können in `config.js` geändert werden:

The following settings can be changed in `config.js`:

* `apiUrl` Address of the API (see below). On localhost, `?api=http://localhost:8083` in the page address selects another one.
* `maptilerKey`, `maptilerMap` Basemap from MapTiler. Without a key, or when MapTiler refuses it, the official OSM vector tiles are used.
* `center`, `zoom` First view.

`ui.css` and `ui.js` (header, site menu, place search, status, details panel, tag tables, editor
links) are the same files in all five map sites: charging, fuel, parking, signs and lights. The
`data-site` attribute of `<body>` selects the site. After a change, copy both files to the other
repositories.

## API (`backend/`)

This fork does not use Overpass. The map reads from its own API, which covers **Italy** and follows
OpenStreetMap within minutes. It works like [CSCS](https://github.com/giopera/pun-viewer) and
[FSCS](https://github.com/giopera/fuel-viewer):

```
 osm-updater stack (github.com/giopera/osm-updater)
   OSM Italy extract + minutely diffs ─► PostGIS ─► view osm_feeds.lights
                                                          │
 this repository                                          ▼
   backend/ (Go): registers the feed, reads the view ─► API ─► the map
```

There is nothing to compare or compute, so it is a single container that keeps no data of its own.

| Endpoint | |
| --- | --- |
| `GET /v1/lights?bbox=minLon,minLat,maxLon,maxLat` | Lamps, floodlights and aviation lights (GeoJSON). `xmas=1`: Christmas trees too. |
| `GET /v1/streets?bbox=...` | Streets with a `lit` tag (GeoJSON). `lit=yes` or `lit=no`. |
| `GET /v1/density?bbox=...&zoom=11` | Lamps grouped by screen pixel, `[lon, lat, count]`, for the low zoom overview. |
| `GET /v1/status` | State of the feed and time of the OSM data. |
| `GET /docs` | OpenAPI page. |

Below zoom 14 the page draws the lamps as image tiles: `app.js` asks `/v1/density` for one tile at a
time and paints the glow in the browser (the `glow://` protocol), so the cost for the graphics card does
not depend on how many lamps there are. From zoom 14 it shows the single lights from `/v1/lights`.

### Running (Docker)

It needs a running [osm-updater](https://github.com/giopera/osm-updater) on the same host.

```sh
# 1. In the osm-updater directory: a database login for this API
docker compose exec updater osm-updater add-client lights
#    prints postgresql://lights:<password>@postgis:5432/geo

# 2. Here
cp .env.example .env        # set LIGHTS_DATABASE_URL (step 1) and UPDATER_TOKEN (the updater's CONTROL_TOKEN)
docker compose up -d        # pulls ghcr.io/giopera/osmstreetlight (or: docker compose up -d --build)
curl -s localhost:8083/v1/status
```

Point the reverse proxy for `api-lights.giope.re` at `127.0.0.1:8083`. At the first start the updater
imports the feed (about 268,000 lights and 656,000 ways); until then the API answers 503 and
`/v1/status` shows `"status": "backfill"`.

To update: `git pull && docker compose pull && docker compose up -d`.

### Development

```sh
cd backend
TEST_DATABASE_URL=postgresql://... go test ./...   # an empty PostGIS database; without it only the unit tests run
DATABASE_URL=... UPDATER_URL=... UPDATER_TOKEN=... LISTEN_ADDR=:8083 go run ./cmd/lights serve
python3 -m http.server 5173                        # in the repository root, then open http://localhost:5173/?api=http://localhost:8083
```

## License

The code for this project is based on OSMfahrkartenautomaten *( [Testinstallation](https://ubahnverleih.github.io/OSMfahrkartenautomaten/) | [Quellcode](https://github.com/ubahnverleih/OSMfahrkartenautomaten) )* by [ubahnverleih](https://github.com/ubahnverleih).


**MIT-License**

Copyright (c) 2013 ubahnverleih, 2015 sb12

 Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
