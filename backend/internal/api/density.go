package api

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/giopera/OSMStreetLight/backend/internal/feed"
)

// lampPos is the position of a lamp. float32 is precise to about 1 m, plenty
// for the overview.
type lampPos struct{ lon, lat float32 }

// density holds the positions of all lamps in memory (about 2 MB for Italy):
// the overview can cover the whole country, too much to read from the
// database at every move of the map.
type density struct {
	refresh time.Duration

	mu      sync.Mutex
	lamps   []lampPos
	version int64
	loaded  time.Time
}

// get returns the positions, reading them again when the feed changed and the
// ones in memory are older than refresh. Other requests wait meanwhile.
func (d *density) get(ctx context.Context, st feed.State, load func(context.Context) ([]lampPos, error)) ([]lampPos, int64, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.loaded.IsZero() || (d.version != st.DataVersion && time.Since(d.loaded) >= d.refresh) {
		lamps, err := load(ctx)
		if err != nil {
			return nil, 0, err
		}
		d.lamps, d.version, d.loaded = lamps, st.DataVersion, time.Now()
	}
	return d.lamps, d.version, nil
}

func (s *Server) loadLamps(ctx context.Context) ([]lampPos, error) {
	rows, err := s.pool.Query(ctx, `SELECT ST_X(point)::float4, ST_Y(point)::float4 FROM `+feed.View(s.cfg)+`
		WHERE osm_type = 'n' AND (tags->>'highway' = 'street_lamp' OR tags ? 'light_source')`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (lampPos, error) {
		var p lampPos
		err := row.Scan(&p.lon, &p.lat)
		return p, err
	})
}

// mercator returns web Mercator pixel coordinates at a zoom level.
func mercator(lon, lat float64, zoom int) (x, y float64) {
	size := 256 * math.Exp2(float64(zoom))
	sin := math.Sin(lat * math.Pi / 180)
	return (lon + 180) / 360 * size, (0.5 - math.Log((1+sin)/(1-sin))/(4*math.Pi)) * size
}

// cells groups the lamps inside the bbox by screen pixel at a zoom level:
// [lon, lat, count], with the position of one of the lamps.
func cells(lamps []lampPos, b bbox, zoom int) (out [][3]float64, total int) {
	index := map[[2]int32]int{}
	for _, p := range lamps {
		lon, lat := float64(p.lon), float64(p.lat)
		if lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3] {
			continue
		}
		total++
		x, y := mercator(lon, lat, zoom)
		key := [2]int32{int32(x), int32(y)}
		if i, ok := index[key]; ok {
			out[i][2]++
			continue
		}
		index[key] = len(out)
		out = append(out, [3]float64{round5(lon), round5(lat), 1})
	}
	return out, total
}

func round5(f float64) float64 { return math.Round(f*1e5) / 1e5 }

func (s *Server) densityHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	b, err := parseBBox(q.Get("bbox"))
	if err != nil {
		detail(w, r, http.StatusBadRequest, err.Error())
		return
	}
	zoom, err := intParam(q, "zoom", 0, 0, 19)
	if err != nil || !q.Has("zoom") {
		detail(w, r, http.StatusBadRequest, "zoom must be an integer between 0 and 19")
		return
	}
	ctx, cancel := ctxTimeout(r)
	defer cancel()
	st, ok := s.feedState(ctx, w, r)
	if !ok {
		return
	}
	lamps, version, err := s.density.get(ctx, st, s.loadLamps)
	if err != nil {
		fail(w, r, err)
		return
	}
	if cached(w, r, fmt.Sprint("density ", version)) {
		return
	}
	c, total := cells(lamps, b, zoom)
	if c == nil {
		c = [][3]float64{}
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"zoom": zoom, "total": total, "cells": c})
}
