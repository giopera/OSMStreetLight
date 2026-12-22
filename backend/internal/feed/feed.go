// Package feed follows the OSM lights and lit streets kept by the OSM updater.
//
// This program does not download OpenStreetMap data itself. It asks the OSM
// updater (github.com/giopera/osm-updater, on the same Docker network) to
// track the features below, and reads them from the updater's PostGIS through
// the view osm_feeds.<name>.
package feed

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/OSMStreetLight/backend/internal/config"
)

// Filters are the features of the map. The updater has no "highway and lit"
// filter: the feed has every way with lit=*, the API keeps the streets.
var Filters = []string{
	"n/highway=street_lamp",
	"n/light_source",
	"n/tower:type=lighting",
	"n/aeroway=navigationaid",
	"n/xmas:feature=tree",
	"w/lit",
}

// View is the quoted name of the feed view.
func View(cfg *config.Config) string {
	return pgx.Identifier{"osm_feeds", cfg.OSMFeedName}.Sanitize()
}

// Register creates (or confirms) the subscription with the updater's control
// API. Idempotent. It returns the subscription as the updater describes it.
func Register(ctx context.Context, cfg *config.Config) (map[string]any, error) {
	body, err := json.Marshal(map[string]any{"filters": Filters,
		"description": "OSMStreetLight: street lamps, aviation lights and lit streets"})
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, cfg.UpdaterURL+"/v1/subscriptions/"+cfg.OSMFeedName, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", cfg.UserAgent)
	if cfg.UpdaterToken != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.UpdaterToken)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode/100 != 2 {
		return nil, fmt.Errorf("HTTP %d from the OSM updater: %.300s", resp.StatusCode, b)
	}
	var sub map[string]any
	if err := json.Unmarshal(b, &sub); err != nil {
		return nil, err
	}
	return sub, nil
}

// KeepRegistered registers the feed at the start and again every
// FeedRegisterInterval (the updater's database may have been recreated),
// retrying after 15 s, 30 s... up to 10 minutes. It returns when ctx ends.
func KeepRegistered(ctx context.Context, cfg *config.Config) {
	delay := 15 * time.Second
	for {
		wait := cfg.FeedRegisterInterval
		sub, err := Register(ctx, cfg)
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			wait = delay
			delay = min(delay*2, 10*time.Minute)
			slog.Warn("cannot register the OSM feed, retrying", "err", err, "in", wait)
		default:
			delay = 15 * time.Second
			slog.Info("OSM feed registered with the updater", "view", sub["view"], "status", sub["status"])
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// State of the feed, from the updater's tables.
type State struct {
	Status      string     `json:"status"` // "backfill", "catching_up", "ready", or "" when not registered
	DataVersion int64      `json:"data_version"`
	ChangedAt   *time.Time `json:"changed_at"`
}

// Available reports whether the feed has all its objects. While catching up
// they can be some days old, which is fine for a map.
func (s State) Available() bool { return s.Status == "ready" || s.Status == "catching_up" }

// GetState reads the state of the feed.
func GetState(ctx context.Context, cfg *config.Config, pool *pgxpool.Pool) (State, error) {
	var s State
	err := pool.QueryRow(ctx, "SELECT status, data_version, changed_at FROM osmu.subscription WHERE name = $1", cfg.OSMFeedName).
		Scan(&s.Status, &s.DataVersion, &s.ChangedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return State{}, nil
	}
	return s, err
}

// Replication returns the updater's replication state (JSON), or nil.
func Replication(ctx context.Context, pool *pgxpool.Pool) (map[string]any, error) {
	var m map[string]any
	err := pool.QueryRow(ctx, "SELECT value FROM osmu.state WHERE key = 'replication'").Scan(&m)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return m, err
}
