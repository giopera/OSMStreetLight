// Package config reads the runtime configuration from environment variables.
package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	DatabaseURL string

	// OpenStreetMap data comes from the OSM updater (github.com/giopera/osm-updater).
	UpdaterURL           string
	UpdaterToken         string
	OSMFeedName          string
	FeedRegisterInterval time.Duration

	// How often the lamp positions of the overview are read again, when the feed changed.
	DensityRefresh time.Duration

	CORSOrigins    string
	APIMaxFeatures int
	ListenAddr     string

	UserAgent string
}

func env(name, def string) string {
	if v, ok := os.LookupEnv(name); ok {
		return v
	}
	return def
}

// Load reads the configuration from the environment.
func Load() (*Config, error) {
	var errs []string
	num := func(name string, def int) int {
		n, err := strconv.Atoi(strings.TrimSpace(env(name, strconv.Itoa(def))))
		if err != nil || n <= 0 {
			errs = append(errs, name+" must be a positive integer")
		}
		return n
	}
	c := &Config{
		DatabaseURL: env("DATABASE_URL", "postgresql://lights:lights@localhost:5432/geo"),

		UpdaterURL:           strings.TrimRight(env("UPDATER_URL", "http://osm-updater:8000"), "/"),
		UpdaterToken:         env("UPDATER_TOKEN", ""),
		OSMFeedName:          env("OSM_FEED_NAME", "lights"),
		FeedRegisterInterval: time.Duration(num("FEED_REGISTER_INTERVAL", 3600)) * time.Second,

		DensityRefresh: time.Duration(num("DENSITY_REFRESH", 600)) * time.Second,

		CORSOrigins:    env("CORS_ORIGINS", "https://lights.giope.re,https://giopera.github.io,http://localhost:5173"),
		APIMaxFeatures: num("API_MAX_FEATURES", 20000),
		ListenAddr:     env("LISTEN_ADDR", ":8000"),

		UserAgent: env("USER_AGENT", "osm-street-light/1.0 (+https://github.com/giopera/OSMStreetLight)"),
	}
	if len(errs) > 0 {
		return nil, fmt.Errorf("configuration: %s", strings.Join(errs, "; "))
	}
	return c, nil
}
