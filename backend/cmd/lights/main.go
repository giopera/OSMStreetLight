// Command lights is the backend of the street light map (lights.giope.re).
//
//	lights serve         HTTP API on LISTEN_ADDR (default :8000); keeps the OSM feed registered
//	lights feed          register the OSM feed now and show its state
//	lights healthcheck   exit 0 if the local API answers /healthz
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/giopera/OSMStreetLight/backend/internal/api"
	"github.com/giopera/OSMStreetLight/backend/internal/config"
	"github.com/giopera/OSMStreetLight/backend/internal/feed"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	cmd := ""
	if len(os.Args) == 2 {
		cmd = os.Args[1]
	}
	cfg, err := config.Load()
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	switch cmd {
	case "serve":
		err = serve(ctx, cfg)
	case "feed":
		var sub map[string]any
		if sub, err = feed.Register(ctx, cfg); err == nil {
			b, _ := json.MarshalIndent(sub, "", "  ")
			fmt.Println(string(b))
		}
	case "healthcheck":
		err = healthcheck(cfg)
	default:
		fmt.Fprintln(os.Stderr, "usage: lights serve | feed | healthcheck")
		os.Exit(2)
	}
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func serve(ctx context.Context, cfg *config.Config) error {
	pc, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	pc.MaxConns = 10
	if pc.ConnConfig.ConnectTimeout == 0 {
		pc.ConnConfig.ConnectTimeout = 5 * time.Second // a database that is down answers 503 quickly
	}
	// Connections are opened when needed: the API starts without the database.
	pool, err := pgxpool.NewWithConfig(ctx, pc)
	if err != nil {
		return err
	}
	defer pool.Close()
	go feed.KeepRegistered(ctx, cfg)

	srv := &http.Server{Addr: cfg.ListenAddr, Handler: api.New(cfg, pool),
		ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute}
	done := make(chan struct{})
	go func() {
		defer close(done)
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(sctx)
	}()
	slog.Info("API listening", "addr", cfg.ListenAddr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	<-done
	return nil
}

func healthcheck(cfg *config.Config) error {
	_, port, err := net.SplitHostPort(cfg.ListenAddr)
	if err != nil {
		return err
	}
	c := http.Client{Timeout: 8 * time.Second}
	resp, err := c.Get("http://127.0.0.1:" + port + "/healthz")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return nil
}
