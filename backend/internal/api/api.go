// Package api is the read-only HTTP API of the street light map.
package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha1"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/OSMStreetLight/backend/internal/config"
	"github.com/giopera/OSMStreetLight/backend/internal/feed"
)

// Version of the API, reported by / and /v1/status.
const Version = "1.0.0"

//go:embed openapi.json
var openapiJSON []byte

// Server serves the API.
type Server struct {
	cfg     *config.Config
	pool    *pgxpool.Pool
	density density
	origins map[string]bool
	anyOrig bool
}

// New builds the handler.
func New(cfg *config.Config, pool *pgxpool.Pool) http.Handler {
	s := &Server{cfg: cfg, pool: pool, origins: map[string]bool{}, density: density{refresh: cfg.DensityRefresh}}
	for _, o := range strings.Split(cfg.CORSOrigins, ",") {
		if o = strings.TrimSpace(o); o == "*" {
			s.anyOrig = true
		} else if o != "" {
			s.origins[o] = true
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", s.root)
	mux.HandleFunc("GET /v1/lights", s.lights)
	mux.HandleFunc("GET /v1/streets", s.streets)
	mux.HandleFunc("GET /v1/density", s.densityHandler)
	mux.HandleFunc("GET /v1/status", s.status)
	mux.HandleFunc("GET /healthz", s.healthz)
	mux.HandleFunc("GET /docs", docs)
	mux.HandleFunc("GET /openapi.json", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(openapiJSON)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		detail(w, r, http.StatusNotFound, "Not Found")
	})
	return s.cors(mux)
}

// cors allows the configured origins. Every request is a simple GET, so there
// is no preflight to answer.
func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.anyOrig {
			w.Header().Set("Access-Control-Allow-Origin", "*")
		} else {
			w.Header().Add("Vary", "Origin")
			if o := r.Header.Get("Origin"); s.origins[o] {
				w.Header().Set("Access-Control-Allow-Origin", o)
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		slog.Error("encoding response", "err", err)
		http.Error(w, `{"detail":"Internal Server Error"}`, http.StatusInternalServerError)
		return
	}
	body := buf.Bytes()
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Add("Vary", "Accept-Encoding")
	if len(body) >= 1024 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		var z bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&z, gzip.BestSpeed)
		zw.Write(body)
		zw.Close()
		body = z.Bytes()
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	w.Write(body)
}

func detail(w http.ResponseWriter, r *http.Request, status int, msg string) {
	w.Header().Del("ETag")
	w.Header().Del("Cache-Control")
	writeJSON(w, r, status, map[string]string{"detail": msg})
}

// unavailable reports errors caused by the database being unreachable or
// restarting, as opposed to a bad query.
func unavailable(err error) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return strings.HasPrefix(pgErr.Code, "08") || strings.HasPrefix(pgErr.Code, "57P")
	}
	return true
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, context.Canceled) {
		return // the client moved the map again
	}
	if unavailable(err) {
		slog.Warn("database unavailable", "err", err)
		w.Header().Set("Retry-After", "30")
		detail(w, r, http.StatusServiceUnavailable, "database temporarily unavailable")
		return
	}
	slog.Error("request failed", "path", r.URL.Path, "err", err)
	detail(w, r, http.StatusInternalServerError, "Internal Server Error")
}

// feedState returns the state of the feed. When it has no data yet, it
// answers the request with 503 and returns false.
func (s *Server) feedState(ctx context.Context, w http.ResponseWriter, r *http.Request) (feed.State, bool) {
	st, err := feed.GetState(ctx, s.cfg, s.pool)
	if err != nil {
		fail(w, r, err)
		return st, false
	}
	if !st.Available() {
		w.Header().Set("Retry-After", "300")
		detail(w, r, http.StatusServiceUnavailable, "the OSM data is being imported")
		return st, false
	}
	return st, true
}

// cached sets ETag and Cache-Control and reports whether the client already
// has this version of the response (then 304 has been written).
func cached(w http.ResponseWriter, r *http.Request, version string) bool {
	sum := sha1.Sum([]byte(version + "|" + r.URL.Path + "?" + r.URL.RawQuery))
	tag := `W/"` + hex.EncodeToString(sum[:10]) + `"`
	w.Header().Set("ETag", tag)
	w.Header().Set("Cache-Control", "public, max-age=60")
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return true
	}
	return false
}

func ctxTimeout(r *http.Request) (context.Context, context.CancelFunc) {
	return context.WithTimeout(r.Context(), 30*time.Second)
}

func (s *Server) root(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, r, http.StatusOK, map[string]any{"name": "OSM Street Light API", "version": Version, "docs": "/docs",
		"endpoints": []string{"/v1/lights", "/v1/streets", "/v1/density", "/v1/status"}})
}

func (s *Server) status(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := ctxTimeout(r)
	defer cancel()
	st, err := feed.GetState(ctx, s.cfg, s.pool)
	if err != nil {
		fail(w, r, err)
		return
	}
	rep, err := feed.Replication(ctx, s.pool)
	if err != nil {
		fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"version": Version,
		"ok":      st.Status == "ready",
		"feed": map[string]any{"name": s.cfg.OSMFeedName, "status": st.Status,
			"data_version": st.DataVersion, "changed_at": st.ChangedAt},
		"osm": map[string]any{"data_timestamp": rep["timestamp"], "source": rep["source"], "imported_at": rep["imported_at"]},
	})
}

func (s *Server) healthz(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	if err := s.pool.Ping(ctx); err != nil {
		fail(w, r, err)
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]bool{"ok": true})
}

const docsHTML = `<!DOCTYPE html>
<html><head><title>OSM Street Light API</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">
</head><body><div id="swagger-ui"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url: "openapi.json", dom_id: "#swagger-ui", deepLinking: true});</script>
</body></html>`

func docs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Write([]byte(docsHTML))
}
