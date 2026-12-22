package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/giopera/OSMStreetLight/backend/internal/feed"
)

// bbox is minLon, minLat, maxLon, maxLat.
type bbox [4]float64

func parseBBox(s string) (bbox, error) {
	var b bbox
	parts := strings.Split(s, ",")
	if len(parts) != 4 {
		return b, errors.New("bbox must be minLon,minLat,maxLon,maxLat")
	}
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return b, errors.New("bbox must be minLon,minLat,maxLon,maxLat")
		}
		b[i] = f
	}
	if b[0] >= b[2] || b[1] >= b[3] {
		return b, errors.New("invalid bbox: want minLon < maxLon and minLat < maxLat")
	}
	// A map zoomed far out shows more than the world.
	b[0], b[2] = max(b[0], -180), min(b[2], 180)
	b[1], b[3] = max(b[1], -90), min(b[3], 90)
	if b[0] >= b[2] || b[1] >= b[3] {
		return b, errors.New("invalid bbox: outside the world")
	}
	return b, nil
}

func intParam(q url.Values, name string, def, lo, hi int) (int, error) {
	if !q.Has(name) {
		return def, nil
	}
	n, err := strconv.Atoi(q.Get(name))
	if err != nil || n < lo || n > hi {
		return 0, fmt.Errorf("%s must be an integer between %d and %d", name, lo, hi)
	}
	return n, nil
}

// parseTime reads a date or a date and time (UTC unless it has an offset).
func parseTime(s string) (time.Time, error) {
	for _, layout := range []string{"2006-01-02", "2006-01-02T15:04:05", time.RFC3339} {
		if t, err := time.Parse(layout, s); err == nil {
			return t, nil
		}
	}
	return time.Time{}, errors.New("use YYYY-MM-DD or YYYY-MM-DDThh:mm:ssZ")
}

// query is a feature query: a condition and its arguments.
type query struct {
	where []string
	args  []any
	limit int
}

func (q *query) arg(v any) string {
	q.args = append(q.args, v)
	return "$" + strconv.Itoa(len(q.args))
}

// parseQuery reads the parameters that lights and streets share.
func (s *Server) parseQuery(v url.Values, geom string) (*query, error) {
	b, err := parseBBox(v.Get("bbox"))
	if err != nil {
		return nil, err
	}
	q := &query{}
	q.where = append(q.where, fmt.Sprintf("%s && ST_MakeEnvelope(%s::float8, %s::float8, %s::float8, %s::float8, 4326)",
		geom, q.arg(b[0]), q.arg(b[1]), q.arg(b[2]), q.arg(b[3])))
	// newer and older follow the last edit of the object, like the
	// (newer:"...") filter of Overpass.
	for name, op := range map[string]string{"newer": ">", "older": "<="} {
		if x := v.Get(name); x != "" {
			t, err := parseTime(x)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", name, err)
			}
			q.where = append(q.where, "timestamp "+op+" "+q.arg(t))
		}
	}
	if q.limit, err = intParam(v, "limit", s.cfg.APIMaxFeatures, 1, s.cfg.APIMaxFeatures); err != nil {
		return nil, err
	}
	return q, nil
}

func (s *Server) lights(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q, err := s.parseQuery(v, "point")
	if err != nil {
		detail(w, r, http.StatusBadRequest, err.Error())
		return
	}
	kinds := "tags->>'highway' = 'street_lamp' OR tags ? 'light_source' OR tags->>'tower:type' = 'lighting' OR tags->>'aeroway' = 'navigationaid'"
	if v.Get("xmas") == "1" {
		kinds += " OR tags->>'xmas:feature' = 'tree'"
	}
	q.where = append(q.where, "osm_type = 'n'", "("+kinds+")")
	s.features(w, r, q, "node", "point")
}

func (s *Server) streets(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q, err := s.parseQuery(v, "geom")
	if err != nil {
		detail(w, r, http.StatusBadRequest, err.Error())
		return
	}
	q.where = append(q.where, "osm_type = 'w'", "tags ? 'highway'", "tags ? 'lit'")
	switch v.Get("lit") {
	case "":
	case "yes":
		q.where = append(q.where, "tags->>'lit' NOT IN ('no', 'disused')")
	case "no":
		q.where = append(q.where, "tags->>'lit' IN ('no', 'disused')")
	default:
		detail(w, r, http.StatusBadRequest, "lit must be yes or no")
		return
	}
	s.features(w, r, q, "way", "geom")
}

type properties struct {
	Type      string          `json:"type"`
	ID        int64           `json:"id"`
	Version   int             `json:"version"`
	Timestamp *time.Time      `json:"timestamp"`
	Tags      json.RawMessage `json:"tags"`
}

type feature struct {
	Type       string          `json:"type"`
	ID         string          `json:"id"`
	Geometry   json.RawMessage `json:"geometry"`
	Properties properties      `json:"properties"`
}

func (s *Server) features(w http.ResponseWriter, r *http.Request, q *query, typ, geom string) {
	ctx, cancel := ctxTimeout(r)
	defer cancel()
	st, ok := s.feedState(ctx, w, r)
	if !ok {
		return
	}
	if cached(w, r, fmt.Sprint("feed ", st.DataVersion)) {
		return
	}
	rows, err := s.pool.Query(ctx, `SELECT osm_id, version, timestamp, tags, ST_AsGeoJSON(`+geom+`, 7) FROM `+feed.View(s.cfg)+`
		WHERE `+strings.Join(q.where, " AND ")+` LIMIT `+strconv.Itoa(q.limit+1), q.args...)
	if err != nil {
		fail(w, r, err)
		return
	}
	feats, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (feature, error) {
		f := feature{Type: "Feature", Properties: properties{Type: typ}}
		var g string
		p := &f.Properties
		err := row.Scan(&p.ID, &p.Version, &p.Timestamp, &p.Tags, &g)
		f.ID, f.Geometry = typ+"/"+strconv.FormatInt(p.ID, 10), json.RawMessage(g)
		return f, err
	})
	if err != nil {
		fail(w, r, err)
		return
	}
	truncated := len(feats) > q.limit
	if truncated {
		feats = feats[:q.limit]
	}
	if feats == nil {
		feats = []feature{}
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"type": "FeatureCollection", "truncated": truncated, "features": feats})
}
