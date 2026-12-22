package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/OSMStreetLight/backend/internal/config"
)

func TestParseBBox(t *testing.T) {
	for _, s := range []string{"", "1,2,3", "a,2,3,4", "3,2,1,4", "1,2,3,NaN", "200,1,210,2"} {
		if _, err := parseBBox(s); err == nil {
			t.Errorf("parseBBox(%q): no error", s)
		}
	}
	if b, err := parseBBox("-250,-95,250,95"); err != nil || b != (bbox{-180, -90, 180, 90}) {
		t.Errorf("a bbox larger than the world: %v, %v", b, err)
	}
}

func TestCells(t *testing.T) {
	lamps := []lampPos{{11.5, 45.5}, {11.500001, 45.500001}, {11.6, 45.5}, {12.5, 45.5}}
	c, total := cells(lamps, bbox{11, 45, 12, 46}, 11)
	if total != 3 || !slices.Equal(c, [][3]float64{{11.5, 45.5, 2}, {11.6, 45.5, 1}}) {
		t.Errorf("total %d, cells %v", total, c)
	}
}

// The updater's tables and view, as far as the API reads them.
const fixture = `
CREATE EXTENSION IF NOT EXISTS postgis;
DROP SCHEMA IF EXISTS osmu CASCADE; DROP SCHEMA IF EXISTS osm_feeds CASCADE;
CREATE SCHEMA osmu; CREATE SCHEMA osm_feeds;
CREATE TABLE osmu.subscription (name text PRIMARY KEY, status text, data_version bigint, changed_at timestamptz);
CREATE TABLE osmu.state (key text PRIMARY KEY, value jsonb);
CREATE TABLE osm_feeds.lights (osm_type char(1), osm_id bigint, version int, timestamp timestamptz, tags jsonb,
	geom geometry(Geometry, 4326), point geometry(Point, 4326));
INSERT INTO osmu.state VALUES ('replication', '{"timestamp": "2026-12-22T00:00:00Z", "source": "region"}');
INSERT INTO osm_feeds.lights SELECT t, id, 1, ts::timestamptz, tags::jsonb, ST_GeomFromText(wkt, 4326), ST_Centroid(ST_GeomFromText(wkt, 4326)) FROM (VALUES
	('n', 1, '2020-01-01Z', '{"highway": "street_lamp"}', 'POINT(11.5 45.5)'),
	('n', 2, '2026-01-01Z', '{"highway": "street_lamp", "ref": "7"}', 'POINT(11.6 45.5)'),
	('n', 3, '2020-01-01Z', '{"tower:type": "lighting"}', 'POINT(11.5 45.6)'),
	('n', 4, '2020-01-01Z', '{"xmas:feature": "tree"}', 'POINT(11.5 45.6)'),
	('n', 5, '2020-01-01Z', '{"highway": "street_lamp"}', 'POINT(9 45)'),
	('w', 1, '2020-01-01Z', '{"highway": "residential", "lit": "yes"}', 'LINESTRING(11.4 45.5, 11.9 45.5)'),
	('w', 2, '2020-01-01Z', '{"highway": "track", "lit": "no"}', 'LINESTRING(11.5 45.5, 11.5 45.6)'),
	('w', 3, '2020-01-01Z', '{"leisure": "pitch", "lit": "yes"}', 'POLYGON((11.5 45.5, 11.6 45.5, 11.6 45.6, 11.5 45.5))')
) v(t, id, ts, tags, wkt);`

func TestAPI(t *testing.T) {
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, fixture); err != nil {
		t.Fatal(err)
	}
	h := New(&config.Config{OSMFeedName: "lights", CORSOrigins: "https://lights.giope.re", APIMaxFeatures: 100,
		DensityRefresh: time.Minute}, pool)
	get := func(path string, header ...string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		for i := 0; i < len(header); i += 2 {
			r.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	setStatus := func(status string) {
		if _, err := pool.Exec(ctx, `INSERT INTO osmu.subscription VALUES ('lights', $1, 1, now())
			ON CONFLICT (name) DO UPDATE SET status = $1`, status); err != nil {
			t.Fatal(err)
		}
	}

	const box = "?bbox=11.45,45.45,11.7,45.7"
	if w := get("/v1/lights" + box); w.Code != http.StatusServiceUnavailable {
		t.Errorf("before the registration: HTTP %d, want 503", w.Code)
	}
	setStatus("backfill")
	if w := get("/v1/lights" + box); w.Code != http.StatusServiceUnavailable {
		t.Errorf("during the import: HTTP %d, want 503", w.Code)
	}
	setStatus("ready")

	for path, want := range map[string][]string{
		"/v1/lights" + box:                                {"node/1", "node/2", "node/3"},
		"/v1/lights" + box + "&xmas=1":                    {"node/1", "node/2", "node/3", "node/4"},
		"/v1/lights" + box + "&newer=2025-06-01":          {"node/2"},
		"/v1/lights" + box + "&older=2025-06-01T00:00:00": {"node/1", "node/3"},
		"/v1/streets" + box:                               {"way/1", "way/2"},
		"/v1/streets" + box + "&lit=yes":                  {"way/1"},
		"/v1/streets" + box + "&lit=no":                   {"way/2"},
	} {
		w := get(path)
		var fc struct {
			Truncated bool
			Features  []feature
		}
		if err := json.Unmarshal(w.Body.Bytes(), &fc); err != nil || w.Code != 200 {
			t.Errorf("%s: HTTP %d, %v: %s", path, w.Code, err, w.Body)
			continue
		}
		var ids []string
		for _, f := range fc.Features {
			ids = append(ids, f.ID)
		}
		slices.Sort(ids)
		if !slices.Equal(ids, want) || fc.Truncated {
			t.Errorf("%s: %v (truncated %v), want %v", path, ids, fc.Truncated, want)
		}
	}

	var fc struct {
		Truncated bool
		Features  []feature
	}
	if err := json.Unmarshal(get("/v1/lights"+box+"&limit=2").Body.Bytes(), &fc); err != nil || !fc.Truncated || len(fc.Features) != 2 {
		t.Errorf("limit=2: %d features, truncated %v, %v", len(fc.Features), fc.Truncated, err)
	}
	var d struct {
		Total int
		Cells [][3]float64
	}
	if err := json.Unmarshal(get("/v1/density"+box+"&zoom=11").Body.Bytes(), &d); err != nil || d.Total != 2 || len(d.Cells) != 2 {
		t.Errorf("density: %+v, %v", d, err)
	}

	for _, path := range []string{"/v1/lights", "/v1/lights?bbox=1,2", "/v1/lights" + box + "&newer=yesterday",
		"/v1/lights" + box + "&limit=101", "/v1/streets" + box + "&lit=maybe", "/v1/density" + box, "/v1/density" + box + "&zoom=99"} {
		if w := get(path); w.Code != http.StatusBadRequest {
			t.Errorf("%s: HTTP %d, want 400", path, w.Code)
		}
	}

	w := get("/v1/lights"+box, "Origin", "https://lights.giope.re")
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "https://lights.giope.re" {
		t.Errorf("CORS header %q", got)
	}
	if w := get("/v1/lights"+box, "If-None-Match", w.Header().Get("ETag")); w.Code != http.StatusNotModified {
		t.Errorf("same ETag: HTTP %d, want 304", w.Code)
	}
	if w := get("/v1/status"); w.Code != 200 {
		t.Errorf("status: HTTP %d: %s", w.Code, w.Body)
	}
}
